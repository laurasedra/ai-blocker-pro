import SwiftUI
import StoreKit

struct ContentView: View {
    @StateObject private var auth = SupabaseAuth()
    @StateObject private var store = Store()
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("reviewAskedForVersion") private var reviewAskedForVersion = ""

    var body: some View {
        // The blocker is free and needs no account, so nobody has to sign in to
        // see the home screen. An account is only needed for Pro.
        Group {
            if auth.isSignedIn && store.isPro {
                ProStatusView()
            } else {
                HomeView()
            }
        }
        .environmentObject(auth)
        .environmentObject(store)
        // Fire whenever we gain (or change) a signed-in user id. This pushes any
        // existing StoreKit entitlement to the backend so Supabase self-heals.
        .onChange(of: auth.userId) { newValue in
            if newValue == nil { store.signedOut() } else { refresh() }
        }
        // Let Safari pick up Pro soon after it starts or ends.
        .onChange(of: store.isPro) { _ in SharedSession.markSettingsChanged() }
        // Also run once on appear, in case a session was restored before the view.
        .task { refresh() }
        .onChange(of: scenePhase) { phase in
            if phase == .active { askForReview() }
        }
    }

    private func refresh() {
        guard let uuid = auth.userId else { return }
        Task {
            await store.refreshEntitlement(accountUUID: uuid, accessToken: await auth.validAccessToken())
        }
    }

    // Ask the first time the app is opened after the blocker has cleaned up a
    // search in Safari, and at most once per version. iOS decides whether the
    // prompt really appears, and shows it at most three times a year.
    private func askForReview() {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        guard SharedSession.hasBeenUsed, reviewAskedForVersion != version else { return }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard reviewAskedForVersion != version,
                  let scene = UIApplication.shared.connectedScenes
                    .compactMap({ $0 as? UIWindowScene })
                    .first(where: { $0.activationState == .foregroundActive }) else { return }
            reviewAskedForVersion = version
            SKStoreReviewController.requestReview(in: scene)
        }
    }
}
