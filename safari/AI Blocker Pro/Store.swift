import Foundation
import StoreKit
import Combine

// Piece 3: the StoreKit purchase layer.
// Loads the Pro subscription product, runs the purchase passing the Supabase
// user UUID as appAccountToken (so the Apple transaction is tied to the account
// and Pro syncs cross-platform), and tracks whether the user currently owns Pro.

@MainActor
final class Store: ObservableObject {

    // Must match the Product ID in App Store Connect AND Products.storekit.
    private let proProductID = "com.laurasedra.aiblockerpro.pro.monthly"

    @Published var proProduct: Product?
    @Published var isPro: Bool = false
    @Published var isLoading: Bool = false
    @Published var errorMessage: String?

    private var updatesTask: Task<Void, Never>?

    init() {
        // Listen for transactions that arrive outside of an explicit purchase
        // (renewals, purchases made on another device, Ask-to-Buy approvals).
        updatesTask = Task { [weak self] in
            for await update in Transaction.updates {
                await self?.handle(transactionResult: update)
            }
        }
    }

    deinit { updatesTask?.cancel() }

    // Load the product so the paywall can show its real localized price.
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

    // The "Apple tap": purchase, tying the transaction to the Supabase account.
    // `accountUUID` is the signed-in user's Supabase user id.
    func purchase(accountUUID: String) async {
        guard let product = proProduct else {
            errorMessage = "Subscription isn't loaded yet."
            return
        }
        guard let token = UUID(uuidString: accountUUID) else {
            errorMessage = "Invalid account identifier."
            return
        }

        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let result = try await product.purchase(options: [.appAccountToken(token)])
            switch result {
            case .success(let verification):
                await handle(transactionResult: verification)
            case .userCancelled:
                break // no error; the user backed out
            case .pending:
                errorMessage = "Purchase is pending approval."
            @unknown default:
                break
            }
        } catch {
            errorMessage = "Purchase failed: \(error.localizedDescription)"
        }
    }

    // Check whether the user already owns Pro (on launch / after sign-in).
    func refreshEntitlement() async {
        for await entitlement in Transaction.currentEntitlements {
            if case .verified(let transaction) = entitlement,
               transaction.productID == proProductID {
                self.isPro = true
                return
            }
        }
        self.isPro = false
    }

    // Handle a verified/unverified transaction result.
    private func handle(transactionResult: VerificationResult<Transaction>) async {
        switch transactionResult {
        case .verified(let transaction):
            if transaction.productID == proProductID {
                self.isPro = (transaction.revocationDate == nil)
            }
            // TODO (Piece 4/backend): send transaction to verify-apple-iap so
            // Supabase records Pro for cross-platform sync.
            await transaction.finish()
        case .unverified:
            errorMessage = "Could not verify the purchase."
        }
    }
}
