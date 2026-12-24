import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { MPEGDecoder } from "mpg123-decoder";
import { resampleVoice } from "../server/src/voicePcm.ts";
import { analyseClip, EchoPath, hopFor, SpectralTalkDetector } from "../web/src/echoModel.ts";
import { ZeusVoicePlayer } from "../web/src/voiceAudio.ts";
import { api } from "../web/src/api.ts";
import { loadVoiceToggle, saveVoiceToggle } from "../web/src/voiceOutput.ts";

const RATE = 48000, HOP = hopFor(RATE);
async function speech(name) {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  const { channelData, sampleRate } = decoder.decode(fs.readFileSync(new URL(`./fixtures/${name}.mp3`, import.meta.url)));
  decoder.free();
  return resampleVoice(channelData[0], sampleRate, RATE);
}
const reply = await speech("zeus-reply"), voice = await speech("user-interrupts");
const user = voice.subarray(voice.findIndex(v => Math.abs(v) > 0.02));
const reference = analyseClip(reply, RATE);
const level = a => { let e = 0, n = 0; for (const v of a) if (Math.abs(v) > 0.01) { e += v * v; n++; } return Math.sqrt(e / n); };

/** Raw loudspeaker echo at the mic: small speaker, room reflections, delay, and an unsynchronised media clock. */
function listen(path, options) { return listenAt(RATE, reply, user, reference, path, options); }
function listenAt(RATE, reply, user, reference, path, { gain, delay, clock = 0.04, talk = null, volume = 1, ambient = 0.005, lead = 0 }) {
  let low = 0, seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5;
  const mic = Float32Array.from(reply, () => random() * ambient);
  const small = Float32Array.from(reply, v => { low = 0.934 * low + 0.066 * v; return Math.tanh((v - low) * 3) / 3; });
  for (let k = 0; k < 14; k++) {
    const at = Math.round((delay + k * 11) * RATE / 1000), g = gain * (k ? 0.5 * Math.exp(-k / 5) * (k % 2 ? -1 : 1) : 1);
    for (let i = 0; i + at < mic.length; i++) mic[i + at] += small[i] * g * (i > 4 * RATE ? volume : 1);
  }
  if (talk) {
    const g = talk.level / level(user), at = Math.round(talk.at * RATE);
    for (let i = 0; i < user.length; i++) mic[at + i] += user[i] * g;
  }
  const HOP = hopFor(RATE), detector = new SpectralTalkDetector(path), block = new Float32Array(HOP * 2);
  // The mic opens while the first sentence is still being prepared.
  for (let time = -lead; time < 0; time += HOP / RATE) {
    block.copyWithin(0, HOP);
    for (let i = HOP; i < HOP * 2; i++) block[i] = random() * ambient;
    if (detector.process(block, RATE, time, () => null).triggered) return time;
  }
  for (let end = HOP; end <= mic.length; end += HOP) {
    block.copyWithin(0, HOP);
    block.set(mic.subarray(end - HOP, end), HOP);
    const time = end / RATE;
    if (detector.process(block, RATE, time, t => reference[Math.round((t + clock + random() * 0.012) * RATE / HOP) - 1] ?? null).triggered) return time;
  }
  return null;
}

test("Zeus never interrupts itself through an unprocessed mic, from the first reply on", () => {
  for (const gain of [0.02, 0.2, 0.6, 1.4]) for (const delay of [15, 90, 200]) {
    const path = new EchoPath();
    for (let turn = 0; turn < 2; turn++) assert.equal(listen(path, { gain, delay }), null, JSON.stringify({ gain, delay, turn }));
  }
});

test("a second voice is caught quickly while Zeus is talking", () => {
  for (const gain of [0.02, 0.2, 0.6]) for (const at of [3, 5.5]) {
    const path = new EchoPath();
    listen(path, { gain, delay: 60 });
    const hit = listen(path, { gain, delay: 60, talk: { at, level: Math.max(0.02, level(reply) * gain * 1.3) } });
    assert.ok(hit >= at && hit < at + 0.8, JSON.stringify({ gain, at, hit }));
  }
});

/** Speech has little above 8 kHz here, so plain interpolation is close enough. */
const at = (pcm, rate) => Float32Array.from({ length: Math.floor(pcm.length * rate / RATE) }, (_, i) => pcm[Math.round(i * RATE / rate)] ?? 0);

test("talk-over is as quick on headset, USB car and hands-free rates, even in a short first reply", () => {
  for (const rate of [44100, 24000, 16000]) {
    const zeus = at(reply, rate), person = at(user, rate), heard = analyseClip(zeus, rate);
    const run = (path, options) => listenAt(rate, zeus, person, heard, path, { lead: 0.4, ...options });
    for (const gain of [0.02, 0.2, 0.6]) for (const delay of [15, 90, 200]) {
      const path = new EchoPath();
      for (let turn = 0; turn < 2; turn++) assert.equal(run(path, { gain, delay }), null, JSON.stringify({ rate, gain, delay, turn }));
    }
    for (const gain of [0.05, 0.2]) for (const start of [2, 3]) for (const first of [true, false]) {
      const path = new EchoPath();
      if (!first) run(path, { gain, delay: 60 });
      const hit = run(path, { gain, delay: 60, talk: { at: start, level: Math.max(0.02, level(reply) * gain * 1.3) } });
      assert.ok(hit !== null && hit >= start && hit < start + 1, JSON.stringify({ rate, gain, start, first, hit }));
    }
  }
});

test("turning the volume up mid-reply is not an interruption", () => {
  for (const gain of [0.05, 0.4]) {
    const path = new EchoPath();
    listen(path, { gain, delay: 60 });
    assert.equal(listen(path, { gain, delay: 60, volume: 1.41 }), null);
  }
});

test("a louder room than last time never silences the next replies, and talk-over still works", () => {
  for (const ambient of [0.015, 0.05, 0.12]) for (const lead of [0, 0.4, 1.2]) {
    const path = new EchoPath();
    assert.equal(listen(path, { gain: 0.2, delay: 60, ambient: 0.0004 }), null);
    for (let turn = 0; turn < 3; turn++)
      assert.equal(listen(path, { gain: 0.2, delay: 60, ambient, lead }), null, JSON.stringify({ ambient, lead, turn }));
    if (!lead) continue; // Playback waits for the mic, so a reply always has some lead.
    const hit = listen(path, { gain: 0.2, delay: 60, ambient, lead, talk: { at: 3, level: Math.max(ambient, level(reply) * 0.3) } });
    assert.ok(hit >= 3 && hit < 4, JSON.stringify({ ambient, lead, hit }));
  }
});

test("mic worklet hands over consecutive blocks only when asked", () => {
  const posted = [];
  const context = { currentTime: 0, sampleRate: RATE, Float32Array,
    AudioWorkletProcessor: class { port = { postMessage: m => posted.push(m) }; },
    registerProcessor: (_, Processor) => { context.Processor = Processor; } };
  vm.runInNewContext(fs.readFileSync("web/public/voice-meter.js", "utf8"), context);
  const meter = new context.Processor({ processorOptions: { hop: 512 } });
  for (let q = 0; q < 8; q++) {
    context.currentTime = q * 128 / RATE;
    meter.process([[Float32Array.from({ length: 128 }, (_, i) => q * 128 + i)]]);
  }
  assert.equal(posted.length, 2);
  assert.deepEqual([posted[1].block[0], posted[1].block[511]], [512, 1023]);
  assert.ok(Math.abs(posted[1].time - 1024 / RATE) < 1e-9);
});

test("native streaming speaks the first sentence before the reply is finished, in order, to the end", async t => {
  const spoken = [], events = [];
  t.mock.method(api, "voiceSpeak", async (text, opts) => { assert.equal(opts.playbackHz, undefined); return new TextEncoder().encode(text).buffer; });
  const player = new ZeusVoicePlayer(); player.inCall = true;
  player.onEvent = event => events.push(event);
  player.ctx = { state: "running", sampleRate: RATE, suspend: async () => {}, resume: async () => {} };
  player.ensureContext = () => player.ctx;
  let finishClip;
  player.native = { paused: false, pause() {}, play() { this.onplaying(); finishClip = () => this.onended(); return Promise.resolve(); } };
  let ended = 0;
  player.beginStream("r", { native: true, onChunk: text => spoken.push(text), onEnd: () => ended++ });
  const settle = () => new Promise(r => setTimeout(r, 5));
  player.pushStreamSentence("r", 0, "One.", false);
  await settle();
  assert.deepEqual(spoken, ["One."]);
  player.pushStreamSentence("r", 1, "Two.", false);
  player.pushStreamSentence("r", 2, "Three.", true);
  await settle();
  assert.deepEqual(spoken, ["One."]);
  for (let i = 0; i < 3; i++) { finishClip(); await settle(); }
  assert.deepEqual(spoken, ["One.", "Two.", "Three."]);
  assert.equal(ended, 1);
  assert.deepEqual(events, ["finished"]);

  player.beginStream("s", { native: true, onChunk: text => spoken.push(text), onEnd: () => ended++ });
  player.pushStreamSentence("s", 0, "Four.", false);
  player.pushStreamSentence("s", 1, "Five.", true);
  await settle();
  player.stop();
  await settle();
  assert.deepEqual(spoken.slice(3), ["Four."]);
  assert.equal(ended, 1);
  assert.equal(events.at(-1), "stopped");
});

test("blocked native streaming offers the whole reply for tap to play", async t => {
  t.mock.method(api, "voiceSpeak", async () => new ArrayBuffer(4));
  const player = new ZeusVoicePlayer(); player.inCall = true;
  player.ctx = { state: "running", sampleRate: RATE, suspend: async () => {}, resume: async () => {} };
  player.ensureContext = () => player.ctx;
  player.native = { paused: true, pause() {}, play: () => Promise.reject(new DOMException("tap", "NotAllowedError")) };
  let blocked, ended = 0;
  player.beginStream("b", { native: true, onBlocked: text => { blocked = text; }, onEnd: () => ended++ });
  player.pushStreamSentence("b", 0, "One.", false);
  player.pushStreamSentence("b", 1, "Two.", true);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(blocked, "One. Two.");
  assert.equal(ended, 0);
});

test("a send during a restart is retried with one id, and other refusals are not", async t => {
  const ids = [];
  let failures = 2;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    ids.push(JSON.parse(init.body).clientId);
    if (failures-- > 0) throw new TypeError("Load failed");
    return Response.json({ accepted: true });
  });
  assert.deepEqual(await api.sendChat("everything", "hi", "voice"), { accepted: true });
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 1);
  let calls = 0;
  fetch.mock.mockImplementation(async () => { calls++; return Response.json({ error: "Zeus is currently finishing a turn." }, { status: 400 }); });
  await assert.rejects(api.sendChat("everything", "hi"), /finishing a turn/);
  assert.equal(calls, 1);
});

function streamPlayer(t, play) {
  const events = [];
  class FakeAudio extends EventTarget {
    paused = true;
    async play() { await play?.(); this.paused = false; }
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
  }
  const node = name => ({ name, to: new Set(), connect(n) { this.to.add(n); return n; }, disconnect() { this.to.clear(); } });
  const context = { state: "running", currentTime: 0, sampleRate: 48000, baseLatency: 0.01, destination: node("direct"),
    createMediaStreamDestination: () => Object.assign(node("stream"), { stream: {} }),
    createGain: () => ({ ...node("gain"), gain: { setValueAtTime() {}, linearRampToValueAtTime() {} } }) };
  const player = new ZeusVoicePlayer(); player.inCall = true;
  player.onEvent = (e, d) => events.push(e + " " + d);
  player.ctx = context;
  player.analyser = node("analyser");
  player.analyser.connect(context.destination);
  player.streamToSpeaker = true;
  const previous = globalThis.Audio;
  globalThis.Audio = FakeAudio;
  t.after(() => { globalThis.Audio = previous; });
  const output = () => [...player.analyser.to].map(n => n.name).join();
  return { player, output, events };
}

test("iPhone replies use the media stream only while the mic is live, and release it afterwards", async t => {
  const { player, output } = streamPlayer(t);
  await player.startSpeaker(player.runToken, false);
  assert.equal(output(), "direct");
  await player.startSpeaker(player.runToken, true);
  assert.equal(output(), "stream");
  assert.match(player.diagnostics(), /loudspeaker/);
  player.speakerOut.audio.pause(); // iOS pauses it on a route change
  await new Promise(r => setTimeout(r, 5));
  assert.equal(player.speakerOut.audio.paused, false);
  player.stop();
  await new Promise(r => setTimeout(r, 260));
  assert.equal(output(), "direct");
  assert.equal(player.speakerOut.audio.paused, true);
  await player.startSpeaker(player.runToken, true);
  assert.equal(output(), "stream");
  player.stop();
});

test("a refused or later paused media stream falls back to direct output, never silence", async t => {
  let allowed = false;
  const { player, output, events } = streamPlayer(t, () => { if (!allowed) throw new DOMException("no", "NotAllowedError"); });
  await player.startSpeaker(player.runToken, true);
  assert.equal(output(), "direct");
  assert.match(events.join(), /refused/);
  allowed = true;
  await player.startSpeaker(player.runToken, true);
  assert.equal(output(), "stream");
  allowed = false;
  player.speakerOut.audio.pause();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(output(), "direct");
});

test("a live streamed reply plays every sentence through the media stream, after the mic is ready", async t => {
  const { player, output } = streamPlayer(t);
  const window = globalThis.window, speak = api.voiceSpeak;
  globalThis.window = {};
  api.voiceSpeak = async text => text;
  t.after(() => { globalThis.window = window; api.voiceSpeak = speak; });
  const heard = [];
  let ready = false;
  Object.assign(player, { openBus: () => ({}), startLevelPump() {}, stopLevelPump() {}, decodeAudio: async (_, text) => text,
    scheduleBuffer: async (_ctx, _bus, text) => { heard.push([text, output(), ready]); } });
  await new Promise(done => {
    player.beginStream("m", { monitorMic: true, onEnd: done, routeReady: new Promise(r => setTimeout(() => { ready = true; r(); }, 20)) });
    player.pushStreamSentence("m", 0, "One.", false);
    player.pushStreamSentence("m", 1, "Two.", true);
  });
  assert.deepEqual(heard, [["One.", "stream", true], ["Two.", "stream", true]]);
  await new Promise(r => setTimeout(r, 260));
  assert.equal(output(), "direct");
});

test("iPhone defaults to the echo filter and native playback once, then keeps the user's choice", t => {
  const saved = new Map([["zeus.voice.native", "no"], ["zeus.voice.softwareEcho", "no"]]);
  const nav = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 };
  for (const [name, value] of Object.entries({ navigator: nav,
    localStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  for (const name of ["native", "softwareEcho"]) {
    assert.equal(loadVoiceToggle(name), true);
    saveVoiceToggle(name, false);
    assert.equal(loadVoiceToggle(name), false);
  }
  Object.assign(nav, { userAgent: "Mozilla/5.0 (Windows NT 10.0)", platform: "Win32", maxTouchPoints: 0 });
  saved.clear();
  assert.equal(loadVoiceToggle("native"), false);
  assert.equal(loadVoiceToggle("softwareEcho"), false);
  saveVoiceToggle("native", true);
  assert.equal(loadVoiceToggle("native"), true);
});
