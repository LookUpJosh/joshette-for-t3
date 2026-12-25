// A few hours of use on one page, pressed into minutes, on WebKit: replies that grow, sending, going away and back, other
// screens. Says every round how quickly a tap answers, and how many listeners, timers, streams and elements there are.
//   node scripts/bench/webkitLong.mjs <folder> [distFolder] [rounds]
// Ports 4694 and 4695, or ZEUS_BENCH_PORT and the one after it. Memory is that of WebKit's page process on this PC
// (Windows only), not an iPhone's: a steady climb means something, the size itself does not.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { devices, home, webkit } from "./webkitHome.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.resolve(process.argv[2] ?? ".webkit/bench-long"), dist = path.resolve(process.argv[3] ?? path.join(root, "dist")), rounds = Number(process.argv[4] ?? 40);
const port = Number(process.env.ZEUS_BENCH_PORT ?? 4694), site = `http://127.0.0.1:${port}`;
if (dir.includes(".duet-data") || port === 4310) throw new Error("That is the live Zeus.");
if (!webkit) throw new Error("WebKit is not here yet: node scripts/bench/webkit.mjs install");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); fs.mkdirSync(dir, { recursive: true });
const { DuetStore } = await import(pathToFileURL(path.join(dist, "server/store/db.js")).href);
const store = new DuetStore(path.join(dir, "data")); store.updateSettings({ onboarded: true, morningBriefEnabled: false });
for (let i = 0; i < 300; i++) store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `Line ${i}. ${"Words about the garden. ".repeat(i % 2 ? 30 : 4)}` });
store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id); store.flush();
const zeus = spawn(process.execPath, [path.join(root, "scripts/bench/zeus.mjs"), dir, String(port), String(port + 1)], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, BENCH_DIST: dist } });
process.on("exit", () => zeus.kill());
const ctl = async (c) => (await fetch(`http://127.0.0.1:${port + 1}/ctl`, c ? { method: "POST", body: JSON.stringify(c) } : {})).json();
for (let i = 0; i < 150 && !(await fetch(`${site}/api/health`).then((r) => r.ok, () => false)); i++) await sleep(200);
const { accessToken } = JSON.parse(fs.readFileSync(path.join(dir, "data", "auth.json"), "utf8"));
const browser = await webkit.launch(), context = await browser.newContext({ ...devices["iPhone 13 Mini"], serviceWorkers: "block", extraHTTPHeaders: { "accept-encoding": "gzip" } });
await context.request.post(`${site}/api/auth/login`, { data: { token: accessToken, accessToken } });
await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
const p = await context.newPage(), errors = [];
p.on("pageerror", (e) => { if (!/ResizeObserver loop/.test(e.message)) errors.push(e.message); });
await p.addInitScript(() => {
  // Counts what is open now. Listeners on elements that are gone go with them, so only the lasting ones are counted.
  const live = window.live = { listeners: 0, intervals: new Set(), streams: 0, observers: 0, frames: 0 };
  for (const target of [window, document, ...(window.visualViewport ? [visualViewport] : [])]) {
    const on = new Set(), key = (t, f, o) => `${t}|${typeof o === "boolean" ? o : !!o?.capture}|${(f.nr ??= ++live.nr || (live.nr = 1))}`;
    const add = target.addEventListener.bind(target), off = target.removeEventListener.bind(target);
    target.addEventListener = (t, f, o) => { if (f && !o?.once) { const k = key(t, f, o); if (!on.has(k)) { on.add(k); live.listeners++; } } add(t, f, o); };
    target.removeEventListener = (t, f, o) => { if (f && on.delete(key(t, f, o))) live.listeners--; off(t, f, o); };
  }
  const every = window.setInterval.bind(window), stop = window.clearInterval.bind(window);
  window.setInterval = (...a) => { const id = every(...a); live.intervals.add(id); return id; };
  window.clearInterval = (id) => { live.intervals.delete(id); stop(id); };
  const Real = window.EventSource;
  window.EventSource = class extends Real { constructor(...a) { super(...a); live.streams++; window.stream = this; } close() { if (this.readyState !== 2) live.streams--; super.close(); } };
  for (const name of ["ResizeObserver", "MutationObserver", "IntersectionObserver"]) { const R = window[name]; window[name] = class extends R { observe(...a) { if (!this.on) { this.on = true; live.observers++; } super.observe(...a); } disconnect() { if (this.on) { this.on = false; live.observers--; } super.disconnect(); } }; }
});
await p.goto(site); await p.waitForFunction(() => document.querySelectorAll("[data-msg]").length > 5); await sleep(1500);
/** The page process of this browser only: others may be testing on this PC too. */
const memory = () => { if (process.platform !== "win32") return null; try {
  const out = execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process WebKitWebProcess -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '${home}*' } | Measure-Object PrivateMemorySize64 -Maximum).Maximum`], { encoding: "utf8" });
  return Math.round(Number(out) / 2 ** 20); } catch { return null; } };
const hide = (h) => p.evaluate((h) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => h }); Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") }); document.dispatchEvent(new Event("visibilitychange")); }, h);
const go = (name) => p.locator('nav[aria-label="Main"]').getByRole("button", { name }).tap();
const seen = [];
for (let round = 0; round <= rounds; round++) {
  if (round) {
    // About ten minutes of use: a question, a long reply in 60 bits, a look at every screen, away and back.
    await ctl({ replies: [{ text: `Answer ${round}. ${"More words. ".repeat(40)}`, delayMs: 200 }] });
    await p.locator("textarea").first().fill(`Question ${round}`); await p.locator('button[aria-label="Send"]').first().tap();
    await p.waitForFunction((r) => document.body.innerText.includes(`Answer ${r}.`), round, { timeout: 20_000 });
    await p.evaluate(async (round) => { for (let n = 1; n <= 60; n++) { window.stream.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: `long-${round}`, channelId: "everything", role: "assistant", source: "chat", streaming: n < 60, createdAt: new Date().toISOString(), content: Array.from({ length: n }, (_, i) => `Part ${i} of **${round}**. It keeps growing.`).join("\n\n") }) })); await new Promise((r) => setTimeout(r, 25)); } }, round);
    await go(/^Tasks/); await sleep(150); await go("Make"); await sleep(150); await go("Chat"); await sleep(250);
    await hide(true); await sleep(100); await hide(false); await sleep(400);
  }
  if (round % Math.max(1, Math.round(rounds / 8)) === 0) {
    await p.evaluate(() => window.gc?.()); await sleep(300);
    const tap = await p.evaluate(async () => { const t = []; for (let i = 0; i < 5; i++) for (const n of ["Make", "Chat"]) { const from = performance.now(); document.querySelector(`nav[aria-label="Main"] button[aria-label="${n}"]`).click(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); t.push(performance.now() - from); await new Promise((r) => setTimeout(r, 60)); } return Math.round(t.sort((a, b) => a - b)[5]); });
    const type = await p.evaluate(async () => { const b = document.querySelector("textarea"), set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set, t = []; b.focus(); for (let i = 0; i < 10; i++) { const from = performance.now(); set.call(b, "a".repeat(i + 1)); b.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); t.push(performance.now() - from); } set.call(b, ""); b.dispatchEvent(new Event("input", { bubbles: true })); b.blur(); return Math.round(t.sort((a, b) => a - b)[5]); });
    const now = await p.evaluate(() => ({ listeners: live.listeners, intervals: live.intervals.size, streams: live.streams, observers: live.observers, messages: document.querySelectorAll("[data-msg]").length, elements: document.querySelectorAll("*").length }));
    seen.push({ round, tapMs: tap, typeMs: type, MB: memory(), ...now });
  }
}
console.table(seen);
const [first, last] = [seen[1], seen.at(-1)], bad = [];
if (last.streams !== 1) bad.push(`${last.streams} live streams are open`);
for (const k of ["listeners", "intervals"]) if (last[k] > first[k] + 2) bad.push(`${k} grew from ${first[k]} to ${last[k]}`);
if (last.tapMs > 200 || last.typeMs > 100) bad.push("slow at the end");
if (errors.length) bad.push(`errors: ${[...new Set(errors)].join("; ")}`);
await browser.close(); await ctl({ stop: true }).catch(() => {}); zeus.kill();
console.log(bad.length ? `FAIL  ${bad.join("; ")}` : "ok    nothing piles up");
process.exit(bad.length ? 1 : 0);
