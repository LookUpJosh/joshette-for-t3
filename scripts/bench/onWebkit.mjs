// Lets the browser tests run unchanged on WebKit. Loaded in front of a test by scripts/bench/webkit.mjs, never by the
// normal suite. When a test starts Edge or Chrome it gets a WebKit page instead, which answers the few browser commands
// the tests use. An unknown command fails loudly, so nothing passes because it was skipped.
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { devices, webkit } from "./webkitHome.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".gif": "image/gif", ".svg": "image/svg+xml", ".json": "application/json" };
/** The pages open now, by the address a test connects to. */
const pages = new Map();
let count = 0;

/** A touch the page can hold: down now, up later. Playwright's own tap is only ever both at once. */
const touch = (page, type, points) => page.evaluate(({ type, points }) => {
  const w = window, was = w.__finger, p = points[0] ?? was;
  const el = type === "touchStart" ? document.elementFromPoint(p.x, p.y) ?? document.body : was.el;
  const at = { clientX: p.x, clientY: p.y, pageX: p.x + scrollX, pageY: p.y + scrollY, screenX: p.x, screenY: p.y };
  const more = { bubbles: true, cancelable: true, composed: true };
  // The Windows build has no constructor for a touch, only the old way.
  const t = document.createTouch(window, el, 1, at.pageX, at.pageY, p.x, p.y);
  const [touchName, pointerName] = { touchStart: ["touchstart", "pointerdown"], touchMove: ["touchmove", "pointermove"], touchEnd: ["touchend", "pointerup"] }[type];
  el.dispatchEvent(new PointerEvent(pointerName, { ...more, ...at, pointerType: "touch", pointerId: 7, isPrimary: true, button: 0 }));
  const down = type === "touchEnd" ? [] : [t], event = new UIEvent(touchName, more);
  for (const [name, value] of [["touches", down], ["targetTouches", down], ["changedTouches", [t]]]) Object.defineProperty(event, name, { value });
  const go = el.dispatchEvent(event);
  w.__finger = type === "touchStart" ? { el, x: p.x, y: p.y, x0: p.x, y0: p.y, go, at: performance.now() } : { ...was, x: p.x, y: p.y, go: was.go && go };
  const f = w.__finger;
  if (type === "touchEnd" && f.go && Math.hypot(f.x - f.x0, f.y - f.y0) < 10 && performance.now() - f.at < 500 && el.isConnected) {
    const field = el.closest("input, textarea, select, button, [tabindex]");
    if (field?.matches("input, textarea, select")) field.focus();
    el.dispatchEvent(new MouseEvent("click", { ...more, ...at, detail: 1 }));
  }
}, { type, points });

const KEY = { ArrowRight: "ArrowRight", Enter: "Enter", Escape: "Escape", Tab: "Tab", Backspace: "Backspace" };
const nothing = async () => ({});
const answers = {
  "Browser.close": async (b) => { await b.close(); return {}; },
  "Runtime.evaluate": async ({ page }, { expression }) => {
    try { return { result: { value: await page.evaluate(expression) } }; }
    catch (err) { return { exceptionDetails: { text: "Uncaught", exception: { description: String(err.stack ?? err) } } }; }
  },
  "Page.navigate": async (b, { url }) => { await b.page.goto(b.address(url), { waitUntil: "commit" }).catch((err) => { if (!/interrupted|refused|connect/i.test(err.message)) throw err; }); return {}; },
  "Page.reload": async ({ page }) => { await page.reload({ waitUntil: "commit" }); return {}; },
  "Page.addScriptToEvaluateOnNewDocument": async ({ page }, { source }) => { await page.addInitScript(source); return {}; },
  "Page.captureScreenshot": async ({ page }, { clip }) => ({ data: (await page.screenshot(clip ? { clip } : {})).toString("base64") }),
  "Emulation.setDeviceMetricsOverride": async ({ page }, { width, height }) => { await page.setViewportSize({ width, height }); return {}; },
  "Emulation.setEmulatedMedia": async ({ page }, { features = [] }) => {
    const of = (name) => features.find((f) => f.name === name)?.value;
    await page.emulateMedia({ colorScheme: of("prefers-color-scheme"), reducedMotion: of("prefers-reduced-motion") });
    return {};
  },
  "Input.insertText": async ({ page }, { text }) => { await page.keyboard.insertText(text); return {}; },
  "Input.dispatchTouchEvent": async ({ page }, { type, touchPoints }) => { await touch(page, type, touchPoints.map(({ x, y }) => ({ x, y }))); return {}; },
  "Input.dispatchMouseEvent": async ({ page }, { type, x, y, clickCount = 1 }) => {
    if (type === "mouseWheel") throw new Error("WebKit's phone mode has no mouse wheel");
    await page.mouse.move(x, y);
    if (type === "mousePressed") await page.mouse.down({ clickCount });
    if (type === "mouseReleased") await page.mouse.up({ clickCount });
    return {};
  },
  "Input.dispatchKeyEvent": async ({ page }, { type, key, code, modifiers = 0, commands = [] }) => {
    const held = [[1, "Alt"], [2, "Control"], [4, "Meta"], [8, "Shift"]].filter(([bit]) => modifiers & bit).map(([, name]) => name);
    if (type === "keyUp") { await page.keyboard.up(KEY[key] ?? code ?? key); for (const name of held) await page.keyboard.up(name); return {}; }
    if (commands.includes("deleteBackward")) { await page.keyboard.press("Backspace"); return {}; }
    for (const name of held) await page.keyboard.down(name);
    await page.keyboard.down(KEY[key] ?? code ?? key);
    // What the desktop makes of a shortcut; a phone has none, so the command itself is given.
    if (commands.length) {
      await page.evaluate((all) => all.forEach((c) => document.execCommand(c)), commands);
      await page.keyboard.up(KEY[key] ?? code ?? key);
      for (const name of held) await page.keyboard.up(name);
    }
    return {};
  },
  /** There is no wheel, so the nearest box that can move is moved, step by step, as a finger would. */
  "Input.synthesizeScrollGesture": async ({ page }, { x, y, xDistance = 0, yDistance = 0 }) => {
    await page.evaluate(async ({ x, y, dx, dy }) => {
      let el = document.elementFromPoint(x, y);
      const can = (e) => dx ? e.scrollWidth > e.clientWidth && /auto|scroll/.test(getComputedStyle(e).overflowX) : e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY);
      while (el && !can(el)) el = el.parentElement;
      for (let i = 0; i < 10 && el; i++) { el.scrollBy({ left: dx / 10, top: dy / 10, behavior: "instant" }); await new Promise((r) => setTimeout(r, 16)); }
    }, { x, y, dx: -xDistance, dy: -yDistance });
    return {};
  },
  "Network.setCookie": async (b, { name, value, url, httpOnly }) => { await b.context.addCookies([{ name, value, url, httpOnly }]); return {}; },
  "Fetch.enable": async (b) => {
    await b.context.route("**/*", (route) => {
      const requestId = `r${++count}`, request = route.request();
      b.held.set(requestId, route);
      b.tell("Fetch.requestPaused", { requestId, request: { url: request.url(), method: request.method(), postData: request.postData() ?? undefined } });
    });
    return {};
  },
  "Fetch.continueRequest": async (b, { requestId }) => { await b.answer(requestId, (r) => r.continue()); return {}; },
  "Fetch.failRequest": async (b, { requestId }) => { await b.answer(requestId, (r) => r.abort("connectionrefused")); return {}; },
  "Fetch.fulfillRequest": async (b, { requestId, responseCode, responseHeaders = [], body = "" }) => {
    await b.answer(requestId, (r) => r.fulfill({ status: responseCode, headers: Object.fromEntries(responseHeaders.map((h) => [h.name, h.value])), body: Buffer.from(body, "base64") }));
    return {};
  },
};
for (const name of ["Page.enable", "Network.enable", "Runtime.enable", "Page.bringToFront", "Emulation.setFocusEmulationEnabled", "Emulation.setTouchEmulationEnabled"]) answers[name] = nothing;

class Page extends EventEmitter {
  held = new Map(); told = new Set(); exitCode = null; pid = 0;
  constructor(args) {
    super();
    this.profile = args.find((a) => a.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
    this.first = args.at(-1);
    this.sharp = Number(args.find((a) => a.startsWith("--force-device-scale-factor="))?.split("=")[1] ?? 2);
    this.ready = this.start().catch((err) => { console.error("WebKit did not start:", err); this.kill(); });
  }
  async start() {
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/json") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ type: "page", url: this.first, webSocketDebuggerUrl: this.key }]));
      const file = decodeURIComponent(url.pathname.slice(1));
      if (!this.served?.startsWith(path.dirname(file).replaceAll("\\", "/")) && !file.startsWith(this.served ?? "\0")) return void res.writeHead(404).end();
      fs.readFile(file, (err, body) => err ? res.writeHead(404).end() : res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(body));
    });
    await new Promise((r) => this.server.listen(0, "127.0.0.1", r));
    this.port = this.server.address().port;
    this.key = `webkit:${this.port}`;
    pages.set(this.key, this);
    this.browser = await webkit.launch();
    this.context = await this.browser.newContext({ ...devices["iPhone 13 Mini"], deviceScaleFactor: this.sharp, viewport: { width: 375, height: 812 }, serviceWorkers: "block",
      // The Windows build unpacks brotli with curl, which holds back the end of a long event until the next one. An iPhone does not use curl.
      extraHTTPHeaders: { "accept-encoding": "gzip" } });
    this.page = await this.context.newPage();
    this.page.on("request", (r) => this.tell("Network.requestWillBeSent", { request: { url: r.url() } }));
    if (process.env.WEBKIT_LOG) this.page.on("console", (m) => console.error("page:", m.text())).on("pageerror", (e) => console.error("page error:", e.stack));
    if (this.first !== "about:blank") await this.page.goto(this.address(this.first));
    fs.mkdirSync(this.profile, { recursive: true });
    fs.writeFileSync(path.join(this.profile, "DevToolsActivePort"), `${this.port}\n`);
  }
  /** Files are served, because WebKit treats every file as a site of its own and refuses storage and address changes. */
  address(url) {
    if (!url.startsWith("file:")) return url;
    const { pathname, search } = new URL(url), file = decodeURIComponent(pathname.replace(/^\/(?=[a-z]:)/i, ""));
    this.served = path.dirname(file).replaceAll("\\", "/");
    return `http://127.0.0.1:${this.port}/${encodeURI(file)}${search}`;
  }
  tell(method, params) { for (const s of this.told) s.dispatch({ method, params }); }
  async answer(id, how) { const route = this.held.get(id); this.held.delete(id); await how(route)?.catch(() => { /* the page has moved on */ }); }
  async close() {
    if (this.closing) return this.closing;
    this.exitCode = 0;
    pages.delete(this.key);
    return (this.closing = (async () => {
      await this.browser?.close().catch(() => {});
      this.server?.closeAllConnections(); this.server?.close();
      this.emit("exit", 0);
    })());
  }
  kill() { void this.close(); return true; }
  unref() { return this; }
}

const spawn = childProcess.spawn;
childProcess.spawn = (file, args, options) => (Array.isArray(args) && args.includes("--remote-debugging-port=0") ? new Page(args) : spawn(file, args, options));
syncBuiltinESMExports();

const RealSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends EventTarget {
  constructor(url, ...more) {
    if (!pages.has(url)) return new RealSocket(url, ...more);
    super();
    this.page = pages.get(url);
    this.page.told.add(this);
    this.page.ready.then(() => this.onopen?.());
  }
  dispatch(message) {
    const e = new MessageEvent("message", { data: JSON.stringify(message) });
    this.onmessage?.(e);
    this.dispatchEvent(e);
  }
  send(text) {
    const { id, method, params } = JSON.parse(text), run = answers[method];
    if (!run) { console.error(`onWebkit.mjs does not know ${method}`); return void this.dispatch({ id, error: { message: `unknown ${method}` } }); }
    run(this.page, params ?? {}).then((result) => this.dispatch({ id, result }), (err) => {
      if (!this.page.closing) console.error(`${method}: ${err.message}`);
      this.dispatch({ id, error: { message: err.message } });
    });
  }
  close() { this.page?.told.delete(this); }
};
