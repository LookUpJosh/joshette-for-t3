import Combine
import Foundation

/// Parsed destination from a `zeus://open?...` deep link.
struct DeepLinkTarget: Equatable {
    let question: String?
    let session: String?
    let channel: String?

    var isEmpty: Bool {
        question == nil && session == nil && channel == nil
    }
}

/// Top-level action decoded from an incoming `zeus://` URL.
enum DeepLinkAction: Equatable {
    case open(DeepLinkTarget)
    case configureServer
    case micTest
}

/// Routes `zeus://` deep links for both cold-start URL loading and warm-start JS invocation.
@MainActor
final class DeepLinkRouter: ObservableObject {
    @Published private(set) var pendingTarget: DeepLinkTarget?
    @Published private(set) var pendingTargetID = UUID()
    @Published var shouldOpenServerSetup = false
    @Published var shouldOpenMicTest = false

    private static let maxParamLength = 256

    /// Sanitizes an untrusted query parameter value before forwarding to URL components or JSON.
    static func sanitize(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        var forbidden = CharacterSet.controlCharacters
        forbidden.insert(charactersIn: "\u{2028}\u{2029}")
        let cleaned = String(trimmed.unicodeScalars.filter { !forbidden.contains($0) })
        guard !cleaned.isEmpty, cleaned.count <= maxParamLength else { return nil }
        return cleaned
    }

    /// Parses a `zeus://` custom URL into a typed action.
    static func parse(_ url: URL) -> DeepLinkAction? {
        guard url.scheme?.lowercased() == "zeus" else { return nil }

        let host = (url.host ?? "").lowercased()
        let path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()

        if host == "setup" || host == "settings" || (host.isEmpty && (path == "setup" || path == "settings")) {
            return .configureServer
        }

        if host == "mic-test" || host == "audio-test"
            || (host.isEmpty && (path == "mic-test" || path == "audio-test")) {
            return .micTest
        }

        guard host == "open" || (host.isEmpty && (path.isEmpty || path == "open")) else {
            return nil
        }

        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(named name: String) -> String? {
            let raw = items.first(where: { $0.name == name })?.value
            return sanitize(raw)
        }

        let target = DeepLinkTarget(
            question: value(named: "question"),
            session: value(named: "session"),
            channel: value(named: "channel")
        )
        return .open(target)
    }

    func handleIncomingURL(_ url: URL) {
        guard let action = Self.parse(url) else { return }
        switch action {
        case .configureServer:
            shouldOpenServerSetup = true
        case .micTest:
            shouldOpenMicTest = true
        case .open(let target):
            pendingTarget = target
            pendingTargetID = UUID()
        }
    }

    @discardableResult
    func consumePendingTarget(id: UUID) -> DeepLinkTarget? {
        guard pendingTargetID == id else { return nil }
        let target = pendingTarget
        pendingTarget = nil
        return target
    }

    /// Builds a cold-start (or fallback) URL by appending deep-link query params to the Zeus base URL.
    static func buildURL(baseURL: URL, target: DeepLinkTarget?) -> URL {
        guard let target, !target.isEmpty,
              var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            return baseURL
        }

        let reserved = Set(["question", "session", "channel"])
        var items = (components.queryItems ?? []).filter { !reserved.contains($0.name) }

        if let question = target.question {
            items.append(URLQueryItem(name: "question", value: question))
        }
        if let session = target.session {
            items.append(URLQueryItem(name: "session", value: session))
        }
        if let channel = target.channel {
            items.append(URLQueryItem(name: "channel", value: channel))
        }

        components.queryItems = items.isEmpty ? nil : items
        return components.url ?? baseURL
    }

    /// Builds an injection-safe JS snippet calling `window.__zeusNativeOpen(payload)`.
    /// Uses JSON serialization plus line-separator and closing-tag escaping so untrusted
    /// deep-link query params can never break out of the JSON literal or inject script.
    static func nativeOpenScript(for target: DeepLinkTarget) -> String? {
        var payload: [String: String] = [:]
        if let question = target.question { payload["question"] = question }
        if let session = target.session { payload["session"] = session }
        if let channel = target.channel { payload["channel"] = channel }

        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
              let json = String(data: data, encoding: .utf8) else {
            return nil
        }

        let safeJSON = json
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
            .replacingOccurrences(of: "</", with: "<\\/")

        return "(function(){if(typeof window.__zeusNativeOpen==='function'){return Boolean(window.__zeusNativeOpen(\(safeJSON)));}return false;})()"
    }
}
