import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { phraseKind } from "../web/src/phrase.ts";
import { remainingAfterReopen, silenceFor } from "../web/src/turnPause.ts";
import { LEAD_KEPT_SEC, PAUSE, pauseAfter, tailFor } from "../web/src/speechRhythm.ts";
import { prepareSpeechBuffer } from "../web/src/voiceAudio.ts";
import { sayWords } from "../server/src/spokenWords.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { browser } from "./lib/realZeus.mjs";
import { BREATH_MS, playTurns, TURNS } from "./lib/callTurns.mjs";

test("a whole question is sent sooner, and anything with a loose end waits as long as before", () => {
  for (const said of ["What's on my list for today?", "can you check the build", "is the garden session done", "I was thinking about the garden plan.", "Zeus, how is the build going"])
    assert.equal(phraseKind(said), "complete", said);
  // No question, no full stop from the recogniser: more may follow.
  for (const said of ["Check my tasks", "check my tasks and the build", "I need you to check the build status please", "Tell me more.", "What time?"]) assert.equal(phraseKind(said), "finished", said);
  for (const said of ["can you check the", "So I was thinking about", "what is the status of", "I want to", "the build, ", "remind me to", "how about we", "and then"])
    assert.equal(phraseKind(said), "unfinished", said);

  assert.equal(silenceFor("complete", 1500), 1000);
  assert.equal(silenceFor("finished", 1500), 1500);
  assert.equal(silenceFor("unfinished", 1500), 3000);
  // The user's own setting still moves it, and it never drops under 0.9 s or goes over the setting.
  assert.deepEqual([1200, 1500, 1800, 2200].map(ms => silenceFor("complete", ms)), [900, 1000, 1300, 1700]);
  assert.equal(silenceFor("complete", 800), 800);
  // The recogniser stopped at a breath after one second: 0.35 s more for a whole sentence, 0.6 s as before for the rest.
  assert.equal(remainingAfterReopen(1000, 1000, "complete"), 350);
  assert.equal(remainingAfterReopen(1500, 1000, "finished"), 600);
  assert.equal(remainingAfterReopen(3000, 1000, "unfinished"), 2000);
});

test("after Zeus asked, a few words are an answer; without a question they still wait", () => {
  for (const said of ["Tomorrow", "the second one", "both", "my phone", "next week"]) {
    assert.equal(phraseKind(said), "unfinished", said);
    assert.equal(phraseKind(said, true), "finished", said);
  }
  // A beginning stays a beginning, whoever asked.
  for (const said of ["I want", "can you", "the second and", "tomorrow, ", "and then", "because the"]) assert.equal(phraseKind(said, true), "unfinished", said);
  for (const said of ["sure", "not yet", "Do it.", "yes please", "That's fine"]) assert.equal(phraseKind(said), "standalone", said);
  assert.equal(silenceFor("standalone", 1500), 1250);
  assert.equal(silenceFor("standalone", 1500, true), 1000);
  assert.equal(silenceFor("standalone", 800, true), 800);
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

test("the pause fits the words: short after a short word or at a comma, longer after a question, none at the end", () => {
  assert.equal(pauseAfter("Yep.", false), PAUSE.word);
  assert.equal(pauseAfter("On it!", false), PAUSE.word);
  assert.equal(pauseAfter("If you want the short version,", false), PAUSE.clause);
  assert.equal(pauseAfter("Three things, and the garden plan is the big one.", false), PAUSE.sentence);
  assert.equal(pauseAfter('He said "ship it."', false), PAUSE.sentence);
  assert.equal(pauseAfter("Want me to read them out?", false), PAUSE.question);
  assert.equal(pauseAfter("Want me to read them out?", true), PAUSE.end);
  assert.ok(PAUSE.clause < PAUSE.word && PAUSE.word < PAUSE.sentence && PAUSE.sentence < PAUSE.question);
  assert.equal(tailFor("Yep.", false), PAUSE.word - LEAD_KEPT_SEC);

  const reply = ["Yep.", "If you want the short version,", "the plan is ready.", "Want the details?", "They're in the chat."];
  // Before: 0.35 s kept after every piece, and the voice's own silence in front of the next one.
  const old = silences(reply, (c, _text, _last, first) => prepareSpeechBuffer(c, first));
  const now = silences(reply, (c, text, last) => prepareSpeechBuffer(c, true, tailFor(text, last)));
  assert.deepEqual(old, { between: [550, 550, 550, 550], afterLast: 350 });
  assert.deepEqual(now, { between: [220, 140, 400, 460], afterLast: 80 });
});

test("no sound is cut: the pause only takes silence", () => {
  for (const [text, last] of [["Yep.", false], ["A comma,", false], ["The end.", true]]) {
    const c = clip(0.2, 0.5, 0.9), pcm = c.getChannelData(0);
    const loud = (from, to) => { let n = 0; for (let i = from; i < to; i++) if (Math.abs(pcm[i]) > 0.003) n++; return n; };
    const all = loud(0, pcm.length);
    const { offset, frames } = prepareSpeechBuffer(c, true, tailFor(text, last));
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

test("the same scripted call on the pretend iPhone: sooner, in rhythm, and nobody is cut off", real, async t => {
  const rows = await playTurns(t), by = Object.fromEntries(rows.map(r => [r.name, r]));
  const whole = said => said.flatMap(([words]) => words).join(" ");
  // Every turn the old build got whole is still whole, with no word lost.
  for (const turn of TURNS.slice(0, 6)) {
    assert.equal(by[turn.name].sent, whole(turn.say), turn.name);
    assert.equal(by[turn.name].lost + by[turn.name].wordsLeft, "", turn.name);
  }
  assert.equal(rows.at(-1).messages, TURNS.length);
  // From the last word to the send. Before: about 1730 ms for all but "Yes." (1380).
  const sentAfter = name => by[name].afterLastWord;
  for (const name of ["a plain question", "a thought with a 2 s pause in the middle", "a question, then more after 0.7 s"]) assert.ok(sentAfter(name) > 900 && sentAfter(name) < 1250, `${name}: ${sentAfter(name)}`);
  assert.ok(sentAfter("yes, after Zeus asked") < 1250, String(sentAfter("yes, after Zeus asked")));
  // Not sure it is whole: the old wait, never less than the breath.
  for (const name of ["an order without a full stop", "a short answer, after Zeus asked"]) assert.ok(sentAfter(name) >= BREATH_MS + 600, `${name}: ${sentAfter(name)}`);
  // Silence between pieces, read off the level meter. Before: about 530 ms everywhere.
  const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 90, `${what}: ${got} ms, wanted about ${want}`);
  near(by["a plain question"].gaps[0], 220, "after Yep.");
  near(by["a plain question"].gaps[1], 400, "after a sentence");
  near(by["a short answer, after Zeus asked"].gaps[0], 140, "at a comma");
  // From Zeus's last sound until the user can be heard. Before: about 1280 ms.
  for (const r of rows) assert.ok(r.micAfterLastSound < 1130, `${r.name}: mic ${r.micAfterLastSound}`);
});
