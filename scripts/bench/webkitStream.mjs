// The live stream on WebKit, packed as the server packs it for a real phone: many opens, then sending after a pause, a
// dropped or frozen connection, coming back to the page, and a restart of Zeus. Every message must show soon, and once.
//   node scripts/bench/webkitStream.mjs <folder> [distFolder] [opens]
// Ports 4694, 4695 and 4696, or ZEUS_BENCH_PORT and the two after it. A relay on the third can cut or freeze the line.
// The Windows build of WebKit gets its data through curl; an iPhone does not. This says nothing certain about an iPhone.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { devices, webkit } from "./webkitHome.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.resolve(process.argv[2] ?? ".webkit/bench-stream"), dist = path.resolve(process.argv[3] ?? path.join(root, "dist")), opens = Number(process.argv[4] ?? 10);
const port = Number(process.env.ZEUS_BENCH_PORT ?? 4694), site = `http://127.0.0.1:${port + 2}`;
if (dir.includes(".duet-data") || [port, port + 1, port + 2].includes(4310)) throw new Error("That is the live Zeus.");
if (!webkit) throw new Error("WebKit is not here yet: node scripts/bench/webkit.mjs install");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Invented chat, about as big as a real one and not easy to pack.
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
fs.mkdirSync(dir, { recursive: true });
const { DuetStore } = await import(pathToFileURL(path.join(dist, "server/store/db.js")).href);
const store = new DuetStore(path.join(dir, "data"));
store.updateSettings({ onboarded: true, morningBriefEnabled: false });
let seed = 7; const word = () => { let w = ""; for (let i = 0; i < 6; i++) { seed = (seed * 48271) % 2147483647; w += String.fromCharCode(97 + (seed % 26)); } return w; };
for (let i = 0; i < 400; i++) store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `Line ${i}. ${Array.from({ length: i % 2 ? 160 : 20 }, word).join(" ")}` });
store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
store.flush();

const zeus = spawn(process.execPath, [path.join(root, "scripts/bench/zeus.mjs"), dir, String(port), String(port + 1)], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, BENCH_DIST: dist } });
process.on("exit", () => zeus.kill());
const ctl = async (c) => (await fetch(`http://127.0.0.1:${port + 1}/ctl`, c ? { method: "POST", body: JSON.stringify(c) } : {})).json();

const line = { down: false, pairs: new Set() };
const relay = net.createServer((a) => {
  if (line.down) return a.destroy();
  const b = net.connect(port, "127.0.0.1"), pair = { a, b, frozen: false };
  line.pairs.add(pair);
  const end = () => { a.destroy(); b.destroy(); line.pairs.delete(pair); };
  a.on("data", (d) => { if (!pair.frozen) b.write(d); }); b.on("data", (d) => { if (!pair.frozen) a.write(d); });
  for (const s of [a, b]) { s.on("error", end); s.on("close", end); }
}).listen(port + 2, "127.0.0.1");
const cut = () => { for (const { a, b } of [...line.pairs]) { a.destroy(); b.destroy(); } };
/** The connection stays open, but nothing gets through any more, as after a phone slept. */
const freeze = () => { for (const p of line.pairs) p.frozen = true; };

const bad = [], note = (ok, words) => { if (!ok) bad.push(words); console.log(`${ok ? "ok   " : "FAIL "} ${words}`); };
for (let i = 0; i < 150 && !(await fetch(`${site}/api/health`).then((r) => r.ok, () => false)); i++) await sleep(200);
const { accessToken } = JSON.parse(fs.readFileSync(path.join(dir, "data", "auth.json"), "utf8"));
const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
const [name, ...value] = login.headers.getSetCookie()[0].split(";")[0].split("=");
const browser = await webkit.launch();
const phone = async () => {
  const c = await browser.newContext({ ...devices["iPhone 13 Mini"], serviceWorkers: "block" });
  await c.addCookies([{ name, value: value.join("="), url: site }]);
  await c.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
  return c;
};
const page = async (c) => {
  const p = await c.newPage();
  p.streams = []; p.asked = 0; p.packed = new Set();
  p.on("request", (r) => { const u = new URL(r.url()); if (u.pathname === "/api/events") p.streams.push(u.search); if (u.pathname === "/api/snapshot") p.asked++; });
  p.on("response", (r) => { if (new URL(r.url()).pathname === "/api/events") p.packed.add(`${r.headers()["content-encoding"] ?? "plain"} (offered: ${r.request().headers()["accept-encoding"] ?? "?"})`); });
  await p.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real { constructor(...a) { super(...a); (window.streams ??= []).push(this); } };
    const look = () => { if (document.querySelectorAll("[data-msg]").length > 5) window.chatAt = Math.round(performance.now()); else setTimeout(look, 10); }; look();
  });
  return p;
};

const times = { first: [], later: [] }, packed = new Set(); let fallback = 0, asked = 0;
for (let i = 0; i < opens; i++) {
  const c = await phone();
  for (const which of ["first", "later"]) {
    const p = await page(c); await p.goto(site, { waitUntil: "commit" });
    times[which].push(await p.waitForFunction(() => window.chatAt, null, { timeout: 25_000 }).then((h) => h.jsonValue(), () => Infinity));
    fallback += p.streams.filter((s) => s.includes("plain=1")).length; asked += p.asked; for (const e of p.packed) packed.add(e);
    await p.close();
  }
  await c.close();
}
for (const [which, t] of Object.entries(times)) { const s = [...t].sort((a, b) => a - b); note(s.at(-1) < 3000, `${which} open, ${t.length} times: the chat after ${s[0]} to ${s.at(-1)} ms, middle ${s[s.length >> 1]} ms`); }
note(!fallback && !asked, `the plain stream was needed ${fallback} times, and the state was asked for separately ${asked} times`);
console.log(`      stream: ${[...packed].join(", ")}`);

const c = await phone(), p = await page(c), errors = [];
p.on("pageerror", (e) => { if (!/ResizeObserver loop/.test(e.message)) errors.push(e.message); });
await p.goto(site); await p.waitForFunction(() => window.chatAt);
const count = (w) => p.evaluate((w) => [...document.querySelectorAll("[data-msg]")].filter((e) => e.innerText.includes(w)).length, w);
const shown = async (w, ms = 20_000) => { const from = Date.now(); while (Date.now() - from < ms) { if (await count(w)) return Date.now() - from; await sleep(20); } return Infinity; };
let n = 0;
/** Sends, and has a reply come back. Both must show soon, and once. */
const talk = async (when, soon = 1500) => {
  const mine = `Message number ${++n}.`, theirs = `Reply number ${n}.`;
  await ctl({ replies: [{ text: theirs, delayMs: 700 }] });
  await p.locator("textarea").first().fill(mine); await p.locator('button[aria-label="Send"]').first().tap();
  const a = await shown(mine), b = await shown(theirs); await sleep(1500);
  const twice = [await count(mine), await count(theirs)];
  note(a < soon && b < 8000 && twice.every((x) => x === 1), `${when}: sent words after ${a} ms, the reply ${b} ms later, shown ${twice.join(" and ")} times`);
};
const hide = (hidden) => p.evaluate((h) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => h }); Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
/** Something arrives while the phone does not see it, and must be there soon after it is back. */
const missed = async (when, back, soon = 4000) => {
  const words = `News number ${++n}.`; const thread = Object.values((await ctl()).threads).find((t) => t.items.some((i) => i.text?.includes("Message number")));
  await ctl({ wake: { threadId: thread.threadId, text: words } }); await sleep(3000);
  await back(); const t = await shown(words); await sleep(1000);
  note(t < soon && (await count(words)) === 1, `${when}: what came meanwhile shows ${t} ms after the return, ${await count(words)} times`);
};
for (let i = 0; i < 5; i++) await talk("one after the other");
await sleep(20_000); await talk("after 20 s of quiet");
await sleep(75_000); await talk("after 75 s of quiet");
cut(); await sleep(300); await talk("just after the connection was cut", 6000);
line.down = true; cut(); await sleep(8000);
await missed("after 8 s without a connection", async () => { line.down = false; }, 12_000); await talk("then");
await hide(true); freeze(); await missed("after a sleep that froze the connection", () => hide(false)); await talk("then");
await hide(true); await sleep(1000); await missed("after a look at another app", () => hide(false)); await talk("then");
await p.goto("about:blank"); await missed("after leaving the page and going back", async () => { await p.goBack({ waitUntil: "commit" }); }, 6000); await talk("then");
await p.reload(); await p.waitForFunction(() => window.chatAt); await talk("after a reload");
await ctl({ restart: true }); await sleep(6000); await talk("after Zeus restarted", 6000);
const plain = p.streams.filter((s) => s.includes("plain=1")).length;
note(!plain, `the plain stream was needed ${plain} times in ${p.streams.length} connections while sending`);
note(!errors.length, `errors on the page: ${errors.join("; ") || "none"}`);
await browser.close(); await ctl({ stop: true }).catch(() => {}); zeus.kill(); relay.close();
console.log(bad.length ? `${bad.length} FAILED` : "all passed on WebKit");
process.exit(bad.length ? 1 : 0);
