import SwiftUI
import WebKit

// Registered only on the signed-in shell. No URLs or authentication material
// cross into the viewer, just the same text used for the web preview.
@MainActor
final class PageBridge: NSObject, WKScriptMessageHandler {
    private weak var shell: WebShellView.Coordinator?

    init(shell: WebShellView.Coordinator) { self.shell = shell }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "zeusPage", let shell, let view = shell.webView,
              message.webView === view, shell.isSameOriginMainFrame(message.frameInfo),
              let url = view.url, shell.isSameOrigin(url),
              UIApplication.shared.applicationState == .active,
              let html = message.body as? String else { return }
        view.endEditing(true)
        shell.parent.onPage(html)
    }
}

struct MadePage: Identifiable {
    let id = UUID()
    let html: String
}

struct MadePageViewer: View {
    let page: MadePage
    let voice: NativeVoiceEngine?
    let done: () -> Void
    @State private var failure: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Offline page").font(.headline).lineLimit(1)
                Spacer()
                Button("Done", action: done).font(.headline).frame(minWidth: 60, minHeight: 48)
            }
            .padding(.horizontal)
            if let voice { PageCallControls(voice: voice) }
            Divider()
            if let failure {
                Text(failure).padding().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if #available(iOS 26.4, *) {
                // Respect the keyboard safe area. WebKit scrolls its focused
                // control as its bounds shrink, including multiline selections.
                PageContent(html: page.html) { failure = $0 }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .clipped()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .accessibilityAction(.escape, done)
    }
}

private struct PageCallControls: View {
    @ObservedObject var voice: NativeVoiceEngine

    var body: some View {
        if !voice.ended {
            HStack(spacing: 20) {
                Text(voice.paused ? "Paused" : voice.status).lineLimit(1)
                Spacer()
                Button(voice.muted ? "Unmute" : "Mute") { voice.toggleMute() }
                Button("End call", role: .destructive) { voice.end() }
            }
            .frame(minHeight: 44)
            .padding(.horizontal)
        }
    }
}

@available(iOS 26.4, *)
private struct PageContent: UIViewRepresentable {
    let html: String
    let fail: (String) -> Void

    // Include speculative connections. Allow only the synthetic document
    // and inline data, with the latter further restricted by CSP.
    private static let rules = #"""
    [
      {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
      {"trigger":{"url-filter":"^about:blank"},"action":{"type":"ignore-previous-rules"}},
      {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}
    ]
    """#

    // Precede even malformed input. No network base, files, frames, workers,
    // plugins, media playlists, forms or external scripts.
    private static let prefix = """
    <!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; worker-src 'none'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="referrer" content="no-referrer">
    """

    // Informational only. Listen before the parser starts, without giving
    // the page a native handler or reporting URLs back to Zeus.
    private static let missingResourceNotice = """
    (() => {
        let shown = false;
        function warn() {
            if (shown) return;
            shown = true;
            function display() {
                const host = document.createElement('div');
                host.style.cssText = 'all:initial;position:fixed;bottom:12px;left:12px;right:12px;z-index:2147483647';
                const root = host.attachShadow({mode:'closed'});
                const bar = document.createElement('div');
                bar.style.cssText = 'display:flex;align-items:center;gap:12px;padding:4px 12px;background:#252525;color:white;border-radius:12px;font:15px system-ui';
                const note = document.createElement('span');
                note.setAttribute('role', 'status');
                note.textContent = 'Some parts of this page are blocked or unavailable.';
                const close = document.createElement('button');
                close.type = 'button';
                close.textContent = 'Dismiss';
                close.style.cssText = 'margin-left:auto;min-height:44px;background:none;border:0;color:white;font:inherit;text-decoration:underline';
                close.addEventListener('click', () => host.remove());
                bar.append(note, close);
                root.append(bar);
                document.documentElement.append(host);
            }
            if (document.documentElement) display();
            else document.addEventListener('DOMContentLoaded', display, {once:true});
        }
        window.addEventListener('securitypolicyviolation', warn, true);
        window.addEventListener('error', event => {
            if (event.target?.matches?.('img, image, script, link, video, audio, source')) warn();
        }, true);
        document.fonts?.addEventListener('loadingerror', warn);
    })();
    """

    func makeCoordinator() -> Coordinator { Coordinator(fail: fail) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addUserScript(WKUserScript(
            source: Self.missingResourceNotice, injectionTime: .atDocumentStart,
            forMainFrameOnly: true, in: .defaultClient
        ))
        config.defaultWebpagePreferences.isLockdownModeEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.preferences.isElementFullscreenEnabled = false
        config.allowsPictureInPictureMediaPlayback = false
        config.allowsAirPlayForMediaPlayback = false
        config.mediaTypesRequiringUserActionForPlayback = .all
        let view = WKWebView(frame: .zero, configuration: config)
        let delegate = context.coordinator
        view.navigationDelegate = delegate
        view.uiDelegate = delegate
        view.allowsLinkPreview = false
        view.scrollView.keyboardDismissMode = .interactive
        view.setAllMediaPlaybackSuspended(true, completionHandler: nil)

        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "ZeusOfflinePage-v1", encodedContentRuleList: Self.rules
        ) { [weak view, weak delegate, html] list, error in
            guard let view, let delegate, view.navigationDelegate === delegate else { return }
            guard let list, error == nil, delegate.hasRequiredGuards,
                  view.configuration.defaultWebpagePreferences.isLockdownModeEnabled else {
                delegate.fail("Could not isolate this page. Close it and try again.")
                return
            }
            guard !html.isEmpty, html.utf8.count <= 8_000_000 else {
                delegate.fail("This page is empty or too large to open.")
                return
            }
            view.configuration.userContentController.add(list)
            delegate.starting = true
            view.loadHTMLString(Self.prefix + html, baseURL: nil)
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let fail: (String) -> Void
        var starting = false
        init(fail: @escaping (String) -> Void) { self.fail = fail }

        // Optional delegate methods can silently stop matching after an SDK
        // signature change. Require the selectors WebKit actually invokes.
        var hasRequiredGuards: Bool {
            [
                "webView:decidePolicyForNavigationAction:decisionHandler:",
                "webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:",
                "webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:"
            ].allSatisfy { responds(to: NSSelectorFromString($0)) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload,
                  action.navigationType == .other || action.navigationType == .linkActivated,
                  let url = action.request.url, url.absoluteString == "about:blank" ||
                  url.absoluteString.hasPrefix("about:blank#") else {
                return .cancel
            }
            let allow = starting || url.fragment != nil
            starting = false
            return allow ? .allow : .cancel
        }

        func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
            completionHandler(nil)
        }

        func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                     initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
            .deny
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            fail("The page stopped. Tap Done to return, then open it again.")
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            let reason = error as NSError
            if reason.domain == NSURLErrorDomain && reason.code == NSURLErrorCancelled { return }
            // Refusing a link must leave the original document and input intact.
            if reason.domain == "WebKitErrorDomain" && reason.code == 102 { return }
            fail("Could not open this page.")
        }
    }
}
