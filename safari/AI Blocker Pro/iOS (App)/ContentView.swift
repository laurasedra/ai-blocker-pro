import SwiftUI

struct ContentView: View {
    @StateObject private var auth = SupabaseAuth()
    @StateObject private var store = Store()

    var body: some View {
        Group {
            if auth.isSignedIn {
                if store.isPro {
                    ProStatusView()
                } else {
                    HomeView()
                }
            } else {
                SignInView()
            }
        }
        .environmentObject(auth)
        .environmentObject(store)
        .task {
            await store.refreshEntitlement()
        }
    }
}
