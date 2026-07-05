import Foundation
import Combine
import SwiftUI
import StoreKit

// Piece 4: the paywall. Shown to signed-in users who aren't Pro.
// The blocker itself is free — this is an optional upgrade, never a wall.

struct PaywallView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store

    private let benefits = [
        "Block any custom domain you want",
        "Allowlist domains that should never be blocked",
        "Auto-updated blocklist as new AI services launch",
        "Sync settings across devices"
    ]

    var body: some View {
        VStack(spacing: 24) {
            VStack(spacing: 8) {
                Text("AI Blocker Pro")
                    .font(.largeTitle.weight(.bold))
                Text("The blocker is free. Pro unlocks more control.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.top, 32)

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

            // Subscribe button — shows the real localized price from StoreKit.
            Button {
                Task {
                    if let uid = auth.userId {
                        await store.purchase(accountUUID: uid)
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

            Button("Sign out") { auth.signOut() }
                .font(.footnote)
                .padding(.bottom, 8)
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
