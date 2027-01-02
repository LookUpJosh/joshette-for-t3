import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { build } from "esbuild";
import { eventWriter, pickEncoding, startPage } from "../server/src/compress.ts";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";
import { cameFrom, startLine } from "../web/src/startup.ts";


test("a browser gets what it reads: brotli first, then gzip, else as it is", () => {
  assert.equal(pickEncoding("gzip, deflate, br, zstd"), "br");
  assert.equal(pickEncoding("gzip, deflate"), "gzip");
  assert.equal(pickEncoding("br;q=0, gzip;q=0.5"), "gzip");
  assert.equal(pickEncoding("identity"), null);
  assert.equal(pickEncoding(undefined), null);
});

const HOME_SCREEN = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const BROWSERS = { "iPhone Home Screen": HOME_SCREEN, "iPhone Safari": HOME_SCREEN.replace("Mobile", "Version/27.0 Mobile") + " Safari/604.1",
  Edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0" };

test("the live stream is never packed with brotli, and one small event arrives at once, on its own", { timeout: 20_000 }, async (t) => {
  let stream;
  const server = http.createServer((req, res) => { req.query = {}; res.vary = (h) => res.setHeader("Vary", h); res.setHeader("Content-Type", "text/event-stream"); stream = eventWriter(req, res); res.flushHeaders(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const listen = (headers) => new Promise((resolve) => http.get({ port: server.address().port, headers }, resolve));
  for (const [name, agent] of Object.entries(BROWSERS)) {
    const res = await listen({ "user-agent": agent, "accept-encoding": "gzip, deflate, br, zstd" });
    assert.equal(res.headers["content-encoding"], "gzip", name);
    let text = ""; const unpack = zlib.createGunzip(); unpack.on("data", (d) => { text += d; }); res.on("data", (d) => unpack.write(d));
    // One at a time, with nothing after it that could push it out.
    for (const event of ["event: heartbeat\ndata: {}\n\n", "event: chat_delta\ndata: {\"text\":\"a\"}\n\n", "event: chat_delta\ndata: {\"text\":\"b\"}\n\n"]) {
      const from = Date.now(); text = ""; stream.write(event);
      while (text !== event && Date.now() - from < 2000) await wait(5);
      assert.equal(text, event, name); assert.ok(Date.now() - from < 500, `${name}: ${Date.now() - from} ms`);
    }
    res.destroy();
  }
  for (const accept of ["br", "gzip;q=0, br", "identity"]) { const res = await listen({ "accept-encoding": accept }); assert.equal(res.headers["content-encoding"], undefined, accept); res.destroy(); }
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

/** One request without the unpacking that fetch does. */
const raw = (z, url, encoding, onData, more) => new Promise((resolve) => {
  const req = http.get(z.site + url, { headers: { cookie: z.cookie, ...more, ...(encoding ? { "accept-encoding": encoding } : {}) } }, (res) => {
    if (onData) { res.on("data", onData); res.on("error", () => {}); return resolve({ res, stop: () => req.destroy() }); }
    const parts = []; res.on("data", (d) => parts.push(d)); res.on("end", () => resolve({ res, body: Buffer.concat(parts) }));
  });
  req.on("error", () => {});
});

test("what goes to the phone is packed, kept where that is safe, and shown before everything is in", { timeout: 180_000 }, async (t) => {
  const z = await zeus(t, (store) => {
    store.updateSettings({ theme: "dark" });
    for (let i = 0; i < 250; i++) store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `Message ${i} about ${Math.sin(i).toString(36).slice(3)} and **more**.` });
    store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  });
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
    const same = (b) => { const s = JSON.parse(b); delete s.t3.lastSyncedAt; delete s.made; return s; };
    assert.deepEqual(same(zlib.gunzipSync(small.body)), same(whole.body));
    assert.equal((await raw(z, "/api/auth/status", "gzip")).res.headers["content-encoding"], undefined);
  });

  await t.test("the live stream sends each event at once, packed with gzip", async () => {
    const post = (url, body) => fetch(z.site + url, { method: "POST", headers: { cookie: z.cookie, origin: z.site, "content-type": "application/json" }, body: JSON.stringify(body) });
    // Looking for a T3 that is not there sends the state out again.
    const say = async (title) => { assert.equal((await post("/api/loops", { title })).status, 200); await post("/api/connection/local", {}); };
    for (const [accept, encoding] of [["gzip, deflate, br", "gzip"], ["gzip", "gzip"], [undefined, undefined]]) {
      let text = "", bytes = 0;
      const unpack = encoding ? zlib.createGunzip() : null;
      unpack?.on("data", (d) => { text += d; }); unpack?.on("error", () => {});
      const { res, stop } = await raw(z, "/api/events", accept, (d) => { bytes += d.length; if (unpack) unpack.write(d); else text += d; }, { "user-agent": HOME_SCREEN });
      assert.equal(res.headers["content-encoding"], encoding); assert.match(res.headers["content-type"], /event-stream/);
      const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(20); assert.ok(f(), `${encoding}: an event did not come through`); };
      await until(() => /event: snapshot\n[^]*\n\n$/.test(text));
      const first = bytes, id = /^id: (\S+)\nevent: snapshot/.exec(text)[1];
      const from = Date.now(), title = `Task over ${accept}`; await say(title); await until(() => text.includes(title) && text.endsWith("\n\n"));
      assert.ok(Date.now() - from < 1000);
      if (encoding) assert.ok(bytes - first < Buffer.byteLength(text) / 4, `${bytes - first} of ${first}`);
      // The state can go out twice for one change; the newest is the one after which it is quiet.
      for (let seen = -1; seen !== text.length;) { seen = text.length; await wait(300); }
      stop();
      // A phone that still shows the newest state gets no second copy; one that is behind gets all of it.
      const newest = [...text.matchAll(/id: (\S+)\nevent: snapshot/g)].at(-1)[1];
      for (const [have, answer] of [[newest, /^id: \S+\nevent: snapshot_same/], [id, /^id: \S+\nevent: snapshot\n/]]) {
        let got = ""; const again = await raw(z, `/api/events?plain=1&have=${have}`, encoding, (d) => { got += d; });
        assert.equal(again.res.headers["content-encoding"], undefined);
        await until(() => answer.test(got) || got.length > 200); assert.match(got, answer); again.stop();
      }
      // A browser that retries by itself repeats the old address. The screen has moved on since, so it gets all of it.
      let got = ""; const retry = await raw(z, `/api/events?plain=1&have=${newest}`, encoding, (d) => { got += d; }, { "last-event-id": id });
      await until(() => got.length > 200); assert.match(got, /^id: \S+\nevent: snapshot\n/); retry.stop();
    }
  });

  await t.test("in the browser", { skip: !browser && "no Edge or Chrome" }, async () => {
    const { js, until, go, release, setHold, asked, forget, cdp } = await phone(z);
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
    setHold((url) => url.startsWith("/api/events") || url.startsWith("/api/snapshot"));
    release();
    assert.ok(await until(`document.body.innerText.includes("Connecting to Zeus")`));
    assert.equal(await js(emblem), before, "no jump");
    setHold(null);
    release();
    assert.ok(await until(`Boolean(document.querySelector("[data-msg]"))`), "the chat is there though the fonts never answered");
    // Safari leaves out every stylesheet behind one that is still coming, so the app would stand there undressed.
    assert.equal(await js(`[...document.querySelectorAll('link[rel="stylesheet"]')].filter((l) => l.media !== "print" && !l.sheet).length`), 0, "no stylesheet on its way holds up the others");
    assert.equal(await js(`getComputedStyle(document.querySelector("textarea")).fontSize`), "16.5px", "and it has its styles");
    assert.ok(await until(`document.querySelectorAll("[data-msg]").length === 250`), "all messages follow the first few");
    assert.ok(await until(`(() => { let e = document.querySelector("[data-msg]"); while (getComputedStyle(e).overflowY !== "auto") e = e.parentElement; return e.scrollHeight - e.scrollTop - e.clientHeight < 3; })()`), "still at the newest");

    // An ordinary open: the whole state comes once.
    await go(null);
    assert.ok(await until(`document.querySelectorAll("[data-msg]").length === 250`)); await wait(300);
    assert.equal(asked().filter((u) => u === "/api/events").length, 1);
    assert.equal(asked().filter((u) => u === "/api/snapshot").length, 0);
    assert.ok(await until(`performance.getEntriesByType("resource").some((r) => r.name.endsWith("/api/voice/event"))`));
    assert.match(fs.readFileSync(path.join(z.data, "voice-events.log"), "utf8"), /app-open connected \d+ \/ html \d+-\d+ .* from (cache|network|unknown) .* chat \d+/);
    // Back from the background, as the phone does it: something happened meanwhile, and it is there.
    await fetch(`${z.site}/api/loops`, { method: "POST", headers: { cookie: z.cookie, origin: z.site, "content-type": "application/json" }, body: JSON.stringify({ title: "While away" }) });
    forget(); await js(`document.dispatchEvent(new Event("visibilitychange"))`); await wait(500);
    assert.deepEqual([asked().filter((u) => u === "/api/events").length, asked().filter((u) => u === "/api/snapshot").length], [1, 0]);
    assert.equal(await js(`document.querySelectorAll("[data-msg]").length`), 250);

    // The stream is refused, or never opens: the state comes on its own.
    await go((url) => url.startsWith("/api/events") && "fail");
    assert.ok(await until(`Boolean(document.querySelector("[data-msg]"))`), "refused stream");
    await go((url) => url.startsWith("/api/events"));
    assert.ok(await until(`Boolean(document.querySelector("[data-msg]"))`), "stream that never opens");

    // Exercise the real component in a fresh document. Deliver the observer's
    // initial visible report after frame one, before advancing the clock.
    await cdp("Page.navigate", { url: "about:blank" });
    const component = await build({ stdin: { resolveDir: path.resolve("web/src"), loader: "tsx", contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { DuetEmblem } from "./components/DuetEmblem";
      import { EmblemMoves } from "./emblemMotion";
      const moves = new EmblemMoves(() => 0);
      let next, report;
      window.requestAnimationFrame = callback => { next = callback; return 1; };
      window.cancelAnimationFrame = () => { next = null; };
      window.IntersectionObserver = class {
        constructor(callback) { report = callback; }
        observe() {}
        disconnect() {}
      };
      const root = createRoot(document.body.appendChild(document.createElement("div")));
      flushSync(() => root.render(<DuetEmblem moves={moves} />));
      next(100);
      report([{isIntersecting:true}]);
      for(let n=2;n<=19;n++) next(n*100);
      const before = moves.name;
      next(2000);
      const first = moves.name;
      report([{isIntersecting:false}]);
      window.result = [before, first, moves.name, next === null];
      root.unmount();
    ` }, bundle: true, write: false, format: "iife", define: { "process.env.NODE_ENV": '"production"' } });
    assert.deepEqual(await js(component.outputFiles[0].text + "\nwindow.result"), [null, "blink", null, true]);
  });
});
