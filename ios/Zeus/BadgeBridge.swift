import Foundation
import UserNotifications
import WebKit

/// Breaks the strong retain cycle between `WKUserContentController` and its message handlers.
@MainActor
final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var delegate: WKScriptMessageHandler?

    init(_ delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

/// Bridges `window.webkit.messageHandlers.zeusBadge.postMessage({ count, rev })` to
/// local iOS app icon badges via `UNUserNotificationCenter.current().setBadgeCount(_:)`.
/// Works on free Apple IDs with zero APNs entitlements.
@MainActor
final class BadgeBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "zeusBadge"

    private var lastRev: Double = -1
    private var authorizationRequested = false

    func register(on userContentController: WKUserContentController) {
        userContentController.add(WeakScriptMessageHandler(self), name: Self.handlerName)
    }

    func unregister(from userContentController: WKUserContentController) {
        userContentController.removeScriptMessageHandler(forName: Self.handlerName)
    }

    func resetMonotonicState() {
        lastRev = -1
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == Self.handlerName else { return }
        guard let parsed = Self.parsePayload(message.body) else { return }

        if let rev = parsed.rev {
            if rev < lastRev { return }
            lastRev = rev
        }

        let count = parsed.count
        Task { @MainActor in
            await self.updateSystemBadge(count: count)
        }
    }

    private func updateSystemBadge(count: Int) async {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()

        if settings.authorizationStatus == .notDetermined && !authorizationRequested {
            authorizationRequested = true
            _ = try? await center.requestAuthorization(options: [.badge])
        }

        try? await center.setBadgeCount(count)
    }

    private static func parsePayload(_ body: Any) -> (count: Int, rev: Double?)? {
        if let dict = body as? [String: Any] {
            guard let count = extractNonNegativeInt(dict["count"]) else { return nil }
            let rev = extractFiniteDouble(dict["rev"])
            return (count, rev)
        }
        if let count = extractNonNegativeInt(body) {
            return (count, nil)
        }
        return nil
    }

    private static func extractNonNegativeInt(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber else { return nil }
        // Reject booleans bridged as NSNumber.
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return nil }
        let doubleValue = number.doubleValue
        guard doubleValue.isFinite, doubleValue >= 0, floor(doubleValue) == doubleValue else {
            return nil
        }
        guard doubleValue <= Double(Int.max) else { return nil }
        return Int(doubleValue)
    }

    private static func extractFiniteDouble(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber else { return nil }
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return nil }
        let doubleValue = number.doubleValue
        return doubleValue.isFinite ? doubleValue : nil
    }
}
