// An independent check of a reply that is left playing when the phone locks (end of docs/call-deaf-after-lock.md).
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
window.elementStops = false;
const { play, pause } = HTMLMediaElement.prototype, elements = new Set(), contexts = new Set();
HTMLMediaElement.prototype.play = function () {
  elements.add(this);
  if (barred() || away && elementStops) return no();
  if (!away && playRefusals > 0) { playRefusals--; log.push("play refused"); return no(); }
  return play.call(this);
};
const { resume, suspend } = AudioContext.prototype, connect = AudioNode.prototype.connect;
AudioContext.prototype.resume = function () {
  contexts.add(this);
  if (barred()) return no();
  if (!away && refusals > 0) { refusals--; log.push("wake refused"); return no(); }
  return resume.call(this);
};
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
const cases = {
  async endsAway() { allows = true; await begin(2.5); await leave(); const during = kind(); const ended = await over(); await wait(1500); const after = kind(); await back(); await listening(); return { during, ended, after, back: kind(), ok: await heard("Three.") }; },
  async repeated() {
    await begin(6); const kinds = []; for (let i = 0; i < 4; i++) { await leave(); kinds.push(kind()); await wait(250 * i); await back(); kinds.push(kind()); await wait(300); }
    const still = on("speaking"); return { kinds, still, ended: await over(), where: stage(), ok: await heard("Three.") };
  },
  async switchApp() { allows = true; await begin(5); await leave(); await wait(400); await back(); const back1 = kind(), still = on("speaking"); return { back1, still, ended: await over(), ok: await heard("Three.") }; },
  async muted() { await begin(1); await listening(); await press("Mute"); await wait(500); await leave(); const during = kind(); await wait(500); await back(); await wait(1500); return { during, back: kind(), where: stage() }; },
  async hangUp() { await begin(1); await say("Hang up."); await must(() => log.some(l => /call to end/.test(l)), "the order"); await leave(); const during = kind(); await wait(1500); const after = kind(); await back(); await wait(500); return { during, after, back: kind(), closed: !button("End call") }; },
  async closedAway() { allows = true; await begin(6); await leave(); const during = kind(); button("End call").click(); await wait(1500); const after = kind(); await back(); await wait(300); const back1 = kind(); await press("Talk to Zeus"); return { during, after, back: back1, ok: await heard("Three.") }; },
  async handset() { await begin(5); const first = kind(); await leave(); const during = kind(); await wait(500); await back(); const back1 = kind(); return { first, during, back: back1, ended: await over(), ok: await heard("Three.") }; },
  // Talk-over off: replies play on a plain media element.
  async native() { await begin(4); const plays = nativeOn(); await leave(); await wait(1000); await back(); await wait(2000); const goesOn = nativeOn() || !on("speaking"); return { plays, goesOn, ended: await over(), ok: await heard("Three.") }; },
  // The same, but the phone lets it play on. What the log says of it must be true.
  async nativeAllowed() { allows = true; await begin(6); await leave(); await wait(2000); const plays = nativeOn(); await back(); return { plays, note: log.find(l => /audio ran/.test(l)) ?? "" , back: kind(), ended: await over(), ok: await heard("Three.") }; },
  // Such a reply rests the audio context on purpose. An earlier return must not keep waking it.
  async nativeLater() {
    await begin(4); await wait(300); const before = running(); await over(); await listening(); await leave(); await wait(300); await back();
    await ask("Three."); reply(); await must(nativeOn, "the voice"); await wait(1500); return { before, later: running(), nativeOn: nativeOn() };
  },
  // Left while Zeus thinks, back in mid-reply.
  async talkOffMid() { allows = true; await begin(1); await listening(); secs = 6; await ask("Three."); await leave(); reply(); await must(nativeOn, "the voice away"); await wait(500); await back(); await wait(300); const back1 = kind(); const ended = await over(); await listening(); return { back1, ended, after: kind(), ok: await heard("Four.") }; },
  async pagehideOnly() { allows = true; await begin(2); log.push("left"); fire("pagehide"); await wait(100); const during = kind(); await over(); await wait(1500); const after = kind(); fire("focus"); await wait(100); await listening(); return { during, after, back: kind(), ok: await heard("Three.") }; },
  // The first thinking of a call warms the loudspeaker, which borrows the session type for a moment.
  async warming() {
    allows = true; await ask("One."); await must(() => kind() === "playback", "the warm-up"); await leave(); const at = kind(); await wait(1200); const later = kind(); secs = 3; reply(); const ended = await until(() => on("speaking"), 3000) && await over(); const where = stage();
    await back(); await listening(); return { at, later, ended, where, back: kind() };
  },
  // The next sentence reaches a reply that is frozen.
  async moreAway() { await begin(3, false); await leave(); more(); await wait(1500); const waiting = stage(); await back(); await wait(300); return { waiting, where: stage(), ended: await over() && !on("tap_to_play"), end: stage(), ok: await heard("Three.") }; },
  async arrivesAway() { await begin(1); await listening(); await ask("Three."); await leave(); secs = 2; reply(); await wait(1500); const waiting = stage(); await back(); await wait(5000); return { waiting, end: stage(), ok: await heard("Four.") }; },
  async arrivesAllowed() { allows = true; await begin(1); await listening(); await ask("Three."); await leave(); const during = kind(); secs = 2; reply(); await until(() => on("speaking")); const ended = await over(); await back(); await listening(); return { during, ended, back: kind(), ok: await heard("Four.") }; },
  // iOS stops the element the voice comes out of, while the audio clock runs on: nothing is heard.
  async elementStopped() { allows = true; elementStops = true; await begin(6); await leave(); await wait(2500); await back(); return { note: log.find(l => /audio ran/.test(l)) ?? "" }; },
  async refused() { await begin(4); await leave(); await wait(800); refusals = 4; playRefusals = 2; await back(); return { ended: await over(), left: refusals, ok: await heard("Three.") }; },
  // Back while Zeus still thinks: the next reply can be talked over again.
  async thinking() { await begin(1); await listening(); await ask("Three."); await leave(); const during = kind(); await wait(600); await back(); const back1 = kind(); secs = 3; await wait(2500); const n = log.length; reply(); await until(() => liveMics && on("speaking")); const talk = log.slice(n).includes("reply mic"); await over(); return { during, back: back1, talk, ok: await heard("Four.") }; },
};
window.run = async name => {
  // Read once, when Zeus starts.
  if (name === "handset") localStorage.setItem("zeus.voice.output", "handset");
  if (/^(native|talkOff)/.test(name)) localStorage.setItem(KEY, "false");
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

check("while away the claim on the phone's sound goes once the reply is over", "endsAway", r => { is(r, "during", "playback"); is(r, "back", "auto"); is(r, "after", "auto"); });
check("left and back four times in one reply", "repeated", r => is(r, "kinds", Array(4).fill(["playback", "auto"]).flat()));
check("a quick switch to another app", "switchApp", r => { is(r, "back1", "auto"); is(r, "still", true); });
check("muted: the session is left alone", "muted", r => { is(r, "during", "auto"); is(r, "back", "auto"); is(r, "where", "muted"); });
check("left just after 'hang up'", "hangUp", r => { is(r, "during", "auto"); is(r, "after", "auto"); is(r, "back", "auto"); is(r, "closed", true); });
check("the call closes while away, then a new call", "closedAway", r => { is(r, "after", "auto"); is(r, "back", "auto"); });
check("handset mode keeps its own type, and the reply goes on", "handset", r => { is(r, "during", r.first); is(r, "back", r.first); });
check("talk-over off: a frozen reply goes on after unlocking", "native", r => { is(r, "plays", true); is(r, "goesOn", true); });
check("talk-over off, played on while away: the log says so", "nativeAllowed", r => { is(r, "plays", true); assert.ok(Number(/audio ran ([\d.]+)s/.exec(r.note)?.[1]) > 1, "log is true: " + r.note + r.story); });
check("talk-over off: a later reply's resting context is not woken again and again", "nativeLater", r => is(r, "later", r.before));
check("talk-over off: back in mid-reply", "talkOffMid", r => is(r, "after", "auto"));
check("only pagehide arrives: no mic under \"playback\"", "pagehideOnly", r => is(r, "back", "auto"));
check("left while the loudspeaker is warmed up: the reply may still play on", "warming", r => { is(r, "later", "playback"); is(r, "back", "auto"); });
check("the next sentence comes while frozen: goes on after unlocking without a tap", "moreAway", () => {});
check("the reply comes while locked and silent: said after unlocking without a tap", "arrivesAway", () => {});
check("the reply comes while away and may play", "arrivesAllowed", r => { is(r, "during", "playback"); is(r, "back", "auto"); });
check("the voice's element stops but the clock runs on: the log does not call that played", "elementStopped", r => { const [, ran, away] = /audio ran ([\d.]+)s of ([\d.]+)s/.exec(r.note) ?? [, 0, 1]; assert.ok(ran < away / 2, r.note + r.story); });
check("audio and element both refuse at first", "refused", r => is(r, "left", 0));
check("left and back while Zeus thinks: talk-over is there for the reply", "thinking", r => { is(r, "during", "playback"); is(r, "back", "auto"); is(r, "talk", true); });
