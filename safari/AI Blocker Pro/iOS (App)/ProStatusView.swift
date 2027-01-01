import Foundation
import Combine
import SwiftUI
import StoreKit

// Shown when the signed-in user already has Pro.
struct ProStatusView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store
    @State private var showDeleteConfirm = false
    @State private var showManage = false

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Image(systemName: "checkmark.seal.fill")
                    .font(.system(size: 56))
                    .foregroundStyle(.tint)
                Text("You're Pro")
                    .font(.largeTitle.weight(.bold))
                Text("All Pro features are unlocked, and your lists sync across your devices.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)
                if let email = auth.email {
                    Text(email).font(.footnote).foregroundStyle(.secondary)
                }
                if #available(iOS 16.0, *) {
                    AppBlockingCard().padding(.top, 8)
                }
                if store.hasAppStoreSubscription {
                    Button("Change or cancel plan") { showManage = true }
                        .font(.footnote)
                        .padding(.top, 8)
                }
                Button("Sign out") { auth.signOut() }
        VStack(spacing: 16) {
            Image(systemName: "checkmark.seal.fill")
                .font(.system(size: 56))
                .foregroundStyle(.tint)
            Text("You're Pro")
                .font(.largeTitle.weight(.bold))
            Text("All Pro features are unlocked, and your lists sync across your devices.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal)
            if let email = auth.email {
                Text(email).font(.footnote).foregroundStyle(.secondary)
            }
            if let end = store.periodEndsOn {
                Text("Your current period ends \(end.formatted(date: .abbreviated, time: .omitted)). If you cancel, you keep Pro until then.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)
            }
            if store.hasAppStoreSubscription {
                Button("Change or cancel plan") { showManage = true }
                    .font(.footnote)
                    .padding(.top, 8)

                Button("Delete Account", role: .destructive) {
                    showDeleteConfirm = true
                }
                .font(.footnote)
            }
            .padding()
        }
        .manageSubscriptionsSheet(isPresented: $showManage)
        .alert("Delete your account?", isPresented: $showDeleteConfirm) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                Task { await auth.deleteAccount() }
            }
        } message: {
            Text("This permanently deletes your account and your Pro access, including lifetime. It cancels a plan bought on the web. It doesn't stop App Store billing, so cancel your plan first. This can't be undone.")
        }
    }
}
