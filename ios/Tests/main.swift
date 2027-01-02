import Foundation

func snapshot(_ turn: CallTurn, streaming: Bool = true) -> Data {
    Data("""
    {"messagesByChannel":{"everything":[
      {"id":"old","role":"assistant","source":"voice","content":"Old answer"},
      {"id":"user","role":"user","source":"voice","clientId":"\(turn.id)"},
      {"id":"reply","role":"assistant","source":"voice","streaming":\(streaming),"content":"Full answer"}
    ]}}
    """.utf8)
}

func sentence(_ seq: Int, id: String = "reply", final: Bool = false) -> Data {
    Data("""
    {"channelId":"everything","messageId":"\(id)","seq":\(seq),"text":"Line \(seq)","final":\(final)}
    """.utf8)
}

func check(_ actual: String?, _ expected: String?, line: UInt = #line) {
    precondition(actual == expected, "Unexpected line \(line)")
}

var turn = CallTurn("Hello")
precondition(turn.body == ["channelId":"everything","content":"Hello","clientId":turn.id,"source":"voice"])
check(try turn.receive("voice_sentence", sentence(0)), nil)
check(try turn.receive("snapshot", snapshot(turn)), nil)
check(try turn.receive("voice_sentence", sentence(0, id: "old")), nil)
check(try turn.receive("voice_sentence", sentence(0)), "Line 0")
// Reopening /events supplies a fresh snapshot followed by the whole last answer.
check(try turn.receive("snapshot", snapshot(turn, streaming: false)), nil)
check(try turn.receive("voice_sentence", sentence(0)), nil)
check(try turn.receive("voice_sentence", sentence(1, final: true)), "Line 1")
check(try turn.receive("voice_sentence", sentence(2)), nil)
precondition(turn.finished)

var next = CallTurn("Next")
precondition(next.id != turn.id)
check(try next.receive("snapshot", snapshot(turn)), nil)
check(try next.receive("voice_sentence", sentence(0)), nil)
check(try next.receive("snapshot", snapshot(next, streaming: false)), nil)
check(try next.receive("heartbeat", Data()), "Full answer")
precondition(next.finished)

// A missing middle sentence should trigger reconnect, not jump to the last
// sentence or advance the sequence counter. Replaying zero must stay silent.
var gap = CallTurn("What comes next?")
check(try gap.receive("snapshot", snapshot(gap)), nil)
check(try gap.receive("voice_sentence", sentence(0)), "Line 0")
do {
    _ = try gap.receive("voice_sentence", sentence(2, final: true))
    preconditionFailure("A missing sentence cannot be skipped")
} catch let error as URLError {
    precondition(error.code == .networkConnectionLost)
}
precondition(!gap.finished && gap.next == 1)
check(try gap.receive("voice_sentence", sentence(0)), nil)
check(try gap.receive("voice_sentence", sentence(1)), "Line 1")
check(try gap.receive("voice_sentence", sentence(2, final: true)), "Line 2")
precondition(gap.finished)

// The same id in another channel and a non-voice draft must never be spoken.
var foreign = CallTurn("Where did it go?")
let chatDraft = Data(String(decoding: snapshot(foreign), as: UTF8.self)
    .replacingOccurrences(of: #""id":"reply","role":"assistant","source":"voice""#,
                          with: #""id":"reply","role":"assistant","source":"chat""#).utf8)
check(try foreign.receive("snapshot", chatDraft), nil)
check(try foreign.receive("voice_sentence", sentence(0, final: true)), nil)
check(try foreign.receive("snapshot", snapshot(foreign)), nil)
let elsewhere = Data(String(decoding: sentence(0, final: true), as: UTF8.self)
    .replacingOccurrences(of: "everything", with: "another").utf8)
check(try foreign.receive("voice_sentence", elsewhere), nil)
precondition(!foreign.finished && foreign.next == 0)
check(try foreign.receive("voice_sentence", sentence(9999, final: true)), "Line 9999")
precondition(foreign.finished)

// Empty flush after a spoken line is a valid end. Never repeat the snapshot
// after the server has explicitly closed the stream.
var flush = CallTurn("Can you hear me?")
check(try flush.receive("snapshot", snapshot(flush, streaming: false)), nil)
check(try flush.receive("voice_sentence", sentence(0)), "Line 0")
let empty = Data(String(decoding: sentence(1, final: true), as: UTF8.self)
    .replacingOccurrences(of: "Line 1", with: "").utf8)
check(try flush.receive("voice_sentence", empty), "")
check(try flush.receive("heartbeat", Data()), nil)
precondition(flush.finished)

// Zeus answered with only a reaction: the draft is gone, so the turn ends in silence.
var reaction = CallTurn("Nice work")
check(try reaction.receive("snapshot", Data("""
{"messagesByChannel":{"everything":[{"id":"u","role":"user","source":"voice","clientId":"\(reaction.id)"}]}}
""".utf8)), nil)
check(try reaction.receive("heartbeat", Data()), "")
precondition(reaction.finished)

// Another message may land between the question and its reply, but the next turn's reply is never ours.
var between = CallTurn("Go on")
check(try between.receive("snapshot", Data("""
{"messagesByChannel":{"everything":[
  {"id":"u","role":"user","source":"voice","clientId":"\(between.id)"},
  {"id":"note","role":"assistant","source":"chat","content":"Note"},
  {"id":"reply","role":"assistant","source":"voice","streaming":true,"content":""}]}}
""".utf8)), nil)
check(try between.receive("voice_sentence", sentence(0, final: true)), "Line 0")
var later = CallTurn("First")
check(try later.receive("snapshot", Data("""
{"messagesByChannel":{"everything":[
  {"id":"u","role":"user","source":"voice","clientId":"\(later.id)"},
  {"id":"u2","role":"user","source":"voice","clientId":"other"},
  {"id":"reply","role":"assistant","source":"voice","streaming":false,"content":"Not yours"}]}}
""".utf8)), nil)
check(try later.receive("heartbeat", Data()), "")

// Recognition that starts its text again after a breath must not lose the first half.
var words = SpokenWords()
precondition(words.hear("remind me", segmentEnded: false))
precondition(words.hear("remind me tomorrow", segmentEnded: true))
precondition(words.hear("to call the bank", segmentEnded: false))
precondition(words.text == "remind me tomorrow to call the bank")
precondition(words.hear("to call the bank at nine", segmentEnded: true))
precondition(!words.hear("to call the bank at nine.", segmentEnded: true), "Punctuation is not new speech")
precondition(words.text == "remind me tomorrow to call the bank at nine.")
var whole = SpokenWords()
_ = whole.hear("what is the", segmentEnded: true)
precondition(whole.hear("what is the weather", segmentEnded: false))
precondition(whole.text == "what is the weather")
precondition(!whole.hear(" ", segmentEnded: true) && whole.text == "what is the weather")

func pause(_ text: String) -> Double {
    var words = SpokenWords()
    _ = words.hear(text, segmentEnded: false)
    return words.pause()
}
precondition(pause("yes") == 1.25 && pause("Thank you.") == 1.25)
precondition(pause("what is on my calendar today") == 1.5)
precondition(pause("send it to Sam and") == 3 && pause("remind me") == 3)

var slow = SpokenWords()
_ = slow.hear("what is on my calendar today", segmentEnded: false)
precondition(slow.pause(2.2) == 2.2 && slow.pause(0.8) == 0.8)

// A new recognizer in the middle of a sentence, as after a route change.
var carried = SpokenWords()
_ = carried.hear("remind me to call the bank", segmentEnded: false)
carried.restart()
precondition(carried.text == "remind me to call the bank")
precondition(carried.hear("tomorrow at nine", segmentEnded: false))
precondition(carried.text == "remind me to call the bank tomorrow at nine")

// The replay expired during a long phone call. Say so instead of going quiet.
var cut = CallTurn("Tell me everything")
check(try cut.receive("snapshot", snapshot(cut)), nil)
check(try cut.receive("voice_sentence", sentence(0)), "Line 0")
check(try cut.receive("heartbeat", Data()), nil)
check(try cut.receive("snapshot", snapshot(cut, streaming: false)), nil)
check(try cut.receive("heartbeat", Data()), "The rest of the reply is in the chat.")
precondition(cut.finished)

// Zeus restarted before it saved the turn.
var gone = CallTurn("Anyone there")
check(try gone.receive("heartbeat", Data()), nil)
check(try gone.receive("snapshot", snapshot(turn)), nil)
do {
    _ = try gone.receive("heartbeat", Data())
    preconditionFailure("A lost turn must be sent again")
} catch CallFailure.forgotten {}

var chosen = CallTurn("Pause")
_ = try chosen.receive("snapshot", Data(#"{"settings":{"voicePauseMs":2200,"voiceId":"x"},"messagesByChannel":{"everything":[]}}"#.utf8))
precondition(chosen.pauseMs == 2200)

for said in ["Hang up.", "okay goodbye Zeus", "bye", "thanks, that’s all, bye bye", "can you end the call please", "good night"] {
    precondition(CallOrder.of(said) == .end, said)
}
for said in ["hold on", "wait a second", "um, let me think about it", "one sec please"] { precondition(CallOrder.of(said) == .wait, said) }
for said in ["how do I hang up a picture", "hold on to the receipts", "say goodbye to Sam for me", "okay", "", "wait for the build"] {
    precondition(CallOrder.of(said) == nil, said)
}

// JSON may hold U+2028 and U+0085 as they are. Only \n ends a line.
let odd = "data: {\"a\":\"one\u{2028}two\u{85}three\u{2029}\"}"
let stream = AsyncStream<UInt8> { continuation in
    for byte in Array("event: snapshot\n\(odd)\n\ncut off".utf8) { continuation.yield(byte) }
    continuation.finish()
}
var got: [String] = []
for try await line in eventLines(stream) { got.append(line) }
precondition(got == ["event: snapshot", odd, ""], "\(got)")

let long = Array(repeating: "This is one sentence.", count: 200).joined(separator: " ")
let pieces = speechPieces(long)
precondition(pieces.count > 1 && pieces.allSatisfy { $0.count <= 1400 && $0.hasSuffix(".") })
precondition(pieces.joined(separator: " ") == long)
precondition(speechPieces(String(repeating: "a", count: 3000)).map(\.count) == [1400, 1400, 200])
precondition(speechPieces("  ") == [])

let tone = [UInt8](stoppedTone())
precondition(String(decoding: tone[0..<4], as: UTF8.self) == "RIFF" && tone.count > 20_000)
precondition(Int(tone[4]) | Int(tone[5]) << 8 | Int(tone[6]) << 16 == tone.count - 8)
print("Call transport checks passed")

// The recognizer's guess at the start chime goes, what the user says over it stays.
check(withoutChime("Ding", fresh: true), "")
check(withoutChime("ding dong.", fresh: true), "")
check(withoutChime("Ding what's the weather", fresh: true), "what's the weather")
check(withoutChime("Ping the server", fresh: true), "Ping the server")
check(withoutChime("Dinner is at six", fresh: true), "Dinner is at six")
check(withoutChime("Ping", fresh: false), "Ping")
check(withoutChime("Bing is down", fresh: false), "Bing is down")

var guessed = SpokenWords()
_ = guessed.hear("Dean", segmentEnded: false)
precondition(guessed.withdraw() && guessed.text.isEmpty)
_ = guessed.hear("Send it", segmentEnded: true)
precondition(!guessed.withdraw() && guessed.text == "Send it")
