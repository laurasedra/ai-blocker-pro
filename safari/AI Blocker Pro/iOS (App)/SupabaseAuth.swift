import Foundation
import SwiftUI
import Combine

final class SupabaseAuth: ObservableObject {
    private let supabaseURL = "https://vxngjzuqvxwvnbokcpvh.supabase.co"
    private let anonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ4bmdqenVxdnh3dm5ib2tjcHZoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEzNzUwNjksImV4cCI6MjA5Njk1MTA2OX0.uSbTFI2-YP_dnaxu5KIb6sD1R0J_LqucgbNFcvRJ7AM"

    @Published var userId: String?
    @Published var email: String?
    @Published var accessToken: String?
    @Published var isSignedIn: Bool = false
    @Published var isLoading: Bool = false
    @Published var errorMessage: String?

    // Stay signed in after the app is closed.
    init() {
        guard let saved = SharedSession.load() else { return }
        accessToken = saved.accessToken
        userId = saved.userId
        email = saved.email
        isSignedIn = true
        // Renew it if it has expired. This also notices a deleted account.
        Task { _ = await validAccessToken() }
    }

    func signIn(email: String, password: String) async {
        await authRequest(path: "/auth/v1/token?grant_type=password",
                          body: ["email": email, "password": password])
    }

    func signUp(email: String, password: String) async {
        await authRequest(path: "/auth/v1/signup",
                          body: ["email": email, "password": password])
    }

    func signOut() {
        userId = nil; email = nil; accessToken = nil
        isSignedIn = false; errorMessage = nil
        SharedSession.clear()
    }

    // Required by Apple Guideline 5.1.1(v): users must be able to delete their
    // account from within the app. Calls the delete-account Edge Function,
    // which removes the auth.users row (profiles cascades via foreign key).
    func deleteAccount() async -> Bool {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        guard let tok = await validAccessToken() else {
            errorMessage = isSignedIn
                ? "Couldn't reach the server. Please try again."
                : "Please sign in again."
            return false
        }

        guard let url = URL(string: supabaseURL + "/functions/v1/delete-account") else {
            errorMessage = "Invalid URL"
            return false
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                errorMessage = "No response from server"
                return false
            }
            if (200...299).contains(http.statusCode) {
                signOut()
                return true
            } else {
                let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
                errorMessage = (json["error"] as? String) ?? "Failed to delete account (\(http.statusCode))"
                return false
            }
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    // Access tokens last an hour. The Safari extension may have renewed the
    // shared one already, so read that first. Returns nil if the session has
    // ended (and signs out) or the server can't be reached.
    @MainActor
    private func validAccessToken() async -> String? {
        guard let saved = SharedSession.load() else { return nil }
        accessToken = saved.accessToken
        if let expiry = Self.expiry(of: saved.accessToken), expiry > Date().addingTimeInterval(60) {
            return saved.accessToken
        }

        guard let refreshToken = saved.refreshToken, !refreshToken.isEmpty,
              let url = URL(string: supabaseURL + "/auth/v1/token?grant_type=refresh_token") else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["refresh_token": refreshToken])

        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse else { return nil }

        // The user signed out or in again, or the extension renewed it, while we waited.
        guard let current = SharedSession.load() else { return nil }
        if current.accessToken != saved.accessToken {
            accessToken = current.accessToken
            return current.accessToken
        }

        if http.statusCode == 400 || http.statusCode == 403 {
            signOut()
            return nil
        }
        guard http.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let newToken = json["access_token"] as? String,
              let newRefresh = json["refresh_token"] as? String else { return nil }
        _ = SharedSession.renew(previousAccessToken: saved.accessToken, accessToken: newToken, refreshToken: newRefresh)
        accessToken = newToken
        return newToken
    }

    // The "exp" time inside a JWT.
    private static func expiry(of token: String) -> Date? {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var payload = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let exp = json["exp"] as? Double else { return nil }
        return Date(timeIntervalSince1970: exp)
    }

    private func authRequest(path: String, body: [String: String]) async {
        isLoading = true; errorMessage = nil
        defer { isLoading = false }

        guard let url = URL(string: supabaseURL + path) else {
            errorMessage = "Invalid URL"; return
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(anonKey)", forHTTPHeaderField: "Authorization")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                errorMessage = "No response from server"; return
            }
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            if (200...299).contains(http.statusCode) {
                self.accessToken = json["access_token"] as? String
                if let user = json["user"] as? [String: Any] {
                    self.userId = user["id"] as? String
                    self.email = user["email"] as? String
                }
                if let tok = self.accessToken, let uid = self.userId {
                    self.isSignedIn = true
                    // Share the session with the Safari extension via App Group.
                    // Share the session with the Safari extension via App Group.
                    SharedSession.save(
                        accessToken: tok,
                        refreshToken: json["refresh_token"] as? String,
                        userId: uid,
                        email: self.email
                    )
                } else {
                    errorMessage = "Check your email to confirm your account, then sign in."
                }
            } else {
                errorMessage = (json["error_description"] as? String)
                    ?? (json["msg"] as? String)
                    ?? (json["error"] as? String)
                    ?? "Sign in failed (\(http.statusCode))"
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
