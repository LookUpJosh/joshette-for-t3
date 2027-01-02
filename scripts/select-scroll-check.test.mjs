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
import { movedEnd, mouseSpeed } from "../web/src/selectScroll.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

/**
 * Highlighting past the edge of the screen, in the real app at the size of an iPhone. The mouse is real browser input.
 * An iPhone's grips do not exist here: they are stood in for by moving one end of the highlight, which is all a web
 * page hears from them. That a real phone behaves so stays unproven.
 */
const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
const say = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const w = window;
window.fetch = async url => {
  const at = String(url).split("?")[0];
  if (at === "/api/auth/status") return say({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/sync") return say(SNAPSHOT);
  if (at.endsWith("/older")) { if (window.gate) await window.gate; return say({ messages: OLDER, more: false, newer: false }); }
  if (at.startsWith("/api/t3/threads/")) return say({ thread: SNAPSHOT.t3.threads[0], items: ITEMS, pendingRequests: [] });
  return say({});
};
if (location.search.includes("session")) history.replaceState(null, "", "?session=s1");
let stream;
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; } close() {} };
w.all = SNAPSHOT;
w.send = snap => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(snap) }));
w.show = more => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ ...SNAPSHOT, messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: [...SNAPSHOT.messagesByChannel.everything, ...more] } }) }));
createRoot(document.getElementById("root")).render(<App />);
w.list = () => { let el = document.querySelector("[data-msg], [data-cite=it59]"); while (getComputedStyle(el).overflowY !== "auto") el = el.parentElement; return el; };
w.room = () => ({ top: list().getBoundingClientRect().top + parseFloat(getComputedStyle(list()).paddingTop), bottom: document.querySelector("[data-composer]").getBoundingClientRect().top });
/** The text node of a message and where \`words\` are in it. */
w.nodeOf = (id, words) => {
  const it = document.createTreeWalker(document.querySelector('[data-cite="' + id + '"]'), 4);
  for (let n; (n = it.nextNode());) if (n.data.includes(words)) return [n, n.data.indexOf(words)];
  throw Error("no " + words + " in " + id);
};
/** The place in the text at this height, as a grip held there would find it. */
w.at = y => { const p = document.caretPositionFromPoint?.(150, y), r = p ? null : document.caretRangeFromPoint(150, y); return p ? [p.offsetNode, p.offset] : [r.startContainer, r.startOffset]; };
w.endBox = start => { const s = getSelection().getRangeAt(0), r = document.createRange(), n = start ? s.startContainer : s.endContainer, o = start ? s.startOffset : s.endOffset; r.setStart(n, Math.max(0, o - 1)); r.setEnd(n, Math.max(1, o)); return r.getBoundingClientRect(); };
w.to = el => { const r = el.getBoundingClientRect(); list().scrollTop += r.top - room().top; };`;

test("independent checks: highlighting past the edge", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-select-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  store.getState().messagesByChannel.everything.length = 0;
  const message = (id, content, n) => ({ id, channelId: "everything", role: "assistant", source: "chat", content, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString() });
  const numbered = (word, count) => Array.from({ length: count }, (_, i) => `${word}${i} lorem ipsum.`).join(" ");
  // As many as make the app think there may be older ones kept.
  for (let i = 0; i < 196; i++) store.addMessage(message("f" + i, "Short line " + i, i));
  store.addMessage(message("long", numbered("word", 1500), 300));
  for (let i = 0; i < 3; i++) store.addMessage(message("after" + i, "After " + i, 301 + i));
  const older = [message("old", "Kept from long ago. " + numbered("old", 100), 0)].map(m => ({ ...m, createdAt: "2025-01-01T00:00:00.000Z" }));
  const snapshot = { ...service.getSnapshot(), connected: true };
  const extra = '[a link here](https://example.com/x) ' + numbered("lk", 40) + '\n\n```\n' + Array.from({ length: 40 }, (_, i) => "code line " + i + " " + "x".repeat(80)).join("\n") + '\n```\n\n|a|b|c|d|\n|-|-|-|-|\n|' + "wideCellNumberOne|".repeat(4) + '\n\n' + numbered("tail", 40);
  store.addMessage(message("mix", extra, 310));
  snapshot.t3 = { ...snapshot.t3, threads: [{ threadId: "s1", title: "Session one", status: "idle", projectName: "p" }] };
  const items = Array.from({ length: 60 }, (_, i) => ({ itemId: "it" + i, position: i, role: i % 2 ? "assistant" : "user", kind: "message", text: "Item " + i + ". " + numbered("s" + i + "w", 30) }));
  snapshot.messagesByChannel.everything = store.getState().messagesByChannel.everything.slice(-200);
  

  await buildStyles({ configFile: "web/vite.config.ts", logLevel: "error", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const assets = path.join(dir, "web", "assets"), css = fs.readFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith(".css"))), "utf8")
    .replaceAll("env(safe-area-inset-top)", "53px").replaceAll("env(safe-area-inset-bottom)", "29px");
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)).replaceAll("OLDER", () => JSON.stringify(older)).replaceAll("ITEMS", () => JSON.stringify(items)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", loader: { ".svg": "dataurl", ".png": "dataurl" }, external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}</style><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling",
    "--allow-file-access-from-files", "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 1e6, method: "Browser.close" }));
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
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.includes("p.html"));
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
  const run = async expression => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert.equal(r.exceptionDetails, undefined, `${expression}: ${r.exceptionDetails?.exception?.description}`);
    return r.result.value;
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (expression, what = expression) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await wait(50)) if (await run(`Boolean(${expression})`)) return;
    assert.fail(`never happened: ${what}`);
  };
  const mouse = (type, x, y) => call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const top = () => run("list().scrollTop");
  const marked = () => run("getSelection().toString()");
  const clear = async () => { await run("getSelection().removeAllRanges()"); await wait(200); };
  /** The long message, with its `n`th numbered word at the top of what can be read. */
  const open = async n => {
    await clear();
    await run(`(() => { const [node, i] = nodeOf('long', 'word${n} '), r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 4); list().scrollTop += r.getBoundingClientRect().top - room().top - 4; })()`);
    await wait(700);
  };
  /** Waits until the chat has stopped moving, and says where it is. */
  const settled = async () => {
    for (let was = -1, same = 0, i = 0; i < 200; i++, await wait(60)) {
      const now = await top();
      if ((same = now === was ? same + 1 : 0) === 5) return now;
      was = now;
    }
    assert.fail("the chat never stood still");
  };

  await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await call("Page.bringToFront");
  await until("window.show && document.querySelector('[data-cite=\"after2\"]')");
  await wait(1500);


  const G = () => run("Math.round(list().scrollHeight - list().scrollTop - list().clientHeight)");
  const attr = () => run("document.documentElement.hasAttribute('data-select-drag')");
  const release = (x, y) => mouse("mouseReleased", x, y);
  /** Press mid-screen, drag to the edge and keep holding. */
  const hold = async (sign, x = 160) => {
    const room = await run("room()"), from = (room.top + room.bottom) / 2, there = sign > 0 ? room.bottom + 20 : room.top - 20;
    await mouse("mousePressed", 100, from); await mouse("mouseMoved", x, from + sign * 40); await mouse("mouseMoved", x, there);
    return { room, there };
  };
  const still = async (what) => { const a = await top(); await wait(600); assert.equal(await top(), a, what); };
  const select = async (a, ai, b, bi) => run("(() => { const [n, i] = nodeOf(" + a + "), [m, j] = nodeOf(" + b + "); getSelection().setBaseAndExtent(n, i + " + ai + ", m, j + " + bi + "); })()");

  await t.test("a new highlight whose one end jumps far off screen does not run away", async () => {
    await open(100);
    const room = await run("room()"), y = (room.top + room.bottom) / 2;
    await run("(() => { const [n, o] = at(" + y + "); getSelection().setBaseAndExtent(n, o, n, o + 4); })()");
    await wait(300);
    const before = await top();
    // As a triple click on a paragraph's first word, or WebKit taking a grip over a bar for the end of the chat.
    await run("(() => { const s = getSelection(), [m, j] = nodeOf('long', 'word1499 '); s.extend(m, j + 8); })()");
    await wait(1500);
    assert.equal(await top(), before);
    await clear();
  });

  await t.test("an old highlight, then a drag that starts on nothing selectable: no scroll", async () => {
    await open(100);
    const room = await run("room()"), y = (room.top + room.bottom) / 2;
    await run("(() => { const [n, o] = at(" + y + "); getSelection().setBaseAndExtent(n, o, n, o + 4); })()");
    await wait(300);
    const before = await top(), text = await marked();
    // Pressed outside the list: on the message box's own padding.
    const box = await run("(() => { const r = document.querySelector('[data-composer] .duet-composer-pill, [data-composer]').getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; })()");
    await mouse("mousePressed", box.x, box.y); await mouse("mouseMoved", box.x + 20, box.y + 30); await mouse("mouseMoved", box.x + 20, box.y + 40);
    await wait(600); await release(box.x + 20, box.y + 40);
    assert.equal(await top(), before);
    // A button inside the list is not text either.
    await run("(() => { const b = document.createElement('button'); b.id = 'probe'; b.textContent = 'Probe'; b.style.cssText = 'position:sticky;top:120px;left:0;width:80px;height:40px;display:block;user-select:none;-webkit-user-select:none'; list().firstElementChild.prepend(b); })()");
    await run("list().scrollTop = " + before); await wait(300);
    const b = await run("(() => { const r = document.getElementById('probe').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 20 }; })()");
    if (b.y > room.top && b.y < room.bottom) {
      const was = await top(), had = await marked();
      await mouse("mousePressed", b.x, b.y); await mouse("mouseMoved", b.x, b.y + 30); await mouse("mouseMoved", b.x, room.bottom + 30);
      await wait(800); await release(b.x, room.bottom + 30);
      assert.equal(await top(), was, "scrolled from a button; highlight " + had.length + " -> " + (await marked()).length);
    }
    await run("document.getElementById('probe').remove()");
    await clear();
  });

  for (const [what, selector] of [["a link", "[data-cite=mix] a"], ["a code block", "[data-cite=mix] pre"], ["a table", "[data-cite=mix] table"]]) await t.test("a drag starting on " + what + " leaves nothing stuck", async () => {
    await clear();
    await run("list().scrollTop += document.querySelector('" + selector + "').getBoundingClientRect().top - room().top - 100"); await wait(700);
    const room = await run("room()"), r = await run("(() => { const r = document.querySelector('" + selector + "').getBoundingClientRect(); return { x: r.left + 15, y: r.top + 12 }; })()");
    const before = await top();
    await mouse("mousePressed", r.x, r.y); await mouse("mouseMoved", r.x + 30, r.y + 30); await mouse("mouseMoved", r.x + 30, room.bottom + 20);
    await wait(900); const during = await top();
    await release(r.x + 30, room.bottom + 20); await settled(); await still("after release");
    assert.equal(await attr(), false);
    t.diagnostic(what + ": scrolled " + (during - before) + ", highlighted " + (await marked()).length);
    await clear();
  });

  await t.test("button let go unseen (outside the window), and window blur: the scroll stops", async () => {
    for (const how of ["move without button", "blur"]) {
      await open(20);
      const { there } = await hold(1); await wait(600);
      if (how === "blur") await run("window.dispatchEvent(new Event('blur'))");
      else await run("window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 160, clientY: " + there + " }))");
      await wait(200); await still(how); assert.equal(await attr(), false, how);
      await release(160, there); await wait(200);
    }
  });

  await t.test("after an edge drag the bars take clicks again, and Cite cites the whole highlight", async () => {
    await open(20);
    const { there } = await hold(1); await wait(1200); await release(160, there); await settled(); await wait(400);
    assert.equal(await attr(), false);
    assert.ok(await run("(() => { const c = document.querySelector('[data-composer]').getBoundingClientRect(); return Boolean(document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2)?.closest('[data-composer]')); })()"), "composer is hit");
    const c = await run("(() => { const e = document.querySelector('.duet-cite'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
    assert.ok(c, "Cite is offered");
    const before = await top();
    await mouse("mousePressed", c.x, c.y); await release(c.x, c.y); await wait(600);
    assert.ok(await run("document.querySelector('[data-composer]').textContent.includes('word40')"), "quoted");
    assert.ok(Math.abs(await top() - before) < 250);
    await run("document.querySelectorAll('[data-composer] button[aria-label^=Remove]').forEach(b => b.click())");
    await clear();
  });

  const reply = (id, words) => ({ id, channelId: "everything", role: "assistant", source: "chat", content: words, createdAt: new Date(Date.UTC(2027, 0, 1)).toISOString() });
  for (const sign of [1, -1]) await t.test("a reply streaming while a drag is held at the " + (sign > 0 ? "bottom" : "top"), async () => {
    await clear();
    await run("show([" + JSON.stringify(reply("stream" + sign, "Start.")) + "])"); await wait(300);
    await run("list().scrollTop = list().scrollHeight"); await wait(800);
    if (sign > 0) { await run("list().scrollTop -= 500"); await wait(500); }
    const { room, there } = await hold(sign), before = await top();
    for (let i = 1; i <= 20; i++) { await run("show([" + JSON.stringify(reply("stream" + sign, "Start. " + "More streaming words here. ".repeat(8)).valueOf()) + "].map(m => ({ ...m, content: m.content.repeat(" + i + ") })))"); await wait(100); }
    await wait(1500);
    const moved = await top() - before, gap = await G();
    t.diagnostic("moved " + moved + ", gap " + gap);
    if (sign < 0) assert.ok(moved < -(room.bottom - room.top), "kept going up: " + moved);
    // Held still at the end of a reply that grew: the highlight has to have reached its newest words.
    else assert.ok(await run("(() => { const r = endBox(false); return r.bottom >= room().bottom - 80; })()"), "highlight follows, gap " + gap);
    await release(160, there); await settled(); await clear();
  });

  await t.test("held still at an end that then grows: older messages above, a new reply below", async () => {
    await clear();
    await call("Page.reload");
    await wait(500);
    await until("window.show && document.querySelector('[data-cite=\"after2\"]')");
    await wait(1500);
    // Older ones are on a slow line: the drag reaches the top before they come.
    await run("void (window.gate = new Promise(r => window.open_ = r))");
    await run("list().scrollTop = 900"); await wait(500);
    assert.ok(!await run("Boolean(document.querySelector('[data-cite=old]'))"));
    let { there } = await hold(-1);
    await until("list().scrollTop === 0");
    await wait(300); await run("window.open_()");
    await until("document.querySelector('[data-cite=old]')");
    await wait(2500);
    assert.match(await marked(), /Kept from long ago|old\d/, "goes on into them without a move of the mouse; top " + await top());
    await release(160, there); await settled(); await clear();
    await run("list().scrollTop = list().scrollHeight"); await wait(2500);
    await run("list().scrollTop -= 300"); await wait(500);
    ({ there } = await hold(1));
    await until("list().scrollHeight - list().scrollTop - list().clientHeight < 1");
    await wait(500);
    await run("show([" + JSON.stringify(reply("late", "Latecomer words. ".repeat(12))) + "])");
    await wait(2000);
    assert.match(await marked(), /Latecomer/, "takes in what arrived, without a move of the mouse");
    await release(160, there); await settled(); await clear();
  });

  await t.test("keyboard open: the edge is the visible one", async () => {
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 460, deviceScaleFactor: 2, mobile: true });
    await wait(700);
    for (const sign of [1, -1]) {
      await open(sign > 0 ? 100 : 400);
      const before = await top(), { there } = await hold(sign); await wait(900);
      assert.ok(sign * (await top() - before) > 100, "moved " + (await top() - before));
      await release(160, there); await settled();
    }
    // As iOS does it: the page keeps its height and only the visual viewport shrinks.
    await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await wait(700); await open(100);
    await run("Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => 450 })");
    const before = await top();
    await mouse("mousePressed", 100, 250); await mouse("mouseMoved", 160, 300); await mouse("mouseMoved", 160, 440); await wait(900);
    assert.ok(await top() - before > 100, "moved " + (await top() - before));
    await release(160, 440); await settled();
    await run("delete visualViewport.height"); await clear();
  });

  await t.test("a grip that reverses and crosses the other end", async () => {
    await open(100);
    const room = await run("room()"), mid = (room.top + room.bottom) / 2;
    await run("(() => { const [n, o] = at(" + mid + "); getSelection().setBaseAndExtent(n, o, n, o + 6); })()"); await wait(300);
    await run("getSelection().extend(...at(" + (room.bottom - 40) + "))"); await wait(80);
    // Back past the fixed end while the chat is still moving.
    await run("getSelection().extend(...at(" + (mid - 100) + "))"); await wait(200); await still("after reversing");
    const here = await top();
    await run("getSelection().extend(...at(" + (room.top + 40) + "))"); const after = await settled();
    assert.ok(after < here && here - after < 250, "moved " + (after - here));
    await clear(); await still("cleared");
  });

  await t.test("a quick mouse drag let go near (not at) the edge does not scroll afterwards", async () => {
    await open(100);
    const room = await run("room()"), y = room.bottom - 55, before = await top();
    await mouse("mousePressed", 100, y - 100); await mouse("mouseMoved", 160, y); await release(160, y); await wait(900);
    assert.equal(await top(), before);
    await clear();
  });

  await t.test("a highlight left while switching to a session, and the session view itself", async () => {
    await clear();
    await run("(() => { const [n, i] = nodeOf('long', 'word1 '); getSelection().setBaseAndExtent(n, i, n, i + 4); })()");
    await call("Page.navigate", { url: "file:///" + path.join(dir, "p.html").replaceAll("\\", "/") + "?session" });
    await wait(500);
        await until("window.list && document.querySelector('[data-cite=it59]')");
    await wait(1500);
    for (const sign of [1, -1]) {
      await clear(); await run("list().scrollTop = " + (sign > 0 ? 400 : "list().scrollHeight - 1400")); await wait(500);
      const before = await top(), { room, there } = await hold(sign); await wait(1500);
      assert.ok(sign * (await top() - before) > room.bottom - room.top, "moved " + (await top() - before));
      await release(160, there); await settled(); await still("released");
      const text = await marked();
      assert.ok(text.length > 1000 && await attr() === false);
      await clear(); await run("list().scrollTop = 1200"); await wait(500);
      const mid = (room.top + room.bottom) / 2, at0 = await top();
      await run("(() => { const [n, o] = at(" + mid + "); getSelection().setBaseAndExtent(n, o, n, o + 1); if (" + sign + " < 0) getSelection().setBaseAndExtent(n, o + 1, n, o); })()"); await wait(300);
      await run("getSelection().extend(...at(" + (sign > 0 ? room.bottom - 50 : room.top + 50) + "))");
      const at1 = await settled();
      assert.ok(sign * (at1 - at0) > 30 && sign * (at1 - at0) < 200, "grip moved " + (at1 - at0));
    }
    // At the newest line a drag down has nowhere to go and leaves the chat pinned.
    await clear(); await run("list().scrollTop = list().scrollHeight"); await wait(500);
    const { there } = await hold(1); await wait(700); await release(160, there); await settled();
    assert.ok(await G() <= 1, "pinned");
    await clear();
  });
});
