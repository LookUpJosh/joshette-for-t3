import SafariServices
import SwiftUI
import UIKit
import WebKit

/// Connection/loading state for the embedded Zeus web application.
enum WebShellLoadState: Equatable {
    case loading
    case loaded
    case failed(String)
}

private struct IdentifiableURL: Identifiable {
    let id = UUID()
    let url: URL
}

private struct SafariSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let controller = SFSafariViewController(url: url)
        controller.preferredControlTintColor = UIColor(red: 0.42, green: 0.17, blue: 0.65, alpha: 1.0)
        return controller
    }

    func updateUIViewController(_ uiViewController: SFSafariViewController, context: Context) {}
}

/// Top-level SwiftUI container pairing the full-bleed `WKWebView` with an offline/Tailscale
/// recovery screen and external `SFSafariViewController` sheet.
struct WebShellContainerView: View {
    let baseOrigin: URL
    let initialLoadURL: URL
    let saveNonce: Int
    @ObservedObject var router: DeepLinkRouter
    let onFirstLoadCommitted: () -> Void
    let onChangeServerURL: () -> Void

    @State private var loadState: WebShellLoadState = .loading
    @State private var reloadNonce = 0
    @State private var externalSafariURL: IdentifiableURL?

    var body: some View {
        ZStack {
            Color("LaunchBackground")
                .ignoresSafeArea()

            WebShellView(
                baseOrigin: baseOrigin,
                initialLoadURL: initialLoadURL,
                saveNonce: saveNonce,
                router: router,
                loadState: $loadState,
                reloadNonce: reloadNonce,
                onOpenExternalHTTP: { url in
                    externalSafariURL = IdentifiableURL(url: url)
                },
                onFirstLoadCommitted: onFirstLoadCommitted
            )
            // Recreate the WKWebView (sharing cookies/storage via WKWebsiteDataStore.default())
            // when the server URL or saveNonce changes so fragment-only pairing URLs (#token=...)
            // always trigger a full document load and didFinish rather than a same-document hash scroll.
            .id("\(OriginKey.make(for: baseOrigin))#\(saveNonce)")
            // Keep keyboard avoidance active while letting CSS handle top/bottom safe-area insets.
            .ignoresSafeArea(.container, edges: [.top, .bottom])

            if case .failed(let message) = loadState {
                OfflineRecoveryOverlay(
                    serverHost: baseOrigin.host ?? baseOrigin.absoluteString,
                    message: message,
                    onRetry: {
                        loadState = .loading
                        reloadNonce += 1
                    },
                    onChangeServerURL: onChangeServerURL
                )
                .transition(.opacity)
            }
        }
        .onChange(of: saveNonce) { _ in
            loadState = .loading
        }
        .onChange(of: baseOrigin) { _ in
            loadState = .loading
        }
        .sheet(item: $externalSafariURL) { item in
            SafariSheet(url: item.url)
                .ignoresSafeArea()
        }
    }
}

private struct OfflineRecoveryOverlay: View {
    let serverHost: String
    let message: String
    let onRetry: () -> Void
    let onChangeServerURL: () -> Void

    var body: some View {
        ZStack {
            Color("LaunchBackground")
                .ignoresSafeArea()

            VStack(spacing: 20) {
                Image(systemName: "wifi.slash")
                    .font(.system(size: 40, weight: .semibold))
                    .foregroundStyle(Color(red: 0.49, green: 0.23, blue: 0.78))

                VStack(spacing: 8) {
                    Text("Can't Reach Zeus")
                        .font(.title2.weight(.semibold))

                    Text("Couldn't connect to \(serverHost). Check that Tailscale is connected and your Zeus host is awake.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)

                    if !message.isEmpty {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(.tertiary)
                            .multilineTextAlignment(.center)
                            .padding(.top, 2)
                    }
                }
                .padding(.horizontal, 24)

                VStack(spacing: 12) {
                    Button(action: onRetry) {
                        Text("Retry")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.49, green: 0.23, blue: 0.78))

                    Button(action: onChangeServerURL) {
                        Text("Change Server URL")
                            .font(.subheadline.weight(.medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 12)
                    }
                    .buttonStyle(.bordered)
                }
                .padding(.horizontal, 32)
                .padding(.top, 4)
            }
            .frame(maxWidth: 420)
        }
    }
}

/// Persistent `WKWebView` hosting the live Zeus web UI with JS message bridges and deep-link routing.
/// Intentionally leaves the iOS audio session untouched so AirPlay, CarPlay, and media apps remain undisturbed.
struct WebShellView: UIViewRepresentable {
    let baseOrigin: URL
    let initialLoadURL: URL
    let saveNonce: Int
    @ObservedObject var router: DeepLinkRouter
    @Binding var loadState: WebShellLoadState
    let reloadNonce: Int
    let onOpenExternalHTTP: (URL) -> Void
    let onFirstLoadCommitted: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        // Register native JS bridges.
        context.coordinator.badgeBridge.register(on: config.userContentController)
        // Milestone 3 extension point: register NativeVoiceEngine ("zeusVoice") on
        // config.userContentController here when native locked-screen voice is added.

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.isOpaque = false

        let background = UIColor(named: "LaunchBackground") ?? .systemBackground
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background

        let initialOriginKey = OriginKey.make(for: baseOrigin)
        context.coordinator.webView = webView
        context.coordinator.currentOriginKey = initialOriginKey
        context.coordinator.badgeBridge.allowedOriginKey = initialOriginKey
        context.coordinator.lastSaveNonce = saveNonce
        context.coordinator.lastReloadNonce = reloadNonce

        let coldTarget = router.pendingTarget
        let coldTargetID = router.pendingTargetID
        if coldTarget != nil {
            context.coordinator.lastHandledDeepLinkID = coldTargetID
            DispatchQueue.main.async {
                router.consumePendingTarget(id: coldTargetID)
            }
        }

        let startURL = DeepLinkRouter.buildURL(baseURL: initialLoadURL, target: coldTarget)
        context.coordinator.pendingStartURL = startURL
        context.coordinator.hasUncommittedFirstLoad = (initialLoadURL != baseOrigin)
        webView.load(URLRequest(url: startURL))

        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.parent = self
        let coordinator = context.coordinator

        let desiredOriginKey = OriginKey.make(for: baseOrigin)
        if coordinator.currentOriginKey != desiredOriginKey || coordinator.lastSaveNonce != saveNonce {
            coordinator.currentOriginKey = desiredOriginKey
            coordinator.badgeBridge.allowedOriginKey = desiredOriginKey
            coordinator.lastSaveNonce = saveNonce
            coordinator.isPageLoaded = false
            coordinator.badgeBridge.resetMonotonicState()

            let coldTarget = router.pendingTarget
            let coldTargetID = router.pendingTargetID
            if coldTarget != nil {
                coordinator.lastHandledDeepLinkID = coldTargetID
                DispatchQueue.main.async {
                    router.consumePendingTarget(id: coldTargetID)
                }
            }

            let targetURL = DeepLinkRouter.buildURL(baseURL: initialLoadURL, target: coldTarget)
            coordinator.pendingStartURL = targetURL
            coordinator.hasUncommittedFirstLoad = (initialLoadURL != baseOrigin)
            DispatchQueue.main.async {
                loadState = .loading
            }
            webView.load(URLRequest(url: targetURL))
            return
        }

        if reloadNonce != coordinator.lastReloadNonce {
            coordinator.lastReloadNonce = reloadNonce
            coordinator.isPageLoaded = false
            if let pending = coordinator.pendingStartURL {
                webView.load(URLRequest(url: pending))
            } else if let current = webView.url, coordinator.isSameOrigin(current) {
                webView.reload()
            } else {
                webView.load(URLRequest(url: baseOrigin))
            }
            return
        }

        // Leave the link in the router through pairing and retries. didFinish
        // updates loadState and clears pendingInitialURL, triggering another update with the page ready.
        guard !coordinator.hasUncommittedFirstLoad else { return }
        if let target = router.pendingTarget,
           coordinator.lastHandledDeepLinkID != router.pendingTargetID {
            let targetID = router.pendingTargetID
            coordinator.lastHandledDeepLinkID = targetID
            DispatchQueue.main.async {
                router.consumePendingTarget(id: targetID)
            }
            coordinator.dispatchDeepLink(target: target, targetID: targetID, baseOrigin: baseOrigin)
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.badgeBridge.unregister(from: uiView.configuration.userContentController)
        uiView.stopLoading()
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: WebShellView
        let badgeBridge = BadgeBridge()
        weak var webView: WKWebView?
        var currentOriginKey = ""
        var lastSaveNonce = 0
        var lastReloadNonce = 0
        var lastHandledDeepLinkID: UUID?
        var isPageLoaded = false
        var pendingStartURL: URL?
        var hasUncommittedFirstLoad = false

        init(parent: WebShellView) {
            self.parent = parent
            self.badgeBridge.allowedOriginKey = OriginKey.make(for: parent.baseOrigin)
        }

        func isSameOrigin(_ url: URL) -> Bool {
            OriginKey.make(for: url) == OriginKey.make(for: parent.baseOrigin)
        }

        func isSameOrigin(_ securityOrigin: WKSecurityOrigin) -> Bool {
            OriginKey.make(for: securityOrigin) == OriginKey.make(for: parent.baseOrigin)
        }

        func dispatchDeepLink(target: DeepLinkTarget, targetID: UUID, baseOrigin: URL) {
            guard let webView else { return }

            if isPageLoaded,
               let currentURL = webView.url,
               isSameOrigin(currentURL),
               let script = DeepLinkRouter.nativeOpenScript(for: target) {
                let expectedOriginKey = currentOriginKey
                let expectedSaveNonce = lastSaveNonce
                let expectedReloadNonce = lastReloadNonce
                webView.evaluateJavaScript(script) { [weak self, weak webView] result, error in
                    guard let self,
                          let webView,
                          self.lastHandledDeepLinkID == targetID,
                          self.currentOriginKey == expectedOriginKey,
                          self.lastSaveNonce == expectedSaveNonce,
                          self.lastReloadNonce == expectedReloadNonce else {
                        return
                    }
                    let handled = (error == nil) && ((result as? Bool) == true)
                    if !handled {
                        let fallbackURL = DeepLinkRouter.buildURL(baseURL: baseOrigin, target: target)
                        self.pendingStartURL = fallbackURL
                        webView.load(URLRequest(url: fallbackURL))
                    }
                }
                return
            }

            let fallbackURL = DeepLinkRouter.buildURL(baseURL: baseOrigin, target: target)
            pendingStartURL = fallbackURL
            webView.load(URLRequest(url: fallbackURL))
        }

        // MARK: - WKNavigationDelegate

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            guard let url = navigationAction.request.url else {
                return .allow
            }

            let scheme = (url.scheme ?? "").lowercased()

            if scheme == "zeus" {
                if navigationAction.sourceFrame.isMainFrame,
                   isSameOrigin(navigationAction.sourceFrame.securityOrigin) {
                    parent.router.handleIncomingURL(url)
                }
                return .cancel
            }

            if scheme == "about" || scheme == "blob" || scheme == "data" {
                return .allow
            }

            // Allow non-main-frame subresources/iframes without hijacking navigation.
            if let targetFrame = navigationAction.targetFrame, !targetFrame.isMainFrame {
                return .allow
            }

            if scheme == "http" || scheme == "https" {
                if isSameOrigin(url) {
                    return .allow
                } else {
                    parent.onOpenExternalHTTP(url)
                    return .cancel
                }
            }

            // Hand custom app schemes (e.g., bark://addServer?..., mailto:, tel:) to iOS.
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            return .cancel
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            if !isPageLoaded {
                parent.loadState = .loading
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isPageLoaded = true
            parent.loadState = .loaded
            if let finishedURL = webView.url, isSameOrigin(finishedURL) {
                pendingStartURL = nil
                if hasUncommittedFirstLoad {
                    hasUncommittedFirstLoad = false
                    parent.onFirstLoadCommitted()
                }
            }
        }

        func webView(
            _ webView: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: Error
        ) {
            handleNavigationFailure(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            handleNavigationFailure(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            isPageLoaded = false
            parent.loadState = .loading
            if let pending = pendingStartURL {
                webView.load(URLRequest(url: pending))
            } else if let current = webView.url, isSameOrigin(current) {
                webView.reload()
            } else {
                webView.load(URLRequest(url: parent.baseOrigin))
            }
        }

        private func handleNavigationFailure(_ error: Error) {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
                return
            }
            if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 {
                return
            }
            isPageLoaded = false
            parent.loadState = .failed(nsError.localizedDescription)
        }

        // MARK: - WKUIDelegate

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            guard let url = navigationAction.request.url else { return nil }
            let scheme = (url.scheme ?? "").lowercased()

            if scheme == "zeus" {
                if navigationAction.sourceFrame.isMainFrame,
                   isSameOrigin(navigationAction.sourceFrame.securityOrigin) {
                    parent.router.handleIncomingURL(url)
                }
            } else if scheme == "http" || scheme == "https" {
                if isSameOrigin(url) {
                    webView.load(URLRequest(url: url))
                } else {
                    parent.onOpenExternalHTTP(url)
                }
            } else {
                UIApplication.shared.open(url)
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
            initiatedBy frame: WKFrameInfo,
            type: WKMediaCaptureType
        ) async -> WKPermissionDecision {
            frame.isMainFrame && isSameOrigin(origin) ? .grant : .deny
        }
    }
}
