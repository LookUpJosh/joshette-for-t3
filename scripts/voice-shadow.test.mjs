// The shadow test of a faster call reply (docs/voice-shadow.md): it must time and note, and change nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadShadowConfig, parseShadowReply, SHADOW_HEADER, ShadowRunner } from "../server/src/duet/shadowVoice.ts";
import { SHADOW_ASK_AFTER_MS, SHADOW_DONE_MS, SHADOW_WAIT_MS, shadowLine, shadowTurn, VoiceShadow, wouldSpeakAt } from "../web/src/voiceShadow.ts";
import { readShadowLine, summarise } from "./bench/shadow-report.mjs";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fake = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
/** Runs the stand-in where the real command would run, and remembers every process it started. */
const fakeSpawn = (started = []) => (_bin, args, opts) => { const c = spawn(process.execPath, [fake, ...args], opts); started.push(c); return c; };
const tmp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-shadow-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const runner = (t, models, started = []) => {
  const r = new ShadowRunner(tmp(t), { spawn: fakeSpawn(started), config: () => ({ bin: "claude", models }) });
  t.after(() => r.stop());
  return r;
};

test("a reply is taken apart while it is still being written", () => {
  assert.deepEqual(parseShadowReply("DON"), { verdict: null, spoken: "DON", handoff: false, sentence: null });
  assert.deepEqual(parseShadowReply("DONE\nSure, that"), { verdict: "done", spoken: "Sure, that", handoff: false, sentence: null });
  assert.equal(parseShadowReply("DONE\nSure, that works. Want me").sentence, "Sure, that works.");
  assert.equal(parseShadowReply("wait\nIt's 3.5 percent").sentence, null, "a decimal point is not an end");
  assert.equal(parseShadowReply("WAIT\nIt's 3.5 percent", true).sentence, "It's 3.5 percent", "the end of the reply is");
  const handed = parseShadowReply("DONE\nHANDOFF: Let me check that.", true);
  assert.deepEqual([handed.verdict, handed.handoff, handed.sentence], ["done", true, "Let me check that."]);
  const plain = parseShadowReply("Hello there. More.");
  assert.deepEqual([plain.verdict, plain.sentence], [null, "Hello there."], "a reply without the verdict line still gives its sentence");
});

test("the settings file chooses the command, the login folder and at most two models", (t) => {
  const dir = tmp(t);
  assert.deepEqual(loadShadowConfig(dir, {}), { bin: "claude", home: undefined, models: ["claude-haiku-5-5", "claude-sonnet-5-6"] });
  fs.writeFileSync(path.join(dir, "voice-shadow.json"), JSON.stringify({ claudeBin: "C:/bin/claude.exe", claudeHome: "C:/home", models: ["one-model", "two; rm -rf", "three-model", "four-model"] }));
  assert.deepEqual(loadShadowConfig(dir, {}), { bin: "C:/bin/claude.exe", home: "C:/home", models: ["one-model", "three-model"] });
  fs.writeFileSync(path.join(dir, "voice-shadow.json"), "{not json");
  assert.equal(loadShadowConfig(dir, { ZEUS_SHADOW_CLAUDE_HOME: "D:/h" }).home, "D:/h");
});

const attempt = (over) => ({ n: 1, text: "so I was thinking", wordsAt: 1000, askedAt: 1300, repliedAt: 1900, serverMs: 500, answers: [{ model: "m", verdict: "done", sentence: "Sure.", handoff: false, verdictMs: 300, sentenceMs: 400 }], resumedAt: null, ...over });

test("the fast route would speak once it has been quiet long enough and the voice is ready", () => {
  const a = attempt({}), s = a.answers[0];
  // The sentence was ready 1,800 ms in (1,900 back, less 500 at the server, plus 400), and the voice takes 300 more.
  assert.equal(wouldSpeakAt(a, s, 300), 1000 + SHADOW_DONE_MS, "quiet rule is the later one");
  assert.equal(wouldSpeakAt(a, s, 900), 1800 + 900, "a slow voice is the later one");
  assert.equal(wouldSpeakAt(a, { ...s, verdict: "wait" }, 300), 1000 + SHADOW_WAIT_MS);
  assert.equal(wouldSpeakAt(a, { ...s, verdict: null }, 300), 1000 + SHADOW_WAIT_MS, "an unreadable verdict waits like mid-thought");
  assert.equal(wouldSpeakAt(attempt({ repliedAt: null }), s, 300), Infinity, "no answer, nothing to say");
});

test("a turn's line counts the pauses it would have talked into", () => {
  const early = attempt({ n: 1, text: "so I was", wordsAt: 1000, resumedAt: 2100 });           // went on before 2,200: not talked into
  const late = attempt({ n: 2, text: "so I was thinking", wordsAt: 3000, askedAt: 3300, repliedAt: 3900, resumedAt: 4500 });   // went on after 4,200: talked into
  const dropped = attempt({ n: 3, text: "so I was thinking we", wordsAt: 5000, repliedAt: null, answers: [], resumedAt: 5400 });
  const final = attempt({ n: 4, text: "so I was thinking we should go", wordsAt: 6000, askedAt: 6300, repliedAt: 7100, serverMs: 700,
    answers: [{ model: "m", verdict: "done", sentence: "Yes.", handoff: false, verdictMs: 300, sentenceMs: 600 }, { model: "claude-slow-one", verdict: "wait", sentence: "Hm.", handoff: true, verdictMs: 600, sentenceMs: 700 }] });
  const turns = shadowTurn([early, late, dropped, final], "So I was thinking, we should go.", 300);
  assert.deepEqual(turns[0], { model: "m", afterSpokeMs: 1300, verdict: "done", textMs: 1000, cutIns: 1, handoff: false });
  assert.deepEqual(turns[1], { model: "claude-slow-one", afterSpokeMs: 2500, verdict: "wait", textMs: 1100, cutIns: 0, handoff: true });
  const line = shadowLine(turns, 5234, 4);
  assert.equal(line, "m 1.3s done text 1.0s cut 1 / slow-one 2.5s wait text 1.1s cut 0 handoff / live 5.2s / asked 4");
  assert.ok(/^[\x20-\x7e]{1,300}$/.test(line), "fits the voice log, which takes plain characters only");
  assert.equal(shadowLine(shadowTurn([early], "something else entirely", 300), null, 1), "m no answer cut 0 / live - / asked 1", "the words sent were never asked about");
});

test("the report reads the log's lines back, judges the first target and prints no speech", (t) => {
  const turn = readShadowLine("m 1.3s done text 1.0s cut 1 / slow-one 2.5s wait text 1.1s cut 0 handoff / live 5.2s / asked 4");
  assert.deepEqual(turn, { liveS: 5.2, asked: 4, models: [
    { model: "m", afterS: 1.3, verdict: "done", textS: 1, cut: 1, handoff: false },
    { model: "slow-one", afterS: 2.5, verdict: "wait", textS: 1.1, cut: 0, handoff: true },
  ] });
  assert.deepEqual(readShadowLine("m no answer cut 0 / live - / asked 1"), { liveS: null, asked: 1, models: [{ model: "m", afterS: null, verdict: null, textS: null, cut: 0, handoff: false }] });
  const fast = (afterS, cut = 0) => readShadowLine(`m ${afterS.toFixed(1)}s done text 0.9s cut ${cut} / live 6.0s / asked 2`);
  const [nine] = summarise([...Array.from({ length: 9 }, () => fast(1.8)), fast(3.4, 2)]);
  assert.deepEqual([nine.turns, nine.medianS, nine.ninthS, nine.under3, nine.cutTurns, nine.cutPauses], [10, 1.8, 1.8, 0.9, 1, 2]);
  const [gap] = summarise([fast(1.8), readShadowLine("m no answer cut 0 / live 5.0s / asked 1")]);
  assert.deepEqual([gap.noAnswer, gap.under3], [1, 0.5], "a turn without an answer counts as too slow");

  // Run for real on a made-up data folder: the numbers come out, the words do not.
  const dir = tmp(t), at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, "voice-events.log"), `${at} first-audio text 2.0s\n${at} shadow m 1.6s done text 1.1s cut 0 / live 5.8s / asked 3\n${at} talk-over echo / speaker\n`);
  fs.writeFileSync(path.join(dir, "voice-shadow.log"), JSON.stringify({ at, n: 3, said: "is the kettle on", replies: [{ model: "m", verdict: "done", handoff: false, text: "Not that I can see." }] }) + "\n");
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ messagesByChannel: { c: [
    { role: "user", source: "voice", content: "Is the kettle on?", createdAt: at }, { role: "assistant", source: "voice", content: "I can't tell from here.", createdAt: at },
  ] } }));
  const out = spawnSync(process.execPath, [fileURLToPath(new URL("./bench/shadow-report.mjs", import.meta.url)), "--data", dir, "--answers", "10"], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /1 spoken turns/);
  assert.match(out.stdout, /would have spoken: middle turn 1\.6 s/);
  assert.match(out.stdout, /spoke over a reply in that time \(any reason\): 1/);
  assert.doesNotMatch(out.stdout, /kettle|can't tell|Not that I/, "nothing that was said is printed");
  const beside = fs.readFileSync(path.join(dir, "voice-shadow-compare.md"), "utf8");
  assert.ok(beside.includes("Is the kettle on?") && beside.includes("I can't tell from here.") && beside.includes("Not that I can see."));
});

test("the watcher asks after a short quiet, drops the question when the user goes on, and reports once", async () => {
  const asked = [];
  const shadow = new VoiceShadow({
    channelId: () => "everything",
    ask: (body, signal) => new Promise((resolve, reject) => {
      asked.push({ ...body, signal });
      signal.addEventListener("abort", () => reject(new Error("dropped")));
      if (body.said.endsWith("go")) setTimeout(() => resolve({ ms: 40, replies: [{ model: "claude-m", verdict: "done", sentence: "Yes.", handoff: false, verdictMs: 20, sentenceMs: 30 }] }), 50);
    }),
  });
  assert.equal(shadow.spoke(5000, 300), null, "nothing heard, nothing to report");
  shadow.words("so I");
  await wait(100);
  shadow.words("so I was");
  assert.equal(asked.length, 0, "words still coming: no question yet");
  await wait(SHADOW_ASK_AFTER_MS + 80);
  assert.deepEqual([asked.length, asked[0].said, asked[0].channelId, asked[0].n], [1, "so I was", "everything", 1]);
  shadow.words("so I was thinking we should go");
  assert.equal(asked[0].signal.aborted, true, "the user went on, so the question is dropped");
  await wait(SHADOW_ASK_AFTER_MS + 150);
  assert.equal(asked.length, 2);
  shadow.turnSent("So I was thinking we should go.");
  const line = shadow.spoke(4321, 250);
  assert.match(line, /^m \d\.\ds done text \d\.\ds cut 0 \/ live 4\.3s \/ asked 2$/);
  assert.equal(shadow.spoke(4321, 250), null, "one line a turn");
  // A turn the user typed is never reported as spoken, and the next spoken turn starts clean.
  shadow.words("hello");
  shadow.turnSent("hello");
  shadow.words("next turn");
  shadow.reset();
  await wait(SHADOW_ASK_AFTER_MS + 80);
  assert.equal(asked.length, 2, "a reset stops the question that was about to go");
});

test("every model is asked, timed and read, and a waiting process is ready for the next question", async (t) => {
  const started = [], r = runner(t, ["fast-model", "unsure-wait"], started);
  r.warm("briefing");
  assert.equal(started.length, 2, "one waiting process per model");
  const asked = r.ask("briefing", "can you do that?");
  const first = await asked.first;
  assert.equal(started.length, 4, "the two that waited were used, and two more wait");
  assert.deepEqual(first.map((x) => [x.model, x.verdict, x.sentence, x.handoff]), [["fast-model", "done", "Sure, that works.", false], ["unsure-wait", "wait", "Sure, that works.", false]]);
  for (const x of first) assert.ok(x.verdictMs > 0 && x.sentenceMs >= x.verdictMs && x.sentenceMs < 5000, JSON.stringify(x));
  const whole = await asked.whole;
  assert.equal(whole[0].text, "Sure, that works. Here is the rest of it.");
  assert.equal((await r.ask("briefing", "please look it up").first)[0].handoff, true);
  const system = fs.readdirSync(path.join(r.dataDir, "voice-shadow"));
  assert.equal(system.length, 1, "the briefing is handed over as one file, not on the command line");
  assert.equal(fs.readFileSync(path.join(r.dataDir, "voice-shadow", system[0]), "utf8"), "briefing");
});

test("a process that waits with another briefing is not asked", async (t) => {
  const started = [], r = runner(t, ["fast-model"], started);
  r.warm("briefing for one channel");
  const [reply] = await r.ask("briefing for another", "which briefing is this?").whole;
  assert.equal(reply.sentence, "briefing for another.");
  await wait(300);
  assert.equal(started[0].exitCode !== null || started[0].killed, true, "the one that waited with the other briefing is gone");
});

test("a dropped question stops its processes, and so does switching off", async (t) => {
  const started = [], r = runner(t, ["never-slow"], started);
  const dropped = new AbortController();
  const asked = r.ask("briefing", "so I was", dropped.signal);
  await wait(150);
  dropped.abort();
  const [reply] = await asked.whole;
  assert.deepEqual([reply.verdict, reply.error], [null, "dropped"]);
  await wait(300);
  assert.equal(started[0].exitCode !== null || started[0].killed, true, "the process that was asked is gone");
  r.stop();
  await wait(300);
  assert.ok(started.every((c) => c.exitCode !== null || c.killed), "nothing is left running");
});

test("only two questions run at once, and a missing command is an error, not a crash", async (t) => {
  const r = runner(t, ["never-slow"]);
  const one = r.ask("b", "one", AbortSignal.timeout(400)), two = r.ask("b", "two", AbortSignal.timeout(400));
  assert.ok(one && two);
  assert.equal(r.ask("b", "three"), null);
  await Promise.all([one.whole, two.whole]);
  assert.ok(r.ask("b", "four", AbortSignal.timeout(100)), "room again once they ended");

  const missing = new ShadowRunner(tmp(t), { config: () => ({ bin: "no-such-command-zeus-test", models: ["m"] }) });
  t.after(() => missing.stop());
  const [reply] = await missing.ask("b", "hello").whole;
  assert.match(reply.error, /not found|could not start/);
});

test("the service answers only while the switch is on, and touches nothing of the call", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-shadow-")), store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { service.stop(); store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  let t3Calls = 0;
  assert.equal(await service.shadowVoice({ said: "hello there" }), null, "off: no answer");
  assert.equal(service.shadow, null, "off: nothing was even made");
  await service.prewarmVoiceSession().catch(() => {});
  assert.equal(service.shadow, null, "off: a call start makes nothing either");
  service.client = new Proxy({}, { get: () => () => { t3Calls++; return Promise.resolve({}); } });

  store.updateSettings({ voiceShadow: true });
  const before = JSON.stringify(store.getState().messagesByChannel);
  const started = [];
  service.shadow = new ShadowRunner(dir, { spawn: fakeSpawn(started), config: () => ({ bin: "claude", models: ["fast-model"] }) });
  const system = service.shadowSystem();
  assert.ok(system.startsWith(SHADOW_HEADER) && system.includes("[ZEUS LIVE VOICE MODE") && !system.includes("[SPOKEN BY USER]"));
  t3Calls = 0;
  const res = await service.shadowVoice({ said: "  can you   do that? ", n: 3 });
  assert.deepEqual(res.replies.map((x) => [x.model, x.verdict, x.sentence]), [["fast-model", "done", "Sure, that works."]]);
  assert.equal("text" in res.replies[0], false, "the phone gets timings and one sentence, not the whole reply");
  assert.ok(res.ms >= res.replies[0].sentenceMs);
  await wait(400);
  const [entry] = fs.readFileSync(path.join(dir, "voice-shadow.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual([entry.n, entry.said, entry.replies[0].text], [3, "can you do that?", "Sure, that works. Here is the rest of it."]);
  assert.equal(t3Calls, 0, "T3 is never asked");
  assert.equal(JSON.stringify(store.getState().messagesByChannel), before, "no message is added");
  assert.equal(fs.existsSync(path.join(dir, "voice-events.log")), false, "the voice log gets no speech");

  service.shadowVoiceOff();
  await wait(300);
  assert.ok(started.every((c) => c.exitCode !== null || c.killed), "switching off leaves nothing waiting");
  store.updateSettings({ voiceShadow: false });
  assert.equal(await service.shadowVoice({ said: "hello" }), null);
});
