import Foundation
import Combine
import StoreKit

// Piece 3 + backend wiring: StoreKit purchase layer.
// After a verified purchase, POSTs the signed transaction (JWS) + the Supabase
// user UUID to the verify-apple-iap Edge Function, which writes tier=pro to
// Supabase so Pro syncs across iPhone, Chrome, and Safari.
//
// IMPORTANT: isPro is only ever set from the BACKEND's confirmation that this
// transaction's appAccountToken matches the currently signed-in user — never
// from local StoreKit state alone. A device can have an active subscription
// tied to a DIFFERENT (e.g. previously deleted) account; without this check a
// brand new account on the same device would incorrectly show as Pro.

@MainActor
final class Store: ObservableObject {

    private let proProductID = "com.laurasedra.aiblockerpro.pro.monthly"

    private let verifyURL = "https://vxngjzuqvxwvnbokcpvh.supabase.co/functions/v1/verify-apple-iap"
    private let anonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ4bmdqenVxdnh3dm5ib2tjcHZoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEzNzUwNjksImV4cCI6MjA5Njk1MTA2OX0.uSbTFI2-YP_dnaxu5KIb6sD1R0J_LqucgbNFcvRJ7AM"

    @Published var proProduct: Product?
    @Published var isPro: Bool = false
    @Published var isLoading: Bool = false
    @Published var errorMessage: String?

    private var currentAccountUUID: String?
    private var updatesTask: Task<Void, Never>?

    init() {
        updatesTask = Task { [weak self] in
            for await update in Transaction.updates {
                await self?.handle(transactionResult: update)
            }
        }
    }

    deinit { updatesTask?.cancel() }

    func loadProduct() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let products = try await Product.products(for: [proProductID])
            self.proProduct = products.first
            if self.proProduct == nil {
                errorMessage = "Product not found. Check the Product ID and StoreKit config."
            }
        } catch {
            errorMessage = "Couldn't load the subscription: \(error.localizedDescription)"
        }
    }

    func purchase(accountUUID: String) async {
        guard let product = proProduct else {
            errorMessage = "Subscription isn't loaded yet."
            return
        }
        guard let token = UUID(uuidString: accountUUID) else {
            errorMessage = "Invalid account identifier."
            return
        }

        self.currentAccountUUID = accountUUID
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let result = try await product.purchase(options: [.appAccountToken(token)])
            switch result {
            case .success(let verification):
                await handle(transactionResult: verification)
            case .userCancelled:
                break
            case .pending:
                errorMessage = "Purchase is pending approval."
            @unknown default:
                break
            }
        } catch {
            errorMessage = "Purchase failed: \(error.localizedDescription)"
        }
    }

    // Check entitlement AND re-sync it to the backend. Called on launch/sign-in
    // with the signed-in user's UUID. isPro is set ONLY from the backend's
    // account-matched result — never assumed true just because SOME subscription
    // exists on this device.
    func refreshEntitlement(accountUUID: String? = nil) async {
        if let uuid = accountUUID { self.currentAccountUUID = uuid }

        for await entitlement in Transaction.currentEntitlements {
            if case .verified(let transaction) = entitlement,
               transaction.productID == proProductID {
                let matched = await verifyWithBackend(jws: entitlement.jwsRepresentation)
                self.isPro = matched
                return
            }
        }
        self.isPro = false
    }

    private func handle(transactionResult: VerificationResult<Transaction>) async {
        switch transactionResult {
        case .verified(let transaction):
            if transaction.productID == proProductID {
                let matched = await verifyWithBackend(jws: transactionResult.jwsRepresentation)
                self.isPro = matched && transaction.revocationDate == nil
            }
            await transaction.finish()
        case .unverified:
            errorMessage = "Could not verify the purchase."
        }
    }

    // POST { signedTransaction, userId } to verify-apple-iap. Returns true only
    // if the backend confirms the transaction belongs to currentAccountUUID and
    // the subscription is active. False for any mismatch, expiry, or error —
    // "unknown" is treated as NOT pro, since granting Pro incorrectly is worse
    // than a legitimate subscriber briefly seeing a free state that self-heals
    // on the next check.
    @discardableResult
    private func verifyWithBackend(jws: String) async -> Bool {
        guard let uuid = currentAccountUUID else {
            // No signed-in account context yet — can't confirm ownership, so
            // don't grant Pro. This resolves once refreshEntitlement(accountUUID:)
            // is called with a real UUID (e.g. right after sign-in).
            return false
        }
        guard let url = URL(string: verifyURL) else { return false }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(anonKey)", forHTTPHeaderField: "Authorization")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        let payload: [String: String] = [
            "signedTransaction": jws,
            "userId": uuid,
        ]
        request.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                errorMessage = "No response from server"
                return false
            }
            if (200...299).contains(http.statusCode) {
                let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
                let tier = json["tier"] as? String
                let active = json["active"] as? Bool ?? (tier == "pro")
                return active
            } else {
                let body = String(data: data, encoding: .utf8) ?? ""
                print("[Store] verify-apple-iap failed (\(http.statusCode)): \(body)") // debug only, never shown to user

                switch http.statusCode {
                case 403:
                    errorMessage = "This subscription is linked to a different account. Sign in with the account you originally subscribed with, or contact support if you think this is a mistake."
                case 400:
                    errorMessage = "We couldn't verify this purchase. Please try again, or contact support if the problem continues."
                default:
                    errorMessage = "Something went wrong confirming your subscription. Please try again in a moment."
                }
                return false
            }
        } catch {
            errorMessage = "Couldn't reach verification server: \(error.localizedDescription)"
            return false
        }
    }
}
