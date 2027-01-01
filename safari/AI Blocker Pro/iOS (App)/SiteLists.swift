import Foundation
import Combine

// The person's own block and allow lists (Pro). They live in the same place the
// extension syncs with, so a change here also reaches Safari and Chrome.
@MainActor
final class SiteLists: ObservableObject {
    enum Kind { case blocked, allowed }

    struct Lists: Equatable {
        var blocked: [String] = []
        var allowed: [String] = []
    }

    private struct Row: Decodable {
        let custom_rules: [String]
        let allowlist: [String]
        let revision: Int
    }

    private struct Failure: Error {}

    private static let maxEntries = 500 // the database enforces the same limit

    @Published private(set) var lists = Lists()
    @Published private(set) var hasLoaded = false
    @Published private(set) var isSaving = false
    @Published private(set) var loadFailed = false
    @Published private(set) var errors: [Kind: String] = [:]

    func sites(_ kind: Kind) -> [String] {
        kind == .blocked ? lists.blocked : lists.allowed
    }

    func load(_ auth: SupabaseAuth) async {
        guard !isSaving else { return }
        do {
            let (row, _, _) = try await fetch(auth)
            guard !isSaving else { return } // an edit started meanwhile
            lists = Self.lists(from: row)
            hasLoaded = true
            loadFailed = false
        } catch {
            loadFailed = !hasLoaded
        }
    }

    // Returns true if it was saved.
    func add(_ input: String, to kind: Kind, auth: SupabaseAuth) async -> Bool {
        guard let domain = Self.cleanDomain(input) else {
            errors[kind] = "Enter a site, like example.com"
            return false
        }
        // A site is either blocked or allowed, so adding it to one list takes it
        // out of the other.
        return await edit(kind, auth: auth) { lists in
            lists.blocked.removeAll { $0 == domain && kind == .allowed }
            lists.allowed.removeAll { $0 == domain && kind == .blocked }
            if kind == .blocked && !lists.blocked.contains(domain) { lists.blocked.append(domain) }
            if kind == .allowed && !lists.allowed.contains(domain) { lists.allowed.append(domain) }
        }
    }

    func remove(_ domains: [String], from kind: Kind, auth: SupabaseAuth) async {
        _ = await edit(kind, auth: auth) { lists in
            if kind == .blocked {
                lists.blocked.removeAll { domains.contains($0) }
            } else {
                lists.allowed.removeAll { domains.contains($0) }
            }
        }
    }

    // Shows the change right away, and puts it back if it can't be saved.
    private func edit(_ kind: Kind, auth: SupabaseAuth, change: (inout Lists) -> Void) async -> Bool {
        guard !isSaving else { return false }
        isSaving = true
        defer { isSaving = false }
        errors[kind] = nil

        let before = lists
        change(&lists)
        guard sites(kind).count <= Self.maxEntries else {
            lists = before
            errors[kind] = "You can add up to \(Self.maxEntries) sites."
            return false
        }

        do {
            // Another device can save between our read and our save. Then read again.
            for _ in 0..<4 {
                let (row, userId, token) = try await fetch(auth)
                var next = Self.lists(from: row)
                change(&next)
                let saved = try await save(next, over: row, userId: userId, token: token, auth: auth)
                if saved {
                    lists = next
                    SharedSession.markSettingsChanged()
                    return true
                }
            }
            throw Failure()
        } catch {
            lists = before
            errors[kind] = "Couldn't save. Check your connection and try again."
            return false
        }
    }

    private static func lists(from row: Row?) -> Lists {
        Lists(blocked: row?.custom_rules ?? [], allowed: row?.allowlist ?? [])
    }

    private func fetch(_ auth: SupabaseAuth) async throws -> (Row?, String, String) {
        guard let token = await auth.validAccessToken(), let userId = auth.userId else { throw Failure() }
        let request = try makeRequest(
            "?user_id=eq.\(userId)&select=custom_rules,allowlist,revision", token: token, auth: auth)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure() }
        return (try JSONDecoder().decode([Row].self, from: data).first, userId, token)
    }

    // Returns false if another device saved first.
    private func save(_ lists: Lists, over row: Row?, userId: String, token: String,
                      auth: SupabaseAuth) async throws -> Bool {
        var body: [String: Any] = ["custom_rules": lists.blocked, "allowlist": lists.allowed]
        var query = ""
        if let row {
            query = "?user_id=eq.\(userId)&revision=eq.\(row.revision)"
        } else {
            body["user_id"] = userId
        }
        var request = try makeRequest(query, token: token, auth: auth)
        request.httpMethod = row == nil ? "POST" : "PATCH"
        request.setValue("return=representation", forHTTPHeaderField: "Prefer")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode else { throw Failure() }
        if status == 409 { return false }
        guard (200...299).contains(status) else { throw Failure() }
        return try JSONDecoder().decode([Row].self, from: data).count == 1
    }

    private func makeRequest(_ query: String, token: String, auth: SupabaseAuth) throws -> URLRequest {
        guard let url = URL(string: auth.supabaseURL + "/rest/v1/user_settings" + query) else { throw Failure() }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(auth.anonKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    // "https://Example.com/page" becomes "example.com". Nil if there is no site
    // name in it. Same rules as cleanDomain in extension/background.js.
    static func cleanDomain(_ input: String) -> String? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let scheme = text.range(of: "://") { text = String(text[scheme.upperBound...]) }
        if text.hasPrefix("*.") { text.removeFirst(2) }
        text = String(text.prefix { !"/?#:".contains($0) })
        if text.hasSuffix(".") { text.removeLast() }
        let pattern = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$"
        guard text.count <= 253, text.range(of: pattern, options: .regularExpression) != nil else { return nil }
        return text
    }
}
