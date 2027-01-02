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
import { clearAway, frameHelper, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

// The "New" line when an app that stayed open comes back, as on a phone: while it was away nothing reached it, and what
// it missed comes with the first answer of the new stream. See docs/new-line.md.

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));

// The real app at the size of an iPhone. Only the server, the clock and "hidden" are fake.
const page = `
${frameHelper}
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const end = performance.now() + ms; performance.now() < end;) { if (f()) return true; await wait(30); } return false; };
const json = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
let ahead = 0, hidden = false;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + ahead;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });

// What the server has.
let chat = [], marker, n = 0, auto = true, streams = [], reads = [];
const at = () => new Date(Date.now()).toISOString();
const words = "An invented update about the garden shed and the paint for it. ";
const zeus = (more = {}) => { const m = { id: "m" + ++n, channelId: "everything", role: "assistant", source: "chat", content: words.repeat(6) + "#" + n, createdAt: at(), ...more }; chat = [...chat, m]; return m.id; };
const mine = (more = {}) => zeus({ role: "user", content: "An invented question " + n, deliveryStatus: "seen", ...more });
const finished = () => zeus({ source: "proactive", content: "Finished: Shed", cards: [{ id: "c" + n, kind: "session_event", title: "Finished: Shed " + n, body: "Painted it.", status: "completed", threadId: "t" + n, createdAt: at() }] });
const state = () => ({ ...SNAPSHOT, channels: SNAPSHOT.channels.map(c => c.id === "everything" ? { ...c, lastReadMessageId: marker } : c), messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: chat } });
window.fetch = async (url, init) => {
  const where = String(url).split("?")[0];
  if (where === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (where === "/api/snapshot" || where === "/api/sync") return json(state());
  if (where === "/api/channels/everything/read") { const id = JSON.parse(init.body ?? "{}").messageId; if (id) { reads.push(id); if (chat.findIndex(m => m.id === id) > chat.findIndex(m => m.id === marker)) marker = id; if (auto) tell(); } return json({}); }
  if (where === "/api/chat") { const { content, clientMessageId, clientId } = JSON.parse(init.body); mine({ content, clientId: clientMessageId ?? clientId }); if (auto) setTimeout(arrive, 0); return json({ accepted: true }); }
  return json({});
};
window.EventSource = class extends EventTarget {
  static OPEN = 1; static CLOSED = 2; readyState = 1;
  constructor() { super(); streams.push(this); if (auto) setTimeout(() => tell(this), 0); }
  close() { this.readyState = 2; }
};
const tell = (s = streams.at(-1)) => s && s.readyState === 1 && s.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(state()) }));
const arrive = () => streams.at(-1).dispatchEvent(new MessageEvent("message", { data: JSON.stringify(chat.at(-1)) }));
const same = () => streams.at(-1).dispatchEvent(new MessageEvent("snapshot_same", { data: "{}" }));

let root;
const line = () => document.querySelector("[data-new-line]");
const list = () => { let el = document.querySelector("[data-msg]"); while (getComputedStyle(el).overflowY !== "auto") el = el.parentElement; return el; };
/** The message the line stands before, or the summary under it, or null. */
const before = () => { let el = line()?.nextElementSibling; while (el && !el.dataset.msg && !el.querySelector("[data-msg]") && !el.hasAttribute("data-return-summary")) el = el.nextElementSibling; return !line() ? null : el?.dataset.msg ?? el?.querySelector("[data-msg]")?.dataset.msg ?? "summary"; };
const lineY = () => line() && Math.round(line().getBoundingClientRect().top);
const gap = () => Math.round(list().scrollHeight - list().scrollTop - list().clientHeight);
/** The app, open at the end of a chat that has been read. */
const start = async (count = 8) => {
  root?.unmount(); chat = []; streams = []; reads = []; auto = true; hidden = false;
  ahead += 3600_000;
  for (let i = 0; i < count; i++) i % 3 === 1 ? mine() : zeus();
  marker = chat.at(-1).id;
  root = createRoot(document.getElementById("root")); root.render(<App />);
  await until(() => document.querySelector("[data-msg=" + CSS.escape(marker) + "]")); await wait(900); await drawn();
};
/** Away for some minutes. Nothing gets through meanwhile, and on return not until the test says so. */
const leave = async () => { auto = false; hidden = true; document.dispatchEvent(new Event("visibilitychange")); await wait(50); };
const comeBack = async (minutes = 20) => { ahead += minutes * 60_000; const had = streams.length; hidden = false; document.dispatchEvent(new Event("visibilitychange")); await until(() => streams.length > had); };
const send = async text => {
  const box = document.querySelector("textarea.duet-composer-input");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true })); await wait(60);
  document.querySelector('button[aria-label="Send"]').click(); await wait(300);
};
const cases = {
  async freshOpen() {
    await start(); root.unmount(); ahead += 600_000;
    const first = zeus(); zeus(); zeus();
    root = createRoot(document.getElementById("root")); root.render(<App />); await until(line);
    return [before(), first];
  },
  async afterReturn() {
    await start(); await leave(); const first = zeus(); zeus(); zeus(); await comeBack();
    await wait(200); tell(); await until(line, 1500); const placed = before(), y = lineY(); auto = true;
    zeus(); arrive(); await wait(900); tell(); await wait(300);
    const stays = before(); await send("An invented answer");
    return [placed, first, stays, y, line() === null];
  },
  async slowReturn() {
    await start(); await leave(); const first = zeus(); zeus(); zeus(); await comeBack();
    await wait(1800); const early = [...reads]; tell(); auto = true; await until(line, 1500); await wait(1200);
    return [before(), first, early];
  },
  async oneShort() {
    await start(); await leave(); const first = zeus({ content: "Done." }); await comeBack(); await wait(100); tell(); auto = true; await until(line, 1500); await wait(1000);
    return [before(), first, gap(), marker];
  },
  async nothingNew() {
    await start(); await leave(); await comeBack(); await wait(100); same(); auto = true; await wait(900);
    const none = line() === null; zeus(); arrive(); await wait(900);
    return [none, line() === null, gap()];
  },
  async readElsewhere() {
    await start(); await leave(); zeus(); zeus(); marker = chat.at(-1).id; await comeBack(); await wait(100); tell(); auto = true; await wait(900);
    return [line() === null];
  },
  // The first arrived just before the phone fell asleep, and was read on the computer together with what came after it.
  async partReadElsewhere() {
    await start(); await leave(); zeus(); arrive(); await wait(100); zeus(); marker = chat.at(-1).id; const first = zeus(); zeus(); await comeBack(); await wait(1000); tell(); auto = true; await wait(900);
    return [before(), first];
  },
  async arrivedWhileHidden() {
    await start(); await leave(); const first = zeus(); arrive(); await wait(100); zeus(); await comeBack(); await wait(1800); tell(); auto = true; await wait(900);
    return [before(), first];
  },
  async sentBeforeTheRest() {
    await start(); await leave(); zeus(); zeus(); await comeBack(); await wait(50); await send("Sent at once"); tell(); auto = true; await wait(900);
    return [line() === null];
  },
  async wroteElsewhere() {
    await start(); await leave(); ahead += 120_000; mine(); marker = chat.at(-1).id; const first = zeus(); await comeBack(); await wait(100); tell(); auto = true; await until(line, 1500);
    return [before(), first];
  },
  async folded() {
    await start(); finished(); finished(); marker = chat.at(-1).id; tell(); await wait(900);
    await leave(); finished(); finished(); finished(); finished(); await comeBack(10); await wait(100); tell(); auto = true; await until(line, 1500);
    return [Boolean(line())];
  },
  async checkIn() {
    await start(); await leave(); const first = zeus(); await comeBack(); await wait(100); tell(); auto = true; await until(line, 1500);
    zeus({ source: "checkin" }); arrive(); await wait(500);
    return [before(), first];
  },
  async scrolling() {
    await start(20); await leave(); const first = zeus(); zeus(); zeus(); await comeBack();
    const l = list(); l.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -900 })); l.scrollTop -= 900; await wait(300);
    const at = l.scrollTop; tell(); auto = true; await until(line, 1500); await wait(500);
    return [before(), first, Math.abs(l.scrollTop - at)];
  },
  async twice() {
    await start(); await leave(); zeus(); zeus(); await comeBack(); await wait(100); tell(); auto = true; await until(line, 1500);
    list().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 900 })); list().scrollTop = list().scrollHeight; await wait(1000);
    await leave(); const first = zeus(); zeus(); await comeBack(); await wait(100); tell(); auto = true; await wait(900);
    return [before(), first];
  },
  // Came in just before the phone slept and is still unread; a message from another device is in the same answer.
  async hiddenAndWroteElsewhere() {
    await start(); await leave(); const first = zeus(); arrive(); await wait(100); ahead += 60_000; mine(); zeus(); await comeBack(); await wait(500); tell(); auto = true; await wait(900);
    return [before(), first];
  },
  async fromTasks() {
    const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(200); };
    await start(); await nav("Tasks"); await leave(); const first = zeus(); zeus(); await comeBack(); await nav("Chat"); tell(); auto = true; await until(line, 1500);
    return [before(), first];
  },
  // The stream itself does not answer, so the page asks for the state in another way.
  async streamSilent() {
    await start(); await leave(); const first = zeus(); await comeBack(); await wait(100); streams.at(-1).readyState = 0; streams.at(-1).onerror?.(new Event("error")); await until(line, 1500);
    return [before(), first];
  },
  // An alert opens the chat after less than a minute: it was on another screen, so this is opening it.
  async alertAfterShort() {
    const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(200); };
    await start(); await nav("Tasks"); await leave(); const first = zeus(); zeus(); await comeBack(0.5); await nav("Chat"); await wait(900); const early = [...reads]; tell(); auto = true; await until(line, 1500);
    return [before(), first, early];
  },
  // Read to the end before the answer, and the answer brings more than fits.
  async readOnThenMore() {
    await start(); await leave(); for (let i = 0; i < 8; i++) { zeus(); arrive(); } await wait(200); await comeBack(); await wait(300);
    list().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 900 })); list().scrollTop = list().scrollHeight; await wait(300);
    const first = zeus(); for (let i = 0; i < 8; i++) zeus(); tell(); auto = true; await wait(1500);
    return [before(), first, lineY(), marker === chat.at(-1).id];
  },
  async shortLook() {
    await start(); await leave(); zeus(); await comeBack(0.5); await wait(100); tell(); auto = true; await wait(900);
    return [line() === null];
  },
};
window.run = async () => { await drawn(30); const out = {}; for (const [name, go] of Object.entries(cases)) { try { out[name] = await go(); } catch (e) { out[name] = ["threw " + (e?.stack ?? e)]; } } return out; };`;

test("the New line when an app that stayed open comes back", { skip: !browser && "no Edge or Chrome", timeout: 180_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-newline-return-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const snapshot = { ...service.getSnapshot(), connected: true };
  delete snapshot.made;
  await buildStyles({ configFile: "web/vite.config.ts", logLevel: "silent", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const css = fs.readdirSync(path.join(dir, "web", "assets")).filter((f) => f.endsWith(".css")).map((f) => fs.readFileSync(path.join(dir, "web", "assets", f), "utf8")).join("\n");
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", loader: { ".svg": "dataurl", ".png": "dataurl" }, external: ["*.css"],
    define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--allow-file-access-from-files", "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise((r) => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9999, method: "Browser.close" }));
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
    proc.kill();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 150 && !target; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.url.endsWith("p.html"));
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const call = (method, params = {}) => new Promise((resolve) => {
    const my = ++id;
    ws.addEventListener("message", function on(e) { const m = JSON.parse(e.data); if (m.id === my) { ws.removeEventListener("message", on); resolve(m.result); } });
    ws.send(JSON.stringify({ id: my, method, params }));
  });
  await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  let answer;
  while (!answer) answer = await call("Runtime.evaluate", { expression: "(async () => { while (!window.run) await new Promise(r => setTimeout(r, 50)); return run(); })()", awaitPromise: true, returnByValue: true });
  assert.equal(answer.exceptionDetails, undefined, answer.exceptionDetails?.exception?.description);
  const r = answer.result.value;
  const check = (name, what, fn) => t.test(what, () => fn(r[name]));

  await check("freshOpen", "a fresh open: before the first unread message", ([at, first]) => assert.equal(at, first));
  await check("afterReturn", "back after a while, the missed messages come just after: the line is there, near the top, stays, and goes on sending", ([at, first, stays, y, gone]) => {
    assert.equal(at, first);
    assert.ok(y > 40 && y < 200, `the line is ${y} px from the top`);
    assert.equal(stays, first, "more arrived and it stayed");
    assert.equal(gone, true, "sending clears it");
  });
  await check("slowReturn", "a slow connection: the line comes with the messages, and nothing was saved as read before", ([at, first, early]) => {
    assert.equal(at, first);
    assert.deepEqual(early, []);
  });
  await check("oneShort", "one short message: the line is above it, the chat is at its end, and the message is saved as read", ([at, first, gap, marker]) => {
    assert.equal(at, first);
    assert.ok(gap <= 2, `${gap} px from the end`);
    assert.equal(marker, first);
  });
  await check("nothingNew", "nothing new: no line, and none for what arrives while looking", (x) => { assert.deepEqual(x.slice(0, 2), [true, true]); assert.ok(x[2] <= 2); });
  await check("readElsewhere", "all of it read on another device: no line", (x) => assert.deepEqual(x, [true]));
  await check("partReadElsewhere", "part of it read on another device: before the first one still unread", ([at, first]) => assert.equal(at, first));
  await check("arrivedWhileHidden", "what came in while the app was hidden counts as well", ([at, first]) => assert.equal(at, first));
  await check("sentBeforeTheRest", "sent before the missed messages were in: no line", (x) => assert.deepEqual(x, [true]));
  await check("wroteElsewhere", "a message written on another device meanwhile does not keep the line away", ([at, first]) => assert.equal(at, first));
  await check("folded", "finished cards that fold together do not hide it", (x) => assert.deepEqual(x, [true]));
  await check("checkIn", "a check-in does not clear it", ([at, first]) => assert.equal(at, first));
  await check("scrolling", "someone already scrolling is not moved", ([at, first, moved]) => { assert.equal(at, first); assert.ok(moved <= 1, `moved ${moved} px`); });
  await check("twice", "away a second time: the line moves to the new place", ([at, first]) => assert.equal(at, first));
  await check("hiddenAndWroteElsewhere", "a message from another device in the same answer does not clear a line that was there already", ([at, first]) => assert.equal(at, first));
  await check("fromTasks", "back on another screen, and the chat opened before the missed messages are in", ([at, first]) => assert.equal(at, first));
  await check("streamSilent", "the missed messages come without the stream", ([at, first]) => assert.equal(at, first));
  await check("alertAfterShort", "the chat opened from another screen after half a minute away", ([at, first, early]) => { assert.equal(at, first); assert.deepEqual(early, []); });
  await check("readOnThenMore", "someone who read to the end before the rest came goes to the first of the rest", ([at, first, y, all]) => { assert.equal(at, first); assert.ok(y > 40 && y < 200, `${y} px`); assert.equal(all, false); });
  await check("shortLook", "away for half a minute is not being away", (x) => assert.deepEqual(x, [true]));
});
