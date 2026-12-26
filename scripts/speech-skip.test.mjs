import test from "node:test";
import assert from "node:assert/strict";
import { ZeusVoicePlayer } from "../web/src/voiceAudio.ts";
import { api } from "../web/src/api.ts";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const session = { type: "auto", state: "inactive" };
Object.defineProperty(globalThis, "navigator", { configurable: true,
  value: { audioSession: session, userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 } });
globalThis.window = globalThis;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
const node = (extra = {}) => ({ connect: (to) => to, disconnect() {}, ...extra });
const param = { setValueAtTime() {}, linearRampToValueAtTime() {} };
globalThis.Audio = class extends EventTarget {
  paused = true; src = ""; srcObject = null;
  async play() { this.paused = false; }
  pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
  removeAttribute(name) { this[name] = ""; }
  load() {}
};
globalThis.AudioContext = class {
  state = "suspended"; sampleRate = 48000; currentTime = 0; baseLatency = 0.01; destination = node();
  async resume() { if (this.state !== "closed") this.state = "running"; }
  async suspend() { this.state = "suspended"; }
  async close() { this.state = "closed"; }
  createAnalyser() { return node({ frequencyBinCount: 4, getByteTimeDomainData() {} }); }
  createGain() { return node({ gain: { ...param } }); }
  createOscillator() { return node({ frequency: { ...param }, start() {}, stop() {} }); }
  createMediaStreamDestination() { return node({ stream: {} }); }
  createBuffer(_, length, sampleRate) { const pcm = new Float32Array(length); return { length, sampleRate, numberOfChannels: 1, getChannelData: () => pcm, copyToChannel() {} }; }
  createBufferSource() { const s = node({ start() { if (s.onended) setTimeout(s.onended, 10); }, stop() { s.onended?.(); } }); return s; }
  async decodeAudioData() { return this.createBuffer(1, 4800, 48000); }
};

const player = () => { const p = new ZeusVoicePlayer(); p.streamToSpeaker = true; p.unlock(); return p; };
/** The voice fails for any sentence that contains "BAD". */
const flaky = (fail = /BAD/) => { api.voiceSpeak = async (text) => { if (fail.test(text)) throw new Error("The voice returned nothing."); return new ArrayBuffer(64); }; };

test("a sentence the voice cannot make is skipped, and the rest of a spoken reply plays", async () => {
  flaky();
  const said = [], errors = [];
  let ended = false;
  await player().speak("First sentence is fine here. The BAD one cannot be made. Third sentence is fine too.", {
    onChunk: (chunk) => said.push(chunk), onError: (m) => errors.push(m), onEnd: () => { ended = true; },
  });
  assert.deepEqual(said, ["First sentence is fine here.", "Third sentence is fine too."]);
  assert.deepEqual(errors, ["Part of this reply could not be spoken. All of it is in the chat."], "it may have been the one that matters");
  assert.ok(ended);
});

test("a spoken reply where nothing can be made reports the failure once", async () => {
  flaky(/./);
  const errors = [];
  await player().speak("One sentence here. Another sentence there.", { onError: (m) => errors.push(m) });
  assert.deepEqual(errors, ["The voice returned nothing."]);
});

test("in a live reply, one failed sentence does not stop the ones after it", async () => {
  flaky();
  const p = player(), said = [], errors = [];
  let ended = false;
  p.beginStream("s1", { onChunk: (chunk) => said.push(chunk), onError: (m) => errors.push(m), onEnd: () => { ended = true; } });
  p.pushStreamSentence("s1", 0, "First sentence is fine here.", false);
  p.pushStreamSentence("s1", 1, "The BAD one cannot be made.", false);
  p.pushStreamSentence("s1", 2, "Third sentence is fine too.", false);
  p.pushStreamSentence("s1", 3, "And a last one after it.", true);
  for (let i = 0; i < 100 && !ended; i++) await wait(20);
  assert.ok(ended, "the reply finishes");
  assert.deepEqual(said, ["First sentence is fine here.", "Third sentence is fine too.", "And a last one after it."]);
  assert.deepEqual(errors, ["Part of this reply could not be spoken. All of it is in the chat."]);
});

test("in a live reply, an empty sentence is passed over, and an end that cannot be voiced is said", async () => {
  flaky();
  const p = player(), said = [], errors = [];
  let ended = false;
  p.beginStream("s2", { onChunk: (chunk) => said.push(chunk), onError: (m) => errors.push(m), onEnd: () => { ended = true; } });
  p.pushStreamSentence("s2", 0, "First sentence is fine here.", false);
  p.pushStreamSentence("s2", 1, "   ", false);
  p.pushStreamSentence("s2", 2, "The BAD one at the very end.", true);
  for (let i = 0; i < 100 && !ended; i++) await wait(20);
  assert.ok(ended);
  assert.deepEqual(said, ["First sentence is fine here."]);
  assert.deepEqual(errors, ["The voice stopped, so the end of this reply is only in the chat."], "a missing end is said");
});

test("in a live reply where every sentence fails, the failure is reported once", async () => {
  flaky(/./);
  const p = player(), errors = [];
  let ended = false;
  p.beginStream("s3", { onError: (m) => errors.push(m), onEnd: () => { ended = true; } });
  p.pushStreamSentence("s3", 0, "First sentence.", false);
  p.pushStreamSentence("s3", 1, "Second sentence.", true);
  for (let i = 0; i < 100 && !ended; i++) await wait(20);
  assert.ok(ended);
  assert.deepEqual(errors, ["The voice returned nothing."]);
});

test("a live reply whose rest never comes says that the end is only in the chat", async () => {
  flaky();
  const p = player(), errors = [];
  let ended = false;
  p.beginStream("s4", { onError: (m) => errors.push(m), onEnd: () => { ended = true; } });
  p.pushStreamSentence("s4", 0, "First sentence.", false);
  await wait(60);
  p.endStream("s4");
  for (let i = 0; i < 100 && !ended; i++) await wait(20);
  assert.deepEqual(errors, ["The voice stopped, so the end of this reply is only in the chat."]);
});
