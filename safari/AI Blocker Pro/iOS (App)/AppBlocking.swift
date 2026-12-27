import SwiftUI
import FamilyControls
import ManagedSettings

// App blocking (Pro, iOS 16 and later), using Apple's Screen Time.
//
// The person picks the apps in Apple's own list. We only get tokens that stand
// for them, never their names, and the tokens stay on this phone.

@available(iOS 16.0, *)
@MainActor
final class AppBlocker: ObservableObject {
    static let maxApps = 50 // Screen Time won't shield more than this

    @Published private(set) var selection = FamilyActivitySelection()
    @Published private(set) var isOn = false
    @Published var errorMessage: String?

    private let settings = ManagedSettingsStore()
    private let defaults = UserDefaults.standard
    private let selectionKey = "appBlockingSelection"
    private let isOnKey = "appBlockingOn"

    init() {
        if let data = defaults.data(forKey: selectionKey),
           let saved = try? JSONDecoder().decode(FamilyActivitySelection.self, from: data) {
            selection = saved
        }
        isOn = defaults.bool(forKey: isOnKey)
    }

    var isEmpty: Bool {
        selection.applicationTokens.isEmpty
            && selection.categoryTokens.isEmpty
            && selection.webDomainTokens.isEmpty
    }

    // Shows Apple's permission sheet the first time. Returns false if refused.
    func authorize() async -> Bool {
        errorMessage = nil
        do {
            try await AuthorizationCenter.shared.requestAuthorization(for: .individual)
            return true
        } catch {
            errorMessage = "AI Blocker needs Screen Time access to block apps. You can allow it in Settings, under Screen Time."
            return false
        }
    }

    // Returns false, and changes nothing, if there are too many.
    @discardableResult
    func choose(_ new: FamilyActivitySelection) -> Bool {
        guard new.applicationTokens.count <= Self.maxApps,
              new.webDomainTokens.count <= Self.maxApps else {
            errorMessage = "Choose up to \(Self.maxApps) apps."
            return false
        }
        errorMessage = nil
        selection = new
        defaults.set(try? JSONEncoder().encode(new), forKey: selectionKey)
        setOn(!isEmpty)
        return true
    }

    func setOn(_ on: Bool) {
        isOn = on && !isEmpty
        defaults.set(isOn, forKey: isOnKey)
        guard isOn else {
            settings.clearAllSettings()
            return
        }
        settings.shield.applications = selection.applicationTokens
        settings.shield.applicationCategories = selection.categoryTokens.isEmpty
            ? nil : .specific(selection.categoryTokens)
        settings.shield.webDomains = selection.webDomainTokens
    }
}

// For Pro. Choose apps, and turn blocking on and off.
@available(iOS 16.0, *)
struct AppBlockingCard: View {
    @StateObject private var blocker = AppBlocker()
    @State private var draft = FamilyActivitySelection()
    @State private var showPicker = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Toggle(isOn: Binding(get: { blocker.isOn }, set: { turn($0) })) {
                Text("Block apps").font(.headline)
            }
            Text("Choose AI apps such as ChatGPT, Gemini or Copilot. They won't open while this is on.")
                .font(.footnote)
                .foregroundStyle(.secondary)

            ForEach(Array(blocker.selection.applicationTokens), id: \.self) { Label($0) }
            ForEach(Array(blocker.selection.categoryTokens), id: \.self) { Label($0) }
            ForEach(Array(blocker.selection.webDomainTokens), id: \.self) { Label($0) }

            Button(blocker.isEmpty ? "Choose apps" : "Change apps") { choose() }
                .font(.footnote.weight(.semibold))

            if let error = blocker.errorMessage {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
        .familyActivityPicker(isPresented: $showPicker, selection: $draft)
        .onChange(of: showPicker) { open in
            // Apply once the list closes, not on every tap in it.
            if !open && draft != blocker.selection { blocker.choose(draft) }
        }
    }

    private func turn(_ on: Bool) {
        guard on else { return blocker.setOn(false) }
        if blocker.isEmpty { return choose() }
        Task { if await blocker.authorize() { blocker.setOn(true) } }
    }

    private func choose() {
        Task {
            guard await blocker.authorize() else { return }
            draft = blocker.selection
            showPicker = true
        }
    }
}

// For everyone else. If Pro ends or someone signs out while apps are blocked,
// they must still be able to turn it off.
@available(iOS 16.0, *)
struct AppBlockingOffSwitch: View {
    @StateObject private var blocker = AppBlocker()

    var body: some View {
        if blocker.isOn {
            VStack(alignment: .leading, spacing: 12) {
                Text("Apps are still blocked").font(.headline)
                Text("You turned this on with Pro. You can turn it off here at any time.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button("Turn off app blocking") { blocker.setOn(false) }
                    .font(.footnote.weight(.semibold))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
            .padding(.horizontal)
        }
    }
}
