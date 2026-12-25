import test from "node:test";
import assert from "node:assert/strict";
import { RELEASE_MS, ZeusVoicePlayer } from "../web/src/voiceAudio.ts";
import { restAudioInBackground } from "../web/src/audioRest.ts";
import { api } from "../web/src/api.ts";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const session = { type: "auto", state: "inactive" };
Object.defineProperty(globalThis, "navigator", { configurable: true,
  value: { audioSession: session, userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 } });
globalThis.window = globalThis;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

let contexts = [], elements = [], wake = async () => {}, clip = 20;
const node = (extra = {}) => ({ connect: (to) => to, disconnect() {}, ...extra });
const param = { setValueAtTime() {}, linearRampToValueAtTime() {} };
globalThis.Audio = class extends EventTarget {
  paused = true; src = ""; srcObject = null; played = false;
  constructor() { super(); elements.push(this); }
  async play() { this.paused = false; this.played = true; }
  pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
  removeAttribute(name) { this[name] = ""; }
  load() {}
};
globalThis.AudioContext = class {
  state = "suspended"; sampleRate = 48000; currentTime = 0; baseLatency = 0.01; destination = node();
  constructor() { contexts.push(this); }
  async resume() { await wake(); if (this.state !== "closed") this.state = "running"; }
  async suspend() { this.state = "suspended"; }
  async close() { this.state = "closed"; }
  createAnalyser() { return node({ frequencyBinCount: 4, getByteTimeDomainData() {} }); }
  createGain() { return node({ gain: { ...param } }); }
  createOscillator() { return node({ frequency: { ...param }, start() {}, stop() {} }); }
  createMediaStreamDestination() { return node({ stream: {} }); }
  createBuffer(_, length, sampleRate) { const pcm = new Float32Array(length); return { length, sampleRate, numberOfChannels: 1, getChannelData: () => pcm, copyToChannel() {} }; }
  createBufferSource() { const s = node({ start() { if (s.onended) setTimeout(s.onended, clip); }, stop() { s.onended?.(); } }); return s; }
  async decodeAudioData() { return this.createBuffer(1, 4800, 48000); }
};
api.voiceSpeak = async () => new ArrayBuffer(64);

/** Nothing iOS could count as this page playing or capturing. */
function silent(player) {
  assert.ok(contexts.every((c) => c.state === "closed"), "no context left open: " + contexts.map((c) => c.state));
  assert.ok(elements.every((e) => e.paused && !e.src && !e.srcObject), "no element keeps its sound");
  assert.equal(session.type, "auto");
  assert.match(player.audioHeld(), /^context none, speaker none, native none/);
}
function fresh() {
  contexts = []; elements = []; wake = async () => {}; clip = 20; session.type = "auto";
  const player = new ZeusVoicePlayer();
  player.streamToSpeaker = true;
  return player;
}
/** What a tap on the call button does, then the chime before the mic. */
async function openCall(player) {
  player.unlock();
  player.inCall = true;
  return player.warmSpeaker(async () => 0);
}
const endCall = (player) => { player.inCall = false; player.stop(); };

test("a call keeps its audio, and ending it lets everything go", async () => {
  const player = fresh();
  assert.match(await openCall(player), /^ready/);
  player.stop(); // an interruption, or the mic opening
  await wait(RELEASE_MS + 100);
  assert.equal(player.contextState(), "running", "kept between turns");
  assert.ok(elements.some((e) => e.srcObject));
  session.type = "playback"; // left behind by a hint that overlapped another
  endCall(player);
  await wait(RELEASE_MS + 100);
  silent(player);
});

test("coming back to the app after a call wakes nothing, but does during a call", async () => {
  const player = fresh();
  await openCall(player);
  contexts[0].state = "interrupted";
  player.ensureRunning();
  await wait(5);
  assert.equal(contexts[0].state, "running", "a live call wakes on return");
  endCall(player);
  contexts[0].state = "interrupted";
  player.ensureRunning();
  await wait(5);
  assert.equal(contexts[0].state, "interrupted", "not once it has ended");
  await wait(RELEASE_MS + 100);
  player.ensureRunning();
  silent(player);
  assert.equal(contexts.length, 1);
});

test("the next call starts like the first one after a launch", async () => {
  const player = fresh();
  await openCall(player);
  endCall(player);
  await wait(RELEASE_MS + 100);
  const before = elements.length;
  assert.match(await openCall(player), /^ready/);
  assert.equal(contexts.length, 2);
  assert.equal(player.contextState(), "running");
  assert.ok(elements.slice(before).some((e) => e.srcObject && e.played), "a new loudspeaker element, allowed by the tap");
  endCall(player);
  await wait(RELEASE_MS + 100);
  silent(player);
});

test("calling again at once is not cut off by the previous call's release", async () => {
  const player = fresh();
  await openCall(player);
  endCall(player);
  await wait(50);
  assert.match(await openCall(player), /^ready/);
  await wait(RELEASE_MS + 100);
  assert.equal(player.contextState(), "running");
  endCall(player);
  await wait(RELEASE_MS + 100);
  silent(player);
});

test("a call ended during its chime still lets go", async () => {
  const player = fresh();
  player.unlock();
  player.inCall = true;
  const warm = player.warmSpeaker(async () => 600);
  await wait(50);
  endCall(player);
  await warm;
  await wait(RELEASE_MS + 100);
  silent(player);
});

test("Listen plays to its end, then lets go; so does stopping or a refusal", async () => {
  const player = fresh();
  // Slow to wake, and longer than every timer here.
  wake = () => wait(RELEASE_MS + 200);
  clip = 2300;
  let ended = false;
  player.unlock();
  const playing = player.speak("Hello there.", { onEnd: () => { ended = true; } });
  await wait(RELEASE_MS + 100);
  assert.notEqual(player.contextState(), "none", "not released while it wakes");
  await wait(2200);
  assert.equal(player.contextState(), "running", "not released while it plays");
  await playing;
  assert.ok(ended);
  await wait(RELEASE_MS + 100);
  silent(player);

  wake = async () => {};
  player.unlock();
  void player.speak("Hello there.");
  await wait(50);
  assert.equal(player.isSpeaking(), true);
  player.stop();
  await wait(RELEASE_MS + 100);
  silent(player);

  wake = async () => { throw new Error("no"); };
  let blocked = false;
  await player.speak("Hello there.", { onBlocked: () => { blocked = true; } });
  assert.ok(blocked);
  await wait(RELEASE_MS + 100);
  silent(player);
});

test("after a phone call or Siri, a tap on Listen plays; when the phone keeps the sound, it says so", async () => {
  const player = fresh();
  player.inCall = true;
  player.unlock();
  await wait(20);
  contexts[0].state = "interrupted"; // iOS's own word for it; its audio is back a moment after resume()
  wake = () => wait(60);
  let ended = false, blocked = false;
  player.unlock();
  await player.speak("Hello there.", { onEnd: () => { ended = true; }, onBlocked: () => { blocked = true; } });
  assert.deepEqual([ended, blocked], [true, false]);

  contexts[0].state = "interrupted";
  wake = () => new Promise(() => {});
  ended = false;
  await Promise.race([player.speak("Hello there.", { onEnd: () => { ended = true; }, onBlocked: () => { blocked = true; } }), wait(6000)]);
  assert.deepEqual([ended, blocked], [false, true], "not silent for ever");
  assert.equal(player.isSpeaking(), false);
  player.inCall = false;
  player.stop();
});

test("audio made ready by a tap that led nowhere is given back", async () => {
  const player = fresh();
  player.unlock();
  await wait(2200);
  silent(player);
});

test("leaving the app lets go at once, and returning only looks", async () => {
  const player = fresh(), sent = [];
  const doc = Object.assign(new EventTarget(), { hidden: false }), win = new EventTarget();
  globalThis.document = doc;
  for (const name of ["addEventListener", "removeEventListener"]) globalThis[name] = win[name].bind(win);
  const go = (hidden) => { doc.hidden = hidden; doc.dispatchEvent(new Event("visibilitychange")); };
  const off = restAudioInBackground(player, (event, detail) => sent.push(`${event} ${detail}`));
  await wait(1600);
  assert.match(sent[0], /^audio-launch at once context none, .* \/ settled context none/);
  assert.equal(contexts.length + elements.length, 0, "a launch makes no audio");

  clip = 5000;
  player.unlock();
  void player.speak("A long reply.");
  await wait(50);
  assert.equal(player.isSpeaking(), true);
  go(true);
  silent(player); // no timer needed: they stop in the background
  go(false);
  win.dispatchEvent(new Event("focus"));
  await wait(1600);
  silent(player);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /^audio-return at once context none/);

  await openCall(player);
  go(true);
  go(false);
  assert.equal(player.contextState(), "running", "a live call keeps its audio");
  endCall(player);
  await wait(RELEASE_MS + 100);
  silent(player);
  off();
});
