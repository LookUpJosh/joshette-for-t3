import test from "node:test";
import assert from "node:assert/strict";
import { sharedVoicePlayer as player, WARM_GAP_MS, WARM_LIMIT_MS, WARM_MS } from "../web/src/voiceAudio.ts";
import { LET_GO_LIMIT_MS, MicRelease } from "../web/src/micRelease.ts";

const log = [];
let play = async () => {};
const session = { type: "auto" };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { audioSession: session } });
globalThis.Audio = class {
  addEventListener() {}
  async play() { await play(); log.push(`play ${session.type}`); }
  pause() { log.push("pause"); }
};
const node = (extra = {}) => ({ connect: (to) => to, disconnect() {}, ...extra });
globalThis.window = globalThis;
globalThis.AudioContext = class {
  state = "suspended"; sampleRate = 48000; currentTime = 0; destination = node();
  async resume() { this.state = "running"; log.push("resume"); }
  createAnalyser() { return node(); }
  createGain() { return node({ gain: {} }); }
  createOscillator() { return node({ frequency: {}, start: () => log.push("tone"), stop: () => log.push("tone off") }); }
  createMediaStreamDestination() { return node({ stream: {} }); }
};

test("a new call settles on the loudspeaker before its mic opens", async () => {
  player.inCall = player.streamToSpeaker = true;
  const began = performance.now();
  const both = [player.warmSpeaker(), player.warmSpeaker()];
  assert.equal(both[0], both[1]);
  assert.match(await both[0], /^ready/);
  assert.ok(performance.now() - began >= WARM_MS - 20, "sound really played for a moment");
  assert.equal(log.filter((l) => l === "tone").length, 1, "once, however often it is asked");
  assert.ok(log.includes("resume") && log.includes("play playback"));
  assert.equal(log.at(-1), "pause");
  assert.equal(session.type, "auto", "the mic opens with the session as it was");
});

test("a refused or stuck speaker never holds up the call", async () => {
  play = async () => { throw new DOMException("no", "NotAllowedError"); };
  assert.match(await player.warmSpeaker(), /^refused/);
  play = () => new Promise(() => {});
  const began = performance.now();
  assert.match(await player.warmSpeaker(), /^timed out/);
  assert.ok(performance.now() - began < WARM_LIMIT_MS + 200);
  assert.equal(session.type, "auto");
});

test("the chime plays in full with the mic still closed, and a failed one costs nothing", async () => {
  play = async () => {};
  log.length = 0;
  let out;
  const began = performance.now();
  await player.warmSpeaker(async (node) => { out = node; log.push(`chime ${session.type}`); return 500; });
  assert.ok(out, "gets the loudspeaker");
  assert.ok(performance.now() - began >= 480, "the mic waits for its end");
  assert.ok(log.indexOf("play playback") < log.indexOf("chime playback") && log.at(-1) === "pause");
  assert.match(await player.warmSpeaker(async () => { throw new Error("x"); }), /^failed/);
  assert.equal(session.type, "auto");
});

test("the chime is never the first thing the loudspeaker plays", async () => {
  play = async () => {};
  log.length = 0;
  const began = performance.now();
  let after = 0;
  await player.warmSpeaker(async () => { after = performance.now() - began; log.push("chime"); return 500; });
  const steps = log.filter((l) => /^(play|pause|chime)/.test(l));
  assert.deepEqual(steps, ["play playback", "pause", "play playback", "chime", "pause"]);
  assert.ok(after >= WARM_MS + WARM_GAP_MS - 30, "a whole inaudible moment came before it");
});

test("the first reply can be settled while it is being fetched, never while it is heard", async () => {
  player.speaking = true;
  assert.equal(player.warmSpeaker(), null);
  log.length = 0;
  assert.match(await player.warmSpeaker(undefined, true), /^ready/);
  assert.equal(log.at(-1), "pause", "it has really stopped before the reply's mic opens");
  player.speakerOn = true;
  assert.equal(player.warmSpeaker(undefined, true), null);
  player.speaking = player.speakerOn = false;
});

test("settling waits until the phone says the mic is closed, but not for ever", async () => {
  const mic = new MicRelease(), rec = {};
  assert.equal(await mic.done(), true, "no mic was open");
  mic.watch(rec);
  let told;
  const wait = mic.done().then((v) => { told = v; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(told, undefined, "asking the mic to close is not enough");
  rec.onend();
  await wait;
  assert.equal(told, true);
  mic.watch({});
  const began = performance.now();
  assert.equal(await mic.done(), false);
  assert.ok(performance.now() - began < LET_GO_LIMIT_MS + 200);
  const gone = {};
  const fresh = new MicRelease();
  fresh.ended(gone);
  fresh.watch(gone);
  assert.equal(await fresh.done(), true, "one that ended by itself has nothing more to say");
});

test("the earpiece setting, cars and other devices are left alone", () => {
  player.streamToSpeaker = false;
  assert.equal(player.warmSpeaker(), null);
});
