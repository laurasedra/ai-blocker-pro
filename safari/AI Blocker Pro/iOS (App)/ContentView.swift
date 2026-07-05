import SwiftUI

struct ContentView: View {
    @StateObject private var auth = SupabaseAuth()

    var body: some View {
        Group {
            if auth.isSignedIn {
                SignedInPlaceholder().environmentObject(auth)
            } else {
                SignInView().environmentObject(auth)
            }
        }
    }
}

struct SignedInPlaceholder: View {
    @EnvironmentObject var auth: SupabaseAuth

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "checkmark.seal.fill")
                .font(.system(size: 52)).foregroundStyle(.green)
            Text("Signed in").font(.title2.weight(.bold))
            if let email = auth.email {
                Text(email).font(.subheadline).foregroundStyle(.secondary)
            }
            if let uid = auth.userId {
                Text("User ID: \(uid)")
                    .font(.caption2.monospaced()).foregroundStyle(.secondary)
                    .padding(.horizontal).multilineTextAlignment(.center)
            }
            Button("Sign out") { auth.signOut() }.padding(.top, 8)
        }
        .padding()
    }
}
