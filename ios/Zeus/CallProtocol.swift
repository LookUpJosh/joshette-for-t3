import Foundation

/// One immutable clientId for the lifetime of a turn, including a lost POST response.
struct CallTurn {
    var id = UUID().uuidString
    let text: String
    var body: [String: String] {
        ["source": "voice", "channelId": "everything", "content": text, "clientId": id]
    }

    struct Message: Decodable {
        let id, role: String
        let clientId, source, content: String?
        let streaming, failed: Bool?
    }
    struct Snapshot: Decodable {
        struct Channels: Decodable { let everything: [Message]? }
        struct Settings: Decodable { let voicePauseMs: Double? }
        let messagesByChannel: Channels
        let settings: Settings?
    }
    struct Sentence: Decodable {
        let messageId, channelId, text: String
        let seq: Int
        let final: Bool
    }
    private(set) var replyID: String?
    private(set) var next = 0
    private(set) var finished = false
    private var fallback: String?
    private var missing = false
    /// Milliseconds of silence the user chose in Zeus, when this turn's snapshot says so.
    private(set) var pauseMs: Double?

    init(_ text: String) { self.text = text }

    // The service inserts the user message and voice assistant draft together, in order.
    // Never accept an unrelated voice reply or the last replay from a previous call.
    mutating func receive(_ event: String, _ data: Data) throws -> String? {
        guard !finished else { return nil }
        switch event {
        case "snapshot":
            let snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
            pauseMs = snapshot.settings?.voicePauseMs ?? pauseMs
            missing = true
            guard let list = snapshot.messagesByChannel.everything,
                  let i = list.firstIndex(where: { $0.clientId == id && $0.role == "user" && $0.source == "voice" })
            else { return nil }
            missing = false
            let rest = list[(i + 1)...].prefix { !($0.role == "user" && $0.source == "voice") }
            guard let reply = rest.first(where: { $0.role == "assistant" && $0.source == "voice" }) else {
                // Zeus answered with only a reaction, which removes the draft. Nothing to say.
                fallback = fallback ?? ""
                return nil
            }
            guard replyID == nil || replyID == reply.id else { return nil }
            replyID = reply.id
            fallback = nil
            if reply.streaming != true {
                fallback = reply.failed == true ? "Zeus couldn't complete this turn. Check the chat." : reply.content
            }
        case "voice_sentence":
            let line = try JSONDecoder().decode(Sentence.self, from: data)
            guard line.channelId == "everything", line.messageId == replyID else { return nil }
            if line.seq == 9999 && line.final {
                finished = true
            } else {
                guard line.seq >= next else { return nil }
                guard line.seq == next else { throw URLError(.networkConnectionLost) }
                next += 1
                finished = line.final
            }
            return line.text
        case "heartbeat":
            // A completed snapshot can precede the server's replay. Give it until
            // the first heartbeat. Never read a partly played reply from the top.
            if let fallback {
                finished = true
                return next == 0 || fallback.isEmpty ? fallback : "The rest of the reply is in the chat."
            }
            // Zeus restarted before it saved this turn.
            if missing && replyID == nil { throw CallFailure.forgotten }
        default: break
        }
        return nil
    }
}

enum CallFailure: LocalizedError {
    case message(String)
    /// The reply to an earlier turn is still being written. Nothing was saved, so the same turn can be sent again.
    case busy
    /// The server no longer has the turn. The same turn can be sent again.
    case forgotten
    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        case .busy: return "Zeus is still finishing the last reply. Try again in a minute."
        case .forgotten: return "Zeus lost this turn. Check the chat before repeating it."
        }
    }
}

/// Two things said in a call that are for the call itself. Same words as the web call's callOrders.ts.
enum CallOrder {
    case wait, end

    private static let lead = "^(?:(?:okay|ok|alright|all right|well|um|uh|oh|hey|zeus|actually|sorry|no|yeah|yes|cool|great|perfect|awesome|got it|sounds good|thanks|thank you|thanks a lot|thank you so much|that's all|that's it|that is all|that'll be all|i'm good|i'm done|we're done)\\s+)*"
    private static let unit = "(?:second|sec|moment|minute|min|bit)"
    private static let waits = "^(?:(?:please |just |now |zeus )*(?:hold on|hang on|hold up|wait|wait up|one \(unit)|(?:just )?a \(unit)|(?:give|gimme) me (?:a|one|just a) \(unit)|gimme a \(unit)|for a \(unit)|wait a \(unit)|let me think(?: about (?:it|that|this))?|i'm thinking|i need a \(unit)(?: to think)?|to think)(?: please| zeus)*\\s*)+$"
    private static let bye = "(?:goodbye|good bye|bye|bye bye|good night|goodnight|talk to you (?:later|soon|tomorrow)|talk (?:later|soon)|see you(?: (?:later|soon|tomorrow))?|see ya)"
    private static let ends = "^(?:(?:please |just |now |let's |you can |can you |could you |go ahead and |i'm going to |i'm gonna |i'll )*(?:hang up|end (?:the|this) call|end call|hang up the (?:call|phone))|\(bye))(?: (?:now|please|zeus|then|for now|thanks|thank you|\(bye)))*$"

    static func of(_ said: String) -> CallOrder? {
        func sub(_ text: String, _ pattern: String, _ with: String) -> String {
            text.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
        }
        let plain = sub(said.lowercased().replacingOccurrences(of: "’", with: "'"), "[^\\p{L}\\p{N}'\\s]", " ")
        let text = sub(plain, "\\s+", " ").trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty, text.count <= 80 else { return nil }
        let stripped = sub(text, lead, "")
        let rest = stripped.isEmpty ? text : stripped
        if rest.range(of: waits, options: .regularExpression) != nil { return .wait }
        return rest.range(of: ends, options: .regularExpression) != nil ? .end : nil
    }
}

/// What the recognizer made of the start chime, taken out. Real words that follow still count.
/// `fresh` while the chime has only just sounded: later, a lone "ping" or "bell" is an answer.
func withoutChime(_ heard: String, fresh: Bool) -> String {
    let all = "^(?:[\\s.,!?]|\\b(?:a?ding|dong|bing|bong|ping|pong|boop|beep|bell|gong|chimes?)\\b)+$"
    if fresh && heard.range(of: all, options: [.regularExpression, .caseInsensitive]) != nil { return "" }
    // Ahead of other words, only what nobody starts a sentence with. "Ping the server" and "Bing is down" stay whole.
    let lead = "^\\s*(?:(?:ding|dong|bong|boop)\\b[\\s.,!?]*)+"
    return heard.replacingOccurrences(of: lead, with: "", options: [.regularExpression, .caseInsensitive])
}

/// Lines as the server ends them, at \n only. Apple's `lines` also splits at U+2028, which JSON may hold as it is.
func eventLines<Bytes: AsyncSequence & Sendable>(_ bytes: Bytes) -> AsyncThrowingStream<String, Error> where Bytes.Element == UInt8 {
    AsyncThrowingStream { continuation in
        let reader = Task.detached {
            var line: [UInt8] = []
            do {
                for try await byte in bytes {
                    if byte == 10 {
                        continuation.yield(String(decoding: line, as: UTF8.self))
                        line.removeAll(keepingCapacity: true)
                    } else {
                        line.append(byte)
                    }
                }
                continuation.finish()
            } catch {
                continuation.finish(throwing: error)
            }
        }
        continuation.onTermination = { _ in reader.cancel() }
    }
}

/// On some iOS versions on-device recognition starts its text again after a breath.
/// Keep what was said before that, without repeating text it only revised.
struct SpokenWords {
    private(set) var text = ""
    private var earlier = ""
    private var current = ""
    private var closed = false

    /// Returns true when there are new words.
    mutating func hear(_ heard: String, segmentEnded: Bool) -> Bool {
        let heard = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !heard.isEmpty else { return false }
        if closed && !Self.continues(heard, current) {
            earlier = text
        }
        current = heard
        closed = segmentEnded
        let now = earlier.isEmpty ? heard : earlier + " " + heard
        defer { text = now }
        return Self.words(now) != Self.words(text)
    }

    /// Takes back what the running segment has put in. True when there was something.
    mutating func withdraw() -> Bool {
        guard !closed, !current.isEmpty else { return false }
        current = ""
        text = earlier
        return true
    }

    /// A new recognizer starts from nothing. What was said so far stays.
    mutating func restart() {
        earlier = text
        current = ""
        closed = false
    }

    private static func words(_ text: String) -> [String] {
        text.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" && $0 != "’" }.map(String.init)
    }
    private static func continues(_ new: String, _ old: String) -> Bool {
        let a = words(new), b = words(old), n = min(3, a.count, b.count)
        return a.count >= b.count && a.prefix(n) == b.prefix(n)
    }

    /// Seconds of silence that end a turn. As in the web call: what the user chose, and 1.5 more mid-sentence.
    func pause(_ usual: TimeInterval = 1.5) -> TimeInterval {
        let list = Self.words(text)
        guard let last = list.last else { return usual }
        let short: Set<String> = ["hi", "hey", "hello", "yes", "yeah", "yep", "no", "nope", "stop", "cancel", "thanks",
                                  "okay", "ok", "cool", "great", "perfect", "bye", "goodbye", "continue", "zeus",
                                  "thank you", "got it", "sounds good", "go ahead", "keep going", "never mind",
                                  "hold on", "hang on", "hang up", "end call", "wait", "hey zeus", "hi zeus"]
        if short.contains(list.joined(separator: " ")) { return min(1.25, usual) }
        let open: Set<String> = ["and", "but", "or", "so", "because", "the", "a", "an", "my", "your", "to", "of", "with",
                                 "for", "if", "when", "that", "then", "is", "are", "was", "about", "um", "uh", "like", "i"]
        return list.count <= 2 || open.contains(last) ? usual + 1.5 : usual
    }
}

/// Parts short enough for one speech request, split between sentences or words.
func speechPieces(_ text: String, limit: Int = 1400) -> [String] {
    var rest = Substring(text), out: [String] = []
    while rest.count > limit {
        let head = rest.prefix(limit)
        let stop = head.lastIndex(where: { ".!?\n".contains($0) }) ?? head.lastIndex(of: " ")
        let cut = stop.map { rest.index(after: $0) } ?? head.endIndex
        out.append(String(rest[..<cut]))
        rest = rest[cut...]
    }
    out.append(String(rest))
    return out.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
}

/// Two falling notes as a WAV: the call stopped. With the phone locked, nothing else says so.
func stoppedTone(rate: Int = 22_050) -> Data {
    var samples = Data()
    for (note, hz) in [440.0, 311.1].enumerated() {
        let count = rate * (note == 0 ? 22 : 34) / 100
        for i in 0..<count {
            let fade = min(1, Double(min(i, count - i)) / (Double(rate) * 0.02))
            let value = Int16(sin(2 * Double.pi * hz * Double(i) / Double(rate)) * fade * 9_000)
            withUnsafeBytes(of: value.littleEndian) { samples.append(contentsOf: $0) }
        }
    }
    var wav = Data()
    func add<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { wav.append(contentsOf: $0) } }
    wav.append(contentsOf: Array("RIFF".utf8)); add(UInt32(36 + samples.count))
    wav.append(contentsOf: Array("WAVEfmt ".utf8)); add(UInt32(16)); add(UInt16(1)); add(UInt16(1))
    add(UInt32(rate)); add(UInt32(rate * 2)); add(UInt16(2)); add(UInt16(16))
    wav.append(contentsOf: Array("data".utf8)); add(UInt32(samples.count))
    return wav + samples
}

/// Explicit cookie selection for the configured origin only. Never follow a redirect
/// with a session cookie, transcript or TTS request.
@MainActor
final class CallTransport: NSObject, URLSessionTaskDelegate {
    let origin: URL
    private let cookie: String
    private var closed = false
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 28 // SSE heartbeats every 20 seconds
        config.timeoutIntervalForResource = 600
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    init(origin: URL, cookies: [HTTPCookie]) throws {
        guard let host = origin.host?.lowercased(), let match = cookies.first(where: {
            ($0.name == "zeus_session" || $0.name == "joshette_session") &&
            $0.isHTTPOnly && $0.domain.lowercased() == host && $0.path == "/" &&
            (!$0.isSecure || origin.scheme == "https") && ($0.expiresDate ?? .distantFuture) > Date()
        }) else { throw CallFailure.message("Sign in to Zeus before starting a call.") }
        self.origin = origin
        cookie = "\(match.name)=\(match.value)"
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection newResponse: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func close() {
        closed = true
        session.invalidateAndCancel()
    }

    private func request(_ path: String, _ body: [String: String]? = nil) throws -> URLRequest {
        try Task.checkCancellation()
        // A closed URLSession does not throw. It ends the app.
        guard !closed else { throw CancellationError() }
        var req = URLRequest(url: origin.appendingPathComponent("api/" + path))
        req.setValue(cookie, forHTTPHeaderField: "Cookie")
        if let body {
            req.httpMethod = "POST"
            req.httpBody = try JSONEncoder().encode(body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.timeoutInterval = 12
        }
        return req
    }

    private func check(_ response: URLResponse) throws {
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: return
        case 401, 403: throw CallFailure.message("Sign in to Zeus again.")
        case 429, 502, 503, 504: throw URLError(.cannotConnectToHost)
        default: throw CallFailure.message("Zeus could not complete the call. Check the chat before repeating your request.")
        }
    }

    /// Writes where iOS says the call is playing into the Zeus voice log. Losing a line does not matter.
    func noteRoute(_ detail: String) { note("native-route", detail) }

    func note(_ event: String, _ detail: String) {
        guard let req = try? request("voice/event", ["event": event, "detail": detail]) else { return }
        session.dataTask(with: req).resume()
    }

    func send(_ turn: CallTurn) async throws {
        let (data, response) = try await session.data(for: request("chat", turn.body))
        if (response as? HTTPURLResponse)?.statusCode == 400,
           String(decoding: data, as: UTF8.self).contains("finishing a voice reply") { throw CallFailure.busy }
        try check(response)
        guard try JSONDecoder().decode([String: Bool].self, from: data)["accepted"] == true else {
            throw CallFailure.message("Zeus did not accept the turn.")
        }
    }

    func events() async throws -> (task: URLSessionTask, lines: AsyncThrowingStream<String, Error>) {
        let (bytes, response) = try await session.bytes(for: request("events"))
        do {
            try check(response)
            guard response.mimeType == "text/event-stream" else { throw URLError(.badServerResponse) }
            return (bytes.task, eventLines(bytes))
        } catch {
            bytes.task.cancel()
            throw error
        }
    }

    /// The user's own call-start sound. Empty when there is none, nil when Zeus could not be asked.
    func startSound() async -> Data? {
        guard var req = try? request("voice/start-sound") else { return nil }
        req.timeoutInterval = 6
        guard let (data, response) = try? await session.data(for: req),
              let status = (response as? HTTPURLResponse)?.statusCode else { return nil }
        if status == 204 { return Data() }
        return status == 200 && response.mimeType == "audio/mpeg" ? data : nil
    }

    func speech(_ text: String) async throws -> Data {
        // No voiceId: the server uses the voice and speed already chosen in Zeus, and the speech it has started on.
        let (data, response) = try await session.data(for: request("voice/tts", ["text": text]))
        // A refusal here is the speech service having a bad moment. The caller tries again.
        if (response as? HTTPURLResponse)?.statusCode == 400 { throw URLError(.badServerResponse) }
        try check(response)
        guard response.mimeType == "audio/mpeg", !data.isEmpty else { throw URLError(.badServerResponse) }
        return data
    }
}
