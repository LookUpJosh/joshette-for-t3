import test from "node:test";
import assert from "node:assert/strict";
import { sharedVoicePlayer as player, WARM_LIMIT_MS, WARM_MS } from "../web/src/voiceAudio.ts";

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
  player.streamToSpeaker = true;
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

test("the earpiece setting, cars and other devices are left alone", () => {
  player.streamToSpeaker = false;
  assert.equal(player.warmSpeaker(), null);
});
