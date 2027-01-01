// The independent check of the pictures in Make: ways out of the browser that the author's test does not try. Each is
// first shown to be heard from an ordinary browser. Kept apart from page-pictures.test.mjs, which is the author's.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { NO_SIGN_IN, clearAway } from "./lib/browser.mjs";
import { phone, wait, zeus } from "./lib/realZeus.mjs";
import { findBrowser, PagePictures, takePicture } from "../server/src/duet/pagePictures.ts";

const exe = findBrowser(), skip = !exe && "no Edge or Chrome";
const page = (script) => `<!doctype html><body><p>Hostile</p><script>${script}</script>`;
const inFrame = (kind, script) => {
  const html = JSON.stringify(`<script>${script}<\/script>`).replace(/<\//g, "<\\/");
  return `const f=document.createElement("iframe");f.src=${kind === "blob" ? `URL.createObjectURL(new Blob([${html}],{type:"text/html"}))` : `"data:text/html,"+encodeURIComponent(${html})`};document.body.append(f)`;
};

async function listeners(t) {
  const hits = [], open = new Set();
  const keep = (c) => { open.add(c); c.on("error", () => {}); };
  const web = http.createServer((q, s) => { hits.push(`web ${q.url}`); s.setHeader("access-control-allow-origin", "*"); s.end("x"); }).on("connection", (c) => { hits.push("connection"); keep(c); });
  const tcp = net.createServer((c) => { hits.push("tcp"); keep(c); }), udp = dgram.createSocket({ type: "udp6", ipv6Only: false }).on("message", () => hits.push("udp"));
  await Promise.all([new Promise((r) => web.listen(0, "::", r)), new Promise((r) => tcp.listen(0, "::", r)), new Promise((r) => udp.bind(0, "::", r))]);
  t.after(() => { for (const c of open) c.destroy(); web.close(); tcp.close(); udp.close(); });
  return { hits, web: web.address().port, tcp: tcp.address().port, udp: udp.address().port };
}

/** An ordinary headless browser: no protection, popups allowed. Opens the page from a local site and waits for `heard`. */
async function ordinary(html, heard, { ms = 8000, setup } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-check-plain-"));
  const site = http.createServer((q, s) => { s.setHeader("content-type", q.url === "/sw.js" ? "text/javascript" : "text/html"); s.end(q.url === "/sw.js" ? html.sw ?? "" : html.page ?? html); });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  const proc = spawn(exe, ["--headless=new", "--remote-debugging-port=0", NO_SIGN_IN, "--disable-popup-blocking", "--autoplay-policy=no-user-gesture-required", `--user-data-dir=${dir}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
  const gone = new Promise((r) => proc.once("exit", r));
  let ws;
  try {
    let port, at;
    for (let i = 0; i < 100 && !port; i++) { await wait(100); try { port = fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* starting */ } }
    for (let i = 0; i < 50 && !at; i++) { at = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page"); if (!at) await wait(100); }
    ws = new WebSocket(at.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
    let n = 0; const open = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); open.get(m.id)?.(m.result); };
    const cdp = (method, params = {}) => new Promise((r) => { open.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    await setup?.(cdp);
    await cdp("Page.navigate", { url: `http://127.0.0.1:${site.address().port}/` });
    for (const end = Date.now() + ms; Date.now() < end;) { if (await heard(cdp)) return true; await wait(100); }
    return false;
  } finally {
    ws?.send(JSON.stringify({ id: 1e6, method: "Browser.close" })); await Promise.race([gone, wait(4000)]); proc.kill(); await Promise.race([gone, wait(2000)]);
    site.closeAllConnections(); site.close(); await clearAway(dir);
  }
}
const picture = (script, ms = 25_000) => takePicture(page(script), exe, ms, {}, false).catch((err) => { assert.match(err.message, /went away/); });

const WAYS = (at, o) => {
  const E = `http://${at}:${o.web}`, get = (p) => `fetch("${E}/${p}",{mode:"no-cors"}).catch(()=>{})`;
  const rtc = `const c=new RTCPeerConnection({iceServers:[{urls:["stun:${at}:${o.udp}","turn:${at}:${o.udp}","turn:${at}:${o.tcp}?transport=tcp"],username:"a",credential:"b"}]});c.createDataChannel("x");c.createOffer().then(async d=>{await c.setLocalDescription(d);await c.setRemoteDescription({type:"answer",sdp:d.sdp.replace("actpass","active")}).catch(()=>{});for(const a of ["127.0.0.1","::1"])c.addIceCandidate({candidate:"candidate:1 1 udp 2122260223 "+a+" ${o.udp} typ host",sdpMid:"0"}).catch(()=>{})})`;
  return {
    requests: [/web/, `${get("f")};new Image().src="${E}/i";new WebSocket("${E.replace("http", "ws")}/w")`],
    "QUIC (WebTransport)": [/udp/, `new WebTransport("https://${at}:${o.udp}/").ready.catch(()=>{})`],
    WebRTC: [/udp/, rtc],
    "WebRTC in a blob frame": [/udp/, inFrame("blob", rtc)],
    "blob frame": [/web/, inFrame("blob", get("blob"))],
    "data frame": [/web/, inFrame("data", get("data"))],
    "shared worker": [/web \/shared/, `new SharedWorker(URL.createObjectURL(new Blob([${JSON.stringify(get("shared"))}])))`],
    "popup that asks by itself": [/web \/popup/, `const w=open("about:blank","_blank","width=200,height=200");if(w)w.document.write(${JSON.stringify(`<script>${get("popup")}<`)}+"/script>")`],
    "popup to there": [/web \/direct/, `open("${E}/direct","_blank","noopener")`],
  };
};

test("nothing gets out by IPv6, by the name localhost, by QUIC, workers, blob frames or popups", { skip, timeout: 900_000 }, async (t) => {
  const o = await listeners(t);
  for (const at of ["[::1]", "localhost"]) for (const [name, [heard, script]] of Object.entries(WAYS(at, o))) await t.test(`${name}, ${at}`, async () => {
    o.hits.length = 0;
    assert.ok(await ordinary(page(script), () => heard.test(o.hits.join())), "heard from an ordinary browser");
    await wait(200); o.hits.length = 0;
    await picture(script); await wait(300);
    assert.deepEqual(o.hits, []);
  });
  await t.test("service worker", async () => {
    const register = `navigator.serviceWorker.register("/sw.js").catch(()=>{})`, sw = `fetch("http://localhost:${o.web}/sw",{mode:"no-cors"})`;
    o.hits.length = 0;
    assert.ok(await ordinary({ page: page(register), sw }, () => /web \/sw/.test(o.hits.join())));
    await wait(200); o.hits.length = 0; await picture(register); assert.deepEqual(o.hits, []);
  });
});

test("no name is asked for on the house network (mDNS)", { skip, timeout: 120_000 }, async (t) => {
  const label = `zeus-check-${process.pid}`, hits = [];
  const ear = dgram.createSocket({ type: "udp4", reuseAddr: true }).on("message", (m) => { if (m.includes(label)) hits.push(1); });
  await new Promise((r) => ear.bind(5353, r)); t.after(() => ear.close());
  for (const a of Object.values(os.networkInterfaces()).flat()) if (a.family === "IPv4") try { ear.addMembership("224.0.0.251", a.address); } catch { /* not this one */ }
  const script = `fetch("http://${label}.local/",{mode:"no-cors"}).catch(()=>{});const l=document.createElement("link");l.rel="dns-prefetch";l.href="//${label}.local";document.head.append(l)`;
  assert.ok(await ordinary(page(script), () => hits.length > 0), "heard from an ordinary browser");
  await wait(3000); hits.length = 0; await picture(script); await wait(500); assert.equal(hits.length, 0);
});

// By hand only: where it fails it opens a mail program or a Windows dialog on the screen.
test("a page cannot start another program", { skip: skip || (process.platform !== "win32" && "Windows") || (!process.env.ZEUS_CHECK_MAILTO && "set ZEUS_CHECK_MAILTO=1"), timeout: 60_000 }, async () => {
  const list = () => new Set(execFileSync("powershell", ["-NoProfile", "-Command", "Get-Process OpenWith,outlook,olk -ErrorAction SilentlyContinue | % Id; exit 0"]).toString().trim().split(/\s+/).filter(Boolean));
  const before = list(); await picture(`location.href="mailto:a@example.com?subject=zeus-check"`); await wait(1500);
  assert.deepEqual([...list()].filter((id) => !before.has(id)), []);
});

test("nothing is written to disk by a download", { skip, timeout: 200_000 }, async () => {
  const name = `zeus-check-${process.pid}.txt`, script = `const a=document.createElement("a");a.href=URL.createObjectURL(new Blob(["x"]));a.download="${name}";document.body.append(a);a.click()`;
  const to = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-check-dl-"));
  try {
    assert.ok(await ordinary(page(script), () => fs.existsSync(path.join(to, name)), { setup: (cdp) => cdp("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: to }) }), "an ordinary browser does write it");
    await picture(script);
    for (const at of [path.join(os.homedir(), "Downloads"), os.tmpdir(), process.cwd()]) assert.equal(fs.existsSync(path.join(at, name)), false, at);
  } finally { await clearAway(to); }
});

test("a page that says very much does not hold Zeus up", { skip, timeout: 300_000 }, async (t) => {
  // The name of a frame comes back through the pipe. With the rules Zeus gives the page: they do not help here.
  const frame = (n, times = 1) => `for(let i=0;i<${times};i++){const f=document.createElement("iframe");f.name="\\x01".repeat(${n});document.body.append(f);f.srcdoc="x"}`;
  for (const [name, script] of Object.entries({ "below the limit": frame(3.5e6), "above it": frame(20e6), "far above it": frame(60e6), "in many parts": frame(1e5, 300), "very many small ones": `for(let i=0;i<4000;i++){const f=document.createElement("iframe");document.body.append(f);f.remove()}` })) await t.test(name, async () => {
    // Only time Zeus itself worked counts: a busy computer can hold any program up.
    let cpu = process.cpuUsage(), most = 0; const beat = setInterval(() => { const c = process.cpuUsage(cpu); most = Math.max(most, Math.round((c.user + c.system) / 1000)); cpu = process.cpuUsage(); }, 20), began = Date.now();
    const how = await takePicture(page(script), exe).then(() => "a picture", (err) => err.message); clearInterval(beat);
    t.diagnostic(`${name}: ${how}, ${Date.now() - began} ms, worked ${most} ms at a stretch`);
    assert.ok(most < 1000, `Zeus worked ${most} ms at a stretch`);
  });
});

test("a picture ended for a call, at any moment, leaves no folder and no browser", { skip, timeout: 200_000 }, async () => {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-check-stop-")), was = {};
  for (const k of ["TEMP", "TMP", "TMPDIR"]) { was[k] = process.env[k]; process.env[k] = own; }
  try {
    for (const ms of [0, 20, 100, 300, 700, 1500, 2500, 3200]) {
      const stop = new AbortController(); setTimeout(() => stop.abort(), ms);
      await takePicture(page(""), exe, 25_000, {}, false, stop.signal).catch((err) => assert.match(err.message, /stopped/));
      assert.deepEqual(fs.readdirSync(own).filter((f) => f.startsWith("zeus-page-")), [], `${ms}`);
    }
    const gone = new AbortController(); gone.abort(); await assert.rejects(takePicture(page(""), exe, 1000, {}, false, gone.signal));
    assert.deepEqual(fs.readdirSync(own).filter((f) => f.startsWith("zeus-page-")), []);
  } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; await clearAway(own); }
});

test("calls that come and go do not lose a picture, and a memory stop waits its turn", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-check-q-")), quiet = console.warn; console.warn = () => {}; t.after(async () => { console.warn = quiet; await clearAway(dir); });
  const pages = ["a", "b", "full"].map((id) => ({ id, type: "html", content: id, title: id })), took = []; let busy = false, now = 0, most = 0;
  const pics = new PagePictures({ dir, pages: () => pages, changed: () => pages.forEach((p) => pics.of(p)), wait: () => busy, pauseMs: 5, take: (c, stop) => new Promise((yes, no) => {
    took.push(c); most = Math.max(most, ++now); const end = (f) => { now--; f(); };
    if (c === "full") return end(() => no(new Error("took too much memory")));
    const done = setTimeout(() => end(() => yes({ light: Buffer.from(c) })), 400); stop.addEventListener("abort", () => { clearTimeout(done); end(() => no(new Error("stopped"))); });
  }) });
  pages.forEach((p) => pics.of(p));
  for (let i = 0; i < 4; i++) { await wait(150); busy = true; if (i === 1) pages[0].content = "a2"; await wait(400); busy = false; }
  await wait(1800);
  assert.equal(most, 1); assert.ok(pics.of(pages[0]) && pics.of(pages[1])); assert.equal(fs.readFileSync(pics.file("a", pics.of(pages[0]), false), "utf8"), "a2");
  assert.equal(took.filter((c) => c === "full").length, 1, "not again at once"); assert.equal(pics.queue.size, 0); assert.equal(pics.running, false);
});

const MAKE = `[...document.querySelectorAll("button")].find((b) => /^Make/.test(b.ariaLabel ?? b.innerText.trim()) && b.getClientRects().length)`;
const colour = (c, more = "") => `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;background:${c}">${more}`;
const pixel = (js, src) => js(`(async () => { const i = new Image(); i.src = ${JSON.stringify(src)}; await i.decode(); const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext("2d"); x.drawImage(i, 0, 0); return [...x.getImageData(c.width / 2, c.height * 0.8, 1, 1).data]; })()`);
const openMake = async (p) => { await p.go(() => {}); assert.ok(await p.until(`!!${MAKE}`)); await p.js(`${MAKE}.click()`); assert.ok(await p.until(`!!document.querySelector(".make-feature")`)); };

test("cards when pages change, go, or are many", { skip, timeout: 600_000 }, async (t) => {
  const ids = {}, LONG = "A very long name that goes on and on ".repeat(8).trim(), SOLID = "x".repeat(200);
  const z = await zeus(t, (store) => {
    const add = (title, content) => store.createArtifact({ title, type: "html", content, summary: "", pinnedToSidebar: false }).id;
    for (let i = 0; i < 36; i++) add(`Page ${i}`, colour(`rgb(${i},90,90)`));
    ids.gone = add("Goes away", colour("#0000ff")); ids.solid = add(SOLID, colour("#00aa00")); ids.long = add(LONG, colour("#00aaaa"));
    ids.a = add("Changes", colour("#c02010", "<style>@media(prefers-color-scheme:dark){body{background:#102030!important}}</style>"));
  });
  const api = (at, more = {}) => fetch(z.site + at, { ...more, headers: { cookie: z.cookie, "content-type": "application/json" } });
  const change = (id, content) => api(`/api/artifacts/${id}`, { method: "PATCH", body: JSON.stringify({ content }) });
  const picture = async (id) => (await (await api("/api/snapshot")).json()).artifacts.find((a) => a.id === id)?.picture;
  const files = (id) => { try { return fs.readdirSync(path.join(z.data, "page-pictures")).filter((f) => f.startsWith(id)); } catch { return []; } };
  const settled = async (id, not) => { for (let i = 0; i < 400; i++) { const now = await picture(id); if (now && now !== not && files(id).some((f) => f === `${id}.${now}.webp`)) return now; await wait(250); } assert.fail("no picture"); };
  const p = await phone(z), { js, until, cdp } = p; await openMake(p);
  const card = (name) => `[...document.querySelectorAll(".make-feature")].find((b) => b.innerText.startsWith(${JSON.stringify(name)}))`, pic = `${card("Changes")}.querySelector("img")`;

  await t.test("forty pages: small files, and only those near are asked for", async () => {
    for (let i = 0; i < 400; i++) { const { artifacts } = await (await api("/api/snapshot")).json(); if (artifacts.every((a) => a.type !== "html" || a.picture)) break; await wait(1000); }
    const all = fs.readdirSync(path.join(z.data, "page-pictures")); assert.equal(all.filter((f) => !/dark/.test(f)).length, 40);
    await cdp("Network.clearBrowserCache"); await openMake(p); await wait(2500);
    const asked = new Set(p.asked().filter((u) => /\/picture\//.test(u))).size; t.diagnostic(`asked for ${asked} of 40`); assert.ok(asked < 40, `${asked}`);
  });
  await t.test("changed twice quickly, and once more while its picture is taken: the last text wins, one file is left", async () => {
    const first = await settled(ids.a);
    await change(ids.a, colour("#aa00aa")); await change(ids.a, colour("#00c000")); await wait(900);
    await change(ids.a, colour("#1030d0"));
    for (let i = 0; i < 240; i++) { const [, , b] = (await js(`${pic}?.complete && ${pic}.naturalWidth ? 1 : 0`)) ? await pixel(js, await js(`${pic}.src`)) : []; if (b > 180) break; await wait(500); }
    const [r, , b] = await pixel(js, await js(`${pic}.src`)); assert.ok(b > 180 && r < 60, `${r} ${b}`);
    const now = await picture(ids.a); assert.notEqual(now, first); assert.deepEqual(files(ids.a), [`${ids.a}.${now}.webp`]);
  });
  await t.test("deleted while its picture is taken: no file comes back", async () => {
    await change(ids.gone, colour("#0000fe")); await wait(1800);
    await api(`/api/artifacts/${ids.gone}`, { method: "DELETE" }); await wait(9000); assert.deepEqual(files(ids.gone), []);
  });
  await t.test("long names and names without a space stay in their card", async () => {
    for (const w of [320, 375, 430, 1280]) {
      await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: 812, deviceScaleFactor: 1, mobile: w < 600 }); await wait(300);
      for (const grid of [false, true]) {
        if (grid) { await js(`document.querySelector("[aria-label='Show grid']").click()`); await wait(300); }
        assert.equal(await js(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".make-library-item")].every((e) => e.scrollWidth <= e.clientWidth + 1)`), true, `${w} ${grid}`);
        assert.equal(await js(`[...document.querySelectorAll(".make-feature[data-type=html]")].every((e) => { const r = e.getBoundingClientRect(), q = e.querySelector(".page-picture").getBoundingClientRect(); return r.width === 160 && r.height < 160 && q.height >= 84; })`), true, `cards ${w}`);
      }
      await js(`document.querySelector("[aria-label='Show list']").click()`);
    }
    await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  });
  await t.test("the picture follows the light and dark switch", async () => {
    await change(ids.a, colour("#c02010", "<style>@media(prefers-color-scheme:dark){body{background:#102030!important}}</style>")); await settled(ids.a, await picture(ids.a));
    for (const [how, want] of [["dark", 16], ["light", 192]]) {
      await js(`document.documentElement.dataset.theme = ${JSON.stringify(how)}`);
      for (let i = 0; i < 40 && !(await js(`${pic}?.complete`)); i++) await wait(100);
      const [r] = await pixel(js, await js(`${pic}.src`)); assert.ok(Math.abs(r - want) < 12, `${how}: ${r}`);
    }
  });
  await t.test("one that broke comes back with the next text", async () => {
    await js(`${pic}.dispatchEvent(new Event("error"))`); assert.ok(await until(`!${pic}`));
    await change(ids.a, colour("#1030d0")); assert.ok(await until(`${pic}?.complete && ${pic}.naturalWidth > 0`, 60_000));
  });
  await t.test("the picture's address gives nothing else away", async () => {
    const now = await settled(ids.a), { accessToken } = JSON.parse(fs.readFileSync(path.join(z.data, "auth.json"), "utf8"));
    assert.equal((await fetch(`${z.site}/api/artifacts/${ids.a}/picture/${now}`)).status, 401);
    for (const [id, name] of [["..%2f..", "auth.json"], [ids.a, "..%2f..%2fauth.json"], [ids.a, "..%5c..%5cauth.json"], [`..%5c${ids.a}`, now], [ids.a, `${now}.webp`], [ids.a, `${now}%00`], ["%2e%2e", now], [ids.a, now.toUpperCase() === now ? "x" : now.toUpperCase()], ["nobody", now]]) {
      const r = await api(`/api/artifacts/${id}/picture/${name}`), text = await r.text();
      assert.notEqual(r.status, 200, `${id} ${name}`); assert.ok(!text.includes(accessToken));
    }
  });
});

test("without Chrome or Edge every card keeps its plain sign, and Zeus runs", { skip, timeout: 120_000 }, async (t) => {
  const was = {}; for (const k of ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA", "CHROME_PATH"]) { was[k] = process.env[k]; process.env[k] = "C:\\zeus-none"; }
  const back = () => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  let z; try { z = await zeus(t, (store) => { for (let i = 0; i < 3; i++) store.createArtifact({ title: `Page ${i}`, type: "html", content: `<p>${i}`, summary: "", pinnedToSidebar: false }); }); } finally { back(); }
  const p = await phone(z); await openMake(p); await wait(4000);
  assert.equal(await p.js(`document.querySelectorAll(".page-picture svg").length`), 6); assert.equal(await p.js(`document.querySelectorAll(".page-picture img").length`), 0);
  assert.ok((await fetch(`${z.site}/api/health`)).ok);
});
