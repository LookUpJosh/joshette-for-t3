// An independent check of leaving the app during a call (docs/call-earpiece-resume.md). Each case is its own page.
// ZEUS_WEB=<folder> runs the same cases on another copy of web/src, such as the one before the fix.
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
  log.push(which); if (which === "car mic") carLink = true;
  if (++liveMics + liveRecs > 1) log.push("TWO MICS");
  const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), tone = ctx.createOscillator();
  tone.connect(out); tone.start();
  const track = out.stream.getAudioTracks()[0], stop = track.stop.bind(track);
  track.getSettings = () => ({ echoCancellation: false });
  track.stop = () => { if (track.readyState === "live") { liveMics--; log.push(which + " closed"); if (which === "car mic") carLink = false; } stop(); };
  return out.stream;
};
// As in the phone's log of 2026-12-29, 18:30:02: a mic started while the app is away is refused, "not-allowed", at once.
// After leaving, one that was open hears nothing more.
window.SpeechRecognition = window.webkitSpeechRecognition = class {
  start() {
    if (window.away) { log.push("listening refused away"); setTimeout(() => { this.onerror?.({ error: "not-allowed" }); this.onend?.(); }, 1); return; }
    window.mic = this; liveRecs++; log.push("listening");
    setTimeout(() => { if (window.mic === this) { this.open = true; this.onaudiostart?.(); } }, 500);
  }
  stop() { if (window.mic !== this) return; window.mic = null; liveRecs--; setTimeout(() => { log.push("mic closed"); this.onend?.(); }, 300); }
  abort() { this.stop(); }
  hear(t) { if (!this.deaf) this.onresult?.({ results: [[{ transcript: t }]] }); }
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
  if (at === "/api/chat") { sent.push(JSON.parse(init.body)); log.push("asked"); return json({ accepted: true }); }
  if (at === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/voice/warm") return json(SNAPSHOT);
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
const on = (stage) => !!document.querySelector("[data-call-stage=" + stage + "]");
const listening = () => must(() => window.mic?.open && on("listening"), "listening");
const say = async t => { await listening(); await wait(60); window.mic.hear(t); };
const ask = async t => { const n = sent.length; await say(t); await must(() => sent.length > n, "sent " + t); };
let turns = 0;
const reply = (final = true) => { log.push("reply text"); stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: "r" + ++turns, channelId: "everything", seq: 0, text: "Sure, here it is.", final }) })); };
const fire = (type, on = window) => on.dispatchEvent(new Event(type));
const leave = async (draw = true) => { log.push("left"); window.away = true; fire("visibilitychange", document); if (draw) { redraw(); await wait(120); } };
const back = async () => { window.away = false; log.push("back"); fire("visibilitychange", document); fire("pageshow"); fire("focus"); await wait(60); };
/** A whole turn. The marks in the log let a test look at just this one. */
const turn = async (t) => { log.push("turn"); await ask(t); await wait(150); reply(); await must(() => on("speaking"), "speaking"); await listening(); log.push("turn over"); };
const heard = async (t) => { const n = sent.length; if (!await until(() => window.mic?.open && !window.mic.deaf, 6000)) return false; await wait(60); window.mic.hear(t); return until(() => sent.length > n, 6000); };
const open = async () => press("Talk to Zeus");
const cases = {
  async twice() { await turn("One."); await leave(false); await back(); await leave(false); await wait(5); await back(); const ok = await heard("Two."); await wait(150); reply(); await listening(); return { ok }; },
  async twiceAtOnce() { await turn("One."); for (let i = 0; i < 2; i++) { window.away = true; fire("visibilitychange", document); window.away = false; fire("visibilitychange", document); } return { ok: await heard("Two.") }; },
  async midRehearsal() {
    await turn("One."); await leave(); await back(); await ask("Two.");
    const n = log.length; await must(() => log.indexOf("reply mic", n) > 0, "rehearsal"); await leave(false); await wait(30);
    const open = liveMics; await wait(200); await back(); reply(); await listening(); return { open };
  },
  async midSettle() { await ask("One."); await wait(60); await leave(); await back(); await wait(50); reply(); await must(() => on("speaking"), "speaking"); await listening(); return { ok: await heard("Two.") }; },
  async orders() {
    await turn("One."); fire("focus"); fire("pageshow"); await wait(50); log.push("only focus");
    window.away = true; fire("focus"); fire("visibilitychange", document); fire("pagehide"); await wait(100); fire("focus"); await wait(50);
    window.away = false; fire("focus"); fire("pageshow"); fire("visibilitychange", document); return { ok: await heard("Two.") };
  },
  async pagehideOnly() { await turn("One."); fire("pagehide"); if (window.mic) window.mic.deaf = true; await wait(300); fire("pageshow"); await wait(300); return { ok: await heard("Two.") }; },
  async hold() { await turn("One."); await say("Hold on."); await wait(4000); const n = sent.length, old = window.mic; await leave(); await wait(200); await back(); await listening(); return { fresh: old !== window.mic, sentHold: sent.length > n, ok: await heard("Go on.") }; },
  async holdPending() { await turn("One."); await say("Hold on."); const n = sent.length; await leave(); await wait(100); await back(); await listening(); return { sentHold: sent.length > n, ok: await heard("Go on.") }; },
  async pending() { await turn("One."); await say("These were said before."); const n = sent.length; await leave(); await wait(2500); const early = sent.length > n; await back(); await until(() => sent.length > n, 4000); await wait(200); reply(); await listening(); return { early }; },
  async muted() { await turn("One."); await press("Mute"); await wait(500); const n = log.length; await leave(); await back(); await wait(2500); const opened = log.slice(n).filter(l => /^(listening|reply mic)$/.test(l)).length; await press("Unmute"); await turn("Two."); return { opened }; },
  async hangUp() {
    await turn("One."); await ask("Two."); await wait(700); await leave(); await press("End call"); await wait(200); const n = log.length; await back(); await wait(2500);
    const after = log.slice(n).filter(l => /^(listening|reply mic)$/.test(l)).length, live = liveMics + liveRecs;
    log.push("again"); await open(); await turn("Three."); await leave(); await back(); return { after, live, ok: await heard("Four.") };
  },
  async replyAway() { secs = 4; await turn("One."); await ask("Two."); await wait(150); await leave(); reply(); await wait(2500); await back(); const cut = !on("speaking"); await listening(); secs = 1; await turn("Three."); return { cut }; },
  async replyEndsAway() { secs = 1; await turn("One."); await ask("Two."); await wait(150); reply(); await must(() => on("speaking"), "speaking"); await leave(); await must(() => !on("speaking"), "the reply ends"); await wait(1200); await back(); return { ok: await heard("Can you hear me?"), screen: document.querySelector("[data-call-stage]")?.dataset.callStage }; },
  async mutedWhileReplying() { secs = 2; await turn("One."); await ask("Two."); await wait(150); reply(); await must(() => button("Interrupt and speak"), "speaking"); await listening(); await press("Mute"); await leave(); await back(); await wait(1500); return { stays: on("muted") }; },
  async headphones() { plugged = "headphones"; await turn("One."); await leave(); await back(); await turn("Two."); return { ok: true }; },
  async car() { plugged = "car"; await turn("One."); await turn("Two."); await leave(); await back(); await turn("Three."); return { ok: true }; },
  async pausedRefused() { secs = 5; noPlayAway = true; await turn("One."); await ask("Two."); await wait(150); reply(); await must(() => on("speaking") && speaker && !speaker.paused && liveMics, "playing"); await wait(1200); await leave(); systemPause(); await wait(300); await back(); await wait(200); return { playing: !speaker.paused, stage: on("speaking") }; },
  async pausedAllowed() { secs = 6; await turn("One."); await ask("Two."); await wait(150); reply(); await must(() => on("speaking") && speaker && !speaker.paused && liveMics, "playing"); await wait(1200); await leave(); systemPause(); await wait(600); return { playing: !speaker.paused }; },
  async never() { await turn("One."); await turn("Two."); await turn("Three."); return {}; },
};
window.run = async name => {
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-resume-check-"));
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

const check = (title, name, judge) => test(title, { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async () => {
  const r = await run(name);
  if (process.env.SHOW) console.log(name + r.story);
  assert.ok(!r.log.includes("TWO MICS"), "never two mics at once" + r.story);
  judge(r);
});
const count = (log, re) => log.filter(l => re.test(l)).length;
const rehearsed = /^# mic rehearsal ready/, returned = /^# mic app back/;
/** From `from` on: the unheard mic opens and closes before the reply's own. */
const settledAfter = (r, from) => {
  const a = r.log.indexOf("reply mic", from), closed = r.log.indexOf("reply mic closed", a), b = r.log.indexOf("reply mic", closed);
  assert.ok(from >= 0 && a > from && closed > a && b > closed && r.log.slice(a, b).some(l => rehearsed.test(l)), "settled, then the reply's mic" + r.story);
};

check("a call that is never left rehearses once", "never", r => assert.equal(count(r.log, rehearsed), 1, r.story));
check("left twice quickly while listening: heard, and settled once more", "twice", r => {
  assert.ok(r.ok, "heard" + r.story); assert.equal(count(r.log, returned), 2, r.story);
  assert.equal(count(r.log, rehearsed), 2, r.story); settledAfter(r, r.log.lastIndexOf("back"));
});
check("left twice before the screen is redrawn: heard", "twiceAtOnce", r => { assert.ok(r.ok, r.story); assert.equal(count(r.log, returned), 2, r.story); });
check("left during the rehearsal: its mic closes at once, and a new one runs before the reply", "midRehearsal", r => {
  assert.equal(r.open, 0, "closed when leaving" + r.story); settledAfter(r, r.log.lastIndexOf("back"));
});
check("left while the first settling waits: settled after the return, and heard", "midSettle", r => { assert.ok(r.ok, r.story); settledAfter(r, r.log.indexOf("back")); });
check("the log has no empty settling line after leaving during one", "midRehearsal", r => assert.equal(count(r.log, /speaker again null/), 0, r.story));
check("focus, pageshow and pagehide in any order: one leaving, one return", "orders", r => {
  assert.ok(r.ok, r.story); assert.equal(count(r.log, returned), 1, r.story);
  assert.ok(r.log.findIndex(l => returned.test(l)) > r.log.indexOf("only focus"), "focus alone is no return" + r.story);
});
check("pagehide and pageshow without visibilitychange: the return is noticed", "pagehideOnly", r => { assert.equal(count(r.log, returned), 1, r.story); assert.ok(r.ok, r.story); });
check("'hold on' before leaving: a fresh mic, nothing sent, and the next words are heard", "hold", r => { assert.ok(r.fresh && !r.sentHold && r.ok, r.story); assert.equal(r.sent.at(-1), "Go on.", r.story); });
check("'hold on' not yet taken when leaving: not sent to Zeus", "holdPending", r => { assert.ok(!r.sentHold && r.ok, r.story); assert.equal(r.sent.at(-1), "Go on.", r.story); });
check("words waiting when leaving are sent once, on the return", "pending", r => {
  assert.ok(!r.early, r.story); assert.equal(r.sent.filter(s => s === "These were said before.").length, 1, r.story); settledAfter(r, r.log.indexOf("back"));
});
check("a muted call stays muted, and the turn after unmuting is settled", "muted", r => { assert.equal(r.opened, 0, r.story); settledAfter(r, r.log.lastIndexOf("turn")); });
check("muted by the user after a reply: leaving does not turn the mic on", "mutedWhileReplying", r => assert.ok(r.stays, r.story));
check("hung up while away: no mic opens on the return, and the next call works", "hangUp", r => { assert.equal(r.after, 0, r.story); assert.equal(r.live, 0, r.story); assert.ok(r.ok, r.story); settledAfter(r, r.log.indexOf("again")); });
check("a reply that comes while away is not cut off, and the next turn is settled", "replyAway", r => { assert.ok(!r.cut, r.story); settledAfter(r, r.log.lastIndexOf("turn")); });
check("a reply that ends while away, where iOS refuses the mic: the user is heard on the return", "replyEndsAway", r => assert.ok(r.ok, r.story));
check("headphones: every return is settled like a call's start", "headphones", r => { assert.equal(count(r.log, returned), 1, r.story); settledAfter(r, r.log.indexOf("back")); });
check("car with its own mic: the phone's mic is not opened after the return", "car", r => {
  const later = r.log.slice(r.log.indexOf("back"));
  assert.ok(r.log.includes("car mic"), "the car's mic is used" + r.story); assert.ok(later.includes("car mic") && !later.includes("reply mic"), r.story);
});
check("reply paused while away and refused: it plays on after the return", "pausedRefused", r => { assert.ok(r.playing && r.stage, r.story); assert.equal(count(r.log, /using direct output/), 0, r.story); });
check("reply paused while away, where iOS would let it go on: it is not left silent", "pausedAllowed", r => assert.ok(r.playing, r.story));
