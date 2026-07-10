import Foundation
import Combine
import SwiftUI

// Shown when the signed-in user already has Pro.
struct ProStatusView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store
    @State private var sharedReadback: String = "checking..."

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

            // TEMP DEBUG: can the app read back what it wrote to the App Group?
            Text("App Group readback:\n\(sharedReadback)")
                .font(.caption2.monospaced())
                .foregroundStyle(.orange)
                .padding(10)
                .background(Color.yellow.opacity(0.15))
                .cornerRadius(8)
                .padding(.horizontal)

            Button("Sign out") { auth.signOut() }
                .font(.footnote)
                .padding(.top, 8)
        }
        .padding()
        .onAppear {
            if let dict = SharedSession.asDictionary() {
                sharedReadback = String(describing: dict)
            } else {
                sharedReadback = "NIL — App Group container empty or unreadable"
            }
        }
    }
}
