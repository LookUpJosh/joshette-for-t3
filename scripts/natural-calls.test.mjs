import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { phraseKind } from "../web/src/phrase.ts";
import { remainingAfterReopen, silenceFor } from "../web/src/turnPause.ts";
import * as rhythm from "../web/src/speechRhythm.ts";
import { prepareSpeechBuffer } from "../web/src/voiceAudio.ts";
import { sayWords } from "../server/src/spokenWords.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { browser } from "./lib/realZeus.mjs";
import { BREATH_MS, playTurns, TURNS } from "./lib/callTurns.mjs";

// Read off the module, so that this file also runs against a build that lacks one of them.
const { LEAD_KEPT_SEC, PAUSE, TAIL_SEC, pauseAfter, tailFor } = rhythm;

const was = JSON.parse(fs.readFileSync(new URL("./fixtures/waits-21.1.json", import.meta.url), "utf8"));
/** [silence from the last word, least wait after the recogniser stopped at a breath] with the 1.5 s pause. */
const waits = (said, asked) => { const k = phraseKind(said, asked); return [silenceFor(k, 1500, asked), remainingAfterReopen(silenceFor(k, 1500, asked), 1100, k)]; };

test("nobody is sent sooner than in 21.1: every first part of 82 two-part sentences, bare, with a full stop and with a question mark", () => {
  // The independent check: 77 of 136 two-part sentences were cut where 21.1 cut 42. Any wait shorter than 21.1's cuts more
  // at some pause, so no phrase may go sooner, whether or not Zeus asked something first.
  assert.equal(Object.keys(was).length, 297);
  for (const [said, [silence, afterBreath]] of Object.entries(was)) for (const asked of [false, true]) {
    const [nowSilence, nowAfterBreath] = waits(said, asked);
    assert.ok(nowSilence >= silence && nowAfterBreath >= afterBreath, `${said}${asked ? " (Zeus asked)" : ""}: ${nowSilence}/${nowAfterBreath} ms, was ${silence}/${afterBreath}`);
  }
});

test("a clause that begins like a question waits like any sentence", () => {
  for (const said of ["When I get home tonight", "what I really want", "when the build is finished", "where we left off yesterday", "which reminds me of the garden", "have a look at the roof quote", "was thinking about the holiday"])
    assert.deepEqual(waits(said), [1500, 600], said);
});

test("short words and short answers wait as long as ever, whether Zeus asked or not", () => {
  for (const said of ["right", "sure", "not really", "exactly", "definitely"]) assert.deepEqual(waits(said), [3000, 1900], said);
  for (const said of ["Tuesday", "the second one", "four zero", "my sister"]) for (const asked of [false, true]) assert.deepEqual(waits(said, asked), was[said.toLowerCase()], said);
  for (const said of ["yes", "no", "okay"]) for (const asked of [false, true]) assert.deepEqual(waits(said, asked), [1250, 250], said);
});

test("a full stop the recogniser adds at a breath sends nothing sooner", () => {
  for (const said of ["I need you to.", "So I was thinking about.", "The main problem is.", "I talked to Sam yesterday.", "Is the report ready."])
    assert.deepEqual(waits(said), was[said.toLowerCase()], said);
  assert.deepEqual(waits("I need you to."), [1500, 600]);
});

/** A sentence as the voice returns it: silence, sound, silence. */
const clip = (lead, sound, tail, rate = 24000) => {
  const pcm = new Float32Array(Math.round((lead + sound + tail) * rate));
  for (let i = Math.round(lead * rate); i < Math.round((lead + sound) * rate); i++) pcm[i] = 0.4 * Math.sin(i / 9);
  return { getChannelData: () => pcm, sampleRate: rate, numberOfChannels: 1, length: pcm.length };
};
/** Seconds of silence between the last sound of one piece and the first sound of the next, played back to back. */
function silences(pieces, prepare) {
  const out = [];
  let before = null;
  pieces.forEach((text, i) => {
    const lead = 0.2, sound = 0.5, c = clip(lead, sound, 0.9), { offset, frames } = prepare(c, text, i === pieces.length - 1, i === 0);
    const head = lead - offset / c.sampleRate, tail = frames / c.sampleRate - head - sound;
    if (before !== null) out.push(Math.round((before + head) * 1000));
    before = tail;
  });
  return { between: out, afterLast: Math.round(before * 1000) };
}

test("the pause fits the words inside a reply, and the end of a reply is as it always was", () => {
  assert.equal(pauseAfter("Yep."), PAUSE.word);
  assert.equal(pauseAfter("On it!"), PAUSE.word);
  assert.equal(pauseAfter("If you want the short version,"), PAUSE.clause);
  assert.equal(pauseAfter("Three things, and the garden plan is the big one."), PAUSE.sentence);
  assert.equal(pauseAfter('He said "ship it."'), PAUSE.sentence);
  assert.equal(pauseAfter("Really?"), PAUSE.sentence);
  assert.ok(PAUSE.clause < PAUSE.word && PAUSE.word < PAUSE.sentence);
  assert.equal(tailFor("Yep.", true), PAUSE.word - LEAD_KEPT_SEC);

  const reply = ["Yep.", "If you want the short version,", "the plan is ready.", "Want the details?", "They're in the chat."];
  // Before: 0.35 s kept after every piece, and the voice's own silence in front of the next one.
  const old = silences(reply, (c, _text, _last, first) => prepareSpeechBuffer(c, first));
  const now = silences(reply, (c, text, last) => prepareSpeechBuffer(c, true, tailFor(text, !last)));
  assert.deepEqual(old, { between: [550, 550, 550, 550], afterLast: 350 });
  assert.deepEqual(now, { between: [220, 140, 370, 370], afterLast: 350 });
});

test("no piece keeps more silence than before, and one with nothing behind it keeps exactly the old 0.35 s", () => {
  // The mic opens off the end of the last piece. Later than before is a slower call; sooner, and with sound that runs
  // 0.8 s late (Bluetooth) it heard Zeus's own last words.
  assert.equal(TAIL_SEC, 0.35);
  for (const text of ["Yep.", "A comma,", "The garden plan is next.", "Shall I open it?", "Really?", "One, two: three -", ""]) {
    assert.equal(tailFor(text, false), 0.35, text);
    assert.ok(tailFor(text, true) <= 0.35 && tailFor(text, true) > 0.1, text);
  }
});

test("no sound is cut: the pause only takes silence", () => {
  for (const [text, more] of [["Yep.", true], ["A comma,", true], ["The end.", false]]) {
    const c = clip(0.2, 0.5, 0.9), pcm = c.getChannelData(0);
    const loud = (from, to) => { let n = 0; for (let i = from; i < to; i++) if (Math.abs(pcm[i]) > 0.003) n++; return n; };
    const all = loud(0, pcm.length);
    const { offset, frames } = prepareSpeechBuffer(c, true, tailFor(text, more));
    // The edge fades touch the first and last 12 ms of what is played, which is silence here.
    assert.equal(loud(offset, offset + frames), all, text);
    assert.ok(offset / c.sampleRate <= 0.2 - LEAD_KEPT_SEC + 0.001 && (offset + frames) / c.sampleRate >= 0.7, text);
  }
  // A voice that leaves less silence than asked for is played to its end, not past it.
  const short = clip(0.01, 0.5, 0.05), got = prepareSpeechBuffer(short, true, 0.38);
  assert.equal(got.offset, 0);
  assert.equal(got.offset + got.frames, short.length);
});

test("written shorthand is said in words, for the voice only", () => {
  assert.equal(sayWords("It takes ~5 min, e.g. on the laptop."), "It takes about 5 minutes, for example, on the laptop.");
  assert.equal(sayWords("Lint, tests, etc. are green."), "Lint, tests and so on are green.");
  assert.equal(sayWords("Lint, tests, etc."), "Lint, tests and so on.");
  assert.equal(sayWords("Fast vs. slow & steady, w/o the flag."), "Fast versus slow and steady, without the flag.");
  assert.equal(sayWords("From 6.4 → 5.0, see voice_events. Back in 1 hr."), "From 6.4 to 5.0, see voice events. Back in 1 hour.");
  for (const same of ["Version 20.1 is live.", "The min value is 3.", "An A/B test at 3.5 percent.", "Is that okay?", "It's 24/7.", "Read service.ts first."]) assert.equal(sayWords(same), same);
});

test("an arrow between two words is said as \"to\", also once the markdown is taken out", async () => {
  const { sayArrows } = await import("../server/src/spokenWords.ts"), { prepareTextForSpeech } = await import("../server/src/voice.ts");
  const said = (text) => sayWords(prepareTextForSpeech(sayArrows(text)));
  assert.equal(said("It went from 6 -> 5 today, then five => four."), "It went from 6 to 5 today, then five to four.");
  assert.equal(said("[the plan](https://example.com/a->b) is ready"), "the plan is ready");
  for (const same of ["> a quoted line", "See <!-- note --> here", "a -> ", "a->b", "[the plan](https://example.com/a->b) is ready"]) assert.equal(sayArrows(same), same);
});

test("names in capitals are not taken for shorthand", () => {
  for (const same of ["Open it in VS Code.", "The SEC filing is due on Friday.", "It took 5 SEC units.", "Wait 2 MIN cycles.", "HR called at 3.", "Ask I.E. Smith about it.", "ETC. is a ticker.",
    "Set MAX_RETRIES to 3.", "R&D and AT&T are in.", "It is and/or, w/e you like.", "Use the vs code setting.", "Call __init__ first."]) assert.equal(sayWords(same), same);
  assert.equal(sayWords("Call HR in 2 hrs, E.g. after lunch."), "Call HR in 2 hours, For example, after lunch.");
  assert.equal(sayWords("Brown vs. Board, approx. 30 secs in voice_events."), "Brown versus Board, about 30 seconds in voice events.");
});

/** One voice turn against a pretend T3 that gives the reply whole, as T3 does. */
async function spoken(t, messages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-natural-")), store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { service.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.updateSettings({ voiceCoordinatorThreadId: "voice-1" });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  let sent = false;
  client.callTool = async (name, args) => {
    if (name === "t3_thread_send") { sent = true; return { runId: "run-1" }; }
    if (name !== "t3_thread_read") return {};
    const list = !sent ? [] : messages.map((text, n) => ({ position: 100 + n, itemId: "i" + n, runId: "run-1", type: "assistant_message", role: "assistant", status: "completed", text }))
      .filter(i => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: "voice-1", status: sent ? "completed" : "idle" }, recentRuns: sent ? [{ runId: "run-1", status: "completed" }] : [], items: list, nextPosition: list.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: false };
  };
  Object.assign(service, { client, ensureVoiceCoordinatorThread: async () => "voice-1", syncFromT3: async () => {}, speak: async () => {} });
  service.setActiveSseClients(1);
  const said = [];
  service.events.on("event", e => { if (e.type === "voice_sentence" && e.payload.text) said.push(e.payload.text); });
  const message = await service.sendChatMessage({ channelId: "everything", content: "How is it?", source: "voice" });
  return { said, content: message.content };
}

test("a finished one-sentence reply is voiced whole, not cut at its comma; every word is said once", async t => {
  const one = "The build passed about ten minutes ago, and all of the tests are green.";
  // Before: ["The build passed about ten minutes ago,", "and all of the tests are green."], with a sentence pause between.
  assert.deepEqual((await spoken(t, [one])).said, [one]);
  const two = "Yep.\n\nThe build passed about ten minutes ago, and all of the tests are green.";
  assert.deepEqual((await spoken(t, [two])).said, ["Yep.", "The build passed about ten minutes ago, and all of the tests are green."]);
  const withBlock = 'Sure, I will keep an eye on the garden session for you, no problem at all.\n\n```duet-loop\n{"action":"add","title":"Watch the garden session"}\n```';
  assert.deepEqual((await spoken(t, [withBlock])).said, ["Sure, I will keep an eye on the garden session for you, no problem at all."]);
});

const real = { skip: !browser && "no Edge or Chrome", timeout: 300_000 };

test("the same scripted call on the pretend iPhone: nobody is sent sooner, pauses fit the words, the mic is back when it always was, and Mute mutes", real, async t => {
  const { rows, lateEnd, muted } = await playTurns(t), by = Object.fromEntries(rows.map(r => [r.name, r]));
  const whole = said => said.flatMap(([words]) => words).join(" ");
  // Every turn 21.1 got whole is still whole, with no word lost.
  for (const turn of TURNS.slice(0, 6)) {
    assert.equal(by[turn.name].sent, whole(turn.say), turn.name);
    assert.equal(by[turn.name].lost + by[turn.name].wordsLeft, "", turn.name);
  }
  // From the last word to the send: the breath, then 0.6 s more (0.25 s for "Yes."). 21.1: about 1730 and 1380 ms.
  for (const r of rows.slice(0, 6)) assert.ok(r.afterLastWord >= BREATH_MS + (r.sent === "Yes." ? 250 : 600), `${r.name}: sent after ${r.afterLastWord} ms`);
  // Silence between pieces, read off the level meter. 21.1: about 530 ms everywhere.
  const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 90, `${what}: ${got} ms, wanted about ${want}`);
  near(by["a plain question"].gaps[0], 220, "after Yep.");
  near(by["a plain question"].gaps[1], 370, "after a sentence");
  near(by["a short answer, after Zeus asked"].gaps[0], 140, "at a comma");
  // From Zeus's last sound until the user can be heard. 21.1: about 1280 ms here, of which the pretend mic takes 400 to open.
  // Under 1200 the mic would hear sound that runs 0.8 s late.
  for (const r of rows) assert.ok(r.micAfterLastSound >= 1200 && r.micAfterLastSound <= 1400, `${r.name}: mic ${r.micAfterLastSound} ms after the last sound`);
  assert.ok(lateEnd >= 1200 && lateEnd <= 1400, `a question whose end is told 300 ms late: mic ${lateEnd} ms after the last sound`);
  // 150 ms after the last sound the reply's closing silence still plays; the tap used to open the mic.
  assert.deepEqual(muted, { micOff: true, micOpened: 0, mic: false, back: true });
});

test("with \"Interrupt while speaking\" off (the plain player), a tap on the mic button in the middle of a reply stops Zeus and listens", real, async t => {
  const { onACall } = await import("./lib/callPage.mjs");
  const taps = await onACall(t, `
    const { sharedVoicePlayer: player } = await import("./voiceAudio");
    const tone = (seconds) => {
      const hz = 24000, n = Math.round(seconds * hz), v = new DataView(new ArrayBuffer(44 + n * 2)), s = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
      s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, hz, true); v.setUint32(28, hz * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, 6000 * Math.sin(i / 9), true);
      return v.buffer;
    };
    window.speech = text => tone(text.length > 20 ? 6 : 0.4);
    const piece = (id, seq, text, final) => stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: id, channelId: "everything", seq, text, final }) }));
    const stage = () => ["Listening", "Thinking", "Speaking", "Mic off"].find(s => document.body.innerText.includes(s)) ?? "";
    const micButton = () => document.querySelector("button[aria-label='End call']").previousElementSibling;
    await call();
    const out = [];
    for (const id of ["one", "two"]) {
      await until(() => window.mic?.open, 8000); await wait(300);
      window.say("what is next on my list"); await until(() => sent.length === out.length + 1, 8000);
      const opened = window.opened;
      piece(id, 0, "Yep.", false); piece(id, 1, "This reply goes on for quite a while, so that a tap lands in the middle.", true);
      const playing = await until(() => player.native && !player.native.paused && player.native.duration > 4 && player.native.currentTime > 1.5, 12000);
      const label = micButton().ariaLabel;
      micButton().click(); await wait(1500);
      out.push({ playing, native: player.route === "Native", label, then: stage(), mic: Boolean(window.mic?.open), opened: window.opened - opened, quiet: Boolean(player.native?.paused) });
    }
    return out;`, {}, `localStorage.setItem("zeus.voice.bargeIn", "false");`);
  for (const tap of taps) assert.deepEqual(tap, { playing: true, native: true, label: "Interrupt and speak", then: "Listening", mic: true, opened: 1, quiet: true });
});
