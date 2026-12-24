/**
 * Replies on the iPhone were cut off when nobody spoke (voice log, 2026-12-24). Most stops fell in the silence between
 * two sentences: any sound of about 40 ms, such as a knock, passed as the user talking.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { MPEGDecoder } from "mpg123-decoder";
import { resampleVoice } from "../server/src/voicePcm.ts";
import { analyseClip, EchoPath, hopFor, pitchStrength, SpectralTalkDetector } from "../web/src/echoModel.ts";
import { prepareSpeechBuffer, ZeusVoicePlayer } from "../web/src/voiceAudio.ts";

const RATE = 48000, HOP = hopFor(RATE), LEAD = 0.4;
async function speech(name) {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  const { channelData, sampleRate } = decoder.decode(fs.readFileSync(new URL(`./fixtures/${name}.mp3`, import.meta.url)));
  decoder.free();
  return resampleVoice(channelData[0], sampleRate, RATE);
}
const sentence = await speech("zeus-reply"), voice = await speech("user-interrupts");
const user = voice.subarray(voice.findIndex(v => Math.abs(v) > 0.02));
const level = a => { let e = 0, n = 0; for (const v of a) if (Math.abs(v) > 0.01) { e += v * v; n++; } return Math.sqrt(e / n); };

/** Two sentences: the first `SPOKEN` seconds, `pause` seconds of silence, then the rest. */
const SPOKEN = 2.5;
function reply(pause) {
  const cut = SPOKEN * RATE, silence = pause * RATE;
  const pcm = new Float32Array(sentence.length + silence);
  pcm.set(sentence.subarray(0, cut));
  pcm.set(sentence.subarray(cut), cut + silence);
  return pcm;
}

/** When Zeus stops, in seconds into the reply, or null. `noises` are knocks; `moved` changes the echo's delay after the pause. */
function stopsAt(path, { pause = 1, noises = [], talk, fan, moved = 0, gain = 0.4 } = {}) {
  let low = 0, seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5;
  const pcm = reply(pause), bands = analyseClip(pcm, RATE), lead = LEAD * RATE;
  const mic = Float32Array.from({ length: pcm.length + lead }, (_, i) => random() * (fan && i > lead + fan * RATE ? 0.06 : 0.004));
  const small = Float32Array.from(pcm, v => { low = 0.934 * low + 0.066 * v; return Math.tanh((v - low) * 3) / 3; });
  for (let k = 0; k < 14; k++) {
    const at = Math.round((100 + k * 11) * RATE / 1000) + lead, g = gain * (k ? 0.5 * Math.exp(-k / 5) * (k % 2 ? -1 : 1) : 1);
    for (let i = 0; i < small.length; i++) {
      const to = i + at + (i > (SPOKEN + pause / 2) * RATE ? Math.round(moved * RATE / 1000) : 0);
      if (to < mic.length) mic[to] += small[i] * g;
    }
  }
  for (const { at, ms, loud } of noises) {
    const from = Math.round(at * RATE) + lead, length = ms * RATE / 1000;
    for (let i = 0; i < length * 3; i++) mic[from + i] += random() * loud * (i < length ? 1 : Math.exp(-(i - length) / (0.02 * RATE)));
  }
  if (talk) {
    const g = talk.loud / level(user), from = Math.round(talk.at * RATE) + lead;
    for (let i = 0; i < user.length && from + i < mic.length; i++) mic[from + i] += user[i] * g;
  }
  const detector = new SpectralTalkDetector(path), block = new Float32Array(HOP * 2);
  for (let end = HOP; end <= mic.length; end += HOP) {
    block.copyWithin(0, HOP);
    block.set(mic.subarray(end - HOP, end), HOP);
    const time = (end - lead) / RATE;
    if (detector.process(block, RATE, time, t => bands[Math.round(t * RATE / HOP) - 1] ?? null).triggered) return { time, why: detector.stopped };
  }
  return { time: null, summary: detector.summary() };
}
/** The path as it is after an earlier reply in the same call. */
const calibrated = () => { const path = new EchoPath(); assert.equal(stopsAt(path).time, null); return path; };

test("a knock, a click or some taps never end a reply, in the pause between sentences or over speech", () => {
  for (const at of [2.9, 3.2, 4.4]) for (const ms of [40, 80, 150]) for (const loud of [0.1, 0.6]) {
    const { time } = stopsAt(calibrated(), { noises: [{ at, ms, loud }] });
    assert.equal(time, null, JSON.stringify({ at, ms, loud }));
  }
  const { time, summary } = stopsAt(calibrated(), { noises: [0, 0.18, 0.36].map(d => ({ at: 2.85 + d, ms: 30, loud: 0.6 })) });
  assert.equal(time, null);
  assert.match(summary, / ignored (short|no pitch) \d/, "the log says a sound was ignored, and why");
});

test("a fan that starts in the pause becomes part of the room", () => {
  assert.equal(stopsAt(calibrated(), { fan: 2.9 }).time, null);
});

test("a reply that goes on after a long gap is not stopped by its own echo", () => {
  for (const pause of [1.9, 4.3]) for (const moved of [0, -25, 50])
    assert.equal(stopsAt(calibrated(), { pause, moved }).time, null, JSON.stringify({ pause, moved }));
});

test("the user still stops Zeus at once, in the pause, in a long gap and over speech", () => {
  // While Zeus talks, a voice quieter than his echo may need its second word.
  for (const [pause, at, loud, within] of [[1, 2.8, 0.06, 0.2], [1.9, 3.5, 0.06, 0.2], [4.3, 4, 0.06, 0.2],
    [1, 4.4, 0.15, 0.25], [1, 5.5, 0.15, 0.25], [1.9, 4.6, 0.15, 0.25], [1, 4.4, 0.06, 1], [1, 5.5, 0.06, 1]]) {
    const { time, why } = stopsAt(calibrated(), { pause, talk: { at, loud } });
    assert.ok(time >= at && time < at + within, JSON.stringify({ pause, at, loud, time }));
    assert.match(why, /^(in a pause|over speech) \/ unexplained \d+ ms \/ voiced \d+ ms \/ like Zeus \d\.\d\d at (\d+|none)$/);
  }
});

test("pitch tells a voice from a knock and from hum", () => {
  const at = Math.round(user.length * 0.4);
  let best = 0;
  for (let i = 0; i < 20; i++) best = Math.max(best, pitchStrength(user.subarray(at + i * HOP, at + (i + 4) * HOP), RATE));
  assert.ok(best > 0.7, String(best));
  let seed = 3;
  const noise = Float32Array.from({ length: HOP * 4 }, () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5);
  assert.ok(pitchStrength(noise, RATE) < 0.4);
  assert.equal(pitchStrength(new Float32Array(HOP * 4), RATE), 0);
});

test("the silence the voice adds after a sentence is cut to a natural pause, and no word is touched", () => {
  const pcm = new Float32Array(RATE * 3);
  for (let i = RATE * 0.2; i < RATE * 1.5; i++) pcm[i] = 0.4 * Math.sin(i / 20);
  const before = pcm.slice(0, RATE * 1.5);
  const { offset, frames } = prepareSpeechBuffer({ getChannelData: () => pcm, sampleRate: RATE, numberOfChannels: 1, length: pcm.length }, false);
  assert.equal(offset, 0);
  assert.ok(Math.abs(frames - RATE * 1.85) < 100, String(frames / RATE));
  assert.deepEqual(pcm.slice(1000, RATE * 1.5), before.slice(1000));
  const silent = new Float32Array(RATE);
  assert.equal(prepareSpeechBuffer({ getChannelData: () => silent, sampleRate: RATE, numberOfChannels: 1, length: RATE }, false).frames, RATE);
});

test("the log can say where in the reply a stop fell", () => {
  const player = new ZeusVoicePlayer();
  assert.equal(player.place(), "");
  player.ctx = { currentTime: 1, sampleRate: 1000 };
  player.played = [{ from: 1100, to: 2000 }, { from: 3900, to: 6000 }];
  assert.equal(player.place(), "before the first sentence");
  player.ctx.currentTime = 2.5;
  assert.equal(player.place(), "sentence 1, 1.4 of 0.9 s, waiting for the next");
  player.ctx.currentTime = 4.5;
  assert.equal(player.place(), "sentence 2, 0.6 of 2.1 s, 1.9 s gap before it");
});
