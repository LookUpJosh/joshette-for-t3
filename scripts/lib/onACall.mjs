import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { DuetStore } from "../../server/src/store/db.ts";
import { DuetService } from "../../server/src/duet/service.ts";
import { browser } from "./realZeus.mjs";
import { clearAway, TEST_BROWSER_FLAGS } from "./browser.mjs";

// An iPhone's speech recognition as far as a call depends on it: it opens after a moment, gives words as they come, and
// ends by itself at a breath or when nothing is said. The page scripts it through `window.say` and `window.breath`.
const phone = `
Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile Safari/604.1" });
Object.defineProperty(navigator, "audioSession", { value: { type: "auto", state: "active" } });
window.away = false;
Object.defineProperty(document, "hidden", { get: () => window.away });
window.opened = 0;
window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
window.cancelAnimationFrame = id => clearTimeout(id);
const add = AudioWorklet.prototype.addModule;
AudioWorklet.prototype.addModule = function () { return add.call(this, URL.createObjectURL(new Blob([METER], { type: "text/javascript" }))); };
navigator.mediaDevices.getUserMedia = async () => {
  const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), tone = ctx.createOscillator();
  tone.connect(out); tone.start();
  out.stream.getAudioTracks()[0].getSettings = () => ({ echoCancellation: false });
  return out.stream;
};
window.SpeechRecognition = window.webkitSpeechRecognition = class {
  start() { window.mic = this; setTimeout(() => { if (window.mic === this) { this.openedAt = performance.now(); this.open = true; window.opened++; this.onaudiostart?.(); } }, 400); }
  stop() { if (window.mic !== this) return; window.mic = null; setTimeout(() => this.onend?.(), 100); }
  abort() { this.stop(); }
};
window.say = text => { window.mic.onspeechstart?.(); window.mic.onresult({ results: [[{ transcript: text }]] }); };
window.breath = () => window.mic?.stop();`;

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
/** What was sent to Zeus, in order. */
const sent = []; let stream;
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0];
  if (at === "/api/chat") { sent.push(JSON.parse(init.body).content); return json({ accepted: true }); }
  if (at === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/voice/warm") return json(SNAPSHOT);
  if (at === "/api/voice/speak" && window.speech) return new Response(window.speech(JSON.parse(init.body).text), { status: 200 });
  if (at === "/api/voice/start-sound" || at === "/api/voice/speak") return new Response(wav(at.endsWith("speak") ? 1 : 0.3), { status: 200 });
  return json({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; setTimeout(() => this.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) })), 0); } close() {} };
const until = async (f, ms = 12000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await wait(20); } return false; };
const listening = async () => { if (!await until(() => window.mic?.open)) throw Error("not listening: " + document.body.innerText.slice(0, 300)); await wait(60); };
const reply = (id, text) => stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: id, channelId: "everything", seq: 0, text, final: true }) }));
const inCall = () => Boolean([...document.querySelectorAll("button")].find(b => b.ariaLabel === "End call"));
const call = async () => { [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === "Talk to Zeus").click(); await listening(); };
const heard = () => document.querySelector("[data-heard]")?.textContent ?? null;
createRoot(document.getElementById("root")).render(<App />);
window.run = async () => {
  if (!await until(() => [...document.querySelectorAll("button")].some(b => (b.ariaLabel || b.title) === "Talk to Zeus"))) throw Error("call button missing");
  await callChime.load();
  RUN
};`;

/** Runs `script` (the body of an async function) inside the real app on a pretend iPhone and gives what it returns. `before` is script that runs first, such as what the phone had kept. */
export async function onACall(t, script, settings = {}, before = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-call-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true, ...settings });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)).replace("RUN", () => script), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${before}</script><script>${phone.replace("METER", () => JSON.stringify(fs.readFileSync("web/public/voice-meter.js", "utf8")))}</script><script>${js.replaceAll("</script", "<\\/script")}</script>`);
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
  let asked = 10;
  const evaluate = expression => new Promise(resolve => {
    const id = ++asked, got = e => { const m = JSON.parse(e.data); if (m.id === id) { ws.removeEventListener("message", got); resolve(m.result ?? {}); } };
    ws.addEventListener("message", got);
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  // A page that is still loading drops whatever it was asked.
  for (let i = 0; i < 100 && !(await evaluate("Boolean(window.run) && document.readyState === 'complete'")).result?.value; i++) await new Promise(r => setTimeout(r, 100));
  const answer = await evaluate("run()");
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? "the page failed");
  return answer.result.value;
}
