import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { build } from "esbuild";
import { build as buildPage } from "vite";
import { pickEncoding, startPage } from "../server/src/compress.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { cameFrom, startLine } from "../web/src/startup.ts";

const root = process.cwd();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

test("a browser gets what it reads: brotli first, then gzip, else as it is", () => {
  assert.equal(pickEncoding("gzip, deflate, br, zstd"), "br");
  assert.equal(pickEncoding("gzip, deflate"), "gzip");
  assert.equal(pickEncoding("br;q=0, gzip;q=0.5"), "gzip");
  assert.equal(pickEncoding("identity"), null);
  assert.equal(pickEncoding(undefined), null);
});

test("the starting screen has the chosen theme's colours, or else the phone's own", () => {
  const html = '<html lang="en"><body></body></html>';
  assert.match(startPage(html, "dark"), /<html data-theme="dark" lang="en">/);
  assert.equal(startPage(html, "system"), html);
  assert.equal(startPage(html, undefined), html);
});

test("the starting screen shows the same emblem, at rest, that the app then moves", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-emblem-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const out = await build({ stdin: { contents: `import React from "react"; import { renderToStaticMarkup } from "react-dom/server"; import { DuetEmblem } from "./components/DuetEmblem";
    export const svg = renderToStaticMarkup(<DuetEmblem size={44} />);`, resolveDir: path.resolve("web/src"), loader: "tsx" }, bundle: true, write: false, format: "cjs", platform: "node", nodePaths: [path.resolve("node_modules")] });
  fs.writeFileSync(path.join(dir, "e.cjs"), out.outputFiles[0].text);
  const { svg } = await import(pathToFileURL(path.join(dir, "e.cjs")).href), html = fs.readFileSync("web/index.html", "utf8");
  const shapes = (s) => [...s.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(shapes(svg).length, 3);
  assert.deepEqual(shapes(html), shapes(svg));
  const colours = (s) => [...s.matchAll(/stop-color="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(colours(html), colours(svg));
});

test("the note about a start says where the time went, and whether the bundle was kept, with no words from the chat", () => {
  const nav = { connectEnd: 812.4, responseStart: 850, responseEnd: 861, type: "navigate" };
  const js = { name: "https://zeus.example/assets/index-abc.js", transferSize: 0, decodedBodySize: 850_000, responseEnd: 900.6 };
  const line = startLine(nav, [{ name: "https://zeus.example/assets/index-abc.css" }, js], 870, { app: 950, "signed-in": 990, snapshot: 1100, chat: 1200 });
  assert.equal(line, "connected 812 / html 850-861 / first paint 870 / bundle 901 from cache / app 950 / signed in 990 / snapshot 1100 / chat 1200 / by navigate");
  assert.ok(line.length < 280);
  assert.equal(cameFrom({ ...js, transferSize: 204_000 }), "network");
  assert.equal(cameFrom({ transferSize: 0, decodedBodySize: 0 }), "unknown");
  assert.equal(cameFrom(undefined), "unknown");
});

/** The real server and the real page files, with nothing of T3 to find. */
async function zeus(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-load-")), data = path.join(dir, "data"), web = path.join(dir, "dist", "web");
  await buildPage({ configFile: path.join(root, "web/vite.config.ts"), logLevel: "silent", build: { outDir: web, emptyOutDir: true } });
  const store = new DuetStore(data);
  store.updateSettings({ onboarded: true, theme: "dark" });
  for (let i = 0; i < 250; i++) store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `Message ${i} about ${Math.sin(i).toString(36).slice(3)} and **more**.` });
  store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  store.flush();
  const port = await freePort(), site = `http://127.0.0.1:${port}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|NODE_TEST)/i.test(k)));
  const proc = spawn(process.execPath, ["--import", pathToFileURL(path.join(root, "node_modules/tsx/dist/loader.mjs")).href, path.join(root, "server/src/index.ts")],
    { cwd: dir, stdio: "ignore", env: { ...env, ZEUS_PORT: String(port), ZEUS_DATA_DIR: data, T3CODE_HOME: path.join(dir, "no-t3") } });
  t.after(async () => {
    const gone = new Promise((r) => proc.once("exit", r)); proc.kill("SIGKILL"); await gone;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  for (let i = 0; ; i++) { try { if ((await fetch(`${site}/api/health`)).ok) break; } catch { if (i > 150) throw new Error("no server"); } await wait(100); }
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(data, "auth.json"), "utf8"));
  const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
  return { dir, data, web, site, port, cookie: login.headers.getSetCookie()[0].split(";")[0] };
}

/** One request without the unpacking that fetch does. */
const raw = (z, url, encoding, onData) => new Promise((resolve) => {
  const req = http.get(z.site + url, { headers: { cookie: z.cookie, ...(encoding ? { "accept-encoding": encoding } : {}) } }, (res) => {
    if (onData) { res.on("data", onData); res.on("error", () => {}); return resolve({ res, stop: () => req.destroy() }); }
    const parts = []; res.on("data", (d) => parts.push(d)); res.on("end", () => resolve({ res, body: Buffer.concat(parts) }));
  });
  req.on("error", () => {});
});

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));

test("what goes to the phone is packed, kept where that is safe, and shown before everything is in", { timeout: 180_000 }, async (t) => {
  const z = await zeus(t);
  const js = "/assets/" + fs.readdirSync(path.join(z.web, "assets")).find((f) => f.endsWith(".js")), plain = fs.readFileSync(path.join(z.web, js));

  await t.test("page files", async () => {
    for (const [encoding, open] of [["br", zlib.brotliDecompressSync], ["gzip", zlib.gunzipSync]]) {
      const { res, body } = await raw(z, js, encoding);
      assert.equal(res.headers["content-encoding"], encoding);
      assert.match(res.headers["content-type"], /javascript/);
      assert.match(res.headers.vary, /accept-encoding/i);
      assert.equal(res.headers["cache-control"], "public, max-age=31536000, immutable");
      assert.ok(body.length < plain.length / 3);
      assert.ok(open(body).equals(plain));
    }
    const asIs = await raw(z, js);
    assert.equal(asIs.res.headers["content-encoding"], undefined); assert.ok(asIs.body.equals(plain));
    for (const url of ["/", "/anything"]) {
      const page = await raw(z, url, "br");
      assert.match(page.res.headers["cache-control"], /no-store/);
      assert.match(String(page.body), /<html data-theme="dark"/);
    }
    for (const url of ["/icon-192.png", "/push-worker.js", "/manifest.json"]) assert.doesNotMatch((await raw(z, url, "br")).res.headers["cache-control"], /immutable/, url);
    const gone = await raw(z, "/assets/index-old.js", "br");
    assert.equal(gone.res.statusCode, 404); assert.equal(gone.res.headers["cache-control"], "no-store");
  });

  await t.test("the state", async () => {
    const whole = await raw(z, "/api/snapshot"), small = await raw(z, "/api/snapshot", "gzip");
    assert.equal(small.res.headers["content-encoding"], "gzip");
    assert.ok(small.body.length < whole.body.length / 2);
    const same = (b) => { const s = JSON.parse(b); delete s.t3.lastSyncedAt; return s; };
    assert.deepEqual(same(zlib.gunzipSync(small.body)), same(whole.body));
    assert.equal((await raw(z, "/api/auth/status", "gzip")).res.headers["content-encoding"], undefined);
  });

  await t.test("the live stream sends each event at once, and a repeated state costs little", async () => {
    const post = (url, body) => fetch(z.site + url, { method: "POST", headers: { cookie: z.cookie, origin: z.site, "content-type": "application/json" }, body: JSON.stringify(body) });
    // Looking for a T3 that is not there sends the state out again.
    const say = async (title) => { assert.equal((await post("/api/loops", { title })).status, 200); await post("/api/connection/local", {}); };
    for (const encoding of ["br", "gzip", undefined]) {
      let text = "", bytes = 0;
      const unpack = encoding === "br" ? zlib.createBrotliDecompress() : encoding ? zlib.createGunzip() : null;
      unpack?.on("data", (d) => { text += d; }); unpack?.on("error", () => {});
      const { res, stop } = await raw(z, "/api/events", encoding, (d) => { bytes += d.length; if (unpack) unpack.write(d); else text += d; });
      assert.equal(res.headers["content-encoding"], encoding); assert.match(res.headers["content-type"], /event-stream/);
      const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(20); assert.ok(f(), `${encoding}: an event did not come through`); };
      await until(() => /event: snapshot\n[^]*\n\n$/.test(text));
      const first = bytes, id = /^id: (\S+)\nevent: snapshot/.exec(text)[1];
      const from = Date.now(), title = `Task over ${encoding}`; await say(title); await until(() => text.includes(title) && text.endsWith("\n\n"));
      assert.ok(Date.now() - from < 1000);
      if (encoding === "br") assert.ok(bytes - first < first / 5, `${bytes - first} of ${first}`);
      stop();
      // A phone that still shows the newest state gets no second copy; one that is behind gets all of it.
      const newest = [...text.matchAll(/id: (\S+)\nevent: snapshot/g)].at(-1)[1];
      for (const [have, answer] of [[newest, /^event: snapshot_same/], [id, /^id: \S+\nevent: snapshot\n/]]) {
        let got = ""; const again = await raw(z, `/api/events?plain=1&have=${have}`, encoding, (d) => { got += d; });
        assert.equal(again.res.headers["content-encoding"], undefined);
        await until(() => answer.test(got) || got.length > 200); assert.match(got, answer); again.stop();
      }
    }
  });

  await t.test("in the browser", { skip: !browser && "no Edge or Chrome" }, async (t) => {
    const profile = path.join(z.dir, "browser");
    const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "about:blank"], { stdio: "ignore" });
    let port;
    for (let i = 0; i < 100 && !port; i++) { await wait(150); try { port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* starting */ } }
    let page;
    for (let i = 0; i < 50 && !page; i++) { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page" && x.url === "about:blank"); if (!page) await wait(100); }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let n = 0, asked = [], held = [], hold = null; const open = new Map();
    const cdp = (method, params = {}) => new Promise((r) => { const id = ++n; open.set(id, (m) => r(m.result)); ws.send(JSON.stringify({ id, method, params })); });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === "Network.requestWillBeSent") asked.push(m.params.request.url.replace(z.site, "").split("?")[0]);
      if (m.method === "Fetch.requestPaused") {
        const { requestId, request } = m.params;
        // The internet is not part of this test; fonts never answer in any of it.
        if (!request.url.startsWith(z.site)) return;
        const what = hold?.(request.url.slice(z.site.length));
        if (what === "fail") void cdp("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" });
        else if (what) held.push(requestId);
        else void cdp("Fetch.continueRequest", { requestId });
      }
      open.get(m.id)?.(m);
    };
    t.after(async () => { const gone = new Promise((r) => proc.once("exit", r)); void cdp("Browser.close"); await Promise.race([gone, wait(3000)]); proc.kill(); });
    const js = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))?.result?.value;
    const until = async (expression, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expression)) return true; await wait(40); } return false; };
    const go = async (h) => { hold = h; held = []; await cdp("Page.navigate", { url: "about:blank" }); await wait(100); asked = []; await cdp("Page.navigate", { url: z.site }); };
    for (const d of ["Page", "Network", "Runtime"]) await cdp(`${d}.enable`);
    await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp("Network.setCookie", { name: z.cookie.split("=")[0], value: z.cookie.slice(z.cookie.indexOf("=") + 1), url: z.site, httpOnly: true });
    const emblem = `(() => { const r = document.querySelector("#root svg").getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); })()`;

    // Neither the script nor the styles are in yet, and the fonts never will be.
    await go((url) => url.startsWith("/assets/"));
    assert.ok(await until(`performance.getEntriesByName("first-contentful-paint").length`), "something shows before any file has come");
    assert.equal(await js(`document.querySelectorAll("#start svg").length`), 1);
    assert.equal(await js(`getComputedStyle(document.getElementById("start")).backgroundColor`), "rgb(18, 14, 23)", "dark, as chosen in Zeus, on a phone set to light");
    const strip = await js(`(() => { const s = getComputedStyle(document.querySelector(".duet-clock-strip")); return [s.position, s.height, s.top, s.backgroundColor].join(); })()`);
    assert.equal(strip, "fixed,11px,0px,rgb(18, 14, 23)", "iOS finds the strip from the first paint");
    const before = await js(emblem);

    // The app takes over while the state is still on its way: the same emblem in the same place.
    hold = (url) => url.startsWith("/api/events") || url.startsWith("/api/snapshot");
    for (const requestId of held.splice(0)) void cdp("Fetch.continueRequest", { requestId });
    assert.ok(await until(`document.body.innerText.includes("Connecting to Zeus")`));
    assert.equal(await js(emblem), before, "no jump");
    hold = null;
    for (const requestId of held.splice(0)) void cdp("Fetch.continueRequest", { requestId });
    assert.ok(await until(`Boolean(document.querySelector("[data-msg]"))`), "the chat is there though the fonts never answered");
    assert.ok(await until(`document.querySelectorAll("[data-msg]").length === 250`), "all messages follow the first few");
    assert.ok(await until(`(() => { let e = document.querySelector("[data-msg]"); while (getComputedStyle(e).overflowY !== "auto") e = e.parentElement; return e.scrollHeight - e.scrollTop - e.clientHeight < 3; })()`), "still at the newest");

    // An ordinary open: the whole state comes once.
    await go(null);
    assert.ok(await until(`document.querySelectorAll("[data-msg]").length === 250`)); await wait(300);
    assert.equal(asked.filter((u) => u === "/api/events").length, 1);
    assert.equal(asked.filter((u) => u === "/api/snapshot").length, 0);
    assert.ok(await until(`performance.getEntriesByType("resource").some((r) => r.name.endsWith("/api/voice/event"))`));
    assert.match(fs.readFileSync(path.join(z.data, "voice-events.log"), "utf8"), /app-open connected \d+ \/ html \d+-\d+ .* from (cache|network|unknown) .* chat \d+/);
    // Back from the background, as the phone does it: something happened meanwhile, and it is there.
    await fetch(`${z.site}/api/loops`, { method: "POST", headers: { cookie: z.cookie, origin: z.site, "content-type": "application/json" }, body: JSON.stringify({ title: "While away" }) });
    asked = []; await js(`document.dispatchEvent(new Event("visibilitychange"))`); await wait(500);
    assert.deepEqual([asked.filter((u) => u === "/api/events").length, asked.filter((u) => u === "/api/snapshot").length], [1, 0]);
    assert.equal(await js(`document.querySelectorAll("[data-msg]").length`), 250);

    // The stream is refused, or never opens: the state comes on its own.
    await go((url) => url.startsWith("/api/events") && "fail");
    assert.ok(await until(`Boolean(document.querySelector("[data-msg]"))`), "refused stream");
    await go((url) => url.startsWith("/api/events"));
    assert.ok(await until(`Boolean(document.querySelector("[data-msg]"))`), "stream that never opens");
  });
});
