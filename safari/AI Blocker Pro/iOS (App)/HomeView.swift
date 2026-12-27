import Foundation
import Combine
import SwiftUI

// The app icon's mark, drawn so it stays sharp at any size.
struct AppMark: View {
    var size: CGFloat = 76

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
            .fill(Color(white: 0.1))
            .overlay(
                RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.15), lineWidth: 1)
            )
            .overlay(
                Image(systemName: "nosign")
                    .font(.system(size: size * 0.55, weight: .bold))
                    .foregroundColor(.white)
            )
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

extension View {
    // Light gray in light mode, dark gray in dark mode.
    func cardBackground(cornerRadius: CGFloat = 16) -> some View {
        background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: cornerRadius))
    }
}

// Free home screen. The blocker is free; this screen confirms setup status
// and offers Pro as an optional upgrade (opened as a dismissible sheet).
struct HomeView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store

    @State private var showPaywall = false
    @State private var showDeleteConfirm = false
    @State private var showSignIn = false

    private let blocked = [
        "ChatGPT, Claude, Gemini, Copilot and Perplexity",
        "AI Overviews and AI Mode in Google Search"
    ]

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 12) {
                    AppMark()
                    Text("AI Blocker")
                        .font(.largeTitle.weight(.bold))
                }
                .padding(.top, 32)

                // Extension setup status
                VStack(alignment: .leading, spacing: 12) {
                    Label {
                        Text("Enable the extension in Safari")
                            .fontWeight(.semibold)
                    } icon: {
                        Image(systemName: "puzzlepiece.extension.fill")
                            .foregroundStyle(.tint)
                    }
                    Text("Open Settings → Apps → Safari → Extensions → AI Blocker, and turn it on. Then allow it on the websites you browse.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)

                    Button {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    } label: {
                        Text("Open Settings")
                            .font(.footnote.weight(.semibold))
                    }
                    .padding(.top, 2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
                .cardBackground()
                .padding(.horizontal)

                VStack(alignment: .leading, spacing: 12) {
                    Text("Blocked for free")
                        .font(.headline)
                    ForEach(blocked, id: \.self) { item in
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(.tint)
                            Text(item)
                            Spacer(minLength: 0)
                        }
                        .font(.footnote)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
                .cardBackground()
                .padding(.horizontal)

                if #available(iOS 16.0, *) { AppBlockingOffSwitch() }

                // Pro upgrade card
                VStack(alignment: .leading, spacing: 12) {
                    Text("Upgrade to Pro")
                        .font(.headline)
                    Text("Block AI apps, detect new AI tools, block any site, allow exceptions, and sync across your devices.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Button {
                        showPaywall = true
                    } label: {
                        Text("See Pro")
                            .fontWeight(.semibold)
                            .frame(maxWidth: .infinity)
                            .padding(14)
                            .background(.tint, in: RoundedRectangle(cornerRadius: 12))
                            .foregroundStyle(.white)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
                .cardBackground()
                .padding(.horizontal)

                if auth.isSignedIn {
                    Button("Sign out") { auth.signOut() }
                        .font(.footnote)
                        .padding(.top, 4)

                    Button("Delete Account", role: .destructive) {
                        showDeleteConfirm = true
                    }
                    .font(.footnote)
                } else {
                    Button("Already have Pro? Sign in") { showSignIn = true }
                        .font(.footnote)
                        .padding(.top, 4)
                }
            }
            .padding(.bottom, 32)
        }
        .alert("Delete your account?", isPresented: $showDeleteConfirm) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                Task { await auth.deleteAccount() }
            }
        } message: {
            Text("This permanently deletes your account, including anything you bought with it. This can't be undone.")
        }
        .onChange(of: auth.isSignedIn) { signedIn in
            if signedIn { showSignIn = false }
        }
        .sheet(isPresented: $showSignIn) {
            SignInView()
                .environmentObject(auth)
        }
        .sheet(isPresented: $showPaywall) {
            PaywallView()
                .environmentObject(auth)
                .environmentObject(store)
        }
    }
}
