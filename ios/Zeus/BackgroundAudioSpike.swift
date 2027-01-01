import AVFoundation
import SwiftUI
import UIKit

/// Runs off `@MainActor` so Core Audio's real-time tap callback never inherits actor isolation
/// on Xcode 16 / iOS 18, and guarantees zero PCM samples ever leave the callback.
private enum AudioTapHelper {
    static func installRMSMonitor(
        on inputNode: AVAudioInputNode,
        onSample: @escaping @Sendable (_ duration: Double, _ rms: Float, _ timestamp: TimeInterval) -> Void
    ) {
        inputNode.installTap(onBus: 0, bufferSize: 2048, format: nil) { buffer, _ in
            let sampleRate = buffer.format.sampleRate
            let frameLength = Int(buffer.frameLength)
            guard sampleRate > 0, frameLength > 0 else { return }

            var rms: Float = 0
            if let channelData = buffer.floatChannelData?[0] {
                var sumSquares: Float = 0
                for index in 0..<frameLength {
                    let sample = channelData[index]
                    sumSquares += sample * sample
                }
                rms = sqrtf(sumSquares / Float(frameLength))
            }

            let duration = Double(frameLength) / sampleRate
            let timestamp = Date().timeIntervalSinceReferenceDate
            onSample(duration, rms, timestamp)
        }
    }
}

/// Synthesizes a short in-memory chime buffer and schedules playback off `@MainActor`.
private enum AudioPlaybackHelper {
    static func makeChimeBuffer() -> AVAudioPCMBuffer? {
        let sampleRate = 44_100.0
        guard let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1) else {
            return nil
        }

        let durationSeconds = 0.28
        let frameCount = AVAudioFrameCount(sampleRate * durationSeconds)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount),
              let samples = buffer.floatChannelData?[0] else {
            return nil
        }

        buffer.frameLength = frameCount
        let total = Int(frameCount)
        let half = total / 2
        let fadeSamples = max(1, Int(sampleRate * 0.015))
        let amplitude: Float = 0.18
        let twoPi = 2.0 * Double.pi

        for i in 0..<total {
            let t = Double(i) / sampleRate
            let freq = i < half ? 523.25 : 659.25 // Soft C5 -> E5 two-note chime
            var envelope: Float = 1.0
            if i < fadeSamples {
                envelope = Float(i) / Float(fadeSamples)
            } else if i >= total - fadeSamples {
                envelope = Float(total - i) / Float(fadeSamples)
            }
            samples[i] = Float(sin(twoPi * freq * t)) * amplitude * envelope
        }

        return buffer
    }

    static func scheduleChime(
        on playerNode: AVAudioPlayerNode,
        buffer: AVAudioPCMBuffer,
        onPlayed: @escaping @Sendable () -> Void
    ) {
        playerNode.scheduleBuffer(
            buffer,
            at: nil,
            options: [],
            completionCallbackType: .dataPlayedBack
        ) { _ in
            onPlayed()
        }
    }
}

enum BackgroundAudioSpikeVerdict: Equatable {
    case passed
    case incomplete
    case failed

    var title: String {
        switch self {
        case .passed: return "PASS"
        case .incomplete: return "INCOMPLETE"
        case .failed: return "FAIL"
        }
    }

    var systemImage: String {
        switch self {
        case .passed: return "checkmark.circle.fill"
        case .incomplete: return "exclamationmark.triangle.fill"
        case .failed: return "xmark.octagon.fill"
        }
    }

    var tintColor: Color {
        switch self {
        case .passed: return .green
        case .incomplete: return .orange
        case .failed: return .red
        }
    }
}

struct BackgroundAudioSpikeEvent: Identifiable {
    let id = UUID()
    let elapsedSeconds: Double
    let message: String
}

struct BackgroundAudioSpikeReport {
    let verdict: BackgroundAudioSpikeVerdict
    let headline: String
    let detailNote: String
    let stopReason: String
    let totalDurationSeconds: Double
    let lockedDurationSeconds: Double
    let lockedCapturedSeconds: Double
    let lockedNonZeroSeconds: Double
    let lockedSoundHeardSeconds: Double
    let peakLockedRMS: Float
    let maxLockedGapSeconds: Double
    let lockedGapCount: Int
    let chimesScheduledTotal: Int
    let chimesPlayedTotal: Int
    let chimesScheduledWhileLocked: Int
    let chimesPlayedWhileLocked: Int
    let interruptionCount: Int
    let routeChangeCount: Int
    let passcodeLockObserved: Bool
    let audioRouteSummary: String
    let errorMessage: String?
    let events: [BackgroundAudioSpikeEvent]

    var lockedCoveragePercent: Int {
        guard lockedDurationSeconds > 0.1 else { return 0 }
        let ratio = min(1.0, lockedCapturedSeconds / lockedDurationSeconds)
        return Int((ratio * 100.0).rounded())
    }

    var lockedNonZeroCoveragePercent: Int {
        guard lockedDurationSeconds > 0.1 else { return 0 }
        let ratio = min(1.0, lockedNonZeroSeconds / lockedDurationSeconds)
        return Int((ratio * 100.0).rounded())
    }

    var plainTextSummary: String {
        var lines: [String] = [
            "Zeus 2-Minute Locked-Screen Mic Test: \(verdict.title)",
            headline,
            "Stop reason: \(stopReason)",
            String(format: "Total time: %.1fs", totalDurationSeconds),
            String(format: "Time while locked: %.1fs", lockedDurationSeconds),
            String(format: "Mic captured while locked: %.1fs (%d%%)", lockedCapturedSeconds, lockedCoveragePercent),
            String(format: "Live non-zero mic while locked: %.1fs (%d%%)", lockedNonZeroSeconds, lockedNonZeroCoveragePercent),
            String(format: "Sound heard while locked: %.1fs (peak %.0f%%)", lockedSoundHeardSeconds, min(100.0, Double(peakLockedRMS) * 400.0)),
            "Audio chimes played while locked: \(chimesPlayedWhileLocked)/\(chimesScheduledWhileLocked) (total \(chimesPlayedTotal)/\(chimesScheduledTotal))",
            String(format: "Longest gap while locked: %.2fs (%d gaps > 1.5s)", maxLockedGapSeconds, lockedGapCount),
            "Interruptions: \(interruptionCount), Route changes: \(routeChangeCount)",
            "Passcode lock event seen: \(passcodeLockObserved ? "Yes" : "No")",
            "Audio route: \(audioRouteSummary)",
            "Privacy: Local-only (no audio saved or sent)"
        ]
        if let errorMessage, !errorMessage.isEmpty {
            lines.append("Error: \(errorMessage)")
        }
        if !detailNote.isEmpty {
            lines.append("Note: \(detailNote)")
        }
        return lines.joined(separator: "\n")
    }
}

/// Self-contained 2-minute native audio spike verifying locked-screen mic capture + playback.
/// Never saves audio to disk, never uploads audio, and never touches `AVAudioSession` until
/// the user explicitly taps Start. Always deactivates `AVAudioSession` cleanly on stop.
@MainActor
final class BackgroundAudioSpikeController: ObservableObject {
    static let targetDurationSeconds: TimeInterval = 120.0
    static let chimeIntervalSeconds: TimeInterval = 20.0
    static let soundThresholdRMS: Float = 0.012
    static let nonZeroThresholdRMS: Float = 0.00001
    static let gapFlagThresholdSeconds: TimeInterval = 1.5
    static let maxAllowedLockedGapSeconds: TimeInterval = 2.0
    static let minTotalSecondsForPass: TimeInterval = 90.0
    static let minLockedSecondsForPass: TimeInterval = 60.0

    @Published private(set) var isStarting = false
    @Published private(set) var isRunning = false
    @Published private(set) var elapsedSeconds: Double = 0
    @Published private(set) var liveMeterLevel: Double = 0
    @Published private(set) var liveChimesPlayed: Int = 0
    @Published private(set) var liveRouteSummary: String = "Default"
    @Published private(set) var permissionError: String?
    @Published private(set) var lastReport: BackgroundAudioSpikeReport?

    private var engine: AVAudioEngine?
    private var playerNode: AVAudioPlayerNode?
    private var chimeBuffer: AVAudioPCMBuffer?
    private var tickTimer: DispatchSourceTimer?
    private var startTask: Task<Void, Never>?
    private var observerTokens: [NSObjectProtocol] = []
    private var isTapInstalled = false
    private var isInterrupted = false

    // Per-run wall-clock & metrics state (in-memory numbers only; zero audio stored).
    private var runID = UUID()
    private var startTimestamp: TimeInterval = 0
    private var nextChimeElapsed: TimeInterval = 0
    private var lastUIUpdateTimestamp: TimeInterval = 0
    private var lastChimeScheduledTimestamp: TimeInterval = 0

    private var isInBackground = false
    private var isProtectedDataUnavailable = false
    private var passcodeLockObserved = false
    private var currentLockStart: TimeInterval?
    private var lastLockedActivityTimestamp: TimeInterval?

    private var accumulatedLockedSeconds: Double = 0
    private var lockedCapturedSeconds: Double = 0
    private var lockedNonZeroSeconds: Double = 0
    private var lockedSoundHeardSeconds: Double = 0
    private var peakLockedRMS: Float = 0
    private var maxLockedGapSeconds: Double = 0
    private var lockedGapCount = 0

    private var chimesScheduledTotal = 0
    private var chimesPlayedTotal = 0
    private var chimesScheduledWhileLocked = 0
    private var chimesPlayedWhileLocked = 0
    private var interruptionCount = 0
    private var routeChangeCount = 0
    private var errorMessage: String?
    private var events: [BackgroundAudioSpikeEvent] = []

    private var isCurrentlyLocked: Bool {
        isInBackground || isProtectedDataUnavailable
    }

    var remainingSeconds: Double {
        max(0, Self.targetDurationSeconds - elapsedSeconds)
    }

    var progressFraction: Double {
        min(1.0, max(0.0, elapsedSeconds / Self.targetDurationSeconds))
    }

    private static weak var owner: BackgroundAudioSpikeController?
    static var active: Bool { owner?.isStarting == true || owner?.isRunning == true }

    func start() {
        guard !isRunning, !isStarting else { return }
        guard !Self.active, !NativeVoiceEngine.active else {
            permissionError = "End the active call or mic test first."
            return
        }
        Self.owner = self
        permissionError = nil
        isStarting = true

        startTask = Task { @MainActor [weak self] in
            guard let self else { return }
            let granted = await self.requestMicrophonePermission()
            self.startTask = nil
            guard !Task.isCancelled, self.isStarting else {
                self.isStarting = false
                return
            }
            guard granted else {
                self.isStarting = false
                self.permissionError = "Microphone access is turned off. Open iPhone Settings -> Zeus -> Microphone, turn it On, and try again."
                return
            }
            self.beginAudioSessionAndEngine()
        }
    }

    func stop(reason: String = "Stopped manually") {
        startTask?.cancel()
        startTask = nil
        isStarting = false
        guard isRunning else { return }
        finalizeRun(reason: reason, at: Date().timeIntervalSinceReferenceDate)
    }

    func stopIfRunning(reason: String) {
        startTask?.cancel()
        startTask = nil
        isStarting = false
        if isRunning {
            stop(reason: reason)
        }
    }

    private func requestMicrophonePermission() async -> Bool {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted:
                return true
            case .denied:
                return false
            case .undetermined:
                return await AVAudioApplication.requestRecordPermission()
            @unknown default:
                return false
            }
        } else {
            let session = AVAudioSession.sharedInstance()
            switch session.recordPermission {
            case .granted:
                return true
            case .denied:
                return false
            case .undetermined:
                return await withCheckedContinuation { continuation in
                    session.requestRecordPermission { granted in
                        continuation.resume(returning: granted)
                    }
                }
            @unknown default:
                return false
            }
        }
    }

    private func resetRunState(now: TimeInterval) {
        runID = UUID()
        isInterrupted = false
        startTimestamp = now
        nextChimeElapsed = Self.chimeIntervalSeconds
        lastUIUpdateTimestamp = now
        lastChimeScheduledTimestamp = 0

        isInBackground = (UIApplication.shared.applicationState == .background)
        isProtectedDataUnavailable = false
        passcodeLockObserved = false
        currentLockStart = isCurrentlyLocked ? now : nil
        lastLockedActivityTimestamp = isCurrentlyLocked ? now : nil

        accumulatedLockedSeconds = 0
        lockedCapturedSeconds = 0
        lockedNonZeroSeconds = 0
        lockedSoundHeardSeconds = 0
        peakLockedRMS = 0
        maxLockedGapSeconds = 0
        lockedGapCount = 0

        chimesScheduledTotal = 0
        chimesPlayedTotal = 0
        chimesScheduledWhileLocked = 0
        chimesPlayedWhileLocked = 0
        interruptionCount = 0
        routeChangeCount = 0
        errorMessage = nil
        events = []

        elapsedSeconds = 0
        liveMeterLevel = 0
        liveChimesPlayed = 0
        lastReport = nil
    }

    private func beginAudioSessionAndEngine() {
        let now = Date().timeIntervalSinceReferenceDate
        resetRunState(now: now)

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(
                .playAndRecord,
                mode: .voiceChat,
                options: [.defaultToSpeaker, .allowBluetooth]
            )
            try session.setActive(true)
        } catch {
            isStarting = false
            permissionError = "Couldn't start iOS audio session: \(error.localizedDescription)"
            return
        }

        guard let chime = AudioPlaybackHelper.makeChimeBuffer() else {
            try? session.setActive(false, options: [.notifyOthersOnDeactivation])
            isStarting = false
            permissionError = "Couldn't prepare test playback chime."
            return
        }

        let newEngine = AVAudioEngine()
        let newPlayer = AVAudioPlayerNode()
        newEngine.attach(newPlayer)
        newEngine.connect(newPlayer, to: newEngine.mainMixerNode, format: chime.format)

        let inputNode = newEngine.inputNode
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
            try? session.setActive(false, options: [.notifyOthersOnDeactivation])
            isStarting = false
            permissionError = "No active microphone input format was available on this device."
            return
        }

        let activeRunID = runID
        AudioTapHelper.installRMSMonitor(on: inputNode) { [weak self] duration, rms, timestamp in
            DispatchQueue.main.async {
                self?.handleMicSample(runID: activeRunID, duration: duration, rms: rms, timestamp: timestamp)
            }
        }
        isTapInstalled = true

        do {
            newEngine.prepare()
            try newEngine.start()
            newPlayer.play()
        } catch {
            inputNode.removeTap(onBus: 0)
            isTapInstalled = false
            newEngine.stop()
            try? session.setActive(false, options: [.notifyOthersOnDeactivation])
            isStarting = false
            permissionError = "Couldn't start audio engine: \(error.localizedDescription)"
            return
        }

        engine = newEngine
        playerNode = newPlayer
        chimeBuffer = chime
        liveRouteSummary = describeCurrentRoute(session)
        isStarting = false
        isRunning = true

        appendEvent("Started 2-minute mic & playback test (\(liveRouteSummary))", at: now)
        registerObservers(for: newEngine)
        startTickTimer()

        // Play one immediate chime while unlocked so the user confirms speaker/headset output right away.
        playScheduledChime(at: now, label: "Start chime")
    }

    private func registerObservers(for audioEngine: AVAudioEngine) {
        removeObservers()
        let center = NotificationCenter.default

        observerTokens.append(
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                let now = Date().timeIntervalSinceReferenceDate
                DispatchQueue.main.async {
                    self?.handleBackgroundChanged(inBackground: true, at: now)
                }
            }
        )

        observerTokens.append(
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                let now = Date().timeIntervalSinceReferenceDate
                DispatchQueue.main.async {
                    self?.handleBackgroundChanged(inBackground: false, at: now)
                }
            }
        )

        observerTokens.append(
            center.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main) { [weak self] _ in
                let now = Date().timeIntervalSinceReferenceDate
                DispatchQueue.main.async {
                    self?.handleProtectedDataChanged(unavailable: true, at: now)
                }
            }
        )

        observerTokens.append(
            center.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { [weak self] _ in
                let now = Date().timeIntervalSinceReferenceDate
                DispatchQueue.main.async {
                    self?.handleProtectedDataChanged(unavailable: false, at: now)
                }
            }
        )

        observerTokens.append(
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] notification in
                let now = Date().timeIntervalSinceReferenceDate
                let typeRaw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                let optionsRaw = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
                DispatchQueue.main.async {
                    self?.handleInterruption(typeRaw: typeRaw, optionsRaw: optionsRaw, at: now)
                }
            }
        )

        observerTokens.append(
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] notification in
                let now = Date().timeIntervalSinceReferenceDate
                let reasonRaw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
                DispatchQueue.main.async {
                    self?.handleRouteChange(reasonRaw: reasonRaw, at: now)
                }
            }
        )

        observerTokens.append(
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
                let now = Date().timeIntervalSinceReferenceDate
                DispatchQueue.main.async {
                    self?.handleMediaServicesReset(at: now)
                }
            }
        )

        observerTokens.append(
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: audioEngine, queue: .main) { [weak self] _ in
                let now = Date().timeIntervalSinceReferenceDate
                DispatchQueue.main.async {
                    self?.handleEngineConfigurationChange(at: now)
                }
            }
        )
    }

    private func removeObservers() {
        let center = NotificationCenter.default
        for token in observerTokens {
            center.removeObserver(token)
        }
        observerTokens.removeAll()
    }

    private func startTickTimer() {
        tickTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + 1.0, repeating: 1.0, leeway: .milliseconds(100))
        timer.setEventHandler { [weak self] in
            self?.handleTick()
        }
        timer.resume()
        tickTimer = timer
    }

    private func handleTick() {
        guard isRunning else { return }
        let now = Date().timeIntervalSinceReferenceDate
        let elapsed = max(0, now - startTimestamp)
        elapsedSeconds = elapsed

        if elapsed >= Self.targetDurationSeconds {
            finalizeRun(reason: "Completed 2-minute test", at: now)
            return
        }

        if elapsed >= nextChimeElapsed && nextChimeElapsed < Self.targetDurationSeconds - 2.0 {
            let chimeMark = Int(elapsed.rounded())
            while nextChimeElapsed <= elapsed {
                nextChimeElapsed += Self.chimeIntervalSeconds
            }
            playScheduledChime(at: now, label: "Chime at \(chimeMark)s")
        }
    }

    private func playScheduledChime(at now: TimeInterval, label: String) {
        guard isRunning, let engine, let playerNode, let chimeBuffer else { return }

        let scheduledWhileLocked = isCurrentlyLocked
        let activeRunID = runID
        chimesScheduledTotal += 1
        if scheduledWhileLocked {
            chimesScheduledWhileLocked += 1
        }

        if isInterrupted {
            appendEvent("\(label) skipped (audio interrupted)", at: now)
            return
        }

        if !engine.isRunning {
            do {
                engine.prepare()
                try engine.start()
            } catch {
                appendEvent("\(label) could not start audio engine: \(error.localizedDescription)", at: now)
                return
            }
        }

        guard engine.isRunning else {
            appendEvent("\(label) skipped (audio engine stopped)", at: now)
            return
        }

        if !playerNode.isPlaying {
            playerNode.play()
        }
        lastChimeScheduledTimestamp = now

        AudioPlaybackHelper.scheduleChime(on: playerNode, buffer: chimeBuffer) { [weak self] in
            let completedAt = Date().timeIntervalSinceReferenceDate
            DispatchQueue.main.async {
                self?.handleChimePlayed(
                    runID: activeRunID,
                    scheduledWhileLocked: scheduledWhileLocked,
                    label: label,
                    at: completedAt
                )
            }
        }
    }

    private func handleChimePlayed(runID: UUID, scheduledWhileLocked: Bool, label: String, at now: TimeInterval) {
        guard isRunning, self.runID == runID else { return }
        chimesPlayedTotal += 1
        liveChimesPlayed = chimesPlayedTotal
        let countedAsLocked = scheduledWhileLocked && isCurrentlyLocked
        if countedAsLocked {
            chimesPlayedWhileLocked += 1
        }
        let suffix = countedAsLocked ? " (while locked)" : " (while open)"
        appendEvent("\(label) played\(suffix)", at: now)
    }

    private func handleMicSample(runID: UUID, duration: Double, rms: Float, timestamp: TimeInterval) {
        guard isRunning, self.runID == runID else { return }

        let elapsed = max(0, timestamp - startTimestamp)
        if elapsed >= Self.targetDurationSeconds {
            elapsedSeconds = elapsed
            finalizeRun(reason: "Completed 2-minute test", at: timestamp)
            return
        }

        if isCurrentlyLocked {
            let reference = lastLockedActivityTimestamp ?? currentLockStart ?? timestamp
            let gap = max(0, timestamp - reference)
            if gap > maxLockedGapSeconds {
                maxLockedGapSeconds = gap
            }
            if gap > Self.gapFlagThresholdSeconds {
                lockedGapCount += 1
                appendEvent(String(format: "Capture gap while locked: %.1fs", gap), at: timestamp)
            }
            lastLockedActivityTimestamp = timestamp

            lockedCapturedSeconds += duration
            if rms > Self.nonZeroThresholdRMS {
                lockedNonZeroSeconds += duration
            }
            if rms > peakLockedRMS {
                peakLockedRMS = rms
            }
            // Ignore a brief window right around our own chime so playback does not inflate speech seconds.
            if timestamp - lastChimeScheduledTimestamp > 0.7 && rms >= Self.soundThresholdRMS {
                lockedSoundHeardSeconds += duration
            }
        }

        if timestamp - lastUIUpdateTimestamp >= 0.1 {
            lastUIUpdateTimestamp = timestamp
            elapsedSeconds = elapsed
            // Scale typical speaking RMS (~0.015 - 0.15) onto a clear 0...1 visual bar.
            liveMeterLevel = min(1.0, max(0.0, Double(rms) * 8.0))
        }
    }

    private func handleBackgroundChanged(inBackground: Bool, at now: TimeInterval) {
        guard isRunning else { return }
        let wasLocked = isCurrentlyLocked
        isInBackground = inBackground
        let nowLocked = isCurrentlyLocked

        if !wasLocked && nowLocked {
            beginLockedInterval(at: now, label: "Screen locked / entered background")
        } else if wasLocked && !nowLocked {
            endLockedInterval(at: now, label: "Returned to foreground / unlocked")
            if now - startTimestamp >= Self.targetDurationSeconds {
                finalizeRun(reason: "Completed 2-minute test", at: now)
            }
        }
    }

    private func handleProtectedDataChanged(unavailable: Bool, at now: TimeInterval) {
        guard isRunning else { return }
        let wasLocked = isCurrentlyLocked
        isProtectedDataUnavailable = unavailable
        if unavailable {
            passcodeLockObserved = true
        }
        let nowLocked = isCurrentlyLocked

        if !wasLocked && nowLocked {
            beginLockedInterval(at: now, label: "Device passcode lock engaged")
        } else if wasLocked && !nowLocked {
            endLockedInterval(at: now, label: "Device unlocked")
            if now - startTimestamp >= Self.targetDurationSeconds {
                finalizeRun(reason: "Completed 2-minute test", at: now)
            }
        } else if unavailable {
            appendEvent("Device passcode lock confirmed", at: now)
        }
    }

    private func beginLockedInterval(at now: TimeInterval, label: String) {
        currentLockStart = now
        lastLockedActivityTimestamp = now
        appendEvent(label, at: now)
    }

    private func endLockedInterval(at now: TimeInterval, label: String?) {
        guard let lockStart = currentLockStart else { return }
        let trailingGap = max(0, now - (lastLockedActivityTimestamp ?? lockStart))
        if trailingGap > maxLockedGapSeconds {
            maxLockedGapSeconds = trailingGap
        }
        if trailingGap > Self.gapFlagThresholdSeconds {
            lockedGapCount += 1
            appendEvent(String(format: "No mic audio for %.1fs before unlock/stop", trailingGap), at: now)
        }
        accumulatedLockedSeconds += max(0, now - lockStart)
        currentLockStart = nil
        lastLockedActivityTimestamp = nil
        if let label {
            appendEvent(label, at: now)
        }
    }

    private func handleInterruption(typeRaw: UInt?, optionsRaw: UInt?, at now: TimeInterval) {
        guard isRunning,
              let typeRaw,
              let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else {
            return
        }

        switch type {
        case .began:
            isInterrupted = true
            interruptionCount += 1
            appendEvent("Audio interrupted by iOS or another app", at: now)
        case .ended:
            isInterrupted = false
            let options = optionsRaw.map { AVAudioSession.InterruptionOptions(rawValue: $0) } ?? []
            if options.contains(.shouldResume) {
                do {
                    try AVAudioSession.sharedInstance().setActive(true)
                    try restartEngineAfterChange()
                    appendEvent("Audio interruption ended — resumed capture", at: now)
                } catch {
                    errorMessage = "Could not resume audio after interruption: \(error.localizedDescription)"
                    appendEvent("Audio interruption ended — resume failed", at: now)
                }
            } else {
                appendEvent("Audio interruption ended (no auto-resume flag)", at: now)
            }
        @unknown default:
            break
        }
    }

    private func handleRouteChange(reasonRaw: UInt?, at now: TimeInterval) {
        guard isRunning else { return }
        let reason = reasonRaw.flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
        if reason == .categoryChange {
            return
        }
        routeChangeCount += 1
        liveRouteSummary = describeCurrentRoute(AVAudioSession.sharedInstance())
        appendEvent("Audio route changed -> \(liveRouteSummary)", at: now)
    }

    private func handleEngineConfigurationChange(at now: TimeInterval) {
        guard isRunning else { return }
        if isInterrupted {
            appendEvent("Audio hardware changed during interruption (waiting to resume)", at: now)
            return
        }
        do {
            try restartEngineAfterChange()
            liveRouteSummary = describeCurrentRoute(AVAudioSession.sharedInstance())
            appendEvent("Audio hardware reconfigured — restarted (\(liveRouteSummary))", at: now)
        } catch {
            errorMessage = "Audio engine failed to restart after route change: \(error.localizedDescription)"
            appendEvent("Audio restart failed after route change", at: now)
        }
    }

    private func handleMediaServicesReset(at now: TimeInterval) {
        guard isRunning else { return }
        errorMessage = "iOS reset media services during the test."
        appendEvent("iOS reset media services", at: now)
        finalizeRun(reason: "iOS reset media services", at: now)
    }

    private func restartEngineAfterChange() throws {
        guard let engine, let playerNode else { return }
        if isTapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            isTapInstalled = false
        }
        let hwFormat = engine.inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
            throw NSError(
                domain: "com.zeusfort3.zeus.micTest",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "Microphone input became unavailable after route change."]
            )
        }

        let activeRunID = runID
        AudioTapHelper.installRMSMonitor(on: engine.inputNode) { [weak self] duration, rms, timestamp in
            DispatchQueue.main.async {
                self?.handleMicSample(runID: activeRunID, duration: duration, rms: rms, timestamp: timestamp)
            }
        }
        isTapInstalled = true

        if !engine.isRunning {
            engine.prepare()
            try engine.start()
        }
        if !playerNode.isPlaying {
            playerNode.play()
        }
    }

    private func finalizeRun(reason: String, at now: TimeInterval) {
        isRunning = false
        tickTimer?.cancel()
        tickTimer = nil
        removeObservers()

        if currentLockStart != nil {
            endLockedInterval(at: now, label: nil)
        }

        let routeSummary = describeCurrentRoute(AVAudioSession.sharedInstance())
        liveRouteSummary = routeSummary
        appendEvent(reason, at: now)

        if let engine {
            if isTapInstalled {
                engine.inputNode.removeTap(onBus: 0)
                isTapInstalled = false
            }
            playerNode?.stop()
            engine.stop()
        }
        engine = nil
        playerNode = nil
        chimeBuffer = nil
        liveMeterLevel = 0

        // Always release the iOS audio session cleanly so music/AirPlay/CarPlay resume normally.
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])

        let totalDuration = max(0, now - startTimestamp)
        elapsedSeconds = totalDuration

        let report = buildReport(
            stopReason: reason,
            totalDuration: totalDuration,
            routeSummary: routeSummary
        )
        lastReport = report
    }

    private func buildReport(
        stopReason: String,
        totalDuration: Double,
        routeSummary: String
    ) -> BackgroundAudioSpikeReport {
        let lockedDuration = accumulatedLockedSeconds
        let lockedCoverage = lockedDuration > 0.1 ? (lockedCapturedSeconds / lockedDuration) : 0
        let lockedNonZeroCoverage = lockedDuration > 0.1 ? (lockedNonZeroSeconds / lockedDuration) : 0

        let verdict: BackgroundAudioSpikeVerdict
        let headline: String
        let detailNote: String

        if let errorMessage, !errorMessage.isEmpty {
            verdict = .failed
            headline = "Audio capture ran into an error."
            detailNote = errorMessage
        } else if lockedDuration < Self.minLockedSecondsForPass || totalDuration < Self.minTotalSecondsForPass {
            verdict = .incomplete
            if lockedDuration < 5.0 {
                headline = "Phone was not locked long enough to verify background capture."
                detailNote = "Start the test, lock the screen right away, and leave it locked for ~2 minutes."
            } else {
                headline = String(format: "Stopped early (locked for %.0fs).", lockedDuration)
                detailNote = "For a full check, leave the phone locked until the 2-minute timer stops on its own."
            }
        } else if lockedNonZeroSeconds <= 0.1 {
            verdict = .failed
            headline = "Mic produced only silence / zeros while locked."
            detailNote = "iOS did not deliver live microphone audio while the screen was locked."
        } else if lockedNonZeroCoverage < 0.90 {
            verdict = .failed
            headline = String(format: "Mic went silent/muted while locked (live audio %.0f%% of locked time).", lockedNonZeroCoverage * 100.0)
            detailNote = "iOS kept delivering tap callbacks, but microphone audio dropped to digital zeros partway through lock."
        } else if maxLockedGapSeconds > Self.maxAllowedLockedGapSeconds || lockedCoverage < 0.90 {
            verdict = .failed
            headline = String(format: "Mic capture stalled while locked (longest gap %.1fs).", maxLockedGapSeconds)
            detailNote = "Background mic capture dropped or paused while the screen was locked."
        } else if chimesPlayedWhileLocked < 1
                    || (chimesScheduledWhileLocked >= 2 && chimesPlayedWhileLocked < chimesScheduledWhileLocked - 1) {
            verdict = .failed
            headline = "Playback stalled while locked (\(chimesPlayedWhileLocked) of \(chimesScheduledWhileLocked) chimes played)."
            detailNote = "Mic stayed on, but scheduled audio chimes did not reliably finish playing while locked."
        } else {
            verdict = .passed
            headline = "Mic capture and audio playback stayed active while locked."
            if lockedSoundHeardSeconds < 0.5 {
                detailNote = "Live non-zero mic audio streamed the whole time, though the room was quiet (no loud voice detected)."
            } else {
                detailNote = String(format: "Heard %.1fs of sound/speech and played %d chimes while locked with no capture gaps.", lockedSoundHeardSeconds, chimesPlayedWhileLocked)
            }
        }

        return BackgroundAudioSpikeReport(
            verdict: verdict,
            headline: headline,
            detailNote: detailNote,
            stopReason: stopReason,
            totalDurationSeconds: totalDuration,
            lockedDurationSeconds: lockedDuration,
            lockedCapturedSeconds: lockedCapturedSeconds,
            lockedNonZeroSeconds: lockedNonZeroSeconds,
            lockedSoundHeardSeconds: lockedSoundHeardSeconds,
            peakLockedRMS: peakLockedRMS,
            maxLockedGapSeconds: maxLockedGapSeconds,
            lockedGapCount: lockedGapCount,
            chimesScheduledTotal: chimesScheduledTotal,
            chimesPlayedTotal: chimesPlayedTotal,
            chimesScheduledWhileLocked: chimesScheduledWhileLocked,
            chimesPlayedWhileLocked: chimesPlayedWhileLocked,
            interruptionCount: interruptionCount,
            routeChangeCount: routeChangeCount,
            passcodeLockObserved: passcodeLockObserved,
            audioRouteSummary: routeSummary,
            errorMessage: errorMessage,
            events: events
        )
    }

    private func appendEvent(_ message: String, at timestamp: TimeInterval) {
        let elapsed = max(0, timestamp - startTimestamp)
        events.append(BackgroundAudioSpikeEvent(elapsedSeconds: elapsed, message: message))
        if events.count > 40 {
            events.removeFirst(events.count - 40)
        }
    }

    private func describeCurrentRoute(_ session: AVAudioSession) -> String {
        let inputName = session.currentRoute.inputs.first?.portName ?? "No Mic"
        let outputName = session.currentRoute.outputs.first?.portName ?? "No Output"
        return "\(inputName) -> \(outputName)"
    }
}

// MARK: - SwiftUI Test Screen

struct BackgroundAudioSpikeView: View {
    let onClose: () -> Void

    @StateObject private var controller = BackgroundAudioSpikeController()
    @State private var copiedSummary = false

    private let accentPurple = Color(red: 0.49, green: 0.23, blue: 0.78)

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    testBanner

                    if let permissionError = controller.permissionError {
                        errorCard(permissionError)
                    }

                    if controller.isRunning {
                        runningSection
                    } else if let report = controller.lastReport {
                        reportSection(report)
                    } else {
                        instructionsSection
                    }
                }
                .padding(20)
            }
            .navigationTitle("Locked-Screen Mic Test")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        controller.stopIfRunning(reason: "Closed test screen")
                        onClose()
                    }
                }
            }
            .interactiveDismissDisabled(controller.isRunning || controller.isStarting)
            .onDisappear {
                controller.stopIfRunning(reason: "Closed test screen")
            }
        }
    }

    private var testBanner: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "waveform.and.mic")
                .font(.title2)
                .foregroundStyle(accentPurple)

            VStack(alignment: .leading, spacing: 4) {
                Text("TEST ONLY — NOT CONNECTED TO LIVE CALLS")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(accentPurple)

                Text("Checks whether iOS keeps capturing your mic and playing soft chimes while the screen is locked for 2 minutes. Audio stays on your iPhone — nothing is saved or sent.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func errorCard(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(.red)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.primary)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.red.opacity(0.12))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var instructionsSection: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 10) {
                Text("How to run this 2-minute check")
                    .font(.headline)

                stepRow("1", "Tap Start 2-Minute Mic Test below (allow Microphone if iOS asks).")
                stepRow("2", "Confirm you hear the soft start chime and see the green level bar move when you talk.")
                stepRow("3", "Press the Side Button to lock your iPhone right away.")
                stepRow("4", "Say a short sentence every ~20 seconds while locked. You should hear a soft chime every 20 seconds.")
                stepRow("5", "After 2 minutes the test stops automatically. Unlock your iPhone to read or screenshot the result.")
            }

            Button {
                copiedSummary = false
                controller.start()
            } label: {
                HStack(spacing: 8) {
                    if controller.isStarting {
                        ProgressView()
                            .tint(.white)
                    } else {
                        Image(systemName: "mic.fill")
                    }
                    Text(controller.isStarting ? "Starting…" : "Start 2-Minute Mic Test")
                        .font(.headline)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 15)
            }
            .buttonStyle(.borderedProminent)
            .tint(accentPurple)
            .disabled(controller.isStarting)
        }
    }

    private var runningSection: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Test Running")
                        .font(.headline)
                    Spacer()
                    Text("\(formatClock(controller.remainingSeconds)) left")
                        .font(.title3.monospacedDigit().weight(.semibold))
                        .foregroundStyle(accentPurple)
                }

                ProgressView(value: controller.progressFraction)
                    .tint(accentPurple)

                Text("Auto-stops at 2:00 • Chimes played: \(controller.liveChimesPlayed) • \(controller.liveRouteSummary)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(16)
            .background(Color(.secondarySystemBackground))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            VStack(alignment: .leading, spacing: 8) {
                Text("Live Mic Level")
                    .font(.subheadline.weight(.medium))

                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(Color(.tertiarySystemFill))
                        Capsule()
                            .fill(Color.green)
                            .frame(width: max(8, geo.size.width * controller.liveMeterLevel))
                            .animation(.easeOut(duration: 0.1), value: controller.liveMeterLevel)
                    }
                }
                .frame(height: 16)

                Text("Lock your iPhone now, say something every ~20 seconds, and listen for the soft chime every 20 seconds.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(16)
            .background(Color(.secondarySystemBackground))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            Button(role: .destructive) {
                controller.stop(reason: "Stopped manually")
            } label: {
                Label("Stop Test", systemImage: "stop.fill")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 15)
            }
            .buttonStyle(.borderedProminent)
            .tint(.red)
        }
    }

    private func reportSection(_ report: BackgroundAudioSpikeReport) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: report.verdict.systemImage)
                    .font(.system(size: 32))
                    .foregroundStyle(report.verdict.tintColor)

                VStack(alignment: .leading, spacing: 4) {
                    Text(report.verdict.title)
                        .font(.title2.bold())
                        .foregroundStyle(report.verdict.tintColor)

                    Text(report.headline)
                        .font(.subheadline.weight(.semibold))

                    if !report.detailNote.isEmpty {
                        Text(report.detailNote)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(report.verdict.tintColor.opacity(0.12))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            VStack(spacing: 10) {
                metricRow("Total Test Time", formatSeconds(report.totalDurationSeconds))
                Divider()
                metricRow("Time While Locked", formatSeconds(report.lockedDurationSeconds))
                Divider()
                metricRow(
                    "Mic Captured While Locked",
                    "\(formatSeconds(report.lockedCapturedSeconds)) (\(report.lockedCoveragePercent)%)"
                )
                Divider()
                metricRow(
                    "Live Mic Signal While Locked",
                    "\(formatSeconds(report.lockedNonZeroSeconds)) (\(report.lockedNonZeroCoveragePercent)%)"
                )
                Divider()
                metricRow("Sound Heard While Locked", formatSeconds(report.lockedSoundHeardSeconds))
                Divider()
                metricRow(
                    "Chimes Played While Locked",
                    "\(report.chimesPlayedWhileLocked) / \(report.chimesScheduledWhileLocked) (total \(report.chimesPlayedTotal))"
                )
                Divider()
                metricRow(
                    "Longest Gap While Locked",
                    report.lockedGapCount == 0
                        ? String(format: "%.2fs (none)", report.maxLockedGapSeconds)
                        : String(format: "%.1fs (%d gaps)", report.maxLockedGapSeconds, report.lockedGapCount)
                )
                Divider()
                metricRow("Interruptions", "\(report.interruptionCount)")
                Divider()
                metricRow("Audio Route", report.audioRouteSummary)
                Divider()
                metricRow("Audio Saved / Sent", "None (local only)")
            }
            .padding(16)
            .background(Color(.secondarySystemBackground))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            if !report.events.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Timeline")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)

                    ForEach(report.events.suffix(12)) { event in
                        HStack(alignment: .top, spacing: 8) {
                            Text(formatClock(event.elapsedSeconds))
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                                .frame(width: 44, alignment: .leading)
                            Text(event.message)
                                .font(.caption)
                                .foregroundStyle(.primary)
                        }
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemBackground))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }

            HStack(spacing: 12) {
                Button {
                    UIPasteboard.general.string = report.plainTextSummary
                    copiedSummary = true
                } label: {
                    Label(copiedSummary ? "Copied" : "Copy Summary", systemImage: copiedSummary ? "checkmark" : "doc.on.doc")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                }
                .buttonStyle(.bordered)

                Button {
                    copiedSummary = false
                    controller.start()
                } label: {
                    Label("Run Again", systemImage: "arrow.clockwise")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                }
                .buttonStyle(.borderedProminent)
                .tint(accentPurple)
            }
        }
    }

    private func stepRow(_ number: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(number)
                .font(.caption.bold())
                .foregroundStyle(.white)
                .frame(width: 22, height: 22)
                .background(accentPurple, in: Circle())
            Text(text)
                .font(.subheadline)
                .foregroundStyle(.primary)
        }
    }

    private func metricRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .multilineTextAlignment(.trailing)
        }
    }

    private func formatClock(_ seconds: Double) -> String {
        let clamped = max(0, Int(seconds.rounded(.down)))
        return String(format: "%02d:%02d", clamped / 60, clamped % 60)
    }

    private func formatSeconds(_ seconds: Double) -> String {
        if seconds >= 60 {
            let mins = Int(seconds) / 60
            let rem = seconds - Double(mins * 60)
            return String(format: "%dm %04.1fs", mins, rem)
        }
        return String(format: "%.1fs", seconds)
    }
}
