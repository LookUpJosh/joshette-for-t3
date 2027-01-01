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
/** How long each decoding in turn takes. Nothing listed means at once. */
let decodeMs = [];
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
  state = "suspended"; sampleRate = 48000; born = performance.now(); get currentTime() { return (performance.now() - this.born) / 1000; } baseLatency = 0.01; destination = node();
  async resume() { if (this.state !== "closed") this.state = "running"; }
  async suspend() { this.state = "suspended"; }
  async close() { this.state = "closed"; }
  createAnalyser() { return node({ frequencyBinCount: 4, getByteTimeDomainData() {} }); }
  createGain() { return node({ gain: { ...param } }); }
  createOscillator() { return node({ frequency: { ...param }, start() {}, stop() {} }); }
  createMediaStreamDestination() { return node({ stream: {} }); }
  createBuffer(_, length, sampleRate) { const pcm = new Float32Array(length); return { length, sampleRate, numberOfChannels: 1, getChannelData: () => pcm, copyToChannel() {} }; }
  createBufferSource() { const s = node({ start() { if (s.onended) setTimeout(s.onended, 10); }, stop() { s.onended?.(); } }); return s; }
  async decodeAudioData() { await wait(decodeMs.shift() ?? 0); return this.createBuffer(1, 4800, 48000); }
};

// The iPhone's own player: it starts at once and a clip lasts a tenth of a second.
globalThis.Audio = class extends globalThis.Audio {
  async play() { this.paused = false; setTimeout(() => { this.onplaying?.(); setTimeout(() => this.onended?.(), 100); }, 0); }
};
URL.createObjectURL = () => "blob:clip";
URL.revokeObjectURL = () => {};

const player = () => { const p = new ZeusVoicePlayer(); p.streamToSpeaker = true; p.unlock(); return p; };

/** Two sentences: the words of the second come `words` ms late, and its voice takes `voice` ms. */
async function reply(words, voice, native = false) {
  api.voiceSpeak = async (text) => { if (text.startsWith("Second")) await wait(voice); return new ArrayBuffer(64); };
  const p = player(), log = [];
  let ended = false;
  p.onEvent = (event, detail) => log.push(detail);
  p.beginStream("r", { native, onEnd: () => { ended = true; } });
  p.pushStreamSentence("r", 0, "First sentence.", false);
  await wait(words);
  p.pushStreamSentence("r", 1, "Second sentence.", true);
  for (let i = 0; i < 200 && !ended; i++) await wait(20);
  assert.ok(ended);
  return log.at(-1);
}
const spent = (line) => {
  const found = /longest wait before sentence 2: words ([\d.]+) s, voice ([\d.]+) s, other ([\d.]+) s/.exec(line);
  assert.ok(found, line);
  return found.slice(1).map(Number);
};
const near = (got, meant) => assert.ok(Math.abs(got - meant) <= 0.3, `${got} is not about ${meant}`);

test("a long silence that waited for the words says so", async () => {
  const [words, voice] = spent(await reply(1600, 0));
  near(words, 1.4);
  near(voice, 0);
});

test("a long silence that waited for the voice says so", async () => {
  const [words, voice] = spent(await reply(0, 1600));
  near(words, 0);
  near(voice, 1.4);
});

test("a silence that was both is split between them", async () => {
  const [words, voice] = spent(await reply(900, 900));
  near(words, 0.7);
  near(voice, 0.9);
});

test("a reply without a long silence says nothing about it", async () => {
  assert.doesNotMatch(await reply(100, 0), /longest wait/);
});

test("the iPhone's own player says where its silence went too", async () => {
  const line = await reply(1600, 0, true);
  assert.match(line, /Native MP3/);
  const [words, voice] = spent(line);
  near(words, 1.5);
  near(voice, 0);
});

test("decoding counts as the voice, not as other", async () => {
  decodeMs = [0, 1600];
  const [words, voice, other] = spent(await reply(0, 0));
  near(words, 0);
  near(voice, 1.5);
  near(other, 0);
});

test("a sentence that waits its turn behind an earlier one counts that as the voice", async () => {
  // Three voices are made at a time, so the fourth sentence starts only when the first one's is done.
  api.voiceSpeak = async (text) => { if (/^(One|Four)/.test(text)) await wait(1500); return new ArrayBuffer(64); };
  const p = player(), log = [];
  let ended = false;
  p.onEvent = (event, detail) => log.push(detail);
  p.beginStream("q", { onEnd: () => { ended = true; } });
  ["One.", "Two.", "Three.", "Four."].forEach((text, i) => p.pushStreamSentence("q", i, text, i === 3));
  for (let i = 0; i < 300 && !ended; i++) await wait(20);
  assert.ok(ended);
  const found = /before sentence 4: words ([\d.]+) s, voice ([\d.]+) s, other ([\d.]+) s/.exec(log.at(-1));
  assert.ok(found, log.at(-1));
  const [words, voice, other] = found.slice(1).map(Number);
  near(words, 0);
  near(voice, 1.2);
  near(other, 0);
});
