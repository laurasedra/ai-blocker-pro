import Foundation

// Shared session store, readable by both the container app and the Safari
// web-extension handler via a common App Group. The app writes after sign-in;
// the extension handler reads and hands the session to the extension's JS.

enum SharedSession {
    static let appGroup = "group.com.laurasedra.aiblockerpro"

    private static var defaults: UserDefaults? {
        UserDefaults(suiteName: appGroup)
    }

    private enum Key {
        static let accessToken = "accessToken"
        static let refreshToken = "refreshToken"
        static let userId = "userId"
        static let email = "email"
    }

    // Set by the extension the first time it cleans up a search. Survives sign-out.
    static var hasBeenUsed: Bool { defaults?.bool(forKey: "hasBeenUsed") ?? false }
    static func markUsed() { defaults?.set(true, forKey: "hasBeenUsed") }

    // Settings made in the app. The extension asks for these, compares the stamp
    // with the last one it saw, and syncs when it is different.
    static var detectAI: Bool {
        get { defaults?.object(forKey: "detectAI") as? Bool ?? true }
        set { defaults?.set(newValue, forKey: "detectAI"); markSettingsChanged() }
    }
    static func markSettingsChanged() {
        defaults?.set(Date().timeIntervalSince1970, forKey: "settingsStamp")
    }
    static func settings() -> [String: Any] {
        var result: [String: Any] = [:]
        if let detectAI = defaults?.object(forKey: "detectAI") as? Bool { result["detectAI"] = detectAI }
        if let stamp = defaults?.object(forKey: "settingsStamp") as? Double { result["stamp"] = stamp }
        return result
    }

    static func save(accessToken: String, refreshToken: String?, userId: String, email: String?) {
        guard let d = defaults else { return }
        d.set(accessToken, forKey: Key.accessToken)
        d.set(refreshToken, forKey: Key.refreshToken)
        d.set(userId, forKey: Key.userId)
        d.set(email, forKey: Key.email)
        d.synchronize()
    }

    /// Replaces the tokens after the extension renews them. Does nothing if the
    /// app has signed out or signed in again since.
    static func renew(previousAccessToken: String?, accessToken: String?, refreshToken: String?) -> Bool {
        guard let d = defaults, let previousAccessToken, let accessToken, let refreshToken,
              d.string(forKey: Key.accessToken) == previousAccessToken else { return false }
        d.set(accessToken, forKey: Key.accessToken)
        d.set(refreshToken, forKey: Key.refreshToken)
        return true
    }

    static func clear() {
        guard let d = defaults else { return }
        [Key.accessToken, Key.refreshToken, Key.userId, Key.email].forEach { d.removeObject(forKey: $0) }
    }

    static func load() -> (accessToken: String, refreshToken: String?, userId: String, email: String?)? {
        guard let d = defaults,
              let token = d.string(forKey: Key.accessToken),
              let uid = d.string(forKey: Key.userId) else { return nil }
        return (token, d.string(forKey: Key.refreshToken), uid, d.string(forKey: Key.email))
    }

    /// Dictionary shape handed to the extension's JavaScript.
    static func asDictionary() -> [String: Any]? {
        guard let d = defaults,
              let token = d.string(forKey: Key.accessToken),
              let uid = d.string(forKey: Key.userId) else { return nil }
        return [
            "access_token": token,
            "refresh_token": d.string(forKey: Key.refreshToken) ?? "",
            "user": ["id": uid, "email": d.string(forKey: Key.email) ?? ""]
        ]
    }
}
