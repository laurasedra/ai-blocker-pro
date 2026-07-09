import Foundation
import Combine
import StoreKit

// Piece 3 + backend wiring: StoreKit purchase layer.
// After a verified purchase, POSTs the signed transaction (JWS) + the Supabase
// user UUID to the verify-apple-iap Edge Function, which writes tier=pro to
// Supabase so Pro syncs across iPhone, Chrome, and Safari.

@MainActor
final class Store: ObservableObject {

    private let proProductID = "com.laurasedra.aiblockerpro.pro.monthly"

    // Edge Function endpoint + anon key (public — safe in the app).
    private let verifyURL = "https://vxngjzuqvxwvnbokcpvh.supabase.co/functions/v1/verify-apple-iap"
    private let anonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ4bmdqenVxdnh3dm5ib2tjcHZoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEzNzUwNjksImV4cCI6MjA5Njk1MTA2OX0.uSbTFI2-YP_dnaxu5KIb6sD1R0J_LqucgbNFcvRJ7AM"

    @Published var proProduct: Product?
    @Published var isPro: Bool = false
    @Published var isLoading: Bool = false
    @Published var errorMessage: String?

    // The account this purchase belongs to (set when a purchase starts).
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

    // Check entitlement AND re-sync it to the backend. Called on launch with the
    // signed-in user's UUID so Supabase self-heals if an earlier verify failed.
    func refreshEntitlement(accountUUID: String? = nil) async {
        if let uuid = accountUUID { self.currentAccountUUID = uuid }
        for await entitlement in Transaction.currentEntitlements {
            if case .verified(let transaction) = entitlement,
               transaction.productID == proProductID {
                self.isPro = true
                // Push the existing signed transaction to the backend so Supabase
                // reflects Pro even if the original purchase-time call failed.
                await verifyWithBackend(jws: entitlement.jwsRepresentation)
                return
            }
        }
        self.isPro = false
    }

    private func handle(transactionResult: VerificationResult<Transaction>) async {
        switch transactionResult {
        case .verified(let transaction):
            if transaction.productID == proProductID {
                self.isPro = (transaction.revocationDate == nil)
            }
            // Send the signed transaction to the backend so Supabase records Pro
            // for cross-platform sync. jwsRepresentation is the signed JWS string.
            await verifyWithBackend(jws: transactionResult.jwsRepresentation)
            await transaction.finish()
        case .unverified:
            errorMessage = "Could not verify the purchase."
        }
    }

    // POST { signedTransaction, userId } to the verify-apple-iap Edge Function.
    private func verifyWithBackend(jws: String) async {
        guard let uuid = currentAccountUUID else {
            // No account context (e.g. a renewal arriving via Transaction.updates
            // before we set it). We still keep local isPro; backend will reconcile
            // via Server Notifications V2 later.
            return
        }
        guard let url = URL(string: verifyURL) else { return }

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
            if let http = response as? HTTPURLResponse,
               !(200...299).contains(http.statusCode) {
                let body = String(data: data, encoding: .utf8) ?? ""
                errorMessage = "Server verification failed (\(http.statusCode)): \(body)"
            }
        } catch {
            errorMessage = "Couldn't reach verification server: \(error.localizedDescription)"
        }
    }
}
