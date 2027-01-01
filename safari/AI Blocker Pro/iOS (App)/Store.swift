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

    // Keep in step with PRODUCT_IDS in supabase/functions/verify-apple-iap.
    static let monthlyID = "com.laurasedra.aiblockerpro.pro.monthly"
    static let yearlyID = "com.laurasedra.aiblockerpro.pro.yearly"
    static let lifetimeID = "com.laurasedra.aiblockerpro.pro.lifetime"
    private static let displayOrder = [yearlyID, monthlyID, lifetimeID]

    private let verifySubscriptionURL = "https://vxngjzuqvxwvnbokcpvh.supabase.co/functions/v1/verify-subscription"

    private let verifyURL = "https://vxngjzuqvxwvnbokcpvh.supabase.co/functions/v1/verify-apple-iap"
    private let anonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ4bmdqenVxdnh3dm5ib2tjcHZoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEzNzUwNjksImV4cCI6MjA5Njk1MTA2OX0.uSbTFI2-YP_dnaxu5KIb6sD1R0J_LqucgbNFcvRJ7AM"

    // Only the plans that exist in App Store Connect, in display order.
    @Published var products: [Product] = []
    // Days of free trial this person can still have, by product. Set up in App
    // Store Connect as an introductory offer; Apple applies it at purchase.
    @Published var trialDays: [String: Int] = [:]
    // Whether Pro comes from an App Store subscription, which can be managed here.
    @Published var hasAppStoreSubscription: Bool = false
    // End of the paid (or trial) period. Cancelling only stops the renewal, so Pro
    // lasts until then. Nil for lifetime and for Pro bought on the web.
    @Published var periodEndsOn: Date?
    @Published var isPro: Bool = false
    @Published var isLoading: Bool = false
    @Published var errorMessage: String?

    private var currentAccountUUID: String?
    private var hasWebPro = false
    private var updatesTask: Task<Void, Never>?

    init() {
        updatesTask = Task { [weak self] in
            for await update in Transaction.updates {
                await self?.handle(transactionResult: update)
            }
        }
    }

    deinit { updatesTask?.cancel() }

    func loadProducts() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let loaded = try await Product.products(for: Self.displayOrder)
            products = Self.displayOrder.compactMap { id in loaded.first { $0.id == id } }
            trialDays = await availableTrials()
            if products.isEmpty {
                errorMessage = "Couldn't load the plans. Please try again later."
            }
        } catch {
            errorMessage = "Couldn't load the plans: \(error.localizedDescription)"
        }
    }

    func purchase(_ product: Product, accountUUID: String) async {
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
    // account-matched result, never assumed true just because SOME purchase
    // exists on this device. With an access token it also asks whether the
    // account has Pro bought on the web, so nobody is asked to pay twice.
    func refreshEntitlement(accountUUID: String, accessToken: String?) async {
        currentAccountUUID = accountUUID
        let onDevice = await hasDevicePurchase()
        let onWeb = await accountHasPro(accessToken: accessToken)
        // Signed out or switched account while we waited.
        guard currentAccountUUID == accountUUID else { return }
        hasWebPro = onWeb
        isPro = onDevice || onWeb
    }

    // Apple requires a way to restore one-time purchases on a new device.
    func restore(accountUUID: String, accessToken: String?) async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            try await AppStore.sync()
        } catch {
            return // cancelled
        }
        await refreshEntitlement(accountUUID: accountUUID, accessToken: accessToken)
        if !isPro && errorMessage == nil {
            errorMessage = "No purchase found for this account."
        }
    }

    private func availableTrials() async -> [String: Int] {
        var days: [String: Int] = [:]
        for product in products {
            guard let subscription = product.subscription,
                  let offer = subscription.introductoryOffer,
                  offer.paymentMode == .freeTrial,
                  await subscription.isEligibleForIntroOffer else { continue }
            switch offer.period.unit {
            case .day: days[product.id] = offer.period.value
            case .week: days[product.id] = offer.period.value * 7
            default: break
            }
        }
        return days
    }

    func signedOut() {
        currentAccountUUID = nil
        hasWebPro = false
        hasAppStoreSubscription = false
        periodEndsOn = nil
        isPro = false
        errorMessage = nil
    }

    // Someone can own lifetime and still have a subscription running, so check all.
    private func hasDevicePurchase() async -> Bool {
        var found = false
        var ownsLifetime = false
        var periodEnd: Date?
        for await entitlement in Transaction.currentEntitlements {
            guard case .verified(let transaction) = entitlement,
                  Self.displayOrder.contains(transaction.productID),
                  await verifyWithBackend(jws: entitlement.jwsRepresentation) else { continue }
            found = true
            if transaction.productID == Self.lifetimeID {
                ownsLifetime = true
            } else {
                periodEnd = transaction.expirationDate
            }
        }
        hasAppStoreSubscription = periodEnd != nil
        periodEndsOn = ownsLifetime ? nil : periodEnd
        return found
    }

    private func accountHasPro(accessToken: String?) async -> Bool {
        guard let accessToken, let url = URL(string: verifySubscriptionURL) else { return false }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return json["tier"] as? String == "pro"
    }

    private func handle(transactionResult: VerificationResult<Transaction>) async {
        switch transactionResult {
        case .verified(let transaction):
            if Self.displayOrder.contains(transaction.productID) {
                // Record it (or its refund), then look at everything on this device.
                await verifyWithBackend(jws: transactionResult.jwsRepresentation)
                let onDevice = await hasDevicePurchase()
                isPro = onDevice || hasWebPro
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
                    errorMessage = "This purchase is linked to a different account. Sign in with the account you bought it with, or contact support if you think this is a mistake."
                case 400:
                    errorMessage = "We couldn't verify this purchase. Please try again, or contact support if the problem continues."
                default:
                    errorMessage = "Something went wrong confirming your purchase. Please try again in a moment."
                }
                return false
            }
        } catch {
            errorMessage = "Couldn't reach verification server: \(error.localizedDescription)"
            return false
        }
    }
}
