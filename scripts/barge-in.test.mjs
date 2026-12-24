import fs from "node:fs";
import vm from "node:vm";
import { selectVoiceOutput, hintDuplex, saveOutputMode, loadOutputMode } from "../web/src/voiceOutput.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { BargeInVadDetector, EchoCancelledBargeInMonitor, micCracklesPlayback, requestPlaybackMic } from "../web/src/bargeIn.ts";
import { ZeusVoicePlayer, prepareSpeechBuffer } from "../web/src/voiceAudio.ts";
import { api } from "../web/src/api.ts";

test("sustained talk-over triggers once while TTS continues", () => {
  for (const mic of [0.012, 0.016, 0.022, 0.03, 0.04, 0.05, 0.08]) {
    const vad = new BargeInVadDetector({ isIOS: true });
    const hits = [];
    for (let nowMs = 0; nowMs < 2500; nowMs += 20) {
      if (vad.processFrame({ nowMs, ttsRms: 0.15, micRms: nowMs < 1000 ? 0.004 : mic }).triggered) hits.push(nowMs);
    }
    assert.deepEqual(hits, [1120], String(mic));
  }
});

test("calibrated echo and isolated clicks do not interrupt", () => {
  const vad = new BargeInVadDetector({ isIOS: true });
  for (let nowMs = 0; nowMs < 6000; nowMs += 20) {
    const ttsRms = 0.15 + 0.08 * Math.sin(nowMs / 100);
    const micRms = nowMs % 1000 < 40 ? 0.1 : ttsRms * 0.09;
    assert.equal(vad.processFrame({ nowMs, micRms, ttsRms }).triggered, false);
  }
});

test("AEC mic frames stop playing and scheduled sources, abort prefetch and reject late sentences", async t => {
  const frames = new Map(), sources = [], signals = [];
  let now = 0, id = 0, stopped = false, interrupted = 0, ended = 0;
  const node = () => ({ connect() {}, disconnect() {} });
  const ctx = {
    state: "running", sampleRate: 48000, currentTime: 0, destination: node(),
    createGain: () => ({ ...node(), gain: { setValueAtTime() {}, linearRampToValueAtTime() {} } }),
    createBiquadFilter: () => ({ ...node(), frequency: {}, Q: {} }),
    createMediaStreamSource: node,
    createAnalyser: () => ({ ...node(), frequencyBinCount: 128,
      getByteTimeDomainData: bins => bins.fill(147),
      getFloatTimeDomainData: bins => bins.fill(now < 1000 ? 0.004 : 0.03) }),
    createBufferSource: () => ({ ...node(), start(at) { this.startTime = at; sources.push(this); },
      stop(at) { this.stopTime = at; this.onended(); } }),
    decodeAudioData: async () => ({ duration: 3, sampleRate: 48000, length: 144000, numberOfChannels: 1, getChannelData: () => new Float32Array(144000) }),
  };
  const track = { addEventListener() {}, stop() { stopped = true; } };
  const globals = {
    window: { AudioContext: function () { return ctx; }, setTimeout() {} },
    performance: { now: () => now },
    navigator: { mediaDevices: { getUserMedia: async ({ audio }) => {
      assert.equal(audio.echoCancellation, true);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    } } },
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: key => frames.delete(key),
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  t.mock.method(api, "voiceSpeak", async (text, { signal }) => {
    signals.push(signal);
    if (text === "pending") return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason)));
    return new ArrayBuffer(1);
  });
  const player = new ZeusVoicePlayer(); player.inCall = true;
  let release;
  const routeReady = new Promise(resolve => { release = resolve; });
  player.beginStream("reply", { routeReady, onEnd: () => ended++ });
  ["playing", "queued", "pending"].forEach((text, seq) => player.pushStreamSentence("reply", seq, text, false));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sources.length, 0);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sources.length, 2);
  assert.ok(Math.abs(sources[1].startTime - sources[0].startTime - 2.988) < 1e-6);
  const monitor = new EchoCancelledBargeInMonitor({ isIOS: true });
  assert.ok(await monitor.start({
    getAudioContext: () => ctx, ensureContextRunning() {}, getTtsLevel: () => player.getOutputLevel(),
    onBargeIn() { interrupted++; player.stop(); },
  }));
  for (; now < 2000; now += 20) {
    ctx.currentTime = now / 1000;
    for (const [key, fn] of [...frames]) { frames.delete(key); fn(); }
  }
  player.pushStreamSentence("reply", 3, "late", true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(interrupted, 1);
  assert.equal(stopped, true);
  assert.equal(signals.length, 3);
  assert.ok(signals.every(s => s.aborted));
  assert.ok(sources.every(s => s.stopTime < 1.3));
  assert.equal(ended, 0);
  assert.equal(frames.size, 0);
});

test("WebKit playback routing covers affected Safari and ambiguous Home Screen agents", () => {
  for (const version of ["26.2", "26.5", "27.0", "27.1"]) {
    assert.equal(micCracklesPlayback("Version/" + version, true), true);
  }
  assert.equal(micCracklesPlayback("iPhone OS 18_7", true), true);
  assert.equal(micCracklesPlayback("Version/27.2", true), false);
  assert.equal(micCracklesPlayback("Version/27.0", false), false);
});

test("playback mic requests AEC and refuses explicitly unprocessed tracks", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let processed = true, calls = 0, stopped = 0;
  const track = { getSettings: () => ({ echoCancellation: processed }), stop: () => stopped++ };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    mediaDevices: { getUserMedia: async ({ audio }) => {
      calls++;
      assert.deepEqual(audio.echoCancellation, calls > 2 ? { exact: false } : true);
      assert.equal(audio.autoGainControl, false);
      assert.equal(audio.noiseSuppression, false);
      return stream;
    } },
  } });
  t.after(() => original ? Object.defineProperty(globalThis, "navigator", original) : delete globalThis.navigator);
  assert.equal(await requestPlaybackMic(), stream);
  processed = false;
  await assert.rejects(requestPlaybackMic(), /Echo cancellation/);
  assert.equal(stopped, 1);
  assert.equal(await requestPlaybackMic(true), stream);
  processed = true;
  await assert.rejects(requestPlaybackMic(true));
  assert.equal(stopped, 2);
});

test("playback mic ignores delayed loudspeaker echo and still detects a second voice", () => {
  const vad = new BargeInVadDetector({ isIOS: true });
  const output = ms => ms < 800 ? 0 : 0.13 + 0.06 * Math.sin(ms / 95);
  const hits = [];
  for (let nowMs = 0; nowMs < 5000; nowMs += 20) {
    const micRms = output(nowMs - 60) * 0.28 + (nowMs >= 4000 ? 0.105 : 0.003);
    const result = vad.processFrame({ nowMs, micRms, ttsRms: output(nowMs) });
    if (result.triggered) hits.push(nowMs);
  }
  assert.equal(hits.length, 1);
  assert.ok(hits[0] >= 4000 && hits[0] <= 4400);
});

test("native playback bypasses Web Audio and uses one MP3 for a normal reply", async t => {
  const { mp3Rate } = await import("../web/src/voiceAudio.ts");
  const mp3 = Uint8Array.of(255, 243, 100, 0).buffer;
  assert.equal(mp3Rate(mp3), 24000);
  const player = new ZeusVoicePlayer(); player.inCall = true;
  let calls = 0;
  t.mock.method(api, "voiceSpeak", async () => { calls++; return mp3; });
  player.native = { play() { this.onplaying(); this.onended(); return Promise.resolve(); }, pause() {} };
  await player.speakNative("One sentence. Another sentence. A third.", {});
  assert.equal(calls, 1);
  assert.match(player.diagnostics(), /Native MP3 24000/);
  assert.equal(player.isSpeaking(), false);
});

test("audio worklet detects talk-over and cancels native playback before the next part", async t => {
  const player = new ZeusVoicePlayer(); player.inCall = true;
  let paused = false, fetched = 0, interrupted = 0, naturalEnd = false;
  player.native = {
    play() { this.onplaying(); return Promise.resolve(); },
    pause() { paused = true; },
  };
  player.ctx = { state: "running", suspend() { assert.fail("mic context suspended"); },
    decodeAudioData: async () => null };
  t.mock.method(api, "voiceSpeak", async () => { fetched++; return new ArrayBuffer(1); });
  const playing = player.speakNative("Long sentence. ".repeat(210), {
    monitorMic: true, onEnd: () => naturalEnd = true,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(player.isSpeaking(), true);
  const detector = new BargeInVadDetector({ isIOS: true });
  const context = {
    currentTime: 0, sampleRate: 48000,
    AudioWorkletProcessor: class {
      port = { postMessage({ rms, ms }) {
        if (detector.processFrame({ micRms: rms, ttsRms: 0.12, nowMs: ms }).triggered) {
          interrupted++;
          player.stop();
        }
      } };
    },
    registerProcessor(name, Processor) {
      assert.equal(name, "zeus-voice-meter");
      context.meter = new Processor();
    },
  };
  vm.runInNewContext(fs.readFileSync("web/public/voice-meter.js", "utf8"), context);
  for (let block = 0; block < 600; block++) {
    context.currentTime = block * 128 / context.sampleRate;
    const mic = Float32Array.from({ length: 128 }, (_, i) =>
      Math.sin((block * 128 + i) * 2 * Math.PI * 440 / context.sampleRate) *
      (context.currentTime > 1 ? 0.034 : 0.004));
    context.meter.process([[mic]]);
    if (paused) break;
  }
  assert.ok(paused);
  assert.ok(context.currentTime > 1 && context.currentTime < 1.2);
  await playing;
  assert.equal(fetched, 1);
  assert.equal(interrupted, 1);
  assert.equal(naturalEnd, false);
});

test("output mode persists and uses real sinks only, with explicit fallback and session cleanup", async t => {
  let saved;
  const nav = { audioSession: { type: "auto" }, mediaDevices: {
    enumerateDevices: async () => [
      { kind: "audioinput", label: "Earpiece", deviceId: "wrong" },
      { kind: "audiooutput", label: "Phone receiver", deviceId: "private" },
      { kind: "audiooutput", label: "Built-in speaker", deviceId: "loud" },
    ],
  } };
  for (const [name, value] of Object.entries({ navigator: nav, localStorage: {
    setItem(_, v) { saved = v; }, getItem() { return saved; },
  } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  assert.equal(loadOutputMode(), "speaker");
  saveOutputMode("handset");
  assert.equal(loadOutputMode(), "handset");
  hintDuplex(false);
  assert.equal(nav.audioSession.type, "auto");
  const reset = hintDuplex(false, true);
  assert.equal(nav.audioSession.type, "playback");
  reset();
  assert.equal(nav.audioSession.type, "auto");
  const restore = hintDuplex(true);
  assert.equal(nav.audioSession.type, "play-and-record");
  const ids = [];
  const target = { setSinkId: async id => ids.push(id) };
  assert.match(await selectVoiceOutput("handset", target), /Phone receiver/);
  assert.match(await selectVoiceOutput("speaker", target), /Built-in speaker/);
  nav.mediaDevices.enumerateDevices = async () => [];
  assert.match(await selectVoiceOutput("handset", target), /may play aloud/);
  assert.match(await selectVoiceOutput("handset", {}), /headphones/);
  assert.match(await selectVoiceOutput("handset", { setSinkId: async () => { throw Error(); } }), /unavailable/);
  assert.deepEqual(ids, ["private", "loud", ""]);

  // iPhone: outputs are unnamed until the mic is live, then a plain "Speaker" must be chosen.
  const named = [{ kind: "audioinput", label: "iPhone Microphone", deviceId: "m" },
    { kind: "audiooutput", label: "Receiver", deviceId: "ear" }, { kind: "audiooutput", label: "Speaker", deviceId: "spk" }];
  const phone = { sinkId: "", async setSinkId(id) { this.sinkId = id; } };
  const seen = [];
  nav.mediaDevices.enumerateDevices = async () => named.map(d => ({ ...d, label: "", deviceId: "" }));
  await selectVoiceOutput("speaker", phone);
  assert.equal(phone.sinkId, "");
  nav.mediaDevices.enumerateDevices = async () => named;
  await selectVoiceOutput("speaker", phone, s => seen.push(s));
  assert.equal(phone.sinkId, "spk");
  await selectVoiceOutput("handset", phone);
  assert.equal(phone.sinkId, "ear");
  // Headphones, seen as an output or only as a mic, keep priority and stay out of the log.
  for (const extra of [{ kind: "audiooutput", label: "Sam's AirPods", deviceId: "pods" },
    { kind: "audioinput", label: "Headset Microphone", deviceId: "wired" }]) {
    phone.sinkId = "spk";
    nav.mediaDevices.enumerateDevices = async () => [...named, extra];
    await selectVoiceOutput("speaker", phone, s => seen.push(s));
    assert.equal(phone.sinkId, "", extra.label);
  }
  assert.doesNotMatch(seen.join(), /Sam|AirPods/);
  restore();
  assert.equal(nav.audioSession.type, "auto");
});

test("variable speaker levels and delayed leakage allow quiet talk-over without self-interruption", () => {
  for (const lag of [2, 5, 8]) {
    for (const leakage of [0.04, 0.07, 0.10]) {
      const vad = new BargeInVadDetector({ isIOS: true });
      const level = i => i < 0 ? 0 : 0.12 + 0.08 * Math.sin(i * 0.21) + 0.04 * Math.cos(i * 0.4);
      const hits = [];
      for (let i = 0; i < 320; i++) {
        const micRms = 0.002 + leakage * level(i - lag) + (i >= 250 ? 0.018 : 0);
        if (vad.processFrame({ nowMs: 16 * i, micRms, ttsRms: level(i) }).triggered) hits.push(i);
      }
      assert.equal(hits.length, 1);
      assert.ok(hits[0] >= 250 && hits[0] <= 262, String(hits));
    }
  }
});

test("PCM endpoints, overlap, headroom and lead trimming at device rates", () => {
  for (const sampleRate of [24000, 44100, 48000]) {
    const make = () => {
      const data = new Float32Array(sampleRate).fill(1.2);
      const result = prepareSpeechBuffer({ getChannelData: () => data, sampleRate, numberOfChannels: 1, length: data.length }, false);
      return { data, ...result };
    };
    const a = make(), b = make();
    assert.equal(a.data[0], 0);
    assert.equal(a.data.at(-1), 0);
    for (let i = 0; i < a.fade; i++) {
      assert.ok(Math.abs(a.data[a.frames - a.fade + i] + b.data[i] - 0.89) < 1e-6);
    }
    const trimmed = new Float32Array(sampleRate);
    trimmed.fill(0.5, sampleRate / 10);
    const { offset } = prepareSpeechBuffer({ getChannelData: () => trimmed, sampleRate, numberOfChannels: 1, length: trimmed.length }, true);
    assert.equal(offset, Math.round(0.08 * sampleRate));
    assert.equal(trimmed[offset], 0);
    assert.equal(trimmed[sampleRate / 10], 0.5);
  }
});

test("one thousand scheduled joins have no accumulated frame drift, late arrivals count gaps", () => {
  for (const sampleRate of [44100, 48000]) {
    const player = new ZeusVoicePlayer(); player.inCall = true;
    const data = new Float32Array(8191).fill(0.25);
    const buffer = { sampleRate, length: data.length, numberOfChannels: 1, getChannelData: () => data };
    const starts = [];
    const ctx = { sampleRate, currentTime: 0, baseLatency: 0.01,
      createBufferSource: () => ({ connect() {}, disconnect() {}, start(at) { starts.push(Math.round(at * sampleRate)); } }) };
    const stride = data.length - Math.round(0.012 * sampleRate);
    for (let i = 0; i <= 1000; i++) {
      ctx.currentTime = i * stride / sampleRate;
      void player.scheduleBuffer(ctx, {}, buffer);
      assert.equal(starts[i], starts[0] + i * stride);
    }
    assert.equal(player.maxGap, 0);
    ctx.currentTime = player.endFrame / sampleRate + 0.2;
    void player.scheduleBuffer(ctx, {}, buffer);
    assert.ok(player.maxGap >= 229 && player.maxGap <= 231);
  }
});

test("stopped mic processors terminate instead of accumulating between turns", () => {
  let Processor;
  vm.runInNewContext(fs.readFileSync("web/public/voice-meter.js", "utf8"), {
    AudioWorkletProcessor: class { port = { postMessage() {} }; },
    sampleRate: 48000, currentTime: 0,
    registerProcessor: (_, klass) => Processor = klass,
  });
  for (let i = 0; i < 100; i++) {
    const meter = new Processor();
    assert.ok(meter.process([[new Float32Array(128)]]));
    meter.port.onmessage({ data: "stop" });
    assert.equal(meter.process([]), false);
  }
});

test("voice PCM retains phase, amplitude and frame count at both output rates", async () => {
  const {resampleVoice} = await import("../server/src/voicePcm.ts");
  const src = Float32Array.from({length:24001}, (_,i) => 0.8*Math.sin(2*Math.PI*937*i/24000));
  for (const rate of [44100,48000]) {
    const pcm=resampleVoice(src,24000,rate);
    assert.equal(pcm.length, Math.round(src.length*rate/24000));
    for (let i=50;i<pcm.length-50;i++)
      assert.ok(Math.abs(pcm[i]-0.8*Math.sin(2*Math.PI*937*i/rate))<0.0001);
    const packet = new ArrayBuffer(12+pcm.byteLength);
    new Uint8Array(packet).set([90,80,67,77]);
    new Uint32Array(packet,4,2).set([24000,rate]);
    new Float32Array(packet,12).set(pcm);
    let samples;
    const context = {sampleRate:rate, createBuffer(channels,length,hz) {
      assert.deepEqual([channels,length,hz],[1,pcm.length,rate]);
      return {copyToChannel(data) {samples=data;}};
    }};
    const player=new ZeusVoicePlayer(); player.inCall = true;
    await player.decodeAudio(context,packet);
    assert.deepEqual(samples,pcm);
    await assert.rejects(player.decodeAudio({sampleRate:32000},packet),/Invalid speech PCM/);
  }
});
