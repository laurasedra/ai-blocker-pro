import SafariServices
import os.log

// Bridges the Safari web extension's JavaScript to native storage.
// The extension sends { type: "GET_SESSION" } via browser.runtime.sendNativeMessage
// and receives the session the container app saved into the shared App Group.
// After renewing that session it sends { type: "SAVE_SESSION", ... } so the
// saved copy stays usable.

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem

        let message: Any?
        if #available(iOS 15.0, macOS 11.0, *) {
            message = request?.userInfo?[SFExtensionMessageKey]
        } else {
            message = request?.userInfo?["message"]
        }

        var responsePayload: [String: Any] = [:]

        if let dict = message as? [String: Any],
           let type = dict["type"] as? String {
            switch type {
            case "GET_SESSION":
                if let session = SharedSession.asDictionary() {
                    responsePayload = ["session": session]
                } else {
                    responsePayload = ["session": NSNull()]
                }
                responsePayload["settings"] = SharedSession.settings()
            case "SAVE_SESSION":
                let saved = SharedSession.renew(
                    previousAccessToken: dict["previousAccessToken"] as? String,
                    accessToken: dict["accessToken"] as? String,
                    refreshToken: dict["refreshToken"] as? String
                )
                responsePayload = ["ok": saved]
            case "FIRST_USE":
                SharedSession.markUsed()
                responsePayload = ["ok": true]
            default:
                responsePayload = ["error": "Unknown message type: \(type)"]
            }
        } else {
            responsePayload = ["error": "Malformed message"]
        }

        let response = NSExtensionItem()
        if #available(iOS 15.0, macOS 11.0, *) {
            response.userInfo = [ SFExtensionMessageKey: responsePayload ]
        } else {
            response.userInfo = [ "message": responsePayload ]
        }

        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
