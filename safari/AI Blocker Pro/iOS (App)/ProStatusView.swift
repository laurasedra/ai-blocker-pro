import Foundation
import Combine
import SwiftUI
import StoreKit

// The home screen for Pro: choose what is blocked and allowed. Safari's own menu
// only has the on/off switch.
struct ProStatusView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @EnvironmentObject var store: Store
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var sites = SiteLists()
    @State private var detectAI = SharedSession.detectAI
    @State private var showDeleteConfirm = false
    @State private var showManage = false

    var body: some View {
        NavigationView {
            Form {
                statusSection
                SiteListSection(
                    kind: .blocked, title: "Block a site", action: "Block",
                    note: "These sites won't open in Safari. Swipe left on one to remove it.",
                    sites: sites)
                SiteListSection(
                    kind: .allowed, title: "Always allow a site", action: "Allow",
                    note: "AI Blocker never touches these, even if they use AI.",
                    sites: sites)
                detectSection
                if #available(iOS 16.0, *) {
                    Section { AppBlockingCard() }
                        .listRowInsets(EdgeInsets())
                }
                accountSection
            }
            .navigationTitle("AI Blocker")
            .refreshable { await sites.load(auth) }
        }
        .navigationViewStyle(.stack)
        .task { await sites.load(auth) }
        .onChange(of: scenePhase) { phase in
            // Another device may have changed the lists.
            if phase == .active { Task { await sites.load(auth) } }
        }
        .manageSubscriptionsSheet(isPresented: $showManage)
        .alert("Delete your account?", isPresented: $showDeleteConfirm) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                Task { await auth.deleteAccount() }
            }
        } message: {
            Text("This permanently deletes your account and your Pro access, including lifetime. It cancels a plan bought on the web. It doesn't stop App Store billing, so cancel your plan first. This can't be undone.")
        }
    }

    private var statusSection: some View {
        Section {
            HStack(spacing: 12) {
                Image(systemName: "checkmark.seal.fill")
                    .font(.title)
                    .foregroundStyle(.tint)
                VStack(alignment: .leading, spacing: 2) {
                    Text("You're Pro").font(.headline)
                    if let email = auth.email {
                        Text(email).font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        } footer: {
            Text("ChatGPT, Claude, Gemini, Copilot, Perplexity and Google's AI answers are already blocked. To pause blocking, use the switch in Safari's AI Blocker menu.")
        }
    }

    private var detectSection: some View {
        Section {
            Toggle("Detect new AI tools", isOn: $detectAI)
                .onChange(of: detectAI) { SharedSession.detectAI = $0 }
        } footer: {
            Text("Blocks requests that look like AI, even from sites that aren't on any list. If a site stops working, allow it above. This switch is for this device.")
        }
    }

    private var accountSection: some View {
        Section {
            if store.hasAppStoreSubscription {
                Button("Change or cancel plan") { showManage = true }
            }
            Button("Sign out") { auth.signOut() }
            Button("Delete Account", role: .destructive) { showDeleteConfirm = true }
        } header: {
            Text("Account")
        } footer: {
            if let end = store.periodEndsOn {
                Text("Your current period ends \(end.formatted(date: .abbreviated, time: .omitted)). If you cancel, you keep Pro until then.")
            }
        }
    }
}

// One list: a box to add a site, then the sites in it.
private struct SiteListSection: View {
    let kind: SiteLists.Kind
    let title: String
    let action: String
    let note: String
    @ObservedObject var sites: SiteLists
    @EnvironmentObject var auth: SupabaseAuth
    @State private var input = ""

    var body: some View {
        Section {
            HStack {
                TextField("example.com", text: $input)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .onSubmit(add)
                    .accessibilityLabel(title)
                Button(action, action: add)
                    .buttonStyle(.borderless)
                    .disabled(input.isEmpty || sites.isSaving)
            }
            if let error = sites.errors[kind] {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            ForEach(sites.sites(kind), id: \.self) { Text($0) }
                .onDelete(perform: remove)
                .deleteDisabled(sites.isSaving)
            if sites.loadFailed {
                Button("Couldn't load your list. Try again") {
                    Task { await sites.load(auth) }
                }
                .font(.footnote)
            }
        } header: {
            Text(title)
        } footer: {
            Text(note)
        }
    }

    private func add() {
        let text = input
        guard !text.isEmpty else { return }
        Task {
            if await sites.add(text, to: kind, auth: auth) { input = "" }
        }
    }

    private func remove(at offsets: IndexSet) {
        let current = sites.sites(kind)
        let domains = offsets.map { current[$0] }
        Task { await sites.remove(domains, from: kind, auth: auth) }
    }
}
