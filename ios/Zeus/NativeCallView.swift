import AVKit
import SwiftUI
import WebKit

extension WebShellView.Coordinator: WKScriptMessageHandler {
    // Isolated world, main frame only. Capture before React unlocks the browser
    // audio player. The website cannot post to this handler from its page world.
    func registerCall(on controller: WKUserContentController) {
        controller.add(WeakScriptMessageHandler(self), contentWorld: .defaultClient, name: "zeusVoice")
        let script = """
        (() => {
          // The call button replaces Send under the user's finger.
          let sentAt = -Infinity;
          window.addEventListener("submit", event => {
            if (event.isTrusted) sentAt = Date.now();
          }, true);
          function start(event) {
            if (!event.isTrusted || document.hidden) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (Date.now() - sentAt < 600 || event.repeat) return;
            document.querySelector('button[title="Stop dictation"]')?.click();
            document.querySelector('button[title="Stop reading aloud"]')?.click();
            window.webkit.messageHandlers.zeusVoice.postMessage("start");
          }
          window.addEventListener("click", event => {
            if (event.isTrusted && event.target.closest?.('button[aria-label="Send"]')) sentAt = Date.now();
            if (event.target.closest?.('button[aria-label="Talk to Zeus"]:enabled')) start(event);
          }, true);
          window.addEventListener("keydown", event => {
            if (event.isTrusted && event.key === "Enter" && event.target.closest?.("textarea.duet-composer-input")) sentAt = Date.now();
            if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "v") start(event);
          }, true);
        })();
        """
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true, in: .defaultClient))
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "zeusVoice", message.body as? String == "start",
              let view = webView, message.webView === view,
              isSameOriginMainFrame(message.frameInfo), let url = view.url, isSameOrigin(url),
              UIApplication.shared.applicationState == .active else { return }
        parent.onCall()
    }
}

private struct CallRoutePicker: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.tintColor = .white
        picker.activeTintColor = .systemMint
        picker.accessibilityLabel = "Choose audio output"
        return picker
    }
    func updateUIView(_ view: AVRoutePickerView, context: Context) {}
}

/// The GitHub run that built this app, so two installs that look the same can be told apart.
let appBuild = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"

struct NativeCallView: View {
    let origin: URL
    let close: () -> Void
    @StateObject private var voice = NativeVoiceEngine()

    var body: some View {
        VStack(spacing: 20) {
            Label("Zeus", systemImage: "waveform").font(.headline)
            Text("Build \(appBuild)").font(.caption).foregroundStyle(.secondary)
            Spacer(minLength: 0)
            Image(systemName: voice.paused ? "pause.circle" : voice.muted ? "mic.slash" : "waveform.circle.fill")
                .font(.system(size: 80)).foregroundStyle(.mint)
            Text(voice.failure == nil ? (voice.paused ? "Paused" : voice.status) : "Call stopped")
                .font(.largeTitle.bold())
            if let error = voice.failure {
                Text(error).multilineTextAlignment(.center)
                Spacer()
            } else {
                Text(voice.output).font(.subheadline).foregroundStyle(.secondary)
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if !voice.transcript.isEmpty {
                            Text(voice.transcript).foregroundStyle(.secondary)
                        }
                        Text(voice.reply).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                if voice.paused {
                    if voice.interrupted { Text("Something else is using the audio") }
                    Button("Resume Call") { voice.resume() }.buttonStyle(.borderedProminent)
                } else {
                    HStack(spacing: 26) {
                        Button { voice.toggleMute() } label: {
                            Label(voice.muted ? "Unmute" : "Mute", systemImage: voice.muted ? "mic.slash.fill" : "mic.fill")
                        }
                        Button { voice.toggleSpeaker() } label: {
                            Label(voice.speaker ? "Receiver" : "Speaker", systemImage: voice.speaker ? "phone.fill" : "speaker.wave.3.fill")
                        }
                        CallRoutePicker().frame(width: 44, height: 44)
                    }
                    .tint(.white).disabled(voice.output.isEmpty)
                }
            }
            Button(role: .destructive) {
                voice.end()
            } label: {
                Label(voice.failure == nil ? "End Call" : "Close", systemImage: "phone.down.fill")
                    .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 10)
            }
            .buttonStyle(.borderedProminent).tint(.red)
        }
        .padding(24)
        .background(Color(white: 0.07).ignoresSafeArea())
        .preferredColorScheme(.dark)
        .interactiveDismissDisabled()
        .onAppear { voice.start(origin: origin) }
        .onChange(of: voice.ended) { if $0 { close() } }
        .onDisappear { voice.end() }
    }
}
