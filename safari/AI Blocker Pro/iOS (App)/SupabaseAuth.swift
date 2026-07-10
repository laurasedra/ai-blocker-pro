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
                    SharedSession.save(
                        accessToken: tok,
                        refreshToken: json["refresh_token"] as? String,
                        userId: uid,
                        email: self.email
                    )
                    // Immediate readback, right after writing, in the SAME process,
                    // SAME function call. If this is nil, the write itself failed.
                    let immediateCheck = SharedSession.asDictionary()
                    self.errorMessage = immediateCheck != nil
                        ? "DEBUG: write OK, readback=\(immediateCheck!)"
                        : "DEBUG: write ran but IMMEDIATE readback is NIL"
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
