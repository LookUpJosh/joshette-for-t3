import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { DuetStore } from "../../server/src/store/db.ts";
import { DuetService } from "../../server/src/duet/service.ts";
import { browser } from "./realZeus.mjs";
import { clearAway, TEST_BROWSER_FLAGS } from "./browser.mjs";

export { onACall } from "./onACall.mjs";

// The iPhone as far as a call depends on it: the mic opens and closes with a delay, and speech recognition ends at every breath.
const phone = `
Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile Safari/604.1" });
Object.defineProperty(navigator, "audioSession", { value: { type: "auto", state: "active" } });
Object.defineProperty(document, "hidden", { get: () => false });
window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
window.cancelAnimationFrame = id => clearTimeout(id);
if (location.hash !== "#reload") localStorage.clear();
if (location.hash === "#app") window.webkit = { messageHandlers: { zeusCall: { postMessage: () => {} } } };
const add = AudioWorklet.prototype.addModule;
AudioWorklet.prototype.addModule = function () { return add.call(this, URL.createObjectURL(new Blob([METER], { type: "text/javascript" }))); };
navigator.mediaDevices.getUserMedia = async () => {
  const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), tone = ctx.createOscillator(), quiet = ctx.createGain();
  quiet.gain.value = 0; tone.connect(quiet); quiet.connect(out); tone.start();
  out.stream.getAudioTracks()[0].getSettings = () => ({ echoCancellation: false });
  return out.stream;
};
window.breaks = [];
window.SpeechRecognition = window.webkitSpeechRecognition = class {
  start() {
    window.mic = this;
    setTimeout(() => {
      if (window.mic !== this) return;
      const code = window.breaks.shift();
      if (code) { this.onerror?.({ error: code }); return this.done(); }
      this.open = true; this.onaudiostart?.();
    }, 200);
  }
  done() { if (window.mic === this) window.mic = null; this.open = false; this.onend?.(); }
  stop() { if (window.mic !== this) return; window.mic = null; setTimeout(() => this.onend?.(), 200); }
  abort() { this.stop(); }
};`;

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
const wait = window.wait = ms => new Promise(r => setTimeout(r, ms));
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const wav = seconds => {
  const n = seconds * 24000, v = new DataView(new ArrayBuffer(44 + n * 2)), s = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 24000, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, 6000 * Math.sin(i / 9), true);
  return v.buffer;
};
/** Zeus as the test wants it. \`z.snap\` is what the server would say now; \`z.show()\` sends it to the phone. */
const z = window.z = { snap: SNAPSHOT, chats: [], spoken: [], stops: 0, chat: null, speak: null, line: true, streams: [], asked: [], answer: null };
z.send = (type, data) => { if (z.line) z.streams.at(-1).dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); };
z.show = (patch = {}) => { z.snap = { ...z.snap, ...patch }; z.send("snapshot", z.snap); };
z.busy = busy => z.show({ voiceCoordinator: { ...z.snap.voiceCoordinator, busy }, coordinator: { ...z.snap.coordinator, busy: false } });
z.put = (...list) => { const all = [...(z.snap.messagesByChannel.everything ?? [])]; for (const m of list) { const i = all.findIndex(x => x.id === m.id), full = { channelId: "everything", source: "voice", createdAt: new Date().toISOString(), ...all[i], ...m }; if (i < 0) all.push(full); else all[i] = full; } z.show({ messagesByChannel: { ...z.snap.messagesByChannel, everything: all } }); };
z.say = (messageId, seq, text, final, more = {}) => z.send("voice_sentence", { messageId, channelId: "everything", seq, text, final, ...more });
z.stage = () => document.querySelector("[data-call-stage]")?.dataset.callStage;
z.alert = () => [...document.querySelectorAll("[role=alert]")].map(e => e.innerText).join(" | ");
z.box = () => document.querySelector("textarea")?.value;
z.tap = name => { const b = [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === name); if (!b) throw Error("no button " + name + " / " + z.stage() + " / " + z.alert()); b.click(); };
z.until = async (f, ms = 9000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await wait(20); } return false; };
z.need = async (what, f, ms) => { if (!await z.until(f, ms)) throw Error("never: " + what + " / stage " + z.stage() + " / alert " + z.alert() + " / box " + z.box() + " / chats " + JSON.stringify(z.chats) + " / spoken " + JSON.stringify(z.spoken)); };
z.words = async (text, breath = true) => { await z.need("open mic for " + text, () => window.mic?.open); const m = window.mic; m.onspeechstart?.(); m.onresult({ results: [[{ transcript: text }]] }); if (breath) setTimeout(() => m.done(), 60); };
z.ask = async text => { const n = z.chats.length; await z.words(text); await z.need("sent " + text, () => z.chats.length > n); };
z.call = () => { z.tap("Talk to Zeus"); return z.need("listening", () => window.mic?.open); };
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0], body = init?.body && JSON.parse(init.body);
  if (at === "/api/chat") { const how = await z.chat?.(body); if (how === "fail") throw new TypeError("Failed to fetch"); z.chats.push(body.content); return how ?? json({ accepted: true }); }
  if (at.endsWith("/interrupt")) { z.stops++; if (!z.slowToStop) z.busy(false); return json({ ok: true }); }
  z.asked.push([at, body]);
  const own = await z.answer?.(at, body); if (own) return own;
  if (at === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/voice/warm" || at === "/api/settings") return json(z.snap);
  if (at === "/api/usage") return json({ error: "none" }, 500);
  if (at === "/api/voice/start-sound") return new Response(wav(0.4));
  if (at === "/api/voice/speak") { if (z.speak?.(body.text) === "fail") return json({ error: "no" }, 502); z.spoken.push(body.text); return new Response(wav(0.7)); }
  return json({});
};
window.EventSource = class extends EventTarget { static OPEN = 1; static CLOSED = 2; readyState = 1; constructor() { super(); z.streams.push(this); setTimeout(() => z.show(), 0); } close() {} };
createRoot(document.getElementById("root")).render(<App />);
z.until(() => [...document.querySelectorAll("button")].some(b => (b.ariaLabel || b.title) === "Talk to Zeus")).then(() => { window.ready = true; });
`;

/** The real app in a phone-like browser with a made-up Zeus behind it. `run(code)` starts afresh each time; with `reload` what the phone had kept is still there, with `app` it is the iPhone app. */
export async function callPage(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-call-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${phone.replace("METER", () => JSON.stringify(fs.readFileSync("web/public/voice-meter.js", "utf8")))}</script><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run", "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });
  let ws, n = 0;
  const open = new Map(), send = (method, params = {}) => new Promise(r => { const id = ++n; open.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    if (ws) void send("Browser.close");
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill(); store.flush();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise(r => setTimeout(r, 200));
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === "page" && x.url === "about:blank");
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = e => { const m = JSON.parse(e.data); open.get(m.id)?.(m.result); };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  return async (code, { reload = false, app = false } = {}) => {
    await send("Page.navigate", { url: "about:blank" });
    await send("Page.navigate", { url: "file:///" + path.join(dir, "p.html").replaceAll("\\", "/") + (reload ? "#reload" : app ? "#app" : "") });
    const answer = await send("Runtime.evaluate", { expression: `(async () => { while (!window.ready) await new Promise(r => setTimeout(r, 50)); ${code} })()`, awaitPromise: true, returnByValue: true });
    if (!answer || answer.exceptionDetails) throw new Error(answer?.exceptionDetails?.exception?.description ?? "the page went away");
    return answer.result.value;
  };
}
