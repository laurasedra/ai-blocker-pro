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

    static func save(accessToken: String, refreshToken: String?, userId: String, email: String?) {
        guard let d = defaults else { return }
        d.set(accessToken, forKey: Key.accessToken)
        d.set(refreshToken, forKey: Key.refreshToken)
        d.set(userId, forKey: Key.userId)
        d.set(email, forKey: Key.email)
        d.synchronize()
    }

    static func clear() {
        guard let d = defaults else { return }
        [Key.accessToken, Key.refreshToken, Key.userId, Key.email].forEach { d.removeObject(forKey: $0) }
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
