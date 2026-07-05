import Foundation
import Combine
import SwiftUI

// Shown when the signed-in user already has Pro.
struct ProStatusView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "checkmark.seal.fill")
                .font(.system(size: 56))
                .foregroundStyle(.tint)
            Text("You're Pro")
                .font(.largeTitle.weight(.bold))
            Text("All Pro features are unlocked and syncing across your devices.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal)
            if let email = auth.email {
                Text(email).font(.footnote).foregroundStyle(.secondary)
            }
            Button("Sign out") { auth.signOut() }
                .font(.footnote)
                .padding(.top, 8)
        }
        .padding()
    }
}
