// How long Zeus takes to open, on a phone-like network and processor, with a data folder the size of a real one.
//   node scripts/bench/load.mjs <folder> [distFolder] [rounds]      (build first; the folder is made, with invented messages)
// Timed: a first open with nothing kept, a later open, and coming back after a while in the background. Then the uneven
// days, each a first open on the good network: the fonts never answer, the bundle is 4 s late, the first connection is 4 s late.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { clearAway, TEST_BROWSER_FLAGS } from "../lib/browser.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.resolve(process.argv[2] ?? "bench-load"), dist = path.resolve(process.argv[3] ?? path.join(root, "dist")), rounds = Number(process.argv[4] ?? 5);
const zeusPort = 4420, t3Port = 4421, site = `http://127.0.0.1:${zeusPort}`;
if (dir.includes(".duet-data")) throw new Error("That is the live Zeus.");
const NETS = { "good 4G (20 Mbit/s, 40 ms)": [20, 40], "weak 4G (3 Mbit/s, 100 ms)": [3, 100] };
const SLOWER = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The same invented words each time, about as repetitive as real chat.
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const vocabulary = Array.from({ length: 3500 }, () => Array.from({ length: 2 + Math.floor(rnd() * 7) }, () => "etaoinshrdlucmfwypbgvk"[Math.floor(rnd() ** 1.6 * 22)]).join(""));
const text = (chars) => { let s = ""; while (s.length < chars) s += vocabulary[Math.floor(rnd() ** 2.2 * vocabulary.length)] + (rnd() < 0.1 ? ". " : " "); return s.trim(); };
const id = (p) => `${p}_${Array.from({ length: 16 }, () => Math.floor(rnd() * 16).toString(16)).join("")}`;

async function seedData() {
  fs.rmSync(path.join(dir, "data"), { recursive: true, force: true });
  const { DuetStore } = await import(pathToFileURL(path.join(dist, "server/store/db.js")).href);
  const store = new DuetStore(path.join(dir, "data")), state = store.getState(), at = (i) => new Date(Date.now() - (300 - i) * 600_000).toISOString();
  store.updateSettings({ onboarded: true, morningBriefEnabled: false });
  state.messagesByChannel.everything = Array.from({ length: 250 }, (_, i) => {
    const mine = i % 3 === 0, thread = id("mcp:thread");
    return { id: id("msg"), channelId: "everything", role: mine ? "user" : "assistant", source: "chat", content: mine ? text(160) : text(700), createdAt: at(i), updatedAt: at(i),
      ...(!mine && i % 7 < 3 ? { activities: Array.from({ length: 5 }, () => ({ id: id("act"), label: text(24), status: "done", detail: text(230) })) } : {}),
      ...(!mine && i % 3 === 1 ? { cards: [{ id: id("card"), kind: "session_update", title: text(40), subtitle: text(40), body: text(160), status: "info", metadata: { note: text(420) }, createdAt: at(i), projectId: id("p"), projectTitle: "Garden planner",
        threadId: `${thread}-${id("x")}-${id("x")}-${id("x")}`, threadLink: `t3://thread/${thread}-${id("x")}` }] } : {}) };
  });
  state.loops = Array.from({ length: 78 }, (_, i) => ({ id: id("loop"), title: text(60), notes: text(200), status: i % 4 ? "done" : "open", priority: "medium", createdAt: at(i), updatedAt: at(i) }));
  state.artifacts = Array.from({ length: 4 }, (_, i) => ({ id: id("art"), title: text(30), type: "doc", content: text(4500), createdAt: at(i), updatedAt: at(i) }));
  store.flush();
}

const post = (url, body, headers = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
fs.mkdirSync(dir, { recursive: true });
await seedData();
const bench = spawn(process.execPath, [path.join(root, "scripts/bench/zeus.mjs"), dir, String(zeusPort), String(t3Port)], { stdio: "inherit", env: { ...process.env, BENCH_DIST: dist } });
const up = async () => { for (let i = 0; i < 150; i++) { try { if ((await fetch(`${site}/api/health`)).ok) return; } catch { /* not yet */ } await sleep(200); } throw new Error("Zeus did not start"); };
await up();
for (let i = 0; i < 90; i++) await post(`http://127.0.0.1:${t3Port}/ctl`, { session: { title: text(35), status: "completed", texts: [text(300)] } });
await sleep(1000);
const { accessToken } = JSON.parse(fs.readFileSync(path.join(dir, "data", "auth.json"), "utf8"));
const login = await post(`${site}/api/auth/login`, { token: accessToken, accessToken });
const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const mine = { cookie, "x-duet-client": "1", origin: site };
await post(`${site}/api/sync`, {}, mine);
const snapshot = await (await fetch(`${site}/api/snapshot`, { headers: { cookie } })).text();
console.log(`Snapshot: ${snapshot.length} bytes, ${zlib.gzipSync(snapshot).length} with gzip`);

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));
const profile = path.join(dir, `browser-${Date.now()}`), portFile = path.join(profile, "DevToolsActivePort");
const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "about:blank"], { stdio: "ignore" });
for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(150);
await sleep(500);
const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page" && x.url === "about:blank");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let late = 0, n = 0, bytes = {}, names = new Map(); const open = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data), p = m.params;
  if (m.method === "Network.requestWillBeSent") names.set(p.requestId, new URL(p.request.url).hostname.includes("127.0.0.1") ? new URL(p.request.url).pathname : "fonts");
  if (m.method === "Network.dataReceived") { const k = names.get(p.requestId); bytes[k] = (bytes[k] ?? 0) + p.encodedDataLength; }
  if (m.method === "Fetch.requestPaused") {
    if (late === "never") return;
    setTimeout(() => cdp("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {}), late);
  }
  open.get(m.id)?.(m);
};
const cdp = (method, params = {}) => new Promise((r, j) => { const i = ++n; open.set(i, (m) => (m.error ? j(new Error(m.error.message)) : r(m.result))); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
for (const d of ["Page", "Network", "Runtime"]) await cdp(`${d}.enable`);
await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 3, mobile: true });
await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Network.setCookie", { name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: site, httpOnly: true });
// Notes when things are on screen. A frozen stream stands in for a phone asleep: what arrives on it is never seen.
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
  window.marks = {}; window.frozen = null;
  const Real = window.EventSource;
  window.EventSource = class extends Real {
    constructor(...a) { super(...a); window.streams = [...(window.streams ?? []), this]; }
    addEventListener(type, f, ...r) { super.addEventListener(type, (e) => { if (window.frozen !== this) f(e); }, ...r); }
  };
  const look = () => { if (!marks.chat && document.querySelector("[data-msg]")) marks.chat = performance.now(); if (!marks.chat) requestAnimationFrame(look); };
  requestAnimationFrame(look);
  window.sleepNow = () => { window.frozen = window.streams.at(-1); };
  window.wake = (words) => new Promise((done) => {
    const from = performance.now(), end = () => done(Math.round(performance.now() - from));
    document.dispatchEvent(new Event("visibilitychange"));
    if (words) { const f = () => (document.body.innerText.includes(words) ? end() : requestAnimationFrame(f)); f(); }
    else window.streams.at(-1).addEventListener("heartbeat", () => {}), setTimeout(() => done(0), 2500);
  });` });

const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const total = () => Object.values(bytes).reduce((a, b) => a + b, 0);
const visit = async () => {
  await cdp("Page.navigate", { url: "about:blank" }); await sleep(200);
  bytes = {}; await cdp("Page.navigate", { url: site });
  for (let i = 0; i < 400 && !(await js("window.marks?.chat").catch(() => 0)); i++) await sleep(50);
  await sleep(1500);
  return (await js(`({ paint: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1), chat: Math.round(window.marks?.chat ?? -1) })`)) ?? { paint: -1, chat: -1 };
};
const row = (name, list) => console.log(`  ${name.padEnd(28)} first paint ${String(median(list.map((x) => x.paint))).padStart(5)} ms   chat on screen ${String(median(list.map((x) => x.chat))).padStart(5)} ms   ${Math.round(median(list.map((x) => x.kb)))} KB`);
let said = 0;
for (const [name, [mbit, latency]] of Object.entries(NETS)) {
  console.log(name);
  await cdp("Network.emulateNetworkConditions", { offline: false, latency, downloadThroughput: (mbit * 1e6) / 8, uploadThroughput: (mbit * 1e6) / 16 });
  await cdp("Emulation.setCPUThrottlingRate", { rate: SLOWER });
  const cold = [], warm = [], same = [], news = [];
  for (let i = 0; i < rounds; i++) { await cdp("Network.clearBrowserCache"); cold.push({ ...(await visit()), kb: total() / 1024, bytes }); }
  for (let i = 0; i < rounds; i++) warm.push({ ...(await visit()), kb: total() / 1024, bytes });
  for (let i = 0; i < rounds; i++) { bytes = {}; await js("sleepNow(); wake()"); same.push(total() / 1024); }
  for (let i = 0; i < rounds; i++) {
    await js("sleepNow()");
    const words = `Sleepwalker ${++said}.`;
    await post(`http://127.0.0.1:${t3Port}/ctl`, { replies: [{ text: words, delayMs: 100 }] });
    await post(`${site}/api/chat`, { channelId: "everything", content: `Question ${said}` }, mine); await sleep(2500);
    bytes = {}; const ms = await js(`wake(${JSON.stringify(words)})`); await sleep(1500); news.push({ ms, kb: total() / 1024 });
  }
  row("First open", cold); row("Later open", warm);
  console.log(`  ${"Back, nothing new".padEnd(28)} ${Math.round(median(same))} KB`);
  console.log(`  ${"Back, a reply came".padEnd(28)} reply on screen ${median(news.map((x) => x.ms))} ms   ${Math.round(median(news.map((x) => x.kb)))} KB`);
  console.log("  first open, by file:", Object.fromEntries(Object.entries(cold.at(-1).bytes).map(([k, v]) => [k, Math.round(v / 1024)])));
}
console.log("Uneven days (good 4G)");
await cdp("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: 20e6 / 8, uploadThroughput: 10e6 / 8 });
for (const [name, urlPattern, wait] of [["Fonts never answer", "https://fonts.googleapis.com/*", "never"], ["Bundle 4 s late", "*/assets/*.js", 4000], ["First connection 4 s late", `${site}/`, 4000]]) {
  const list = [];
  for (let i = 0; i < Math.min(rounds, 3); i++) {
    await cdp("Network.clearBrowserCache"); late = wait; await cdp("Fetch.enable", { patterns: [{ urlPattern }] });
    list.push({ ...(await visit()), kb: total() / 1024 });
    await cdp("Fetch.disable");
  }
  row(name, list);
}
await cdp("Browser.close").catch(() => {});
proc.kill(); bench.kill("SIGTERM");
await post(`http://127.0.0.1:${t3Port}/ctl`, { stop: true }).catch(() => {});
await sleep(300); await clearAway(profile);
process.exit(0);
