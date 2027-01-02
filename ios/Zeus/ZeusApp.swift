import AVFoundation
import Security
import SwiftUI
import UIKit

@MainActor
final class QuickActionBridge: ObservableObject {
    static let shared = QuickActionBridge()
    static let micTestType = "com.zeusfort3.zeus.micTest"

    @Published var pendingMicTest = false

    @discardableResult
    func handle(_ shortcutItem: UIApplicationShortcutItem) -> Bool {
        guard shortcutItem.type == Self.micTestType else { return false }
        pendingMicTest = true
        return true
    }
}

@MainActor
final class ZeusSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        if let shortcutItem = connectionOptions.shortcutItem {
            QuickActionBridge.shared.handle(shortcutItem)
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let handled = QuickActionBridge.shared.handle(shortcutItem)
        completionHandler(handled)
    }
}

@MainActor
final class ZeusAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if let shortcutItem = options.shortcutItem {
            QuickActionBridge.shared.handle(shortcutItem)
        }
        let configuration = UISceneConfiguration(
            name: nil,
            sessionRole: connectingSceneSession.role
        )
        if connectingSceneSession.role == .windowApplication {
            configuration.delegateClass = ZeusSceneDelegate.self
        }
        return configuration
    }
}

private enum ActiveAppSheet: String, Identifiable {
    case serverEditor
    case micTest
    case call

    var id: String { rawValue }
}

@main
struct ZeusApp: App {
    @UIApplicationDelegateAdaptor(ZeusAppDelegate.self) private var appDelegate
    @StateObject private var config = ServerConfigStore()
    @StateObject private var router = DeepLinkRouter()
    @ObservedObject private var quickActions = QuickActionBridge.shared
    @State private var activeSheet: ActiveAppSheet?
    @StateObject private var calls = CallHost()
    @State private var pendingSheetAfterDismiss: ActiveAppSheet?

    var body: some Scene {
        WindowGroup {
            Group {
                if let baseOrigin = config.baseOrigin {
                    WebShellContainerView(
                        baseOrigin: baseOrigin,
                        initialLoadURL: config.pendingInitialURL ?? baseOrigin,
                        saveNonce: config.saveNonce,
                        router: router,
                        calls: calls,
                        appSheetOpen: activeSheet != nil,
                        onCall: {
                            if activeSheet == nil { calls.start(origin: baseOrigin) { presentSheet(.call) } }
                        },
                        onFirstLoadCommitted: {
                            config.clearPendingInitialURL()
                        },
                        onChangeServerURL: {
                            presentSheet(.serverEditor)
                        }
                    )
                } else {
                    ServerOnboardingView(
                        config: config,
                        isEditingExisting: false,
                        onOpenMicTest: { presentSheet(.micTest) },
                        onDone: {}
                    )
                }
            }
            .sheet(item: $activeSheet, onDismiss: {
                if let next = pendingSheetAfterDismiss {
                    pendingSheetAfterDismiss = nil
                    activeSheet = next
                }
            }) { sheet in
                switch sheet {
                case .serverEditor:
                    ServerOnboardingView(
                        config: config,
                        isEditingExisting: true,
                        onOpenMicTest: { presentSheet(.micTest) },
                        onDone: { activeSheet = nil }
                    )
                case .micTest:
                    BackgroundAudioSpikeView(onClose: { activeSheet = nil })
                case .call:
                    if let voice = calls.voice {
                        NativeCallView(voice: voice) { activeSheet = nil }
                    }
                }
            }
            .onChange(of: config.baseOrigin) { origin in
                // A forgotten server takes its call with it.
                if origin == nil { calls.drop() }
            }
            .onOpenURL { url in
                router.handleIncomingURL(url)
            }
            .onAppear {
                consumePendingMicTestIfNeeded()
            }
            .onChange(of: quickActions.pendingMicTest) { _ in
                consumePendingMicTestIfNeeded()
            }
            .onChange(of: router.shouldOpenMicTest) { shouldOpen in
                if shouldOpen {
                    router.shouldOpenMicTest = false
                    presentSheet(.micTest)
                }
            }
            .onChange(of: router.shouldOpenServerSetup) { shouldOpen in
                if shouldOpen {
                    router.shouldOpenServerSetup = false
                    if config.baseOrigin != nil {
                        presentSheet(.serverEditor)
                    }
                }
            }
        }
    }

    private func presentSheet(_ sheet: ActiveAppSheet) {
        guard activeSheet != .call else { return }
        if activeSheet == nil || activeSheet == sheet {
            pendingSheetAfterDismiss = nil
            activeSheet = sheet
        } else {
            pendingSheetAfterDismiss = sheet
            activeSheet = nil
        }
    }

    private func consumePendingMicTestIfNeeded() {
        if quickActions.pendingMicTest {
            quickActions.pendingMicTest = false
            presentSheet(.micTest)
        }
    }
}

// MARK: - Keychain-Backed Server URL Store

/// Persists only the user's clean Zeus server origin (`scheme://host[:port]`) in iOS Keychain.
/// One-time pairing tokens (`#pair=...` / `?pair=...`) are kept strictly in memory for the
/// initial login load so Zeus can set its HttpOnly session cookie and scrub the URL.
@MainActor
final class ServerConfigStore: ObservableObject {
    @Published private(set) var baseOrigin: URL?
    @Published private(set) var pendingInitialURL: URL?
    @Published private(set) var saveNonce = 0

    private static let service = "com.zeusfort3.zeus.server"
    private static let account = "baseOrigin"

    init() {
        if let stored = Self.loadFromKeychain(),
           let normalized = Self.normalizeServerInput(stored) {
            self.baseOrigin = normalized.origin
        }
    }

    static func normalizeServerInput(_ raw: String) -> (origin: URL, initialURL: URL)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
            return nil
        }

        let withScheme = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
        guard var parsed = URLComponents(string: withScheme),
              let scheme = parsed.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = parsed.host?.trimmingCharacters(in: .whitespacesAndNewlines),
              !host.isEmpty else {
            return nil
        }

        parsed.scheme = scheme
        parsed.host = host
        guard let initialURL = parsed.url else { return nil }

        var originComponents = URLComponents()
        originComponents.scheme = scheme
        originComponents.host = host
        originComponents.port = parsed.port
        originComponents.path = "/"
        guard let originURL = originComponents.url else { return nil }

        return (originURL, initialURL)
    }

    @discardableResult
    func save(rawInput: String) -> Bool {
        guard let normalized = Self.normalizeServerInput(rawInput) else {
            return false
        }
        guard Self.saveToKeychain(normalized.origin.absoluteString) else {
            return false
        }
        pendingInitialURL = normalized.initialURL
        baseOrigin = normalized.origin
        saveNonce += 1
        return true
    }

    func clearPendingInitialURL() {
        pendingInitialURL = nil
    }

    func clear() {
        Self.deleteFromKeychain()
        pendingInitialURL = nil
        baseOrigin = nil
        saveNonce += 1
    }

    private static func loadFromKeychain() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else {
            return nil
        }
        return value
    }

    private static func saveToKeychain(_ value: String) -> Bool {
        guard let data = value.data(using: .utf8) else { return false }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]

        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]

        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return true
        }

        if updateStatus == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            return SecItemAdd(addQuery as CFDictionary, nil) == errSecSuccess
        }

        return false
    }

    private static func deleteFromKeychain() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }
}

// MARK: - First-Launch & Edit Server URL Onboarding

struct ServerOnboardingView: View {
    @ObservedObject var config: ServerConfigStore
    let isEditingExisting: Bool
    let onOpenMicTest: () -> Void
    let onDone: () -> Void

    @State private var urlText = ""
    @State private var errorMessage: String?
    @State private var showingScanner = false

    private let accentPurple = Color(red: 0.49, green: 0.23, blue: 0.78)

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 12) {
                            Image(systemName: "bolt.circle.fill")
                                .font(.system(size: 36))
                                .foregroundStyle(accentPurple)

                            VStack(alignment: .leading, spacing: 2) {
                                Text("Zeus")
                                    .font(.title.bold())
                                Text("Connect to your Zeus server")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }

                        Text("Paste your Tailscale HTTPS Zeus URL or scan your pairing QR code. Only the server address is saved in your iPhone Keychain.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text("Zeus Server URL")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.secondary)

                        TextField("https://your-host.your-tailnet.ts.net", text: $urlText)
                            .keyboardType(.URL)
                            .textContentType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled(true)
                            .submitLabel(.go)
                            .onSubmit { submit() }
                            .padding(14)
                            .background(Color(.secondarySystemBackground))
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                        if let errorMessage {
                            Text(errorMessage)
                                .font(.footnote)
                                .foregroundStyle(.red)
                        }
                    }

                    VStack(spacing: 12) {
                        Button(action: submit) {
                            Text(isEditingExisting ? "Save & Connect" : "Connect to Zeus")
                                .font(.headline)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(accentPurple)
                        .disabled(urlText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                        Button {
                            errorMessage = nil
                            showingScanner = true
                        } label: {
                            Label("Scan Pairing QR Code", systemImage: "qrcode.viewfinder")
                                .font(.subheadline.weight(.medium))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 12)
                        }
                        .buttonStyle(.bordered)
                    }

                    Divider()
                        .padding(.vertical, 4)

                    VStack(alignment: .leading, spacing: 8) {
                        Text("Test Tools (Not Connected to Live Calls)")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.secondary)

                        Button(action: onOpenMicTest) {
                            Label("Locked-Screen Mic Test (2 min)", systemImage: "waveform.and.mic")
                                .font(.subheadline.weight(.medium))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 12)
                        }
                        .buttonStyle(.bordered)
                    }

                    if isEditingExisting {
                        Divider()
                            .padding(.vertical, 4)

                        Button(role: .destructive) {
                            config.clear()
                            onDone()
                        } label: {
                            Text("Forget Saved Server")
                                .frame(maxWidth: .infinity)
                        }
                    }
                }
                .padding(24)
            }
            .navigationTitle(isEditingExisting ? "Server URL" : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if isEditingExisting {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", action: onDone)
                    }
                }
            }
            .onAppear {
                if urlText.isEmpty, let existing = config.baseOrigin?.absoluteString {
                    urlText = existing
                }
            }
            .sheet(isPresented: $showingScanner) {
                QRScannerSheet { scanned in
                    showingScanner = false
                    urlText = scanned
                    submit()
                } onCancel: {
                    showingScanner = false
                }
            }
        }
    }

    private func submit() {
        errorMessage = nil
        guard config.save(rawInput: urlText) else {
            errorMessage = "Enter a valid http:// or https:// Zeus URL (for example, https://your-pc.tailnet.ts.net)."
            return
        }
        onDone()
    }
}

// MARK: - Lightweight Video-Only QR Scanner (Zero Audio Session Usage)

private struct QRScannerSheet: View {
    let onScan: (String) -> Void
    let onCancel: () -> Void

    var body: some View {
        NavigationStack {
            QRCodeScannerView(onScan: onScan)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("Scan Pairing QR")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", action: onCancel)
                    }
                }
        }
    }
}

private struct QRCodeScannerView: UIViewControllerRepresentable {
    let onScan: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let vc = QRScannerViewController()
        vc.onScan = onScan
        return vc
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {
        uiViewController.onScan = onScan
    }
}

private final class QRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onScan: ((String) -> Void)?

    private let captureSession = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "com.zeusfort3.zeus.qrscanner")
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var didFinishScan = false
    private var isConfigured = false

    private let statusLabel: UILabel = {
        let label = UILabel()
        label.textColor = .secondaryLabel
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.numberOfLines = 0
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        return label
    }()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.addSubview(statusLabel)
        NSLayoutConstraint.activate([
            statusLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            statusLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            statusLabel.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
            statusLabel.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -24)
        ])
        checkCameraPermissionAndSetup()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopSession()
    }

    private func checkCameraPermissionAndSetup() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            configureSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.configureSession()
                    } else {
                        self?.statusLabel.text = "Camera access is turned off. Enable Camera for Zeus in iOS Settings or paste your server URL instead."
                    }
                }
            }
        default:
            statusLabel.text = "Camera access is turned off. Enable Camera for Zeus in iOS Settings or paste your server URL instead."
        }
    }

    private func configureSession() {
        guard !isConfigured else {
            startSession()
            return
        }

        // Video-only capture device: never touches iOS audio playback or routing.
        guard let videoDevice = AVCaptureDevice.default(for: .video),
              let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
              captureSession.canAddInput(videoInput) else {
            statusLabel.text = "No camera is available on this device. Paste your Zeus server URL instead."
            return
        }

        let metadataOutput = AVCaptureMetadataOutput()
        guard captureSession.canAddOutput(metadataOutput) else {
            statusLabel.text = "Unable to start QR scanner. Paste your Zeus server URL instead."
            return
        }

        captureSession.beginConfiguration()
        captureSession.automaticallyConfiguresApplicationAudioSession = false
        captureSession.addInput(videoInput)
        captureSession.addOutput(metadataOutput)
        guard metadataOutput.availableMetadataObjectTypes.contains(.qr) else {
            captureSession.removeOutput(metadataOutput)
            captureSession.removeInput(videoInput)
            captureSession.commitConfiguration()
            statusLabel.text = "QR scanning is not supported on this device. Paste your Zeus server URL instead."
            return
        }
        metadataOutput.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
        metadataOutput.metadataObjectTypes = [.qr]
        captureSession.commitConfiguration()

        let preview = AVCaptureVideoPreviewLayer(session: captureSession)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.insertSublayer(preview, at: 0)
        previewLayer = preview
        statusLabel.text = nil
        isConfigured = true
        startSession()
    }

    private func startSession() {
        let session = captureSession
        sessionQueue.async {
            if !session.isRunning {
                session.startRunning()
            }
        }
    }

    private func stopSession() {
        let session = captureSession
        sessionQueue.async {
            if session.isRunning {
                session.stopRunning()
            }
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !didFinishScan,
              let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              readable.type == .qr,
              let value = readable.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else {
            return
        }

        didFinishScan = true
        stopSession()
        onScan?(value)
    }
}
