import Foundation
import Combine
import SwiftUI

// Free home screen. The blocker is free; this screen confirms setup status
// and offers Pro as an optional upgrade (opened as a dismissible sheet).
struct HomeView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store

    @State private var showPaywall = false
    @State private var showDeleteConfirm = false
    @State private var showSignIn = false
    @State private var wantsPaywall = false

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 8) {
                    Image(systemName: "hand.raised.slash.fill")
                        .font(.system(size: 44, weight: .medium))
                        .foregroundStyle(.tint)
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
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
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
                        if auth.isSignedIn {
                            showPaywall = true
                        } else {
                            wantsPaywall = true
                            showSignIn = true
                        }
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
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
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
        // Open the plans only once the sign-in sheet has closed.
        .sheet(isPresented: $showSignIn, onDismiss: {
            if wantsPaywall && auth.isSignedIn && !store.isPro { showPaywall = true }
            wantsPaywall = false
        }) {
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
