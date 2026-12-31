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

/// Canonical origin identity (`scheme://host:port`) shared by navigation, media-capture, and JS bridge checks.
enum OriginKey {
    static func normalizedPort(scheme: String, port: Int?) -> Int {
        if let port, port > 0 { return port }
        if scheme == "https" { return 443 }
        if scheme == "http" { return 80 }
        return 0
    }

    static func make(for url: URL) -> String {
        let scheme = (url.scheme ?? "").lowercased()
        let host = (url.host ?? "").lowercased()
        let port = normalizedPort(scheme: scheme, port: url.port)
        return "\(scheme)://\(host):\(port)"
    }

    static func make(for securityOrigin: WKSecurityOrigin) -> String {
        let scheme = securityOrigin.`protocol`.lowercased()
        let host = securityOrigin.host.lowercased()
        let port = normalizedPort(scheme: scheme, port: securityOrigin.port)
        return "\(scheme)://\(host):\(port)"
    }
}

/// Bridges `window.webkit.messageHandlers.zeusBadge.postMessage({ count, rev })` to
/// local iOS app icon badges via `UNUserNotificationCenter.current().setBadgeCount(_:)`.
/// Works on free Apple IDs with zero APNs entitlements.
@MainActor
final class BadgeBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "zeusBadge"

    var allowedOriginKey: String = ""

    private var lastRev: Double = -1
    private var authorizationRequested = false
    private var latestRequestedCount: Int?
    private var latestSequence: UInt64 = 0
    private var activeTask: Task<Void, Never>?

    func register(on userContentController: WKUserContentController) {
        userContentController.add(WeakScriptMessageHandler(self), name: Self.handlerName)
    }

    func unregister(from userContentController: WKUserContentController) {
        userContentController.removeScriptMessageHandler(forName: Self.handlerName)
        resetMonotonicState()
        activeTask?.cancel()
        activeTask = nil
    }

    func resetMonotonicState() {
        lastRev = -1
        latestRequestedCount = nil
        latestSequence &+= 1
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == Self.handlerName else { return }
        guard message.frameInfo.isMainFrame,
              !allowedOriginKey.isEmpty,
              OriginKey.make(for: message.frameInfo.securityOrigin) == allowedOriginKey else {
            return
        }
        guard let parsed = Self.parsePayload(message.body) else { return }

        if let rev = parsed.rev {
            if rev < lastRev { return }
            lastRev = rev
        }

        latestRequestedCount = parsed.count
        latestSequence &+= 1

        if activeTask == nil {
            activeTask = Task { @MainActor [weak self] in
                await self?.drainBadgeUpdates()
            }
        }
    }

    private func drainBadgeUpdates() async {
        defer { activeTask = nil }
        let center = UNUserNotificationCenter.current()

        while !Task.isCancelled, let targetCount = latestRequestedCount {
            let targetSequence = latestSequence
            let settings = await center.notificationSettings()
            if Task.isCancelled { break }

            if settings.authorizationStatus == .notDetermined && !authorizationRequested {
                authorizationRequested = true
                _ = try? await center.requestAuthorization(options: [.badge])
            }

            if Task.isCancelled { break }

            // If a newer badge count arrived while checking settings/authorization, apply the latest instead.
            if latestSequence != targetSequence {
                continue
            }

            try? await center.setBadgeCount(targetCount)

            if latestSequence == targetSequence {
                latestRequestedCount = nil
            }
        }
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
        guard doubleValue.isFinite, doubleValue >= 0, let intValue = Int(exactly: doubleValue) else {
            return nil
        }
        return intValue
    }

    private static func extractFiniteDouble(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber else { return nil }
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return nil }
        let doubleValue = number.doubleValue
        return doubleValue.isFinite ? doubleValue : nil
    }
}
