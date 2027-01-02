import AVKit
import Combine
import SwiftUI
import WebKit

/// Owns the call, so no screen closing can end it, and keeps the chat page told about it.
/// The page shows the call inside the chat. A page that cannot gets the call screen instead.
@MainActor
final class CallHost: NSObject, ObservableObject, WKScriptMessageHandler {
    static let handlerName = "zeusCall"

    private(set) var voice: NativeVoiceEngine?
    private weak var webView: WKWebView?
    private var originKey = ""
    private var watch: AnyCancellable?
    private var pending = false
    private var screen: (() -> Void)?
    private var watchdog: Task<Void, Never>?
    /// Typed words a call could not send, kept for the server they were typed to until its page has them.
    private var leftover: [TypedWords] = []
    private var leftoverKey = ""
    /// The web view is hidden behind the app's own "can't reach" screen.
    var covered = false
    private lazy var picker = AVRoutePickerView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))

    func attach(_ webView: WKWebView, originKey: String) {
        if !self.originKey.isEmpty, self.originKey != originKey { drop() }
        self.webView = webView
        self.originKey = originKey
    }

    /// Ends the call and keeps what it had not sent.
    func drop() {
        guard let voice else { return }
        keep(voice.takeUnsent())
        voice.end()
        watchdog?.cancel()
        self.voice = nil
        changed()
    }

    private func keep(_ words: [TypedWords]) {
        guard !words.isEmpty else { return }
        if leftoverKey != originKey { leftover = []; leftoverKey = originKey }
        leftover += words
    }

    /// A page that stops showing the call, by reloading or losing Zeus, must not leave the mic open
    /// with no way to end it. The call screen comes up instead.
    private func guardPage(_ engine: NativeVoiceEngine) {
        watchdog?.cancel()
        watchdog = Task { [weak self] in
            var missed = 0
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard let self, self.voice === engine, !engine.ended else { return }
                guard UIApplication.shared.applicationState == .active else { missed = 0; continue }
                self.ask("Boolean(window.__zeusNativeCallShown)") { [weak self] shown in
                    guard let self, self.voice === engine, !engine.ended else { return }
                    missed = shown && !self.covered ? 0 : missed + 1
                    if missed >= 3 { self.screen?() }
                }
            }
        }
    }

    func start(origin: URL, screen: @escaping () -> Void) {
        if let voice, !voice.ended, voice.failure == nil { return }
        let tapped = ProcessInfo.processInfo.systemUptime
        drop()
        self.screen = screen
        let engine = NativeVoiceEngine()
        voice = engine
        watch = engine.objectWillChange.sink { [weak self] _ in self?.changed() }
        engine.start(origin: origin, tapped: tapped)
        // Asked while the call starts, not before it. An older Zeus keeps the screen it had.
        ask("typeof window.__zeusNativeCall === 'function'") { [weak self] shown in
            guard let self, self.voice === engine, !engine.ended else { return }
            if shown { self.guardPage(engine) } else { screen() }
            self.changed()
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName, message.frameInfo.isMainFrame, !originKey.isEmpty,
              OriginKey.make(for: message.frameInfo.securityOrigin) == originKey,
              let body = message.body as? [String: Any], let command = body["cmd"] as? String else { return }
        if command == "ready" { changed(); return }
        if command == "sent", let ids = body["ids"] as? [String] {
            leftover.removeAll { ids.contains($0.id) }
            return
        }
        if command == "say" {
            let words = TypedWords(text: (body["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
            if words.text.isEmpty { return }
            if voice?.say(words) != true { keep([words]) }
            changed()
            return
        }
        guard let voice else { return }
        switch command {
        case "mute": voice.toggleMute()
        case "speaker": voice.toggleSpeaker()
        case "resume": voice.resume()
        case "end": voice.end()
        case "route": openPicker()
        default: break
        }
        changed()
    }

    /// iOS has no call that opens its output list. This presses the system's own route button, out of sight.
    private func openPicker() {
        guard let view = webView else { return }
        if picker.superview !== view {
            picker.alpha = 0.02
            view.addSubview(picker)
        }
        picker.subviews.compactMap { $0 as? UIButton }.first?.sendActions(for: .touchUpInside)
    }

    /// Several properties change at once, so they are sent once, after they have.
    private func changed() {
        guard !pending else { return }
        pending = true
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 100_000_000)
            guard let self else { return }
            self.pending = false
            self.send()
        }
    }

    private func send() {
        if let voice, voice.ended || voice.failure != nil { keep(voice.takeUnsent()) }
        let unsent = leftoverKey == originKey ? leftover.map { ["id": $0.id, "text": $0.text] } : []
        var state: [String: Any] = ["active": false, "unsent": unsent]
        if let voice, !voice.ended {
            let stage: String
            if voice.failure != nil { stage = "failed" }
            else if voice.paused { stage = "paused" }
            else if voice.muted { stage = "muted" }
            else if voice.status == "Listening" { stage = "listening" }
            else if voice.status == "Speaking" { stage = "speaking" }
            else { stage = "thinking" }
            state = [
                "active": true,
                "stage": stage,
                "status": voice.failure != nil ? "Call stopped" : voice.paused ? "Paused" : voice.status,
                "heard": stage == "listening" ? voice.transcript : "",
                "queued": voice.queued,
                "muted": voice.muted,
                "speaker": voice.speaker,
                "output": voice.output,
                "error": voice.failure ?? "",
                "build": appBuild,
                "unsent": unsent,
            ]
        } else if voice != nil {
            watchdog?.cancel()
        }
        guard let data = try? JSONSerialization.data(withJSONObject: state),
              let json = String(data: data, encoding: .utf8) else { return }
        ask("window.__zeusNativeCall?.(\(json)) === true") { _ in }
    }

    private func ask(_ script: String, _ answer: @escaping @MainActor (Bool) -> Void) {
        guard let webView, let url = webView.url, OriginKey.make(for: url) == originKey else { answer(false); return }
        webView.evaluateJavaScript(script) { value, _ in
            MainActor.assumeIsolated { answer(value as? Bool == true) }
        }
    }
}
