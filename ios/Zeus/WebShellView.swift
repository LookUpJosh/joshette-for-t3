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

private enum ActiveWebSheet: Identifiable {
    case safari(IdentifiableURL)
    case shareFile(IdentifiableURL)

    var id: UUID {
        switch self {
        case .safari(let item), .shareFile(let item):
            return item.id
        }
    }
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

private struct ShareSheet: UIViewControllerRepresentable {
    let fileURL: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

/// Top-level SwiftUI container pairing the full-bleed `WKWebView` with an offline/Tailscale
/// recovery screen, external `SFSafariViewController` sheet, and native file share/save sheet.
struct WebShellContainerView: View {
    let baseOrigin: URL
    let initialLoadURL: URL
    let saveNonce: Int
    @ObservedObject var router: DeepLinkRouter
    let calls: CallHost
    let appSheetOpen: Bool
    let onCall: () -> Void
    let onFirstLoadCommitted: () -> Void
    let onChangeServerURL: () -> Void

    @State private var loadState: WebShellLoadState = .loading
    @State private var reloadNonce = 0
    @State private var activeSheet: ActiveWebSheet?
    @State private var page: MadePage?
    @State private var pendingCleanupFileURL: URL?
    @State private var isDownloading = false
    @State private var downloadErrorMessage: String?

    var body: some View {
        ZStack {
            Color("LaunchBackground")
                .ignoresSafeArea()

            WebShellView(
                baseOrigin: baseOrigin,
                initialLoadURL: initialLoadURL,
                saveNonce: saveNonce,
                router: router,
                calls: calls,
                onCall: onCall,
                onPage: { html in
                    guard page == nil, activeSheet == nil, !appSheetOpen else { return }
                    page = MadePage(html: html)
                },
                loadState: $loadState,
                reloadNonce: reloadNonce,
                onOpenExternalHTTP: { url in
                    openExternalHTTP(url)
                },
                onDownloadFinished: { fileURL in
                    cleanupSharedFileIfNeeded()
                    pendingCleanupFileURL = fileURL
                    activeSheet = .shareFile(IdentifiableURL(url: fileURL))
                },
                onDownloadFailed: { message in
                    downloadErrorMessage = message
                },
                onDownloadingChanged: { active in
                    isDownloading = active
                },
                onFirstLoadCommitted: onFirstLoadCommitted
            )
            // Recreate the WKWebView (sharing cookies/storage via WKWebsiteDataStore.default())
            // when the server URL or saveNonce changes so fragment-only pairing URLs (#token=...)
            // always trigger a full document load and didFinish rather than a same-document hash scroll.
            .id("\(OriginKey.make(for: baseOrigin))#\(saveNonce)")
            // Keep keyboard avoidance active while letting CSS handle top/bottom safe-area insets.
            .ignoresSafeArea(.container, edges: [.top, .bottom])

            if isDownloading {
                VStack {
                    HStack(spacing: 8) {
                        ProgressView()
                            .controlSize(.small)
                        Text("Downloading…")
                            .font(.footnote.weight(.medium))
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(.ultraThinMaterial, in: Capsule())
                    .shadow(radius: 4)
                    .padding(.top, 12)
                    Spacer()
                }
                .allowsHitTesting(false)
                .transition(.opacity)
            }

            if case .failed(let message) = loadState {
                Color.clear.onAppear { calls.covered = true }.onDisappear { calls.covered = false }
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
        .allowsHitTesting(page == nil)
        .accessibilityHidden(page != nil)
        // Stay below system sheets and the fallback call screen. Never
        // displace the shell or depend on the renderer to dismiss the page.
        .overlay {
            if let item = page {
                MadePageViewer(page: item, voice: calls.voice) { page = nil }
                    .id(item.id)
            }
        }
        .onChange(of: router.pendingTargetID) { _ in page = nil }
        .onChange(of: appSheetOpen) { if $0 { page = nil } }
        .onChange(of: saveNonce) { _ in
            page = nil
            loadState = .loading
            isDownloading = false
        }
        .onChange(of: baseOrigin) { _ in
            page = nil
            loadState = .loading
            isDownloading = false
        }
        .sheet(item: $activeSheet, onDismiss: cleanupSharedFileIfNeeded) { sheet in
            switch sheet {
            case .safari(let item):
                SafariSheet(url: item.url)
                    .ignoresSafeArea()
            case .shareFile(let item):
                ShareSheet(fileURL: item.url)
            }
        }
        .alert(
            "Download Failed",
            isPresented: Binding(
                get: { downloadErrorMessage != nil },
                set: { if !$0 { downloadErrorMessage = nil } }
            )
        ) {
            Button("OK", role: .cancel) {
                downloadErrorMessage = nil
            }
        } message: {
            Text(downloadErrorMessage ?? "Unable to save this file.")
        }
    }

    private func openExternalHTTP(_ url: URL) {
        cleanupSharedFileIfNeeded()
        if WebShellView.Coordinator.isT3ThreadUniversalLink(url) {
            // Pass the original URL untouched so percent-encoded thread IDs (%3A) stay intact.
            Task { @MainActor in
                let opened = await UIApplication.shared.open(url, options: [.universalLinksOnly: true])
                if !opened {
                    activeSheet = .safari(IdentifiableURL(url: url))
                }
            }
            return
        }
        activeSheet = .safari(IdentifiableURL(url: url))
    }

    private func cleanupSharedFileIfNeeded() {
        guard let fileURL = pendingCleanupFileURL else { return }
        pendingCleanupFileURL = nil
        try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent())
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
    let calls: CallHost
    let onCall: () -> Void
    let onPage: (String) -> Void
    @Binding var loadState: WebShellLoadState
    let reloadNonce: Int
    let onOpenExternalHTTP: (URL) -> Void
    let onDownloadFinished: (URL) -> Void
    let onDownloadFailed: (String) -> Void
    let onDownloadingChanged: (Bool) -> Void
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
        context.coordinator.registerCall(on: config.userContentController)
        if #available(iOS 26.4, *) {
            config.userContentController.add(WeakScriptMessageHandler(context.coordinator.pageBridge), name: "zeusPage")
        }
        config.userContentController.add(WeakScriptMessageHandler(calls), name: CallHost.handlerName)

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
        calls.attach(webView, originKey: initialOriginKey)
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
            calls.attach(webView, originKey: desiredOriginKey)
            coordinator.lastSaveNonce = saveNonce
            coordinator.isPageLoaded = false
            coordinator.lastMainFrameStatusCode = nil
            coordinator.lastMainFrameErrorStatus = nil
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
            coordinator.lastMainFrameStatusCode = nil
            coordinator.lastMainFrameErrorStatus = nil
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
        coordinator.cancelAllDownloads(notify: false)
        coordinator.badgeBridge.unregister(from: uiView.configuration.userContentController)
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "zeusVoice", contentWorld: .defaultClient)
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: CallHost.handlerName)
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "zeusPage")
        uiView.stopLoading()
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        struct DownloadSession {
            let download: WKDownload
            var destinationURL: URL?
            var didReportHTTPFailure = false
        }

        var parent: WebShellView
        let badgeBridge = BadgeBridge()
        lazy var pageBridge = PageBridge(shell: self)
        weak var webView: WKWebView?
        var currentOriginKey = ""
        var lastSaveNonce = 0
        var lastReloadNonce = 0
        var lastHandledDeepLinkID: UUID?
        var isPageLoaded = false
        var pendingStartURL: URL?
        var hasUncommittedFirstLoad = false
        var lastMainFrameStatusCode: Int?
        var lastMainFrameErrorStatus: Int?
        var activeDownloads: [ObjectIdentifier: DownloadSession] = [:]

        init(parent: WebShellView) {
            self.parent = parent
            self.badgeBridge.allowedOriginKey = OriginKey.make(for: parent.baseOrigin)
        }

        /// Returns `true` when an HTTP status on the main frame represents an unreachable server
        /// or error page (e.g. `502` when the PC is awake but Zeus is stopped).
        /// Auth responses (`401`/`403`) from Zeus or a proxy are allowed to render rather than
        /// triggering the offline recovery screen.
        static func isUnreachableMainFrameStatus(_ statusCode: Int) -> Bool {
            if statusCode == 401 || statusCode == 403 {
                return false
            }
            return statusCode >= 400
        }

        /// Only `2xx`/`3xx` main-frame HTTP responses count as a committed load that may
        /// clear an unfinished pairing URL. Auth responses (`401`/`403`) render normally
        /// without showing the offline screen, while keeping the pairing link intact.
        static func shouldCommitFirstLoad(statusCode: Int?) -> Bool {
            guard let statusCode else { return true }
            return (200...399).contains(statusCode)
        }

        static func httpStatusErrorMessage(_ statusCode: Int) -> String {
            let reason = HTTPURLResponse.localizedString(forStatusCode: statusCode)
            if reason.isEmpty {
                return "Server returned HTTP \(statusCode)."
            }
            return "Server returned HTTP \(statusCode) (\(reason))."
        }

        static func isAttachmentDownloadURL(_ url: URL) -> Bool {
            url.path.hasPrefix("/api/uploads/")
        }

        /// Returns `true` only for `https://app.t3.codes/threads/...` Universal Links
        /// (exact host match, standard HTTPS port, non-empty `/threads/` path without traversal).
        /// Inspects `percentEncodedPath` read-only so encoded thread IDs (e.g. `%3A`) are never decoded or rewritten.
        static func isT3ThreadUniversalLink(_ url: URL) -> Bool {
            guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  components.scheme?.lowercased() == "https",
                  components.host?.lowercased() == "app.t3.codes",
                  components.user == nil,
                  components.password == nil,
                  (components.port == nil || components.port == 443) else {
                return false
            }
            let encodedPath = components.percentEncodedPath
            guard encodedPath.hasPrefix("/threads/"),
                  let first = encodedPath.dropFirst("/threads/".count).first, first != "/" else {
                return false
            }
            // Check whole dot segments only. Dots within a thread ID are valid.
            return encodedPath.split(separator: "/").allSatisfy { segment in
                let value = String(segment).removingPercentEncoding
                return value != "." && value != ".."
            }
        }

        static func shouldDownloadResponse(_ navigationResponse: WKNavigationResponse) -> Bool {
            if !navigationResponse.canShowMIMEType {
                return true
            }
            if let httpResponse = navigationResponse.response as? HTTPURLResponse,
               let disposition = httpResponse.value(forHTTPHeaderField: "Content-Disposition")?.lowercased(),
               disposition.contains("attachment") {
                return true
            }
            return false
        }

        static func sanitizeFilename(_ raw: String) -> String {
            let normalized = raw.replacingOccurrences(of: "\\", with: "/")
            let base = URL(fileURLWithPath: normalized).lastPathComponent
            let cleaned = String(base.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
                return "download"
            }
            return String(cleaned.prefix(180))
        }

        func isSameOrigin(_ url: URL) -> Bool {
            OriginKey.make(for: url) == OriginKey.make(for: parent.baseOrigin)
        }

        func isSameOrigin(_ securityOrigin: WKSecurityOrigin) -> Bool {
            OriginKey.make(for: securityOrigin) == OriginKey.make(for: parent.baseOrigin)
        }

        func isSameOriginMainFrame(_ frame: WKFrameInfo) -> Bool {
            frame.isMainFrame && isSameOrigin(frame.securityOrigin)
        }

        func attachDownload(_ download: WKDownload) {
            let id = ObjectIdentifier(download)
            activeDownloads[id] = DownloadSession(download: download)
            download.delegate = self
            parent.onDownloadingChanged(true)
        }

        func cancelAllDownloads(notify: Bool = true) {
            let sessions = Array(activeDownloads.values)
            activeDownloads.removeAll()
            if notify {
                parent.onDownloadingChanged(false)
            }
            for session in sessions {
                session.download.cancel { _ in }
                if let dir = session.destinationURL?.deletingLastPathComponent() {
                    try? FileManager.default.removeItem(at: dir)
                }
            }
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
                if isSameOriginMainFrame(navigationAction.sourceFrame) {
                    parent.router.handleIncomingURL(url)
                }
                return .cancel
            }

            if navigationAction.shouldPerformDownload {
                if scheme == "http" || scheme == "https" {
                    if isSameOrigin(url), isSameOriginMainFrame(navigationAction.sourceFrame) {
                        return .download
                    }
                    if !isSameOrigin(url) {
                        parent.onOpenExternalHTTP(url)
                    }
                    return .cancel
                }
                if (scheme == "blob" || scheme == "data"),
                   isSameOriginMainFrame(navigationAction.sourceFrame) {
                    return .download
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

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationResponse: WKNavigationResponse
        ) async -> WKNavigationResponsePolicy {
            guard navigationResponse.isForMainFrame else {
                return .allow
            }

            if let httpResponse = navigationResponse.response as? HTTPURLResponse {
                let statusCode = httpResponse.statusCode
                if Self.isUnreachableMainFrameStatus(statusCode) {
                    if let url = httpResponse.url, Self.isAttachmentDownloadURL(url), isPageLoaded {
                        parent.onDownloadFailed("Couldn't download file (\(Self.httpStatusErrorMessage(statusCode))).")
                        return .cancel
                    }
                    lastMainFrameStatusCode = statusCode
                    lastMainFrameErrorStatus = statusCode
                    isPageLoaded = false
                    parent.loadState = .failed(Self.httpStatusErrorMessage(statusCode))
                    return .cancel
                }

                if Self.shouldDownloadResponse(navigationResponse) {
                    return .download
                }

                lastMainFrameStatusCode = statusCode
                lastMainFrameErrorStatus = nil
                return .allow
            }

            if Self.shouldDownloadResponse(navigationResponse) {
                return .download
            }

            lastMainFrameStatusCode = nil
            lastMainFrameErrorStatus = nil
            return .allow
        }

        func webView(
            _ webView: WKWebView,
            navigationAction: WKNavigationAction,
            didBecome download: WKDownload
        ) {
            attachDownload(download)
        }

        func webView(
            _ webView: WKWebView,
            navigationResponse: WKNavigationResponse,
            didBecome download: WKDownload
        ) {
            attachDownload(download)
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            lastMainFrameStatusCode = nil
            lastMainFrameErrorStatus = nil
            if !isPageLoaded {
                parent.loadState = .loading
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if let statusCode = lastMainFrameErrorStatus {
                isPageLoaded = false
                parent.loadState = .failed(Self.httpStatusErrorMessage(statusCode))
                return
            }
            isPageLoaded = true
            parent.loadState = .loaded
            if Self.shouldCommitFirstLoad(statusCode: lastMainFrameStatusCode),
               let finishedURL = webView.url,
               isSameOrigin(finishedURL) {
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

        // MARK: - WKDownloadDelegate

        func download(
            _ download: WKDownload,
            decideDestinationUsing response: URLResponse,
            suggestedFilename: String
        ) async -> URL? {
            let id = ObjectIdentifier(download)
            if let httpResponse = response as? HTTPURLResponse,
               !(200...299).contains(httpResponse.statusCode) {
                activeDownloads[id]?.didReportHTTPFailure = true
                parent.onDownloadFailed("Couldn't download file (\(Self.httpStatusErrorMessage(httpResponse.statusCode))).")
                return nil
            }

            let safeName = Self.sanitizeFilename(suggestedFilename)
            let downloadDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("zeus-downloads", isDirectory: true)
                .appendingPathComponent(UUID().uuidString, isDirectory: true)

            do {
                try FileManager.default.createDirectory(at: downloadDir, withIntermediateDirectories: true)
            } catch {
                activeDownloads[id]?.didReportHTTPFailure = true
                parent.onDownloadFailed("Couldn't prepare temporary storage for \(safeName): \(error.localizedDescription)")
                return nil
            }

            let fileURL = downloadDir.appendingPathComponent(safeName)
            activeDownloads[id]?.destinationURL = fileURL
            return fileURL
        }

        func downloadDidFinish(_ download: WKDownload) {
            let id = ObjectIdentifier(download)
            let session = activeDownloads.removeValue(forKey: id)
            parent.onDownloadingChanged(!activeDownloads.isEmpty)

            guard let fileURL = session?.destinationURL else {
                parent.onDownloadFailed("Download completed, but the saved file could not be located.")
                return
            }
            parent.onDownloadFinished(fileURL)
        }

        func download(
            _ download: WKDownload,
            didFailWithError error: Error,
            resumeData: Data?
        ) {
            let id = ObjectIdentifier(download)
            let session = activeDownloads.removeValue(forKey: id)
            parent.onDownloadingChanged(!activeDownloads.isEmpty)

            if let dir = session?.destinationURL?.deletingLastPathComponent() {
                try? FileManager.default.removeItem(at: dir)
            }

            guard let session, !session.didReportHTTPFailure else {
                return
            }
            parent.onDownloadFailed(error.localizedDescription)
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
                if isSameOriginMainFrame(navigationAction.sourceFrame) {
                    parent.router.handleIncomingURL(url)
                }
            } else if scheme == "http" || scheme == "https" {
                if isSameOrigin(url) {
                    if (navigationAction.shouldPerformDownload || Self.isAttachmentDownloadURL(url)),
                       isSameOriginMainFrame(navigationAction.sourceFrame) {
                        webView.startDownload(using: navigationAction.request) { [weak self] download in
                            self?.attachDownload(download)
                        }
                    } else {
                        webView.load(URLRequest(url: url))
                    }
                } else {
                    parent.onOpenExternalHTTP(url)
                }
            } else if (scheme == "blob" || scheme == "data"),
                      navigationAction.shouldPerformDownload,
                      isSameOriginMainFrame(navigationAction.sourceFrame) {
                webView.startDownload(using: navigationAction.request) { [weak self] download in
                    self?.attachDownload(download)
                }
            } else {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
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
