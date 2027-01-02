// An independent check of the deaf mic after leaving the app during a call (docs/call-deaf-after-lock.md).
// Each case is its own page. ZEUS_WEB=<folder> runs them on another copy of web/src, such as the one before the fix.
// SHOW=1 prints each story, ONLY=<name> runs one case.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));
const WEB = path.resolve(process.env.ZEUS_WEB ?? "web/src");

const phone = `
Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile Safari/604.1" });
Object.defineProperty(navigator, "audioSession", { value: { type: "auto", state: "active" } });
window.away = false; window.log = []; window.liveMics = 0; window.liveRecs = 0;
Object.defineProperty(document, "hidden", { get: () => window.away });
window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
window.cancelAnimationFrame = id => clearTimeout(id);
const { play, pause } = HTMLMediaElement.prototype;
HTMLMediaElement.prototype.play = function () {
  if (this.srcObject) window.speaker = this;
  if (this.srcObject && window.away && window.noPlayAway) { log.push("play refused away"); return Promise.reject(new DOMException("no", "NotAllowedError")); }
  return play.call(this);
};
// iOS pausing the element by itself, not Zeus.
window.systemPause = () => { log.push("system pause"); pause.call(window.speaker); };
const add = AudioWorklet.prototype.addModule;
AudioWorklet.prototype.addModule = function () { return add.call(this, URL.createObjectURL(new Blob([METER], { type: "text/javascript" }))); };
// What is plugged in: "phone", "headphones" or "car". The car plays only while its own mic is open.
window.plugged = "phone"; window.carLink = false;
navigator.mediaDevices.enumerateDevices = async () => {
  const d = (kind, deviceId, label) => ({ kind, deviceId, label, groupId: "" });
  const now = plugged === "headphones" ? "AirPods" : plugged === "car" && carLink ? "Honda" : "Speaker";
  return [d("audiooutput", "default", "Default - " + now), d("audiooutput", "spk", "Speaker"), d("audiooutput", "ear", "Receiver"), d("audioinput", "mic", "iPhone Microphone"),
    ...(plugged === "headphones" ? [d("audiooutput", "pods", "AirPods")] : []),
    ...(plugged === "car" ? [d("audiooutput", "car", "Honda"), d("audioinput", "carmic", "Honda")] : [])];
};
HTMLMediaElement.prototype.setSinkId = async function () {};
AudioContext.prototype.setSinkId = undefined;
navigator.mediaDevices.getUserMedia = async (c) => {
  const which = c?.audio?.deviceId?.exact === "carmic" ? "car mic" : "reply mic";
  if (navigator.audioSession.type === "playback") { log.push(which + " refused playback"); throw new DOMException("no", "InvalidStateError"); }
  if (away) log.push("HIDDEN " + which + " asked for");
  const asked = window.gumFail ? "refuse" : "";
  if (window.gumDelay) { log.push("mic asked for"); await new Promise(r => setTimeout(r, gumDelay)); }
  if (asked) { log.push(which + " refused"); throw new DOMException("no", "AbortError"); }
  if (away) log.push("opened late, away");
  log.push(which); if (which === "car mic") carLink = true;
  if (++liveMics + liveRecs > 1) log.push("TWO MICS");
  const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), tone = ctx.createOscillator();
  tone.connect(out); tone.start();
  const track = out.stream.getAudioTracks()[0], stop = track.stop.bind(track);
  track.getSettings = () => ({ echoCancellation: false });
  track.stop = () => { if (track.readyState === "live") { liveMics--; log.push(which + " closed"); if (which === "car mic") carLink = false; } stop(); };
  return out.stream;
};
// deaf: this many next mics open at once and never say anything. fast: they open at once and work.
// quietEnd: a mic that hears nothing ends by itself after this long.
window.deaf = 0; window.fast = false; window.quietEnd = 0; window.gumDelay = 0;
window.SpeechRecognition = window.webkitSpeechRecognition = class {
  start() {
    if (window.away) { log.push("HIDDEN listening asked for"); setTimeout(() => { this.onerror?.({ error: "not-allowed" }); this.onend?.(); }, 1); return; }
    window.mic = this; liveRecs++; log.push("listening"); if (window.deaf > 0) { window.deaf--; this.deaf = true; }
    setTimeout(() => { if (window.mic === this) { this.open = true; this.onaudiostart?.(); } }, this.deaf || window.fast ? 10 : 500);
    if (window.quietEnd) setTimeout(() => { if (window.mic === this && !this.said) this.stop(); }, window.quietEnd);
  }
  stop() { if (window.mic !== this) return; window.mic = null; liveRecs--; setTimeout(() => { log.push("mic closed"); this.onend?.(); }, 300); }
  abort() { this.stop(); }
  hear(t) { if (!this.deaf) { this.said = true; this.onresult?.({ results: [[{ transcript: t }]] }); } }
};
document.addEventListener("visibilitychange", () => { if (window.away && window.mic) window.mic.deaf = true; });`;

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { callChime } from "./callChime";
const wait = ms => new Promise(r => setTimeout(r, ms));
const json = b => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
const wav = seconds => {
  const n = seconds * 24000, v = new DataView(new ArrayBuffer(44 + n * 2)), s = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 24000, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, 6000 * Math.sin(i / 9), true);
  return v.buffer;
};
let stream, secs = 1.5; const sent = [];
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0];
  if (at === "/api/chat") { sent.push(JSON.parse(init.body)); window.owed = true; log.push("asked"); return json({ accepted: true }); }
  if (at === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  // Busy while a reply is owed, or the call's check for lost replies gives up on it.
  if (at === "/api/snapshot") return json({ ...SNAPSHOT, voiceCoordinator: { ...SNAPSHOT.voiceCoordinator, busy: !!window.owed }, coordinator: { ...SNAPSHOT.coordinator, busy: !!window.owed } });
  if (at === "/api/voice/warm") return json(SNAPSHOT);
  if (at === "/api/voice/start-sound" || at === "/api/voice/speak") return new Response(wav(at.endsWith("speak") ? secs : 0.8), { status: 200 });
  if (at === "/api/voice/compare") return new Response("{}", { status: 500 });
  if (at === "/api/voice/config") return json({ voices: [], whisperEnabled: !!window.whisper });
  if (at === "/api/voice/event") { const e = JSON.parse(init.body); log.push("# " + e.event + " " + e.detail); }
  return json({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; setTimeout(redraw, 0); } close() {} };
const redraw = () => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) }));
const until = async (f, ms = 9000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await wait(10); } return false; };
const must = async (f, what, ms) => { if (!await until(f, ms)) throw Error("never: " + what + "\\n" + log.join("\\n") + "\\n" + document.body.innerText.slice(0, 300)); };
const button = name => [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === name);
const press = async name => { await must(() => button(name), "button " + name); button(name).click(); await wait(50); };
const on = (stage) => !!document.querySelector("[data-call-stage=" + stage + "]");
const listening = () => must(() => window.mic?.open && on("listening"), "listening");
const say = async t => { await listening(); await wait(60); window.mic.hear(t); };
const ask = async t => { const n = sent.length; await say(t); await must(() => sent.length > n, "sent " + t); };
let turns = 0;
const reply = (final = true) => { window.owed = false; log.push("reply text"); stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: "r" + ++turns, channelId: "everything", seq: 0, text: "Sure, here it is.", final }) })); };
const fire = (type, on = window) => on.dispatchEvent(new Event(type));
const leave = async (draw = true) => { log.push("left"); window.away = true; fire("visibilitychange", document); if (draw) { redraw(); await wait(120); } };
const back = async () => { window.away = false; log.push("back"); fire("visibilitychange", document); fire("pageshow"); fire("focus"); await wait(60); };
/** A whole turn. The marks in the log let a test look at just this one. */
const turn = async (t) => { log.push("turn"); await ask(t); await wait(150); reply(); await must(() => on("speaking"), "speaking"); await listening(); log.push("turn over"); };
const heard = async (t) => { const n = sent.length; if (!await until(() => window.mic?.open && !window.mic.deaf, 6000)) return false; await wait(60); window.mic.hear(t); return until(() => sent.length > n, 6000); };
const open = async () => press("Talk to Zeus");
const opens = from => log.slice(from).filter(l => /^(listening|reply mic)$/.test(l)).length;
const live = () => liveMics + liveRecs;
const note = () => [...document.querySelectorAll("button")].find(b => /not hearing you/i.test(b.textContent))?.textContent ?? "";
const speaking = () => must(() => on("speaking") && !window.owed && speaker && !speaker.paused && liveMics, "speaking with talk-over on");
/** Left for a while: how many mics are live just after leaving, and later. */
const lock = async (ms = 1500) => { await leave(false); await wait(60); const now = live(); redraw(); await wait(ms); return { now, later: live() }; };
const stage = () => document.querySelector("[data-call-stage]")?.dataset.callStage;
const cases = {
  async opening() { const r = await lock(); await back(); return { ...r, ok: await heard("One.") }; },
  async listening() { await turn("One."); const r = await lock(); await back(); return { ...r, ok: await heard("Two.") }; },
  async thinking() { await turn("One."); await ask("Two."); await wait(100); const r = await lock(); await back(); await wait(200); reply(); await listening(); return { ...r, ok: await heard("Three.") }; },
  async speaking() { secs = 5; await turn("One."); await ask("Two."); await wait(100); reply(); await speaking(); await wait(600); const r = await lock(); const plays = on("speaking") && !speaker.paused; await back(); await listening(); return { ...r, plays, ok: await heard("Three.") }; },
  async endsAway() { secs = 2; await turn("One."); await ask("Two."); await wait(100); reply(); await speaking(); await wait(300); const r = await lock(4500); await back(); return { ...r, ok: await heard("Three.") }; },
  async pendingSpeaking() {
    secs = 5; await turn("One."); await ask("Two."); await wait(100); gumDelay = 900; const n = log.length; reply(); await must(() => log.includes("mic asked for", n), "the mic asked for"); await wait(100);
    const r = await lock(3000); const plays = on("speaking"); gumDelay = 0; await back(); await listening(); return { ...r, plays, ok: await heard("Three.") };
  },
  async pendingRefused() {
    secs = 5; await turn("One."); await ask("Two."); await wait(100); gumDelay = 900; gumFail = true; const n = log.length; reply(); await must(() => log.includes("mic asked for", n), "the mic asked for"); await wait(100);
    const r = await lock(3000); gumDelay = 0; gumFail = false; await back(); await listening(); return { ...r, ok: await heard("Three.") };
  },
  async refusedRetry() {
    secs = 5; await turn("One."); await ask("Two."); await wait(100); gumFail = true; const n = log.length; reply(); await must(() => log.indexOf("reply mic refused", n) > 0, "refused"); gumFail = false;
    const r = await lock(3000); await back(); await listening(); return { ...r, ok: await heard("Three.") };
  },
  async quick() {
    secs = 5; await turn("One."); await ask("Two."); await wait(100); reply(); await speaking(); await wait(300);
    await leave(false); await wait(30); await back(); await wait(30); const r = await lock(3500); await back(); await wait(20); await leave(false); await wait(400); await back(); await listening(); return { ...r, ok: await heard("Three.") };
  },
  async quickThinking() {
    await turn("One."); await ask("Two."); await wait(100); for (let i = 0; i < 4; i++) { await leave(false); await wait(40 + i * 150); await back(); await wait(i * 120); }
    const r = await lock(2000); await back(); reply(); await listening(); return { ...r, ok: await heard("Three.") };
  },
  async early() {
    localStorage.setItem("zeus.voice.earlyMic.v14", "yes"); secs = 2; await turn("One."); await ask("Two."); await wait(100); const r = await lock(3000); await back(); const n = log.length; reply(); await speaking(); const talk = log.indexOf("reply mic", n) > 0; await listening(); return { ...r, talk, ok: await heard("Three.") };
  },
  async muted() { await turn("One."); await press("Mute"); await wait(500); const n = log.length; await lock(); await back(); await wait(9000); const opened = opens(n), where = stage(); await press("Unmute"); return { now: 0, later: 0, opened, where, ok: await heard("Two.") }; },
  async holding() {
    await turn("One."); await say("Hold on."); await wait(4000); const n = sent.length; const r = await lock(); await back(); await listening();
    let doubted = ""; const until1 = Date.now() + 20000; while (Date.now() < until1) { doubted ||= note(); await wait(50); }
    return { ...r, doubted, where: stage(), text: document.body.innerText.includes("Take your time"), sentHold: sent.length > n, ok: await heard("Go on.") };
  },
  async holdStays() {
    await turn("One."); await say("Hold on."); await wait(4000); let doubted = ""; const n = log.length, until1 = Date.now() + 20000; while (Date.now() < until1) { doubted ||= note(); await wait(50); }
    return { now: 0, later: 0, doubted, opened: opens(n), where: stage(), ok: await heard("Go on.") };
  },
  // The mic works, nobody speaks for 40 s.
  async quiet() { await turn("One."); const r = await lock(); await back(); const n = log.length; await wait(40000); return { ...r, opened: opens(n), where: stage(), offered: note(), ok: await heard("Two.") }; },
  // As before, but the mic ends by itself after 9 s of silence, as speech recognition may.
  async quietEnds() { quietEnd = 9000; await turn("One."); const r = await lock(); await back(); const n = log.length, t0 = Date.now(); await until(() => on("muted"), 45000); return { ...r, opened: opens(n), where: stage(), after: Date.now() - t0 }; },
  async quietEndsFast() { quietEnd = 5000; await turn("One."); const r = await lock(); fast = true; await back(); const n = log.length, t0 = Date.now(); await until(() => on("muted"), 45000); return { ...r, opened: opens(n), where: stage(), after: Date.now() - t0 }; },
  async quietEndsNeverLeft() { quietEnd = 9000; await turn("One."); const n = log.length, t0 = Date.now(); await until(() => on("muted"), 45000); return { now: 0, later: 0, opened: opens(n), where: stage(), after: Date.now() - t0 }; },
  // As in the phone's log of 2026-12-29, 21:26:01: open in 55 ms after a return, and it worked, with words 0.8 s later.
  async fastButFine() { await turn("One."); const r = await lock(); fast = true; await back(); await must(() => window.mic, "a mic"); const m = window.mic, n = sent.length; await wait(800); m.hear("Two."); const kept = await until(() => sent.length > n, 5000); return { ...r, kept, ok: kept || await heard("Two again.") }; },
  async never() { await turn("One."); fast = true; const n = log.filter(l => l === "listening").length; await turn("Two."); await turn("Three."); await listening(); await wait(18000); return { now: 0, later: 0, opened: log.filter(l => l === "listening").length - n, offered: note(), where: stage(), ok: await heard("Four.") }; },
  async nextReply() { secs = 3; await turn("One."); await ask("Two."); await wait(100); reply(); await speaking(); await wait(300); const r = await lock(6000); await back(); await ask("Three."); const n = log.length; await wait(100); reply(); await must(() => log.slice(n).some(l => /speaker again/.test(l)) && on("speaking") && liveMics, "talk-over"); await wait(800); const talk = liveMics; await listening(); return { ...r, talk, ok: await heard("Four.") }; },
  async sameReply() { await turn("One."); secs = 8; await ask("Two."); await wait(100); reply(); await speaking(); await wait(300); const r = await lock(500); await back(); await wait(3000); return { ...r, still: on("speaking"), talk: liveMics, text: /unavailable/.test(document.body.innerText) }; },
  async arrivesAway() { secs = 3; await turn("One."); await ask("Two."); await wait(3000); const r = await lock(300); const t0 = performance.now(); let at = 0; const real = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function () { if (this.buffer?.duration > 1) at ||= performance.now() - t0; return real.apply(this, arguments); }; reply(); await wait(4000); const r2 = live(); await back(); await listening(); return { now: r.now, later: r2, at: Math.round(at), ok: await heard("Three.") }; },
  async buttons() {
    secs = 1; await turn("One."); const r = await lock(); deaf = 99; await back(); await must(note, "offer", 25000); const first = note();
    button2().click(); await wait(100); const tapped = stage(); await must(note, "second offer", 25000); const second = note();
    sessionStorage.before = JSON.stringify({ result: { ...r, first, tapped, second, reloaded: true }, log, sent: [] }); button2().click(); await wait(6000); return { ...r, first, second, reloaded: false };
  },
  async tapHelps() { await turn("One."); const r = await lock(); deaf = 99; await back(); await must(note, "offer", 25000); deaf = 0; button2().click(); const ok = await heard("Two."); await wait(100); reply(); await listening(); deaf = 99; await wait(300); await lock(); await back(); await must(note, "offer", 25000); return { ...r, ok, again: note() }; },
  // The tap was used, no word came, and the app is left again: a new return deserves the tap before a reload.
  async tapThenLeave() { await turn("One."); const r = await lock(); deaf = 99; await back(); await must(note, "offer", 25000); button2().click(); await wait(1500); await lock(); await back(); await must(note, "offer", 25000); return { ...r, offer: note() }; },
  async tapThenNewCall() { await turn("One."); const r = await lock(); deaf = 99; await back(); await must(note, "offer", 25000); button2().click(); await wait(500); await press("End call"); await wait(500); await open(); await must(note, "offer", 25000); return { ...r, offer: note() }; },
  async recording() {
    await turn("One."); await press("Mute"); await wait(300); await press("Voice settings"); await wait(200);
    const find = () => [...document.querySelectorAll("span")].find(s => s.textContent === "Whisper HD capture"); await must(find, "Whisper switch " + document.querySelector("[role=dialog]")?.innerText.slice(-300)); const row = find().parentElement; row.querySelector("button").click(); await wait(200);
    gumDelay = 700; await press("Unmute"); const r = await lock(2500); return { ...r, where: stage() };
  },
  async recordingOpen() {
    await turn("One."); await press("Mute"); await wait(300); await press("Voice settings"); await wait(200);
    const find = () => [...document.querySelectorAll("span")].find(s => s.textContent === "Whisper HD capture"); await must(find, "Whisper switch " + document.querySelector("[role=dialog]")?.innerText.slice(-300)); const row = find().parentElement; row.querySelector("button").click(); await wait(200);
    await press("Unmute"); await must(() => liveMics, "recording"); await wait(300); const r = await lock(2500); return { ...r, where: stage() };
  },
};
const button2 = () => [...document.querySelectorAll("button")].find(b => /not hearing you/i.test(b.textContent));
window.run = async name => {
  window.whisper = /^recording/.test(name);
  if (sessionStorage.before) return JSON.parse(sessionStorage.before);
  createRoot(document.getElementById("root")).render(<App />);
  await must(() => button("Talk to Zeus"), "call button");
  await callChime.load();
  await open();
  const result = await cases[name]();
  return { result, log: window.log, sent: sent.map(s => s.text ?? s.message ?? s.content ?? JSON.stringify(s)) };
};`;

let dir, store;
before(async () => {
  if (!browser) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-deaf-check-"));
  store = new DuetStore(path.join(dir, "data"));
  const service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: WEB, loader: "tsx" }, nodePaths: [path.resolve("node_modules")],
    bundle: true, write: false, format: "iife", external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${phone.replace("METER", () => JSON.stringify(fs.readFileSync("web/public/voice-meter.js", "utf8")))}</script><script>${js.replaceAll("</script", "<\\/script")}</script>`);
});
after(async () => { store?.flush(); if (dir) await clearAway(dir); });

async function run(name) {
  const profile = path.join(dir, name);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + profile, "--no-first-run", "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--allow-file-access-from-files",
    "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  try {
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      await new Promise(r => setTimeout(r, 200));
      try {
        const port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
        target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.endsWith("p.html"));
      } catch { /* still starting */ }
    }
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const answer = await new Promise(resolve => {
      const ask = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(async () => { while (!window.run) await new Promise(r => setTimeout(r, 50)); return run(${JSON.stringify(name)}); })()`, awaitPromise: true, returnByValue: true } }));
      ws.addEventListener("message", e => { const m = JSON.parse(e.data); if (m.id === 1) /context was destroyed|navigated/.test(m.error?.message) ? ask() : resolve(m.result); });
      ask();
    });
    assert.equal(answer.exceptionDetails, undefined, answer.exceptionDetails?.exception?.description);
    const { result, log, sent } = answer.result.value;
    return { ...result, log, sent, story: "\n" + JSON.stringify(result) + "\nsent: " + sent.join(" | ") + "\n" + log.join("\n") };
  } finally {
    const gone = new Promise(r => proc.once("exit", r));
    if (ws?.readyState === 1) ws.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill();
  }
}

const check = (title, name, judge, unseen = true) => test(title, { todo: /^Whisper/.test(title) && "known limit, see docs/call-deaf-after-lock.md", skip: !browser ? "no Edge or Chrome" : process.env.ONLY && process.env.ONLY !== name && "not asked for", timeout: 120_000 }, async () => {
  const r = await run(name);
  if (process.env.SHOW) console.log("CASE " + name + r.story);
  assert.ok(!r.log.includes("TWO MICS"), "never two mics at once" + r.story);
  if (unseen) {
    assert.ok(!r.log.some(l => l.startsWith("HIDDEN")), "no mic is asked for out of sight" + r.story);
    assert.equal(r.now, 0, "every mic is closed at once on leaving" + r.story);
    assert.equal(r.later, 0, "and none is open later" + r.story);
  }
  judge(r);
});
const has = (r, re) => r.log.some(l => re.test(l));
const ok = r => assert.ok(r.ok, "heard afterwards" + r.story);
const offer = /^I'm not hearing you/;

check("left while the first mic opens", "opening", ok);
check("left while listening", "listening", ok);
check("left while Zeus thinks", "thinking", ok);
check("left while Zeus speaks: the reply plays on", "speaking", r => { ok(r); assert.ok(r.plays, r.story); });
check("left while Zeus speaks, back after the end", "endsAway", ok);
check("the talk-over mic was still opening: it closes as soon as it is there", "pendingSpeaking", r => { ok(r); assert.ok(r.plays, r.story); });
check("the talk-over mic was still opening and is refused: not asked for again out of sight", "pendingRefused", ok);
check("the second try of a refused talk-over mic does not happen out of sight", "refusedRetry", ok);
check("left, back and left again during a reply", "quick", ok);
check("left and back again and again while Zeus thinks", "quickThinking", ok);
check("mic opened early: not out of sight, and back for the reply", "early", r => { ok(r); assert.ok(r.talk, r.story); });
check("muted stays muted, with no mic", "muted", r => { ok(r); assert.equal(r.opened, 0, r.story); assert.equal(r.where, "muted", r.story); });
check("'hold on' without leaving: no doubt, no restart", "holdStays", r => { ok(r); assert.equal(r.doubted, "", r.story); assert.equal(r.opened, 0, r.story); });
check("'hold on' across a lock: the user asked for quiet, so no 'not hearing you'", "holding", r => { ok(r); assert.ok(!r.sentHold, r.story); assert.equal(r.doubted, "", r.story); });
check("a quiet user after a return: at most one restart, not muted, still heard", "quiet", r => { ok(r); assert.equal(r.where, "listening", r.story); assert.ok(r.opened <= 2, r.story); });
check("a call never left: fast mics are trusted, silence is not doubted", "never", r => { ok(r); assert.equal(r.offered, "", r.story); assert.equal(r.where, "listening", r.story); assert.ok(!has(r, /opened too fast|no words|tap offered/), r.story); });
check("silence that ends the mic mutes a quiet user no sooner after a return than in a call never left", "quietEndsFast", r => assert.ok(r.after > 10_000, r.story));
check("the next reply after a return has talk-over again", "nextReply", r => { ok(r); assert.equal(r.talk, 1, r.story); });
check("a reply that arrives out of sight does not wait for a mic that will not come", "arrivesAway", r => { ok(r); assert.ok(r.at > 0 && r.at < 1500, "began after " + r.at + " ms" + r.story); });
// Its first words are lost to the restart (kept: false). Rule 2 accepts that, so only the next words are checked.
check("a mic that opens fast after a return and works: the user is heard at the second try", "fastButFine", ok);
check("still deaf: tap to restart, then tap to reload, and the reload happens", "buttons", r => {
  assert.match(r.first, offer, r.story); assert.equal(r.tapped, "listening", r.story); assert.match(r.second, /^Still not hearing you/, r.story);
  assert.equal(r.reloaded, true, r.story); assert.ok(has(r, /tap offered/) && has(r, /tapped to restart/), r.story);
});
check("the tap helped: the next time the tap is offered first again", "tapHelps", r => { ok(r); assert.match(r.again, offer, r.story); });
check("tapped, then left again before a word came: the tap is offered first again", "tapThenLeave", r => assert.match(r.offer, offer, r.story));
check("tapped, then a new call: a button is offered", "tapThenNewCall", r => assert.match(r.offer, /not hearing you/, r.story));
check("back in the middle of a reply: it goes on", "sameReply", r => assert.ok(r.still, r.story));
check("Whisper recording still opening when leaving", "recording", () => {});
check("Whisper recording open when leaving", "recordingOpen", () => {});
check("(comparison) silence that ends the mic, never left", "quietEndsNeverLeft", () => {});
check("(comparison) silence that ends the mic, after a return", "quietEnds", () => {});
