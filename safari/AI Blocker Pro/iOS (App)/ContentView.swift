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
        // Fire whenever we gain (or change) a signed-in user id. This pushes any
        // existing StoreKit entitlement to the backend so Supabase self-heals.
        .onChange(of: auth.userId) { newValue in
            guard let uuid = newValue else { return }
            Task { await store.refreshEntitlement(accountUUID: uuid) }
        }
        // Also run once on appear, in case a session was restored before the view.
        .task {
            if let uuid = auth.userId {
                await store.refreshEntitlement(accountUUID: uuid)
            }
        }
    }
}
