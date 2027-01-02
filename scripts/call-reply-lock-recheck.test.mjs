// A second check of a reply left playing when the phone locks: what the first round of fixes may have broken.
// The phone and page are those of call-reply-lock-check.test.mjs.
// Each case is its own page. ZEUS_WEB=<folder> runs them on another copy of web/src, such as the one before the fix.
// SHOW=1 prints each story, ONLY=<name>[,<name>] runs some cases.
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

// The phone, as assumed here (only a real one can confirm it): once the page is out of sight its audio is stopped,
// unless `allows` is set and the session type is "playback". It stays stopped until Zeus wakes it, and may refuse at first.
const phone = `
Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile Safari/604.1" });
window.log = []; window.away = false; window.allows = false; window.refusals = 0; window.playRefusals = 0; window.liveMics = 0;
let type = "auto";
const session = { state: "active", get type() { return type; }, set type(t) { if (t !== type) log.push("session " + t + (away ? " (away)" : "")); type = t; } };
Object.defineProperty(navigator, "audioSession", { value: session });
Object.defineProperty(document, "hidden", { get: () => window.away });
window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
window.cancelAnimationFrame = id => clearTimeout(id);
const no = () => Promise.reject(new DOMException("no", "NotAllowedError"));
const barred = () => away && !(allows && type === "playback");
window.elementStops = false; window.wakes = 0; const clips = [];
const { play, pause } = HTMLMediaElement.prototype, elements = new Set(), contexts = new Set();
HTMLMediaElement.prototype.play = function () {
  elements.add(this);
  if (barred() || away && elementStops) return no();
  if (!away && playRefusals > 0) { playRefusals--; log.push("play refused"); return no(); }
  if (!this.srcObject && /^blob:/.test(this.src)) log.push("clip " + (clips.indexOf(this.src) + 1 || clips.push(this.src)));
  return play.call(this);
};
const { resume, suspend } = AudioContext.prototype, connect = AudioNode.prototype.connect;
AudioContext.prototype.resume = function () {
  contexts.add(this); wakes++;
  if (barred()) return no();
  if (!away && refusals > 0) { refusals--; log.push("wake refused"); return no(); }
  return window.slowWake ? inTurn(this, () => wait(slowWake).then(() => resume.call(this))) : resume.call(this);
};
// A browser carries these out in the order they were asked for, and waking can take a while on a busy phone.
window.slowWake = 0;
const wait = ms => new Promise(r => setTimeout(r, ms)), inTurn = (ctx, what) => ctx.turn = (ctx.turn ?? Promise.resolve()).then(what);
AudioContext.prototype.suspend = function () { return window.slowWake ? inTurn(this, () => suspend.call(this)) : suspend.call(this); };
AudioNode.prototype.connect = function (...a) { if (this.context instanceof AudioContext && !this.context.tone) contexts.add(this.context); return connect.apply(this, a); };
window.freeze = async () => {
  if (elementStops) { log.push("element stopped"); for (const e of elements) if (!e.paused) pause.call(e); }
  if (!barred()) return;
  log.push("frozen");
  for (const e of elements) if (!e.paused) pause.call(e);
  await Promise.all([...contexts].filter(c => c.state === "running").map(c => suspend.call(c)));
};
window.running = () => [...contexts].filter(c => c.state === "running").length;
window.nativeOn = () => [...elements].some(e => !e.srcObject && /^blob:/.test(e.src) && !e.paused && !e.ended);
const add = AudioWorklet.prototype.addModule;
AudioWorklet.prototype.addModule = function () { return add.call(this, URL.createObjectURL(new Blob([METER], { type: "text/javascript" }))); };
const asked = what => { if (away) log.push("HIDDEN " + what); if (type === "playback") log.push("UNDER PLAYBACK " + what); log.push(what); };
navigator.mediaDevices.getUserMedia = async () => {
  asked("reply mic");
  if (type === "playback") throw new DOMException("no", "InvalidStateError");
  liveMics++;
  const ctx = new AudioContext(); ctx.tone = true;
  const out = ctx.createMediaStreamDestination(), tone = ctx.createOscillator();
  tone.connect(out); tone.start();
  const track = out.stream.getAudioTracks()[0], stop = track.stop.bind(track);
  track.getSettings = () => ({ echoCancellation: false });
  track.stop = () => { if (track.readyState === "live") { liveMics--; log.push("reply mic closed"); } stop(); };
  return out.stream;
};
window.SpeechRecognition = window.webkitSpeechRecognition = class {
  start() {
    if (away) log.push("HIDDEN listening"); log.push("listening"); window.mic = this; if (away) this.deaf = true;
    // With talk-over off, Zeus puts the type back just after asking for this mic, also in a call never left. That is not counted.
    setTimeout(() => { if (window.mic === this && type === "playback") { this.deaf = true; log.push("UNDER PLAYBACK listening"); } }, 100);
    setTimeout(() => { if (window.mic === this) { this.open = true; this.onaudiostart?.(); } }, 500);
  }
  stop() { if (window.mic !== this) return; window.mic = null; setTimeout(() => { log.push("mic closed"); this.onend?.(); }, 300); }
  abort() { this.stop(); }
  hear(t) { if (!this.deaf) this.onresult?.({ results: [[{ transcript: t }]] }); }
};`;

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
  if (at === "/api/chat") { sent.push(1); window.owed = true; log.push("asked"); return json({ accepted: true }); }
  if (at === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot") return json({ ...SNAPSHOT, voiceCoordinator: { ...SNAPSHOT.voiceCoordinator, busy: !!window.owed }, coordinator: { ...SNAPSHOT.coordinator, busy: !!window.owed } });
  if (at === "/api/voice/warm") return json(SNAPSHOT);
  if (at.endsWith("speak") && window.slow) await wait(slow);
  if (at === "/api/voice/start-sound" || at === "/api/voice/speak") return new Response(wav(at.endsWith("speak") ? secs : 0.8), { status: 200 });
  if (at === "/api/voice/event") { const e = JSON.parse(init.body); log.push("# " + e.event + " " + e.detail); }
  return json({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; setTimeout(redraw, 0); } close() {} };
const redraw = () => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) }));
const until = async (f, ms = 9000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await wait(10); } return false; };
const must = async (f, what, ms) => { if (!await until(f, ms)) throw Error("never: " + what + "\\n" + log.join("\\n") + "\\n" + document.body.innerText.slice(0, 300)); };
const button = name => [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === name);
const press = async name => { await must(() => button(name), "button " + name); button(name).click(); await wait(50); };
const stage = () => document.querySelector("[data-call-stage]")?.dataset.callStage;
const on = s => stage() === s;
const kind = () => navigator.audioSession.type;
const listening = () => must(() => window.mic?.open && on("listening"), "listening", 14000);
const say = async t => { await listening(); await wait(60); window.mic.hear(t); };
const ask = async t => { const n = sent.length; await say(t); await must(() => sent.length > n, "sent " + t); await wait(100); };
let turns = 0;
const words = (id, seq, final) => stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: id, channelId: "everything", seq, text: "Sure, here it is.", final }) }));
const reply = (final = true) => { if (final) window.owed = false; log.push("reply text"); words("r" + ++turns, 0, final); };
const more = () => { window.owed = false; log.push("more text"); words("r" + turns, 1, true); };
const fire = (type, on = window) => on.dispatchEvent(new Event(type));
const leave = async () => { log.push("left"); window.away = true; fire("visibilitychange", document); fire("pagehide"); await wait(30); await window.freeze(); redraw(); await wait(50); };
const back = async () => { window.away = false; log.push("back"); fire("visibilitychange", document); fire("pageshow"); fire("focus"); await wait(60); };
const heard = async t => { const n = sent.length; if (!await until(() => window.mic?.open && !window.mic.deaf, 9000)) return false; await wait(60); window.mic.hear(t); return until(() => sent.length > n, 6000); };
const speaking = () => must(() => on("speaking") && (window.nativeOn() || log.some(l => /^# first-audio/.test(l)) && window.running()), "speaking");
/** A first turn, then a reply of so many seconds that has begun. */
const begin = async (s = 5, final = true) => { await ask("One."); secs = 1; reply(); await listening(); secs = s; await ask("Two."); const n = log.length; reply(final); await must(() => log.slice(n).some(l => /^# first-audio/.test(l)), "the voice"); await wait(700); };
/** The reply has ended, and Zeus listens or would. */
const over = (ms = 12000) => until(() => !on("speaking") && !on("thinking"), ms);
const tapOrb = async () => { document.querySelector("[data-call-stage]").closest("button").click(); await wait(50); };
/** How often the audio is asked to wake in the next while. */
const asks = async ms => { const n = wakes; await wait(ms); return wakes - n; };
const cases = {
  async nativeArrives() { await begin(1); await listening(); await ask("Three."); await leave(); secs = 2; reply(); await wait(1500); const waiting = stage(); await back(); await wait(300); const end = stage(); await wait(4000); return { waiting, end, ok: await heard("Four.") }; },
  async nativeMore() { await begin(3, false); await leave(); more(); await wait(1500); await back(); await wait(300); const end = stage(); return { end, ended: await over(), last: stage(), ok: await heard("Three.") }; },
  // The first sentence ended before the lock, and the next comes while locked.
  async nativeNext() { await begin(1, false); await wait(900); await leave(); more(); await wait(1500); await back(); await wait(300); return { end: stage() }; },
  // A reply cut off by a tap is still in the media element when the next one begins.
  async nativeCut() {
    await begin(6); await tapOrb(); await ask("Three."); await leave(); await wait(300); await back();
    slow = 2500; secs = 1; const n = log.length; reply(); await wait(2000); const early = log.slice(n).filter(l => /^clip/.test(l)), sounding = nativeOn(); return { early, sounding };
  },
  async nativeRest(slow = 0) { await begin(1); await listening(); await ask("Three."); await leave(); slowWake = slow; await wait(300); await back(); secs = 5; reply(); await must(nativeOn, "the voice"); await wait(1200); return { later: running(), asks: await asks(2000) }; },
  // The reply starts while the context is still waking.
  async nativeSlowRest() { return cases.nativeRest(700); },
  // iOS never gives the audio back: a tap must be offered, and work.
  async never() { await begin(1); await listening(); await ask("Three."); await leave(); reply(); await wait(800); refusals = 1e6; await back(); const t = performance.now(); const offered = await until(() => on("tap"), 20000); const after = performance.now() - t; const quiet = await asks(2000); refusals = 0; await tapOrb(); return { offered, after, quiet, plays: await until(() => on("speaking") && running(), 3000), ended: await over(), ok: await heard("Four.") }; },
  // What the log says of a voice that did play on, over two sentences, and of one that had not begun.
  async nativeNote() { allows = true; await begin(3, false); await leave(); more(); await wait(3500); const plays = nativeOn(); await back(); return { plays, note: log.find(l => /audio ran/.test(l)) ?? "" }; },
  async thinkingNote() { allows = true; await begin(1); await listening(); await ask("Three."); await leave(); await wait(2500); await back(); return { note: log.find(l => /audio ran/.test(l)) ?? "" }; },
  async closedWaiting() { await begin(1); await listening(); await ask("Three."); await leave(); reply(); await wait(800); button("End call").click(); await wait(1000); const quiet = await asks(2500); await back(); await wait(1000); return { quiet, back: kind(), running: running() }; },
  async stoppedWaiting() { await begin(1); await listening(); await ask("Three."); await leave(); reply(); await wait(800); refusals = 1e6; await back(); await wait(500); await tapOrb(); refusals = 0; await wait(1500); const n = log.length; await wait(2000); return { where: stage(), late: log.slice(n).filter(l => /first-audio/.test(l)), ok: await heard("Four.") }; },
};
window.run = async name => {
  // Read once, when Zeus starts.
  if (name === "handset") localStorage.setItem("zeus.voice.output", "handset");
  if (/^native/.test(name)) localStorage.setItem(KEY, "false");
  createRoot(document.getElementById("root")).render(<App />);
  await must(() => button("Talk to Zeus"), "call button");
  await callChime.load();
  await press("Talk to Zeus");
  const result = await cases[name]();
  return { result, log: window.log };
};`;

let dir, store;
before(async () => {
  if (!browser) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-reply-check-"));
  store = new DuetStore(path.join(dir, "data"));
  const service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const key = /BARGE_IN_STORAGE_KEY = ("[^"]+")/.exec(fs.readFileSync(path.join(WEB, "components/VoiceModeOverlay.tsx"), "utf8"))[1];
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)).replaceAll("KEY,", () => key + ","), resolveDir: WEB, loader: "tsx" }, nodePaths: [path.resolve("node_modules")],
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
    const { result, log } = answer.result.value;
    return { ...result, log, story: "\n" + JSON.stringify(result) + "\n" + log.join("\n") };
  } finally {
    const gone = new Promise(r => proc.once("exit", r));
    if (ws?.readyState === 1) ws.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill();
  }
}

const only = process.env.ONLY?.split(",");
const check = (title, name, judge) => test(`${name}: ${title}`, { skip: !browser ? "no Edge or Chrome" : only && !only.includes(name) && "not asked for", timeout: 120_000 }, async () => {
  const r = await run(name);
  if (process.env.SHOW) console.log("CASE " + name + r.story);
  assert.ok(!r.log.some(l => l.startsWith("HIDDEN")), "no mic is asked for out of sight" + r.story);
  assert.ok(!r.log.some(l => l.startsWith("UNDER PLAYBACK")), "no mic is asked for under \"playback\"" + r.story);
  if ("ok" in r) assert.ok(r.ok, "heard afterwards" + r.story);
  if ("ended" in r) assert.ok(r.ended, "the reply ends, or goes on after the return" + r.story);
  judge(r);
});
const is = (r, key, want) => assert.deepEqual(r[key], want, key + r.story);

check("talk-over off: a reply comes while locked: said after unlocking without a tap", "nativeArrives", r => assert.notEqual(r.end, "tap", r.story));
check("talk-over off: the next sentence comes during a frozen one", "nativeMore", r => assert.notEqual(r.last, "tap", r.story));
check("talk-over off: the next sentence comes while locked, after the one before ended", "nativeNext", r => assert.notEqual(r.end, "tap", r.story));
check("talk-over off: a reply cut off earlier does not start again", "nativeCut", r => { is(r, "early", []); is(r, "sounding", false); });
check("talk-over off: left while Zeus thinks, the resting context stays at rest in the reply", "nativeRest", r => is(r, "later", 0));
check("talk-over off: the same when the audio is slow to wake", "nativeSlowRest", r => is(r, "later", 0));
check("the audio never comes back: a tap is offered and works", "never", r => { is(r, "offered", true); assert.ok(r.after < 13000, r.story); assert.ok(r.quiet < 2, r.story); is(r, "plays", true); });
check("the call is closed while a reply waits for the audio", "closedWaiting", r => { is(r, "quiet", 0); is(r, "back", "auto"); is(r, "running", 0); });
check("a waiting reply is stopped by a tap", "stoppedWaiting", r => is(r, "late", []));
const ran = r => Number(/audio ran ([\d.]+)s/.exec(r.note)?.[1]);
check("talk-over off, two sentences played on while away: the log says so", "nativeNote", r => { is(r, "plays", true); assert.ok(ran(r) > 2.5, r.note + r.story); });
check("left while Zeus thinks and nothing is said: the log does not claim a voice", "thinkingNote", r => assert.ok(!(ran(r) > 0.5), r.note + r.story));
