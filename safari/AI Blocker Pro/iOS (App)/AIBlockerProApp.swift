import SwiftUI

// Piece 1 of the native iOS build: SwiftUI entry point.
// This replaces the converter's UIKit AppDelegate + SceneDelegate + Main.storyboard.
// For now it just renders a placeholder ContentView so we can confirm the app
// launches as a SwiftUI app in the Simulator before we add auth and StoreKit.

@main
struct AIBlockerProApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
