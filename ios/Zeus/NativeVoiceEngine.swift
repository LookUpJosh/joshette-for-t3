import AVFoundation
import Speech
import SwiftUI
import WebKit

// The input tap is a Core Audio callback. It must not inherit MainActor isolation.
// Stop feeding the recognizer before cancelling it and throughout reply playback.
private final class SpeechInput: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var lastBuffer = ProcessInfo.processInfo.systemUptime
    private var delivered = false

    func use(_ new: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock()
        request = new
        lock.unlock()
    }

    func install(_ node: AVAudioInputNode) {
        node.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
            guard let self, self.lock.try() else { return }
            defer { self.lock.unlock() }
            self.lastBuffer = ProcessInfo.processInfo.systemUptime
            if self.request != nil { self.delivered = true }
            self.request?.append(buffer)
        }
    }

    /// The mic has given the recognizer sound.
    var live: Bool {
        lock.lock()
        defer { lock.unlock() }
        return delivered
    }

    var stalled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return ProcessInfo.processInfo.systemUptime - lastBuffer > 3
    }
}

/// Typed words keep one id from the chat to the server, so that sending them again is still once.
struct TypedWords {
    let id = UUID().uuidString
    let text: String
}

/// A reply as it arrives. Reading goes on while earlier sentences are spoken.
@MainActor
private final class IncomingReply {
    final class Line {
        let text: String
        var audio: Task<Data, Error>?
        init(_ text: String) { self.text = text }
    }
    var turn: CallTurn
    var lines: [Line] = []
    var done = false
    var lost = false
    init(_ text: String, id: String?) {
        turn = CallTurn(text)
        if let id { turn.id = id }
    }
}

@MainActor
final class NativeVoiceEngine: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published private(set) var status = "Connecting"
    @Published private(set) var transcript = ""
    @Published private(set) var reply = ""
    @Published private(set) var output = ""
    @Published private(set) var muted = false
    @Published private(set) var paused = false
    @Published private(set) var failure: String?
    @Published private(set) var ended = false
    @Published private(set) var speaker = false

    private var call: Task<Void, Never>?
    private var recovery: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []
    private var transport: CallTransport?
    private var engine: AVAudioEngine?
    private var input = SpeechInput()
    private var ownsAudio = false
    @Published private(set) var interrupted = false
    private var preferSpeaker = true
    /// The user picked the loudspeaker while a headset or car was connected. iOS forgets that on a rebuild.
    private var forceSpeaker = false
    private var loggedRoute = ""
    private var routeLines = 0
    private var usualPause = 1.5
    private var player: AVAudioPlayer?
    /// Words typed in the chat during the call, waiting to be the next turn.
    private var typed: [TypedWords] = []
    private var sendingTyped: TypedWords?
    private var playbackDone = false
    private var recognition: SFSpeechRecognitionTask?
    private var generation = 0
    private var words = SpokenWords()
    private var changed = Date()
    private var stalls = 0
    private var pausedAt: TimeInterval?
    private var timePaused: TimeInterval = 0
    private var background = UIBackgroundTaskIdentifier.invalid
    private var final = false
    private var recognitionStopped = false
    /// Times for the one line about how the call started, in seconds since the tap.
    private var tapped: TimeInterval = 0
    private var allowedAt: TimeInterval?
    private var engineAt: TimeInterval?
    private var listeningAt: TimeInterval?
    private var startLogged = false
    /// The chime is still to be played. It is given up by anything that makes it late.
    private var chimePending = true
    private var chimeSound: Data?
    private var chimeLoad: Task<Void, Never>?
    private var chimePlayer: AVAudioPlayer?
    private var chimePlayedAt: TimeInterval?
    /// The recognition request that can have heard the chime.
    private var chimeHeardBy: Int?
    /// Kept while the app runs, so that only the first call has to fetch it.
    private static var chimes: [URL: Data] = [:]
    private var running: Bool { call != nil && !ended && failure == nil }

    // Multiple scenes must not acquire the same process-wide session.
    private static weak var owner: NativeVoiceEngine?
    static var active: Bool { owner != nil }
    private static var tone: AVAudioPlayer?

    /// Seconds of call time. A phone call in the middle must not use up the time allowed for a reply.
    private var clock: TimeInterval {
        let now = ProcessInfo.processInfo.systemUptime
        return now - timePaused - (pausedAt.map { now - $0 } ?? 0)
    }

    func start(origin: URL, tapped: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        guard call == nil, !ended, failure == nil else { return }
        guard Self.owner == nil, !BackgroundAudioSpikeController.active,
              UIApplication.shared.applicationState == .active else {
            failure = "Open Zeus and finish any other call first."
            return
        }
        Self.owner = self
        self.tapped = tapped
        call = Task {
            do {
                let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
                try Task.checkCancellation()
                let api = try CallTransport(origin: origin, cookies: cookies)
                transport = api
                loadChime(api)
                let mic = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
                    AVAudioSession.sharedInstance().requestRecordPermission { @Sendable granted in continuation.resume(returning: granted) }
                }
                try Task.checkCancellation()
                guard mic else { throw CallFailure.message("Allow microphone access in Settings for Zeus.") }
                let permission = await withCheckedContinuation { (continuation: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
                    SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status) }
                }
                try Task.checkCancellation()
                guard permission == .authorized else {
                    throw CallFailure.message("Allow Speech Recognition in Settings for Zeus.")
                }
                guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
                      recognizer.supportsOnDeviceRecognition else {
                    throw CallFailure.message("On-device English (US) speech recognition is unavailable on this phone.")
                }
                guard UIApplication.shared.applicationState != .background else {
                    throw CallFailure.message("Start the call while Zeus is open.")
                }
                allowedAt = since()
                try activate()
                observe()
                while true {
                    let spoken = try await listen(recognizer)
                    let text: String
                    var id: String?
                    if let spoken {
                        switch CallOrder.of(spoken) {
                        case .end:
                            stop(nil, tone: true)
                            return
                        case .wait: continue
                        case nil: text = spoken
                        }
                    } else {
                        // Typed words are a message, never a spoken command.
                        guard !typed.isEmpty else { continue }
                        let words = typed.removeFirst()
                        sendingTyped = words
                        text = words.text
                        id = words.id
                    }
                    try await converse(text, id, api)
                    try await Task.sleep(nanoseconds: 350_000_000) // let speaker echo decay
                }
            } catch {
                if !Task.isCancelled { stop(error.localizedDescription) }
            }
        }
    }

    func end() { stop(nil) }

    private func since() -> TimeInterval { ProcessInfo.processInfo.systemUptime - tapped }

    /// Fetched beside the rest of the start, which never waits for it.
    private func loadChime(_ api: CallTransport) {
        chimeSound = Self.chimes[api.origin]
        chimeLoad = Task { [weak self] in
            guard let data = await api.startSound(), !Task.isCancelled else { return }
            // No sound there, or none any more.
            let sound = data.isEmpty ? nil : data
            Self.chimes[api.origin] = sound
            self?.chimeSound = sound
        }
    }

    /// The chime says "you can talk now", so it waits for the mic to deliver, and is dropped when it would be late.
    private func greet() {
        if listeningAt == nil {
            guard input.live else { return }
            listeningAt = since()
        }
        guard !startLogged, let listening = listeningAt else { return }
        if chimePending && words.text.isEmpty && since() - listening < 1.5 {
            // Not here yet. The call is listening either way.
            guard let sound = chimeSound else { return }
            if let tone = try? AVAudioPlayer(data: sound) {
                tone.volume = 0.4
                if tone.play() {
                    chimePlayer = tone
                    chimePlayedAt = since()
                    chimeHeardBy = generation
                    Task {
                        try? await Task.sleep(nanoseconds: 500_000_000)
                        tone.setVolume(0, fadeDuration: 0.3)
                        try? await Task.sleep(nanoseconds: 300_000_000)
                        tone.stop()
                    }
                }
            }
        }
        chimePending = false
        logStart()
    }

    private func logStart() {
        guard !startLogged else { return }
        startLogged = true
        func ms(_ time: TimeInterval?) -> String { time.map { String(Int($0 * 1000)) } ?? "none" }
        // Times only, never words.
        transport?.note("native-start", "build=\(appBuild) allowed=\(ms(allowedAt)) engine=\(ms(engineAt)) listening=\(ms(listeningAt)) chime=\(ms(chimePlayedAt))")
    }

    private func dropChime() {
        chimePending = false
        chimePlayer?.stop()
    }

    /// False when the call can no longer send them.
    func say(_ words: TypedWords) -> Bool {
        guard running else { return false }
        typed.append(words)
        objectWillChange.send()
        return true
    }

    /// Typed words waiting for the reply before them to finish.
    var queued: [String] { typed.map(\.text) }

    /// Hands over what the server never took, once.
    func takeUnsent() -> [TypedWords] {
        let all = (sendingTyped.map { [$0] } ?? []) + typed
        sendingTyped = nil
        typed = []
        return all
    }

    private func stop(_ error: String?, tone wanted: Bool = false) {
        call?.cancel()
        call = nil
        recovery?.cancel()
        recovery = nil
        chimeLoad?.cancel()
        dropChime()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
        transport?.close()
        transport = nil
        player?.delegate = nil
        player?.stop()
        player = nil
        stopEngine()
        if Self.owner === self { Self.owner = nil }
        if ownsAudio {
            ownsAudio = false
            if wanted || error != nil, !interrupted, let tone = try? AVAudioPlayer(data: stoppedTone()), tone.play() {
                Self.tone = tone
                Task {
                    try? await Task.sleep(nanoseconds: 800_000_000)
                    Self.release()
                }
            } else {
                Self.release()
            }
        }
        endBackgroundTask()
        failure = error
        ended = error == nil
    }

    /// iOS can refuse while audio is still winding down. Try again, or music never comes back.
    private static func release(_ tries: Int = 0) {
        tone?.stop()
        tone = nil
        guard owner == nil, !BackgroundAudioSpikeController.active else { return }
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(false, options: [.notifyOthersOnDeactivation])
            try? session.setCategory(.soloAmbient, mode: .default)
        } catch {
            guard tries < 10 else { return }
            Task {
                try? await Task.sleep(nanoseconds: 200_000_000)
                release(tries + 1)
            }
        }
    }

    private func activate() throws {
        let session = AVAudioSession.sharedInstance()
        try applyRoute()
        ownsAudio = true
        try session.setActive(true)
        var refused: Error?
        if forceSpeaker {
            do { try session.overrideOutputAudioPort(.speaker) } catch { refused = error }
        }
        // The same plain engine as the mic test that passed while locked, though that test ran in voiceChat
        // mode and this does not. Voice processing would also turn down Brian, and the recognizer hears
        // nothing while Brian speaks anyway.
        let graph = AVAudioEngine()
        let node = graph.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw CallFailure.message("No microphone input is available.")
        }
        input = SpeechInput()
        input.install(node)
        graph.prepare()
        do { try graph.start() } catch {
            node.removeTap(onBus: 0)
            throw error
        }
        engine = graph
        if engineAt == nil { engineAt = since() }
        describeRoute()
        if let refused { noteRoute(session.currentRoute.outputs, refused) }
    }

    /// Not voiceChat: that mode is for phone-style calls, which belong on the earpiece, and nothing
    /// here uses voice processing. defaultToSpeaker stays on with the loudspeaker chosen, because iOS
    /// drops a port override at the next route change.
    private func applyRoute() throws {
        let session = AVAudioSession.sharedInstance()
        var options: AVAudioSession.CategoryOptions = [.allowBluetooth, .allowBluetoothA2DP]
        if preferSpeaker { options.insert(.defaultToSpeaker) }
        try session.setCategory(.playAndRecord, mode: .default, options: options)
    }

    private func stopEngine() {
        stopListening()
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        engine = nil
    }

    private func describeRoute() {
        let ports = AVAudioSession.sharedInstance().currentRoute.outputs
        speaker = ports.contains { $0.portType == .builtInSpeaker }
        output = ports.map(\.portName).joined(separator: ", ")
        noteRoute(ports)
    }

    private func noteRoute(_ ports: [AVAudioSessionPortDescription], _ error: Error? = nil) {
        // Port types only. Port names can be the name of someone's car or headphones.
        var line = "want=\(preferSpeaker ? "speaker" : "receiver") forced=\(forceSpeaker) out=\(ports.map(\.portType.rawValue).joined(separator: "+"))"
        if let error { line += " error=\((error as NSError).code)" }
        guard line != loggedRoute else { return }
        loggedRoute = line
        routeLines += 1
        // Each line is its own request, so two can arrive out of order. The number says which came first.
        transport?.noteRoute("build=\(appBuild) n=\(routeLines) \(line)")
    }

    func toggleSpeaker() {
        guard running, ownsAudio, !paused else { return }
        preferSpeaker = !speaker
        forceSpeaker = preferSpeaker
        var refused: Error?
        do {
            let session = AVAudioSession.sharedInstance()
            try applyRoute()
            if !preferSpeaker { try session.overrideOutputAudioPort(.none) }
            else if forceSpeaker { try session.overrideOutputAudioPort(.speaker) }
        } catch { refused = error /* The call goes on where it was. The label says where that is. */ }
        describeRoute()
        if let refused { noteRoute(AVAudioSession.sharedInstance().currentRoute.outputs, refused) }
    }

    func toggleMute() {
        muted.toggle()
        if muted {
            dropChime()
            stopListening()
            words = SpokenWords()
        }
    }

    private func observe() {
        let center = NotificationCenter.default
        func watch(_ name: Notification.Name, _ action: @escaping @MainActor (Notification) -> Void) {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { note in
                MainActor.assumeIsolated { action(note) }
            })
        }
        watch(AVAudioSession.interruptionNotification) { [weak self] note in
            guard let self, self.running,
                  let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let kind = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if kind == .began {
                self.interrupted = true
                self.dropChime()
                self.pause()
            } else {
                self.resume()
            }
        }
        watch(.AVAudioEngineConfigurationChange) { [weak self] note in
            guard let self, let graph = note.object as? AVAudioEngine, graph === self.engine,
                  !graph.isRunning else { return }
            self.rebuild()
        }
        watch(AVAudioSession.routeChangeNotification) { [weak self] note in
            guard let self, self.running else { return }
            self.describeRoute()
            // Another output was connected or picked since. That is the newer choice, also for the rebuild below.
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            let reason = raw.flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
            if !self.speaker, reason == .newDeviceAvailable || reason == .override { self.forceSpeaker = false }
            if self.engine?.isRunning == false { self.rebuild() }
        }
        watch(AVAudioSession.mediaServicesWereResetNotification) { [weak self] _ in
            self?.stop("iOS reset audio. Please start a new call.")
        }
        watch(UIApplication.didBecomeActiveNotification) { [weak self] _ in
            guard let self, self.running, self.ownsAudio else { return }
            // iOS does not always say that an interruption ended, and may refuse the mic until Zeus is open.
            if self.paused { self.resume() }
            else if self.input.stalled || self.engine?.isRunning == false { self.rebuild() }
        }
    }

    private func pause() {
        recovery?.cancel()
        if !paused {
            paused = true
            pausedAt = ProcessInfo.processInfo.systemUptime
        }
        player?.pause()
        stopEngine()
        beginBackgroundTask()
    }

    /// With no audio running iOS may suspend the app before audio is back.
    private func beginBackgroundTask() {
        if background == .invalid {
            background = UIApplication.shared.beginBackgroundTask(withName: "Call audio") { [weak self] in
                MainActor.assumeIsolated { self?.endBackgroundTask() }
            }
        }
    }

    private func endBackgroundTask() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    private func rebuild() {
        guard running, !paused else { return }
        pause()
        resume()
    }

    /// If iOS keeps refusing, the call stays paused. Opening Zeus or tapping Resume tries again.
    func resume() {
        guard running, paused else { return }
        recovery?.cancel()
        beginBackgroundTask()
        recovery = Task {
            for attempt in 0..<5 {
                try? await Task.sleep(nanoseconds: attempt == 0 ? 200_000_000 : 700_000_000)
                guard !Task.isCancelled, running else { return }
                do {
                    try activate()
                    if let player, !playbackDone { player.play() }
                    interrupted = false
                    paused = false
                    let away = pausedAt.map { ProcessInfo.processInfo.systemUptime - $0 } ?? 0
                    timePaused += away
                    pausedAt = nil
                    // Half a sentence survives a new route, not a phone call.
                    if away > 10 { words = SpokenWords() }
                    endBackgroundTask()
                    return
                } catch { stopEngine() }
            }
            endBackgroundTask()
        }
    }

    private func ready() async throws {
        try Task.checkCancellation()
        while paused { try await Task.sleep(nanoseconds: 150_000_000) }
    }

    private func stopListening() {
        generation += 1
        input.use(nil)
        recognition?.cancel()
        recognition = nil
    }

    /// What was said, or nil when typed words are waiting.
    private func listen(_ recognizer: SFSpeechRecognizer) async throws -> String? {
        var failures = 0
        words = SpokenWords()
        while true {
            try await ready()
            if !typed.isEmpty { return nil }
            if muted {
                status = "Muted"
                try await Task.sleep(nanoseconds: 150_000_000)
                continue
            }
            guard recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
                throw CallFailure.message("On-device recognition is unavailable. Check English dictation in Settings.")
            }
            status = "Listening"
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition = true
            request.shouldReportPartialResults = true
            request.taskHint = .dictation
            request.contextualStrings = ["Zeus", "T3 Code", "Tailscale"]
            final = false
            recognitionStopped = false
            words.restart()
            changed = Date()
            let started = Date()
            let token = generation
            // The request first: making the task can take a while, and the audio meanwhile belongs to it.
            input.use(request)
            if let played = chimePlayedAt, since() - played < 1 { chimeHeardBy = token }
            recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
                let text = result?.bestTranscription.formattedString
                let segmentEnded = result?.speechRecognitionMetadata != nil
                let complete = result?.isFinal == true
                let stopped = error != nil
                DispatchQueue.main.async {
                    guard let self, self.generation == token else { return }
                    if var text {
                        if self.chimeHeardBy == token, let played = self.chimePlayedAt {
                            let fresh = self.since() - played < 3
                            text = withoutChime(text, fresh: fresh)
                            // A first guess at the chime may have been some other word. This takes it back.
                            if fresh && text.isEmpty && self.words.withdraw() { self.transcript = self.words.text }
                        }
                        if self.words.hear(text, segmentEnded: segmentEnded) { self.changed = Date() }
                        if !self.words.text.isEmpty { self.transcript = self.words.text }
                    }
                    if complete { self.final = true }
                    if stopped { self.recognitionStopped = true }
                }
            }
            while token == generation {
                try await Task.sleep(nanoseconds: 100_000_000)
                guard token == generation else { break }
                greet()
                // Words half spoken are not dropped for typed ones.
                if !typed.isEmpty && words.text.isEmpty {
                    stopListening()
                    return nil
                }
                if input.stalled || engine?.isRunning == false {
                    stalls += 1
                    // A mic that stays silent after three restarts is not going to hear. Say so instead of "Listening".
                    if stalls > 3 { stalls = 0; pause() } else { rebuild() }
                    break
                }
                if Date().timeIntervalSince(started) > 8 { stalls = 0 }
                let text = words.text
                if !text.isEmpty && (final || recognitionStopped || Date().timeIntervalSince(changed) >= words.pause(usualPause)) {
                    stopListening()
                    return text
                }
                if recognitionStopped || final || (text.isEmpty && Date().timeIntervalSince(started) > 45) {
                    stopListening()
                    if Date().timeIntervalSince(started) < 3 { failures += 1 } else { failures = 0 }
                    if failures >= 3 { throw CallFailure.message("On-device recognition repeatedly stopped. Try again with Zeus open.") }
                    try await Task.sleep(nanoseconds: 250_000_000)
                    break
                }
            }
        }
    }

    private func converse(_ text: String, _ id: String?, _ api: CallTransport) async throws {
        let incoming = IncomingReply(text, id: id)
        // A turn is under way, typed perhaps before the mic was ever open. The start is over either way.
        chimePending = false
        logStart()
        reply = ""
        let reader = Task {
            defer { incoming.done = true }
            try await follow(incoming, api)
        }
        defer {
            reader.cancel()
            incoming.lines.forEach { $0.audio?.cancel() }
        }
        while true {
            try await ready()
            guard let line = incoming.lines.first else {
                if incoming.done {
                    try await reader.value
                    return
                }
                status = incoming.lost ? "Reconnecting" : "Thinking"
                try await Task.sleep(nanoseconds: 60_000_000)
                continue
            }
            prepare(incoming, api)
            guard let audio = line.audio else { continue }
            let data = try await audio.value
            try Task.checkCancellation()
            incoming.lines.removeFirst()
            try await play(data, line.text) { self.prepare(incoming, api) }
        }
    }

    /// Sends the turn and reads its reply to the end, through lost connections.
    private func follow(_ incoming: IncomingReply, _ api: CallTransport) async throws {
        var accepted = false
        var heard = clock
        var lostAt: TimeInterval?
        while !incoming.turn.finished {
            try Task.checkCancellation()
            do {
                if !accepted {
                    try await api.send(incoming.turn)
                    accepted = true
                    sendingTyped = nil
                }
                let stream = try await api.events()
                defer { stream.task.cancel() }
                lostAt = nil
                incoming.lost = false
                var event = ""
                for try await line in stream.lines {
                    // Zeus itself gives a turn five minutes.
                    if clock - heard > 330 {
                        throw CallFailure.message("The reply took too long. Check the chat.")
                    }
                    if line.hasPrefix("event: ") { event = String(line.dropFirst(7)) }
                    guard line.hasPrefix("data: ") else { continue }
                    if let said = try incoming.turn.receive(event, Data(line.dropFirst(6).utf8)), !said.isEmpty {
                        incoming.lines += speechPieces(said).map(IncomingReply.Line.init)
                        heard = clock
                    }
                    if let ms = incoming.turn.pauseMs { usualPause = min(4, max(0.8, ms / 1000)) }
                    if incoming.turn.finished { return }
                }
                throw URLError(.networkConnectionLost)
            } catch CallFailure.busy {
                guard clock - heard < 90 else { throw CallFailure.busy }
                try await Task.sleep(nanoseconds: 1_000_000_000)
            } catch CallFailure.forgotten {
                guard clock - heard < 330 else { throw CallFailure.forgotten }
                accepted = false
            } catch let error where error is URLError || error is DecodingError {
                try Task.checkCancellation()
                incoming.lost = true
                let since = lostAt ?? clock
                lostAt = since
                guard clock - since < 120, clock - heard < 330 else {
                    throw CallFailure.message("Lost contact with Zeus. Check Tailscale and the chat before trying again.")
                }
                try await Task.sleep(nanoseconds: 1_500_000_000)
            }
        }
    }

    /// Fetches the next two sentences while one is playing, so there is no gap between them.
    private func prepare(_ incoming: IncomingReply, _ api: CallTransport) {
        for line in incoming.lines.prefix(2) where line.audio == nil {
            let text = line.text
            line.audio = Task {
                let started = clock
                var refusals = 0
                while true {
                    do { return try await api.speech(text) } catch let error as URLError {
                        try Task.checkCancellation()
                        if error.code == .badServerResponse { refusals += 1 }
                        guard refusals < 4, clock - started < 120 else {
                            throw CallFailure.message("Brian's voice is not available right now. The reply is in the chat.")
                        }
                        try await Task.sleep(nanoseconds: 1_200_000_000)
                    }
                }
            }
        }
    }

    private func play(_ data: Data, _ text: String, meanwhile: () -> Void) async throws {
        let audio = try AVAudioPlayer(data: data)
        audio.delegate = self
        player = audio
        playbackDone = false
        defer { player = nil }
        reply += (reply.isEmpty ? "" : " ") + text
        var started = false
        var ticks = 0
        var still = 0
        while !playbackDone {
            try await ready()
            if audio.isPlaying {
                still = 0
            } else if started && audio.currentTime == 0 {
                // Finished. Normally iOS says so first.
                still += 1
                if still > 5 { break }
            } else if audio.play() {
                started = true
            }
            status = "Speaking"
            meanwhile()
            try await Task.sleep(nanoseconds: 100_000_000)
            ticks += 1
            if Double(ticks) > (audio.duration + 6) * 10 { break }
        }
        guard started || playbackDone else { throw CallFailure.message("Could not play Brian's reply. It is in the chat.") }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully: Bool) {
        Task { @MainActor [weak self] in
            guard let self, player === self.player else { return }
            self.playbackDone = true
        }
    }
}
