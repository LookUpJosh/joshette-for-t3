import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { build as buildStyles } from "vite";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { clearAway, frameHelper, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));

// The real app at the size of an iPhone. Only the server and the keyboard are fake.
const page = `
${frameHelper}
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
const wait = ms => new Promise(r => setTimeout(r, ms));
const say = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
let stream, thread = null;
window.fetch = async url => {
  const at = String(url).split("?")[0];
  if (at === "/api/auth/status") return say({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/sync") return say(SNAPSHOT);
  if (at.startsWith("/api/t3/threads/s1")) return say(thread);
  return say({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; setTimeout(() => this.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) })), 0); } close() {} };
const words = "Your screenshots also show the cloudy icons on the main chat. ";
const box = () => document.querySelector("textarea");
const listOf = el => { while (getComputedStyle(el).overflowY !== "auto") el = el.parentElement; return el; };
const list = () => listOf(document.querySelector("[data-msg]"));
const top = () => box().closest("form").getBoundingClientRect().top;
const gap = () => Math.round(top() - [...document.querySelectorAll("[data-msg]")].at(-1).getBoundingClientRect().bottom);
// The iPhone's keyboard covers the page: only the visual viewport shrinks. The app does the rest.
const seen = Object.assign(new EventTarget(), { height: innerHeight, scale: 1, offsetTop: 0 });
Object.defineProperty(window, "visualViewport", { value: seen });
const keyboard = open => {
  seen.height = open ? 416 : innerHeight;
  if (open) box().focus(); else box().blur();
  seen.dispatchEvent(new Event("resize"));
};
const type = async text => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box(), text);
  box().dispatchEvent(new Event("input", { bubbles: true })); await wait(150);
};
const show = (reply, busy) => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ ...SNAPSHOT, coordinator: { ...SNAPSHOT.coordinator, busy },
  messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: [...SNAPSHOT.messagesByChannel.everything,
    { id: "u", channelId: "everything", role: "user", source: "chat", content: "Go on", deliveryStatus: "seen", createdAt: "2099-01-01T00:00:00Z" },
    { id: "a", channelId: "everything", role: "assistant", source: "chat", createdAt: "2099-01-01T00:00:01Z", ...reply }] } }) }));
const reply = async more => {
  for (let n = 1; n <= 10; n++) { show({ content: words.repeat(n), streaming: true }, true); await wait(120); }
  show({ content: words.repeat(11), streaming: false, ...more }, false); await wait(1600);
};
const card = { id: "c", kind: "approval", title: "Ship it", status: "pending", createdAt: "2099-01-01T00:00:01Z", action: { type: "custom", summary: "Ship", payload: {} } };
window.run = async () => {
  await drawn(30);
  const gaps = {};
  let app = createRoot(document.getElementById("root")); app.render(<App />); await wait(1500);
  await drawn(); gaps.opened = gap();
  await reply({}); await drawn(); gaps.reply = gap();
  keyboard(true); await wait(900); await drawn(); gaps.keyboardOpen = gap();
  const emptyWidth = document.querySelector("textarea").offsetWidth;
  await type("Hello there"); await wait(700); await drawn(); gaps.typed = gap();
  if (document.querySelector("textarea").offsetWidth <= emptyWidth) throw Error("Draft did not gain room");
  document.querySelector('button[aria-label="Send"]').click(); await wait(700); await drawn(); gaps.sent = gap();
  keyboard(false); await wait(1200); await drawn(); gaps.keyboardClosed = gap();
  await reply({}); await drawn(); gaps.replyAfterTyping = gap();
  await reply({ suggestions: ["Yes, do it", "Not now"] }); await drawn(); gaps.quickReplies = gap();
  await reply({ cards: [card] }); await drawn(); gaps.card = gap();
  document.dispatchEvent(new Event("visibilitychange")); await wait(500); await drawn(); gaps.returned = gap();
  keyboard(true); await type("One\\nTwo\\nThree"); await wait(700); await drawn(); gaps.threeLines = gap();
  const plus = document.querySelector('[aria-label="Add attachment or action"]');
  plus.click(); await drawn();
  const call = document.querySelector('#composer-actions [aria-label="Talk to Zeus"]'), rect = call.getBoundingClientRect();
  if (rect.height < 44 || !call.contains(document.elementFromPoint(rect.left + 24, rect.top + 22))) throw Error("Call action covered");
  plus.click(); await drawn();
  keyboard(false); await wait(1200); await drawn(); gaps.threeLinesClosed = gap();
  await type("");

  await wait(700); await drawn();
  const l = list(); l.scrollTop -= 700; await wait(300); await drawn();
  const line = [...document.querySelectorAll("[data-msg]")].find(e => e.getBoundingClientRect().bottom > 200), was = line.getBoundingClientRect().top;
  keyboard(true); await type("x"); await type(""); await wait(500); keyboard(false); await wait(1200);
  await reply({});
  await drawn();
  const reader = Math.abs(line.getBoundingClientRect().top - was);

  const now = "2026-12-24T10:00:00Z";
  thread = { thread: { threadId: "s1", title: "Build", status: "completed", itemCount: 20 }, pendingRequests: [], items: Array.from({ length: 20 }, (_, i) =>
    ({ itemId: "i" + i, position: i, role: i % 2 ? "assistant" : "user", kind: i % 2 ? "assistant_message" : "user_message", type: i % 2 ? "assistant_message" : "user_message", text: words.repeat(i % 2 ? 6 : 1) + "#" + i, createdAt: now })) };
  app.unmount(); history.replaceState(null, "", "?session=s1");
  app = createRoot(document.getElementById("root")); app.render(<App />); await wait(2500);
  const last = () => { const all = [...document.querySelectorAll("p, div")].filter(e => e.innerText?.trim().endsWith("#19") && !e.querySelector("p, div")); return all.at(-1); };
  const sessionGap = () => Math.round(top() - last().getBoundingClientRect().bottom);
  await drawn(); gaps.session = sessionGap();
  keyboard(true); await type("Hello"); await type(""); await wait(500); keyboard(false); await wait(1200);
  await drawn(); gaps.sessionKeyboardClosed = sessionGap();
  return { gaps, reader };
};`;

test("the newest message ends above the message box, whatever the keyboard did", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-bottom-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const words = "The plan covers the login page, the settings page and the new account flow. ";
  for (let i = 0; i < 12; i++) store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: words.repeat(i % 2 ? 6 : 1) });
  const snapshot = { ...service.getSnapshot(), connected: true };
  // The real styles: this is about sizes.
  await buildStyles({ configFile: "web/vite.config.ts", logLevel: "error", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const assets = path.join(dir, "web", "assets"), css = fs.readFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith(".css"))), "utf8")
    .replaceAll("env(safe-area-inset-top)", "53px").replaceAll("env(safe-area-inset-bottom)", "29px");
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", loader: { ".svg": "dataurl", ".png": "dataurl" }, external: ["*.css"],
    define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}</style><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling",
    "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling",
    "--allow-file-access-from-files", "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill();
    store.flush();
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
  let id = 0;
  const call = (method, params = {}) => new Promise(resolve => {
    const mine = ++id;
    ws.addEventListener("message", function on(e) { const m = JSON.parse(e.data); if (m.id === mine) { ws.removeEventListener("message", on); resolve(m.result); } });
    ws.send(JSON.stringify({ id: mine, method, params }));
  });
  await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await call("Page.bringToFront");
  // Asked again if the page was still on its way in: that question is lost with the empty page before it.
  let answer;
  while (!answer) answer = await call("Runtime.evaluate", { expression: "(async () => { while (!window.run) await new Promise(r => setTimeout(r, 50)); return run(); })()", awaitPromise: true, returnByValue: true });
  assert.equal(answer.exceptionDetails, undefined, answer.exceptionDetails?.exception?.description);
  const { gaps, reader } = answer.result.value, all = JSON.stringify(gaps);
  assert.equal(Object.keys(gaps).length, 14, all);
  for (const [when, gap] of Object.entries(gaps)) assert.ok(gap >= 8 && gap <= 60, `${when}: ${gap}px between the last row and the message box\n${all}`);
  assert.ok(reader <= 1, `someone reading further up was moved by ${reader}px`);
});
