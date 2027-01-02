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

test("how fast a mouse scrolls, and only toward where it is heading", () => {
  const room = { top: 100, bottom: 700 };
  assert.equal(mouseSpeed(400, room, 200), 0);
  assert.equal(mouseSpeed(690, room, 0), 0, "pressed there and not moved");
  assert.equal(mouseSpeed(690, room, -60), 0, "heading the other way");
  assert.ok(mouseSpeed(690, room, 60) > 0 && mouseSpeed(760, room, 60) > mouseSpeed(690, room, 60));
  assert.ok(mouseSpeed(110, room, -60) < 0);
  assert.equal(typeof movedEnd, "function");
});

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
  if (at.endsWith("/older")) return say({ messages: OLDER, more: false, newer: false });
  return say({});
};
let stream;
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; } close() {} };
w.show = more => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ ...SNAPSHOT, messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: [...SNAPSHOT.messagesByChannel.everything, ...more] } }) }));
createRoot(document.getElementById("root")).render(<App />);
w.list = () => { let el = document.querySelector("[data-msg]"); while (getComputedStyle(el).overflowY !== "auto") el = el.parentElement; return el; };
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

test("a highlight dragged to an edge scrolls the chat", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async t => {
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
  snapshot.messagesByChannel.everything = store.getState().messagesByChannel.everything.slice(-200);
  assert.equal(snapshot.messagesByChannel.everything.length, 200);

  await buildStyles({ configFile: "web/vite.config.ts", logLevel: "error", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const assets = path.join(dir, "web", "assets"), css = fs.readFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith(".css"))), "utf8")
    .replaceAll("env(safe-area-inset-top)", "53px").replaceAll("env(safe-area-inset-bottom)", "29px");
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)).replaceAll("OLDER", () => JSON.stringify(older)), resolveDir: "web/src", loader: "tsx" },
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

  for (const [name, edge, sign] of [["bottom", "bottom", 1], ["top", "top", -1]]) await t.test(`with a mouse, held at the ${name} edge: scrolls, keeps highlighting, stops when let go`, async () => {
    await open(sign > 0 ? 20 : 250);
    const room = await run("room()"), before = await top(), from = (room.top + room.bottom) / 2;
    const there = sign > 0 ? room.bottom + 20 : room.top - 20;
    await mouse("mousePressed", 100, from);
    await mouse("mouseMoved", 160, from + sign * 40);
    await mouse("mouseMoved", 160, there);
    await wait(1800);
    const during = await top(), screen = room.bottom - room.top;
    assert.ok(sign * (during - before) > screen, `${edge}: moved ${during - before}`);
    await mouse("mouseReleased", 160, there);
    const after = await settled();
    await wait(600);
    assert.equal(await top(), after, "nothing moves once let go");
    const text = await marked(), seen = text.match(/word\d+/g);
    assert.ok(seen.length > 60, `${seen.length} words, more than a screen holds`);
    // On WebKit a drag onto the message box would otherwise take the whole rest of the chat.
    assert.ok(!text.includes("After 2") && !text.includes("Short line"), "nothing beyond what was scrolled to");
    assert.ok(await run(`(() => { const r = endBox(${sign < 0}); return r.top >= room().top - 30 && r.bottom <= room().bottom + 30; })()`), "the highlight reaches the edge that scrolled");
    assert.equal(await run("new Promise(r => { addEventListener('copy', e => r(e.clipboardData.getData('text/plain')), { once: true }); document.execCommand('copy'); })"), text.trim(), "copied whole");
  });

  await t.test("one flick to the edge, then held still: it starts all the same", async () => {
    await open(100);
    const room = await run("room()"), before = await top(), from = (room.top + room.bottom) / 2;
    await mouse("mousePressed", 100, from);
    // A single movement: the browser reports the highlight only after it.
    await mouse("mouseMoved", 160, room.bottom + 20);
    await wait(1500);
    const moved = await top() - before;
    await mouse("mouseReleased", 160, room.bottom + 20);
    await settled();
    assert.ok(moved > 200, `moved ${moved}`);
    await clear();
  });

  await t.test("no scroll for a click, a sideways drag, a new highlight or Select All", async () => {
    await open(100);
    const room = await run("room()"), y = room.bottom - 14, before = await top();
    await mouse("mousePressed", 60, y); await wait(300); await mouse("mouseReleased", 60, y);
    await mouse("mousePressed", 60, y); await mouse("mouseMoved", 250, y); await wait(500);
    assert.ok(await marked(), "it did highlight");
    await mouse("mouseReleased", 250, y);
    await clear();
    await run(`(() => { const [n, o] = at(${y}); getSelection().setBaseAndExtent(n, o, n, o + 6); })()`);
    await wait(500);
    await run("getSelection().selectAllChildren(document.querySelector('[data-cite=long]'))");
    await wait(500);
    assert.equal(await top(), before);
    await clear();
  });

  for (const [name, sign] of [["end grip to the bottom", 1], ["start grip to the top", -1]]) await t.test(`a phone's ${name}: scrolls until there is room, then stands still`, async () => {
    await open(100);
    const room = await run("room()"), middle = (room.top + room.bottom) / 2, before = await top();
    await run(`(() => { const [n, o] = at(${middle}); getSelection().setBaseAndExtent(n, o, n, o + 6); if (${sign} < 0) getSelection().setBaseAndExtent(n, o + 6, n, o); })()`);
    await wait(300);
    // The finger moves the end partway: nothing scrolls yet.
    await run(`getSelection().extend(...at(${middle + sign * 80}))`); await wait(400);
    assert.equal(await top(), before);
    // Above where the Cite button floats: a finger never has to get past it.
    const y = sign > 0 ? room.bottom - 62 : room.top + 62;
    await run(`getSelection().extend(...at(${y}))`);
    const after = await settled();
    assert.ok(sign * (after - before) > 40 && sign * (after - before) < 200, `moved ${after - before}`);
    // The finger moves again where it was: more comes, step by step, well past one screen.
    for (let i = 0; i < 14; i++) {
      assert.ok(await run(`list().contains(document.elementFromPoint(150, ${y}))`), "nothing lies under the finger");
      await run(`getSelection().extend(...at(${y}))`); await settled();
    }
    assert.ok(sign * (await top() - before) > room.bottom - room.top, `${await top() - before}`);
    // Coming back from the edge scrolls nothing.
    const here = await top();
    await run(`getSelection().extend(...at(${middle}))`); await wait(500);
    assert.equal(await top(), here);
    await clear();
  });

  await t.test("a chat at its end stays there while highlighting, and a scroll up lets go of it", async () => {
    await clear();
    await run("list().scrollTop = list().scrollHeight"); await wait(500);
    const gap = () => run("Math.round(list().scrollHeight - list().scrollTop - list().clientHeight)");
    const say = (id, n) => ({ id, channelId: "everything", role: "assistant", source: "chat", content: "New words. ".repeat(30), createdAt: new Date(Date.UTC(2027, 0, 1, 0, 0, n)).toISOString() });
    // The last line lies in the band: nothing is below it to scroll to.
    await run("(() => { const [n, o] = nodeOf('after2', 'After'); getSelection().setBaseAndExtent(n, o, n, o + 2); getSelection().extend(n, o + 7); })()");
    await wait(500);
    await run("getSelection().removeAllRanges()");
    const one = say("n1", 1);
    await run(`show([${JSON.stringify(one)}])`); await wait(1500);
    assert.ok(await gap() <= 1, "still pinned");
    const room = await run("room()");
    await mouse("mousePressed", 100, room.bottom - 150); await mouse("mouseMoved", 140, room.bottom - 190); await mouse("mouseMoved", 140, room.top - 20);
    await wait(700);
    await mouse("mouseReleased", 140, room.top - 20);
    const here = await settled();
    assert.ok(await gap() > 250);
    await run(`show([${JSON.stringify(one)}, ${JSON.stringify(say("n2", 2))}])`); await wait(1500);
    assert.equal(await top(), here, "not pulled to the newest");
    await clear();
    await run("document.querySelector('[aria-label=\"Scroll to latest\"]').click()"); await wait(2000);
    assert.ok(await gap() <= 1, "the arrow still goes there");
  });

  await t.test("a highlight taken up lets go of the end even while the chat grows at every step", async () => {
    await clear();
    await run("list().scrollTop = list().scrollHeight"); await wait(800);
    const room = await run("room()"), before = await top();
    await run(`(() => { const [n, o] = at(${room.bottom - 150}); getSelection().setBaseAndExtent(n, o + 6, n, o); })()`);
    await wait(300);
    await run("void (window.grow = setInterval(() => { const d = document.createElement('div'); d.style.height = '3px'; list().firstElementChild.append(d); }, 4))");
    await run(`getSelection().extend(...at(${room.top + 30}))`);
    await wait(2000);
    await run("clearInterval(window.grow)");
    const after = await settled();
    assert.ok(after < before - 40, `${after} from ${before}`);
    await clear();
    await run("list().scrollTop = list().scrollHeight"); await wait(800);
  });

  await t.test("older messages are not dropped while part of a highlight is in them", async () => {
    await clear();
    for (let i = 0; i < 40 && !await run("Boolean(document.querySelector('[data-cite=old]'))"); i++) { await run("list().scrollTop = 0"); await wait(300); }
    await run("(() => { const [a, i] = nodeOf('old', 'old3 '), [b, j] = nodeOf('after2', 'After'); getSelection().setBaseAndExtent(a, i, b, j + 5); })()");
    const length = (await marked()).length;
    await run("list().scrollTop = list().scrollHeight"); await wait(2500);
    assert.equal((await marked()).length, length);
    assert.ok(await run("Boolean(document.querySelector('[data-cite=old]'))"));
    // Once it is gone they are let go as before, at the next scroll.
    await clear();
    await run("list().scrollTop -= 10"); await wait(100); await run("list().scrollTop = list().scrollHeight");
    await until("!document.querySelector('[data-cite=old]')");
  });
});
