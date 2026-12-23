import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { groupSentences } from "../server/src/voice.ts";
import { VoiceCompare } from "../server/src/voiceCompare.ts";
import { remainingAfterReopen, saidMore, silenceFor } from "../web/src/turnPause.ts";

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
  // Safari stopped after a one second breath: send at 1.6 s, not at the old 2.4 s.
  assert.equal(remainingAfterReopen(1500, 1000), 600);
  assert.equal(remainingAfterReopen(3000, 1000), 2000);
  assert.equal(saidMore("how is the build going", "How is the build going?"), false);
  assert.equal(saidMore("how is the build", "how is the build going"), true);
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
  const player = new ZeusVoicePlayer(), events = [];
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
