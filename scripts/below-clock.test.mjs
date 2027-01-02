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
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));
const CLOCK = 53;

test("an app added to the Home Screen never gets the blurred kind of install", () => {
  const html = fs.readFileSync("web/index.html", "utf8");
  assert.match(html, /<meta name="apple-mobile-web-app-status-bar-style" content="default" \/>/);
  assert.match(html, /<body>\s*<div class="duet-clock-strip" aria-hidden="true"><\/div>\s*<div id="root">/, "there from the first paint");
  // It was switched to black-translucent in dark mode until 19.0, and iOS keeps what it finds while adding.
  for (const f of fs.readdirSync("web/src", { recursive: true }).filter(f => /\.tsx?$/.test(f))) {
    const code = fs.readFileSync(path.join("web/src", f), "utf8");
    assert.ok(!code.includes("black-translucent"), f);
    assert.ok(!/status-bar-style[^\n]*\n?[^\n]*setAttribute/.test(code), f);
  }
});

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
const wait = ms => new Promise(r => setTimeout(r, ms));
const say = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const thread = { thread: { threadId: "s1", title: "Build", status: "completed", itemCount: 1 }, pendingRequests: [], items: [{ itemId: "i", position: 0, role: "assistant", kind: "assistant_message", type: "assistant_message", text: "Done", createdAt: "2026-12-24T10:00:00Z" }] };
window.fetch = async url => {
  const at = String(url).split("?")[0];
  if (at === "/api/auth/status") return say({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/sync" || at === "/api/voice/warm") return say(SNAPSHOT);
  if (at.startsWith("/api/t3/threads/s1")) return say(thread);
  return say({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); setTimeout(() => this.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) })), 0); } close() {} };
const named = (name, all = document) => [...all.querySelectorAll("button")].find(b => (b.ariaLabel || b.title || b.textContent).trim() === name);
// WebKit's question (LocalFrameView::fixedContainerEdges): what fixed box is 4px below the top edge, in the middle?
const edge = () => {
  const all = document.createElement("style"); all.textContent = "*, *::before, *::after { pointer-events: auto !important }"; document.head.append(all);
  const hit = document.elementFromPoint(innerWidth / 2, 4); all.remove();
  const s = getComputedStyle(hit), r = hit.getBoundingClientRect();
  return { strip: hit.className === "duet-clock-strip", fixed: s.position === "fixed" && r.top === 0, wide: r.width >= 0.9 * (innerWidth - 8), high: r.height > 10,
    plain: s.opacity === "1" && s.visibility === "visible" && s.backdropFilter === "none" && s.filter === "none" && s.transform === "none",
    paints: s.backgroundClip !== "text", color: s.backgroundColor === getComputedStyle(document.querySelector("main")).backgroundColor };
};
window.run = async (dark, search) => {
  localStorage.setItem("zeus.theme", dark ? "dark" : "light"); document.documentElement.classList.toggle("dark", dark);
  if (search) history.replaceState(null, "", search);
  createRoot(document.getElementById("root")).render(<App />); await wait(1600);
  const out = { edges: {}, tops: {} };
  const look = name => { out.edges[name] = edge(); };
  const top = (name, el) => { out.tops[name] = Math.round(el.getBoundingClientRect().top); };
  look("start"); top("menu", named("Toggle navigation"));
  if (search) return out;
  const fade = document.querySelector(".duet-top-fade");
  out.tops.fadeEnd = Math.round(fade.getBoundingClientRect().bottom);
  out.ourBlur = getComputedStyle(fade.firstElementChild).display !== "none";
  // The strip paints nothing and takes no taps: the button under it still gets them.
  const b = named("Toggle navigation").getBoundingClientRect();
  out.tap = !!document.elementFromPoint(b.left + b.width / 2, b.top + 3)?.closest("button[aria-label='Toggle navigation']");
  named("Toggle navigation").click(); await wait(500); look("sidebar");
  const settings = [...document.querySelectorAll("button")].find(e => e.getBoundingClientRect().width && /settings/i.test(e.ariaLabel || e.title || ""));
  settings.click(); await wait(500); look("settings"); out.settings = /Workspace Settings/.test(document.body.textContent);
  dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); named("Close")?.click(); await wait(300);
  named("Close navigation drawer")?.click(); document.querySelector("[aria-label='Close navigation drawer']")?.click(); await wait(500);
  const plugins = [...document.querySelectorAll("button")].find(e => /plugin/i.test(e.ariaLabel || e.title || "") && e.getBoundingClientRect().width);
  if (plugins) { plugins.click(); await wait(600); look("plugins"); out.plugins = true; }
  return out;
};`;

const open = async (t, dir, file, { kind, dark, search = "" }) => {
  const height = kind === "new" ? 812 - CLOCK : 812, profile = path.join(dir, `profile-${kind}-${dark}-${search.length}`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + profile, "--no-first-run", "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });
  let ws;
  const close = async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 999, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]); proc.kill();
  };
  try {
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      await new Promise(r => setTimeout(r, 200));
      try {
        const port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
        target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === "page");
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
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height, deviceScaleFactor: 2, mobile: true });
    await call("Emulation.setFocusEmulationEnabled", { enabled: true });
    await call("Page.enable");
    await call("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'standalone', { value: true })" });
    await call("Page.navigate", { url: "file:///" + file(kind).replaceAll("\\", "/") });
    await call("Page.bringToFront");
    await new Promise(r => setTimeout(r, 500));
    const answer = await call("Runtime.evaluate", { expression: `(async () => { while (!window.run) await new Promise(r => setTimeout(r, 50)); return run(${dark}, ${JSON.stringify(search)}); })()`, awaitPromise: true, returnByValue: true });
    assert.equal(answer.exceptionDetails, undefined, answer.exceptionDetails?.exception?.description);
    return answer.result.value;
  } finally { await close(); }
};

test("a new install shows everything at the same spot as before, on a strip iOS accepts", { skip: !browser && "no Edge or Chrome", timeout: 240_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-clock-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  t.after(async () => { store.flush(); await clearAway(dir); });
  store.updateSettings({ onboarded: true });
  for (let i = 0; i < 12; i++) store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: "The plan covers the login page. ".repeat(i % 2 ? 9 : 1) });
  const snapshot = { ...service.getSnapshot(), connected: true };
  await buildStyles({ configFile: "web/vite.config.ts", logLevel: "error", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const assets = path.join(dir, "web", "assets"), css = fs.readFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith(".css"))), "utf8");
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", loader: { ".svg": "dataurl", ".png": "dataurl" }, external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  const file = kind => path.join(dir, `${kind}.html`);
  for (const [kind, safe] of [["old", CLOCK], ["new", 0]]) {
    const styles = css.replaceAll("env(safe-area-inset-top)", `${safe}px`).replaceAll("env(safe-area-inset-bottom)", "29px");
    fs.writeFileSync(file(kind), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${styles}</style><body><div class="duet-clock-strip" aria-hidden="true"></div><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  }
  const good = { strip: true, fixed: true, wide: true, high: true, plain: true, paints: false, color: true };
  const old = await open(t, dir, file, { kind: "old", dark: true });
  assert.equal(old.ourBlur, false, "iOS adds its own there");
  for (const dark of [false, true]) {
    const now = await open(t, dir, file, { kind: "new", dark }), story = JSON.stringify(now);
    for (const [name, top] of Object.entries(old.tops)) assert.equal(now.tops[name] + CLOCK, top, `${name} moved on the screen\n${story}`);
    assert.ok(now.ourBlur && now.tap && now.settings && now.plugins, story);
    assert.deepEqual(Object.keys(now.edges), ["start", "sidebar", "settings", "plugins"]);
    for (const [screen, found] of Object.entries(now.edges)) assert.deepEqual(found, good, `${screen}\n${story}`);
  }
  const session = await open(t, dir, file, { kind: "new", dark: true, search: "?session=s1" });
  assert.deepEqual(session.edges.start, good);
  assert.equal(session.tops.menu + CLOCK, (await open(t, dir, file, { kind: "old", dark: true, search: "?session=s1" })).tops.menu);
});
