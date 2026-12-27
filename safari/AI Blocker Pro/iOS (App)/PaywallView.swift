import Foundation
import Combine
import SwiftUI
import StoreKit

struct PaywallView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss

    private let benefits = Self.appBlockingBenefit + [
        "Detect new AI tools that aren't on the list",
        "Block any custom domain you want",
        "Allowlist domains that should never be blocked",
        "Auto-updated blocklist as new AI services launch",
        "Sync custom rules and allowlist across devices"
    ]

    // Screen Time blocking needs iOS 16.
    private static var appBlockingBenefit: [String] {
        if #available(iOS 16.0, *) { return ["Block AI apps, not just websites"] }
        return []
    }

    // What to carry on with once the person has signed in.
    private enum Pending { case purchase, restore }

    @State private var selectedID = Store.yearlyID
    @State private var pending: Pending?
    @State private var showSignIn = false
    @State private var isBusy = false

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                HStack {
                    Spacer()
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal)
                .padding(.top, 12)

                VStack(spacing: 8) {
                    Text("AI Blocker Pro")
                        .font(.largeTitle.weight(.bold))
                    Text("The blocker is free. Pro unlocks more control.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                VStack(alignment: .leading, spacing: 14) {
                    ForEach(benefits, id: \.self) { benefit in
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(.tint)
                            Text(benefit)
                            Spacer(minLength: 0)
                        }
                    }
                }
                .padding(20)
                .cardBackground()
                .padding(.horizontal)

                if let error = store.errorMessage {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal)
                }

                VStack(spacing: 10) {
                    ForEach(store.products, id: \.id) { product in
                        planRow(product)
                    }
                }
                .padding(.horizontal)

                Button {
                    start(.purchase)
                } label: {
                    HStack {
                        if store.isLoading || isBusy { ProgressView().tint(.white) }
                        Text(buttonLabel).fontWeight(.semibold)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(16)
                    .background(.tint, in: RoundedRectangle(cornerRadius: 14))
                    .foregroundStyle(.white)
                }
                .disabled(selected == nil || store.isLoading || isBusy)
                .padding(.horizontal)

                Text(terms)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)

                HStack(spacing: 16) {
                    Button("Restore purchases") { start(.restore) }
                        .disabled(store.isLoading || isBusy)
                    Link("Terms", destination: URL(string: "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/")!)
                    Link("Privacy", destination: URL(string: "https://aiblocker.netlify.app/privacy")!)
                }
                .font(.footnote)

                Button("Maybe later") { dismiss() }
                    .font(.footnote)
                    .padding(.bottom, 12)
            }
        }
        .task { await store.loadProducts() }
        .onChange(of: auth.isSignedIn) { signedIn in
            if signedIn { showSignIn = false }
        }
        // Carry on only once the sign-in sheet has closed.
        .sheet(isPresented: $showSignIn, onDismiss: continueAfterSignIn) {
            SignInView(startWithSignUp: pending == .purchase,
                       message: "Pro is saved to your account, so it also works in Chrome and Safari on your computer.")
                .environmentObject(auth)
        }
    }

    // Anyone can look at the plans. An account is only needed to buy or restore.
    private func start(_ action: Pending) {
        guard let uid = auth.userId else {
            pending = action
            auth.errorMessage = nil
            showSignIn = true
            return
        }
        Task { await run(action, uid: uid) }
    }

    private func continueAfterSignIn() {
        let action = pending
        pending = nil
        guard let action, let uid = auth.userId else { return }
        Task {
            isBusy = true
            defer { isBusy = false }
            // The account may already have Pro, so check before charging.
            store.errorMessage = nil
            await store.refreshEntitlement(accountUUID: uid, accessToken: await auth.validAccessToken())
            if store.isPro { dismiss(); return }
            guard store.errorMessage == nil else { return }
            await run(action, uid: uid)
        }
    }

    private func run(_ action: Pending, uid: String) async {
        switch action {
        case .purchase:
            guard let product = selected else { return }
            await store.purchase(product, accountUUID: uid)
        case .restore:
            await store.restore(accountUUID: uid, accessToken: await auth.validAccessToken())
        }
        if store.isPro { dismiss() }
    }

    private var selected: Product? {
        store.products.first { $0.id == selectedID } ?? store.products.first
    }

    private func planRow(_ product: Product) -> some View {
        let isSelected = product.id == selected?.id
        return Button {
            selectedID = product.id
        } label: {
            HStack {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(.tint)
                Text(name(of: product)).fontWeight(.semibold)
                if let saving = saving(for: product) {
                    Text(saving).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Text(price(of: product))
            }
            .padding(14)
            .cardBackground(cornerRadius: 12)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func name(of product: Product) -> String {
        switch product.id {
        case Store.yearlyID: return "Yearly"
        case Store.lifetimeID: return "Lifetime"
        default: return "Monthly"
        }
    }

    private func price(of product: Product) -> String {
        switch product.id {
        case Store.yearlyID: return "\(product.displayPrice)/year"
        case Store.lifetimeID: return "\(product.displayPrice) once"
        default: return "\(product.displayPrice)/month"
        }
    }

    // Worked out from the real App Store prices, so it is right in every country.
    private func saving(for product: Product) -> String? {
        guard product.id == Store.yearlyID,
              let monthly = store.products.first(where: { $0.id == Store.monthlyID }) else { return nil }
        let year = NSDecimalNumber(decimal: product.price).doubleValue
        let twelveMonths = NSDecimalNumber(decimal: monthly.price).doubleValue * 12
        guard twelveMonths > 0, year < twelveMonths else { return nil }
        return "Save \(Int((1 - year / twelveMonths) * 100))%"
    }

    private var buttonLabel: String {
        guard let product = selected else { return store.isLoading ? "Loading…" : "Plans unavailable" }
        if let days = store.trialDays[product.id] { return "Start \(days)-day free trial" }
        return product.id == Store.lifetimeID ? "Buy for \(price(of: product))" : "Subscribe for \(price(of: product))"
    }

    private var terms: String {
        if let product = selected, let days = store.trialDays[product.id] {
            return "Free for \(days) days, then \(price(of: product)) until you cancel. Cancel in Settings at least 24 hours before the trial ends and you won't be charged."
        }
        switch selected?.id {
        case Store.lifetimeID: return "One payment. No renewals."
        case Store.yearlyID: return "Renews every year until you cancel. Cancel anytime in Settings."
        default: return "Renews every month until you cancel. Cancel anytime in Settings."
        }
    }
}
