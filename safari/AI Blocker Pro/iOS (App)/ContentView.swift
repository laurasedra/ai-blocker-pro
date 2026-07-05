import SwiftUI

// Placeholder root view for Piece 1. Confirms SwiftUI renders and the app runs.
// In later pieces this becomes the real screen: signed-out -> sign in,
// signed-in + free -> paywall, signed-in + pro -> "You're Pro" status.

struct ContentView: View {
    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "hand.raised.slash.fill")
                .font(.system(size: 56, weight: .medium))
                .foregroundStyle(.tint)

            Text("AI Blocker Pro")
                .font(.largeTitle.weight(.bold))

            Text("SwiftUI is running.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .padding()
    }
}

#Preview {
    ContentView()
}
