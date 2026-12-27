import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { groupSentences } from "../server/src/voice.ts";
import { VoiceCompare } from "../server/src/voiceCompare.ts";
import { onlyShortAnswers, remainingAfterReopen, saidMore, silenceFor } from "../web/src/turnPause.ts";
import { phraseKind } from "../web/src/phrase.ts";
import { keyboardHeight } from "../web/src/viewport.ts";
import { sendsMessage } from "../web/src/messageBox.ts";

test("grouping keeps the first sentence alone and loses nothing", () => {
  const s = ["One.", "Two.", "Three.", "Four.", "Five."];
  assert.deepEqual(groupSentences(s), ["One.", "Two. Three.", "Four. Five."]);
  assert.deepEqual(groupSentences(["Only."]), ["Only."]);
  const long = "x".repeat(150) + ".";
  assert.deepEqual(groupSentences(["Hi.", long, long]), ["Hi.", long, long]);
});

test("the pause follows the setting, waits longer for unfinished phrases, and ignores repeated results", () => {
  assert.equal(silenceFor("finished", 1500), 1500);
  assert.equal(silenceFor("unfinished", 1500), 3000);
  assert.equal(silenceFor("standalone", 1500), 1250);
  assert.equal(silenceFor("standalone", 1200), 1200);
  const known = new Set(["ok", "cool", "yes", "go ahead", "thank you", "wait"]);
  for (const said of ["ok cool", "yes go ahead", "ok thank you", "ok"]) assert.equal(onlyShortAnswers(said, known), true, said);
  for (const said of ["wait what", "ok can you", "go", "yes but"]) assert.equal(onlyShortAnswers(said, known), false, said);
  // Safari stopped after a one second breath: send at 1.6 s, not at the old 2.4 s.
  assert.equal(remainingAfterReopen(1500, 1000), 600);
  assert.equal(remainingAfterReopen(3000, 1000), 2000);
  assert.equal(saidMore("how is the build going", "How is the build going?"), false);
  assert.equal(saidMore("how is the build", "how is the build going"), true);
});

test("a finished phrase is not held back, and one that goes on is", () => {
  for (const said of ["Check my tasks", "Tell me more.", "What is that session about?", "Can you turn the alerts back on?", "Good night Zeus"]) assert.equal(phraseKind(said), "finished", said);
  for (const said of ["So I was thinking about", "I want you", "turn on", "remind me to", "and then the", "the build, "]) assert.equal(phraseKind(said), "unfinished", said);
  assert.equal(phraseKind("Thank you."), "standalone");
  assert.equal(remainingAfterReopen(1250, 1240, "standalone"), 250);
  assert.equal(remainingAfterReopen(1500, 1490, "finished"), 600);
});

test("the listening test is blind until a pick, stays put, and applies what was picked", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-listen-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const c = new VoiceCompare(dir);
  assert.equal(c.view().revealed, null);
  assert.equal(c.settings(), null);
  const clips = ["A", "B", "C"].map(l => c.clip(0, l));
  assert.deepEqual(clips.map(x => x.rate).sort(), [0.94, 1, 1.04]);
  for (const x of clips) assert.equal(x.chunks.length, x.rate === 1.04 ? 3 : 2);
  assert.equal(new Set([1, 2].map(line => ["A", "B", "C"].map(l => c.clip(line, l).chunks.join(" "))).map(x => new Set(x).size)).size, 1);
  assert.equal(new Set(clips.map(x => x.chunks.join(" "))).size, 1);
  const again = new VoiceCompare(dir);
  assert.deepEqual(again.clip(0, "B"), clips[1]);
  assert.equal(again.pick("B").revealed.length, 3);
  assert.equal(again.settings().voiceRate, clips[1].rate);
  assert.equal(again.settings().voiceGrouping, clips[1].rate !== 1.04);
});

test("a reply on the earpiece moves to the loudspeaker unless headphones are in", async t => {
  const { ZeusVoicePlayer } = await import("../web/src/voiceAudio.ts");
  const { accessoryBypassed } = await import("../web/src/voiceOutput.ts");
  const node = () => ({ connect() {}, disconnect() {}, gain: {} });
  let opts;
  class Ctx { state = "running"; destination = {}; constructor(o) { opts = o; this.sampleRate = o.sampleRate ?? 16000; } createAnalyser() { return node(); } }
  let devices = [];
  const set = (k, v) => { const d = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true });
    t.after(() => d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]); };
  set("window", { AudioContext: Ctx });
  set("navigator", { userAgent: "iPhone", mediaDevices: { enumerateDevices: async () => devices } });
  const player = new ZeusVoicePlayer(), events = []; player.inCall = true;
  player.getAudioContext();
  assert.equal(opts.latencyHint, "playback");
  player.onEvent = (e, d) => events.push(e + " " + d);
  const audio = { sinkId: "", setSinkId: async id => { audio.sinkId = id; } };
  Object.assign(player, { speakerOn: true, speakerOut: { audio } });
  const out = (deviceId, label) => ({ kind: "audiooutput", deviceId, label });
  devices = [out("default", "Default - Speaker"), out("s", "Speaker"), out("r", "Receiver")];
  await player.checkRoute();
  assert.equal(audio.sinkId, "");
  assert.match(events.pop(), /^route system speaker .*context 16000$/);
  devices[0] = out("default", "Default - Receiver");
  await player.checkRoute();
  assert.equal(audio.sinkId, "s");
  assert.match(events.pop(), /earpiece.*moved to speaker/);
  devices = [out("default", "Default - Sam's AirPods"), out("s", "Speaker"), out("b", "Sam's AirPods")];
  await player.checkRoute();
  assert.equal(audio.sinkId, "");
  assert.doesNotMatch(events.at(-1), /Sam/);
  const phone = [out("default", "Default - Speaker"), out("s", "Speaker"), out("r", "Receiver"), { kind: "audioinput", deviceId: "m", label: "iPhone Microphone" }];
  const check = async (rate, follows, ...extra) => { devices = [...phone, ...extra.map(l => out(l, l))];
    if (follows) devices[0] = out("default", "Default - " + extra[0]); return accessoryBypassed(rate); };
  assert.equal((await check(48000, false)).bypassed, false, "nothing connected");
  assert.equal((await check(24000, true, "Sam's AirPods Pro")).bypassed, false, "headphones");
  assert.equal((await check(16000, true, "CarPlay")).bypassed, false, "CarPlay");
  assert.equal((await check(16000, true, "HandsFreeLink")).bypassed, false, "a car playing over the hands-free link");
  assert.equal((await check(48000, false, "HandsFreeLink")).carMic, null, "a car with no mic listed");
  devices.push({ kind: "audioinput", deviceId: "cm", label: "HandsFreeLink" });
  const car = await accessoryBypassed(48000);
  assert.deepEqual([car.bypassed, car.carMic, car.playing], [true, "cm", false]);
  assert.match(car.detail, /mics phone,external/);
  // Recorded from an iPhone in a car on plain Bluetooth: the car is listed, the phone is playing.
  assert.equal((await check(48000, false, "Summit")).bypassed, true, "a car the phone is playing over");
  assert.equal((await check(48000, false, "CarPlay")).bypassed, true, "CarPlay the phone is playing over");
  const hidden = await check(16000, false);
  assert.equal(hidden.bypassed, true, "a car missing from the list");
  assert.doesNotMatch((await check(24000, true, "Sam's AirPods Pro")).detail, /Sam/);
});

test("compact speech keeps peaks and detail at half the size", async () => {
  const { renderVoicePcm } = await import("../server/src/voicePcm.ts");
  const mp3 = fs.readFileSync(new URL("./fixtures/user-interrupts.mp3", import.meta.url));
  const full = await renderVoicePcm(mp3, 48000), half = await renderVoicePcm(mp3, 48000, true);
  assert.equal(half.length - 12, (full.length - 12) / 2);
  assert.equal(half.toString("latin1", 0, 4), "ZP16");
  let worst = 0;
  for (let i = 0; i < (full.length - 12) / 4; i++) worst = Math.max(worst, Math.abs(full.readFloatLE(12 + i * 4) - half.readInt16LE(12 + i * 2) / 16384));
  assert.ok(worst < 1 / 32000, String(worst));
});

test("voice calls default to Sonnet 5.5, and a saved choice wins", async t => {
  const { DuetStore } = await import("../server/src/store/db.ts");
  const { DuetService } = await import("../server/src/duet/service.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-model-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true }); });
  const options = [{ id: "effort", values: ["low", "medium"] }];
  service.capabilities = [{ provider: "claudeAgent", instanceId: "claudeAgent", enabled: true,
    models: ["claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6", "claude-sonnet-5-5"].map(slug => ({ slug, name: slug, options })) }];
  const picked = service.pickFastVoiceModel();
  assert.equal(picked.model, "claude-sonnet-5-5");
  assert.deepEqual(picked.options, { effort: "low" });
  assert.equal(service.pickFastVoiceModel("claudeAgent", "claude-opus-5-5").model, "claude-opus-5-5");
});

test("a measured height is used only while the keyboard covers the page", () => {
  const at = (v) => keyboardHeight({ layout: 844, visual: 844, scale: 1, typing: false, ...v });
  assert.equal(at({}), null);
  assert.equal(at({ visual: 508.4, typing: true }), 508);
  assert.equal(at({ visual: 508 }), null, "keyboard closed but iOS still reports the short height");
  assert.equal(at({ visual: 782, typing: true }), null, "slightly short after the keyboard closes");
  assert.equal(at({ visual: 422, scale: 2, typing: true }), null, "pinch zoom");
});

test("Return adds a line on a phone and sends with a mouse", () => {
  const key = (over = {}) => ({ key: "Enter", shiftKey: false, metaKey: false, ctrlKey: false, nativeEvent: {}, ...over });
  assert.equal(sendsMessage(key(), true), false);
  assert.equal(sendsMessage(key(), false), true);
  assert.equal(sendsMessage(key({ shiftKey: true }), false), false);
  assert.equal(sendsMessage(key({ metaKey: true }), true), true);
  assert.equal(sendsMessage(key({ nativeEvent: { isComposing: true } }), false), false);
  assert.equal(sendsMessage(key({ key: "a" }), false), false);
});

test("a sentence that ends in bold is spoken at once, and a bold word is not cut", async () => {
  const { extractNextStreamableVoiceChunk: next } = await import("../server/src/duet/service.ts");
  assert.equal(next("**The build is green.** Next I will", 0, true).chunk, "**The build is green.**");
  assert.equal(next("Version 3.5 of **Node", 0, true)?.chunk, undefined);
});

test("a long message in a session is read whole, once", async t => {
  const { DuetStore } = await import("../server/src/store/db.ts");
  const { DuetService } = await import("../server/src/duet/service.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-long-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true }); });
  let reads = 0, fails = true;
  const items = [{ itemId: "a", position: 0, role: "user", text: "Short" }, { itemId: "b", position: 1, role: "assistant", status: "completed", text: "The start", textTruncated: true }];
  service.client = {
    readThreadFromPosition: async () => ({ thread: { threadId: "x" }, items: items.map(i => ({ ...i })), runs: [], totalItems: 2 }),
    listPendingRequests: async () => [],
    readFullItemText: async () => { reads++; if (fails) throw new Error("busy"); return "The start and the end"; },
  };
  const texts = async () => (await service.getThreadDetail("x")).items.map(i => i.text);
  assert.deepEqual(await texts(), ["Short", "The start"], "what there is, when the rest cannot be read");
  fails = false;
  assert.deepEqual(await texts(), ["Short", "The start and the end"]);
  assert.deepEqual(await texts(), ["Short", "The start and the end"]);
  assert.equal(reads, 2, "read again only after a failure");
});

test("words that could not be sent go back in front of what is in the box", async () => {
  const kept = {}; globalThis.localStorage ??= { getItem: k => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; }, removeItem: k => { delete kept[k]; } };
  const { giveBack } = await import("../web/src/drafts.ts");
  giveBack("everything", "second"); giveBack("everything", "first");
  assert.match(localStorage.getItem("zeus-drafts"), /first\\nsecond/);
});

test("an earpiece move iOS refuses without a tap is made by the next tap", async t => {
  const { ZeusVoicePlayer } = await import("../web/src/voiceAudio.ts");
  const set = (k, v) => { const d = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true });
    t.after(() => d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]); };
  const out = (deviceId, label) => ({ kind: "audiooutput", deviceId, label });
  let devices = [out("default", "Default - Receiver"), out("s", "Speaker")];
  set("navigator", { userAgent: "iPhone", mediaDevices: { enumerateDevices: async () => devices } });
  let tapped = false, offered = false;
  const audio = { sinkId: "", setSinkId: id => {
    if (!tapped) return Promise.reject(Object.assign(new Error("no tap"), { name: "NotAllowedError" }));
    audio.sinkId = id; return Promise.resolve();
  } };
  const player = new ZeusVoicePlayer(), events = [];
  player.onEvent = (e, d) => events.push(e + " " + d);
  player.onEarpiece = needs => { offered = needs; };
  Object.assign(player, { speakerOn: true, speakerOut: { audio }, streamToSpeaker: true });
  await player.checkRoute();
  assert.equal(offered, true, "the call can ask for the tap");
  assert.match(events.pop(), /earpiece.*move refused NotAllowedError/);

  assert.equal(await player.moveToSpeaker(), false, "still refused: ask again");
  assert.equal(offered, true);

  tapped = true;
  const moved = player.moveToSpeaker();
  assert.equal(audio.sinkId, "s", "asked for within the tap itself");
  assert.equal(await moved, true);
  assert.equal(offered, false);
  assert.equal(player.moveToSpeaker(), null, "only once");

  // Headphones connected meanwhile: nothing left over may pull the sound off them.
  Object.assign(audio, { sinkId: "" }); tapped = false;
  await player.checkRoute();
  player.forgetMove();
  assert.equal(offered, false);
  assert.equal(player.moveToSpeaker(), null);

  // Earpiece mode chosen: the loudspeaker is not forced.
  await player.checkRoute();
  player.streamToSpeaker = false;
  assert.equal(player.moveToSpeaker(), null);
});
