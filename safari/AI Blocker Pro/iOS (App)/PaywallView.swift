import Foundation
import Combine
import SwiftUI
import StoreKit

struct PaywallView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss

    private let benefits = [
        "Block any custom domain you want",
        "Allowlist domains that should never be blocked",
        "Auto-updated blocklist as new AI services launch",
        "Sync custom rules and allowlist across devices"
    ]

    var body: some View {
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
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
            .padding(.horizontal)

            Spacer()

            if let error = store.errorMessage {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)
            }

            Button {
                Task {
                    if let uid = auth.userId {
                        await store.purchase(accountUUID: uid)
                        if store.isPro { dismiss() }
                    }
                }
            } label: {
                HStack {
                    if store.isLoading { ProgressView().tint(.white) }
                    Text(subscribeLabel).fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity)
                .padding(16)
                .background(.tint, in: RoundedRectangle(cornerRadius: 14))
                .foregroundStyle(.white)
            }
            .disabled(store.proProduct == nil || store.isLoading)
            .padding(.horizontal)

            Text("Auto-renews monthly. Cancel anytime in Settings.")
                .font(.caption2)
                .foregroundStyle(.secondary)

            Button("Maybe later") { dismiss() }
                .font(.footnote)
                .padding(.bottom, 12)
        }
        .task {
            await store.loadProduct()
            await store.refreshEntitlement()
        }
    }

    private var subscribeLabel: String {
        if let price = store.proProduct?.displayPrice {
            return "Subscribe — \(price)/month"
        }
        return "Loading…"
    }
}
