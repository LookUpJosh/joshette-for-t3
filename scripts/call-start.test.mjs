import test from "node:test";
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

// What an iPhone does at the start of a call, as far as Zeus depends on it: the mic closes some time after it is told to,
// no mic opens while the page's sound is set to playback only, and whatever plays during the first mic a page opens
// comes from the earpiece.
const phone = `
Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile Safari/604.1" });
Object.defineProperty(navigator, "audioSession", { value: { type: "auto", state: "active" } });
Object.defineProperty(document, "hidden", { get: () => false });
window.log = []; window.refuse = 0;
// Headless Edge almost stops drawing after some seconds (6 frames in 3 s), and the call mark would seem frozen.
window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
window.cancelAnimationFrame = id => clearTimeout(id);
const { play, pause } = HTMLMediaElement.prototype;
HTMLMediaElement.prototype.play = function () { if (this.srcObject) log.push("play"); return play.call(this); };
HTMLMediaElement.prototype.pause = function () { if (this.srcObject && !this.paused) log.push("pause"); return pause.call(this); };
const add = AudioWorklet.prototype.addModule;
AudioWorklet.prototype.addModule = function () { return add.call(this, URL.createObjectURL(new Blob([METER], { type: "text/javascript" }))); };
navigator.mediaDevices.getUserMedia = async () => {
  if (navigator.audioSession.type === "playback") { log.push("mic refused playback"); throw new DOMException("no", "InvalidStateError"); }
  if (window.refuse) { refuse--; log.push("mic refused"); throw new DOMException("no", "AbortError"); }
  log.push("reply mic");
  const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), tone = ctx.createOscillator();
  tone.connect(out); tone.start();
  const track = out.stream.getAudioTracks()[0], stop = track.stop.bind(track);
  track.getSettings = () => ({ echoCancellation: false });
  track.stop = () => { if (track.readyState === "live") log.push("reply mic closed"); stop(); };
  return out.stream;
};
window.SpeechRecognition = window.webkitSpeechRecognition = class {
  start() { window.mic = this; log.push("listening"); setTimeout(() => { if (window.mic === this) { this.open = true; this.onaudiostart?.(); } }, 500); }
  stop() { if (window.mic !== this) return; window.mic = null; setTimeout(() => { log.push("mic closed"); this.onend?.(); }, 600); }
  abort() { this.stop(); }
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
const voice = [], marks = []; let stream, chats = 0;
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0];
  if (at === "/api/chat") { chats++; return json({ accepted: true }); }
  if (at === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/voice/warm") return json(SNAPSHOT);
  if (at === "/api/voice/start-sound" || at === "/api/voice/speak") return new Response(wav(at.endsWith("speak") ? 2 : 0.8), { status: 200 });
  if (at === "/api/voice/event") voice.push(JSON.parse(init.body).detail);
  return json({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; setTimeout(() => this.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) })), 0); } close() {} };
const until = async (f, ms = 12000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await wait(20); } return false; };
const turn = async (id, n) => {
  if (!await until(() => window.mic?.open)) throw Error(id + ": not listening\\n" + [...window.log, ...voice].join("\\n") + document.body.innerText.slice(0, 300));
  await wait(100);
  window.mic.onresult({ results: [[{ transcript: "Hello there." }]] });
  await until(() => chats === n); log.push("asked"); await wait(200); log.push("reply text");
  stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: id, channelId: "everything", seq: 0, text: "Hi, good to hear you.", final: true }) }));
  const looks = [], speaking = () => {
    const bars = document.querySelector("[data-call-stage=speaking] svg")?.querySelector("path:last-of-type");
    return bars && { shown: Number(bars.getAttribute("opacity")), shape: bars.getAttribute("d") };
  };
  await until(speaking);
  for (let look; !window.mic && (look = speaking());) { looks.push(look); await wait(50); }
  marks.push(looks);
  await wait(300); await until(() => window.mic?.open);
};
window.run = async () => {
  let warned = false;
  createRoot(document.getElementById("root")).render(<App />);
  const talk = () => [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === "Talk to Zeus");
  if (!await until(talk)) throw Error("Talk to Zeus did not appear");
  await callChime.load();
  new MutationObserver(() => { warned ||= /mic unavailable/i.test(document.getElementById("root").textContent); }).observe(document.body, { subtree: true, childList: true, characterData: true });
  talk().click();
  await turn("m1", 1);
  window.refuse = 1;
  await turn("m2", 2);
  return { log: window.log, warned, voice, marks };
};`;

test("the loudspeaker is settled with the mic closed, and talk-over works from the first reply", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-start-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${phone.replace("METER", () => JSON.stringify(fs.readFileSync("web/public/voice-meter.js", "utf8")))}</script><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run", "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--allow-file-access-from-files",
    "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill(); store.flush();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise(r => setTimeout(r, 200));
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.endsWith("p.html"));
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const answer = await new Promise(resolve => {
    // The page may still be on its way in when it is first asked; that question is lost with the empty page before it.
    const ask = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "(async () => { while (!window.run) await new Promise(r => setTimeout(r, 50)); return run(); })()", awaitPromise: true, returnByValue: true } }));
    ws.addEventListener("message", e => { const m = JSON.parse(e.data); if (m.id === 1) /context was destroyed|navigated/.test(m.error?.message) ? ask() : resolve(m.result); });
    ask();
  });
  assert.equal(answer.exceptionDetails, undefined, answer.exceptionDetails?.exception?.description);
  const { log, warned, voice, marks } = answer.result.value;
  const at = (what, from = 0) => log.indexOf(what, from), story = log.join("\n") + "\n" + voice.join("\n");
  assert.equal(warned, false, "never says the talk-over mic is unavailable\n" + story);
  assert.ok(!log.some(l => l.startsWith("mic refused playback")), story);

  // Before the call's first mic: an inaudible moment, a stop, then the chime.
  assert.ok(voice.includes("before the mic / loudspeaker"), story);
  const first = log.slice(0, at("listening"));
  assert.ok(first.filter(l => l === "play").length >= 2 && first.lastIndexOf("play") > first.indexOf("pause") && first.at(-1) === "pause", story);

  // The first reply comes at once, while the phone is still closing the mic.
  // Its own mic is the second of the page: the first opens and closes unheard, while nothing else has the mic.
  const asked = at("asked"), closed = at("mic closed", asked), rehearsal = at("reply mic", asked), reply = at("reply mic", rehearsal + 1);
  assert.ok(asked < at("reply text", asked) && at("reply text", asked) < closed, story);
  assert.deepEqual(log.slice(closed + 1, reply), ["reply mic", "play", "pause", "reply mic closed", "play", "pause"], "rehearsed and settled after the mic closed and before the reply's own opens\n" + story);
  assert.equal(at("play", reply) > reply, true, "then the reply is heard\n" + story);
  assert.ok(voice.some(v => /^rehearsal ready/.test(v)), story);
  assert.ok(voice.some(v => /^speaker again ready .* mic closed after/.test(v)), story);

  // A mic refused once, on the second reply, gets a second try.
  assert.ok(voice.some(v => /did not open AbortError, trying again/.test(v)), story);
  assert.equal(log.filter(l => l === "reply mic").length, 3, "one rehearsal for the whole call\n" + story);
  assert.equal(log.filter(l => l === "reply mic closed").length, 3, "no mic is left open\n" + story);

  // Since 19.5 the mark shows that Zeus is speaking: its bars take the place of the line and keep moving with the voice.
  // A busy machine takes fewer looks, so what counts is that nearly every one differs.
  for (const looks of marks) {
    const bars = looks.filter(l => l.shown > 0.9), shapes = new Set(bars.map(l => l.shape)).size;
    assert.ok(bars.length >= 5 && shapes >= bars.length * 0.8, `${looks.length} looks, ${bars.length} with bars, ${shapes} different`);
  }
});
