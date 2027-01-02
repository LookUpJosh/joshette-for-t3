import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { findNewLine, lastSeenId, lineCleared, lineScrollTop, openChat } from "../web/src/newLine.ts";
import { clearAway, frameHelper, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const msg = (id, role = "assistant", more = {}) => ({ id, channelId: "everything", role, source: "chat", content: `text ${id}`, createdAt: id, ...more });
const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-newline-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })); return dir; };

test("the line goes before the first message from Zeus after the last one seen, or nowhere", () => {
  const chat = [msg("a"), msg("b", "user"), msg("c"), msg("d", "user"), msg("e"), msg("f")];
  assert.equal(findNewLine(chat, "b"), "c");
  assert.equal(findNewLine(chat, "c"), "e", "the reader's own message is not new");
  assert.equal(findNewLine(chat, "f"), null, "nothing after the last one seen");
  assert.equal(findNewLine(chat, undefined), null, "no saved position, no line");
  assert.equal(findNewLine(chat, "gone"), "a", "a saved position older than the list: all of it is newer");
  assert.equal(findNewLine([msg("a"), msg("b", "user"), msg("c", "user")], "a"), null, "only the reader wrote since");
  assert.equal(findNewLine([msg("a"), msg("b", "assistant", { content: "", streaming: true })], "a"), null, "an empty reply has nothing to show yet");
  assert.equal(findNewLine([msg("a"), msg("b", "assistant", { content: "", cards: [{ id: "c", kind: "artifact_created" }] })], "a"), "b", "a card is something to read");
});

test("sending clears the line, and messages that arrive do not move it", () => {
  const chat = [msg("a"), msg("b"), msg("c")];
  const opened = openChat("everything", chat, "a");
  assert.equal(opened.lineId, "b");
  assert.equal(lineCleared(opened, [...chat, msg("d")]), false, "more from Zeus: the line stays");
  assert.equal(lineCleared(opened, [...chat, msg("d", "user")]), true);
  assert.equal(lineCleared(opened, chat), false);
});

test("a lot to read opens with the line near the top, a little opens at the end", () => {
  const m = { lineTop: 1000, height: 3000, view: 800, padTop: 120, padBottom: 100 };
  assert.equal(lineScrollTop(m), 1000 - 120 - 12);
  assert.equal(lineScrollTop({ ...m, lineTop: 2400 }), null, "500 px after the line fits in 580 px of room");
  assert.equal(lineScrollTop({ ...m, lineTop: 2300 }), 2300 - 132, "600 px after it does not");
});

test("the scroll position stays inside the chat", () => {
  assert.equal(lineScrollTop({ lineTop: 1300, height: 2000, view: 800, padTop: 120, padBottom: 100 }), 1168);
  assert.equal(lineScrollTop({ lineTop: 1700, height: 2000, view: 800, padTop: 120, padBottom: 100 }), null);
  assert.equal(lineScrollTop({ lineTop: 300, height: 700, view: 500, padTop: 480, padBottom: 10 }), 0, "never above the start");
  assert.equal(lineScrollTop({ lineTop: 40, height: 5000, view: 800, padTop: 120, padBottom: 100 }), 0);
});

test("only what was really on screen counts as read", () => {
  const rows = [{ id: "a", bottom: 100 }, { id: "b", bottom: 500 }, { id: "c", bottom: 900 }, { id: "d", bottom: 1300, streaming: true }];
  assert.equal(lastSeenId(rows, 600, false), "b");
  assert.equal(lastSeenId(rows, 600, true), "c", "at the end, all but an unfinished reply");
  assert.equal(lastSeenId(rows, 50, false), null);
});

test("the saved read position moves forward only, is kept and ignores unknown messages", (t) => {
  const dir = folder(t), store = new DuetStore(dir);
  store.getState().messagesByChannel.everything.length = 0;
  const ids = ["a", "b", "c", "d"].map((x) => store.addMessage({ ...msg(x), id: x }).id);
  assert.equal(store.setLastRead("everything", "b"), true);
  assert.equal(store.setLastRead("everything", "a"), false, "never back");
  assert.equal(store.setLastRead("everything", "b"), false, "no change");
  assert.equal(store.setLastRead("everything", "nope"), false);
  assert.equal(store.setLastRead("nowhere", "a"), false);
  assert.equal(store.setLastRead("everything", ids[3]), true);
  store.flush();
  const again = new DuetStore(dir);
  assert.equal(again.getState().channels.find((c) => c.id === "everything").lastReadMessageId, "d", "kept across a restart");
  assert.equal(new DuetStore(folder(t)).getState().channels.find((c) => c.id === "everything").lastReadMessageId, undefined, "a fresh one has none");
});

test("a position that has slid out of the live list never blocks a newer one", (t) => {
  const store = new DuetStore(folder(t));
  const list = store.getState().messagesByChannel.everything;
  list.length = 0;
  store.addMessage({ ...msg("x"), id: "x" });
  store.setLastRead("everything", "x");
  list.length = 0;
  store.addMessage({ ...msg("y"), id: "y" });
  assert.equal(store.setLastRead("everything", "y"), true);
});

test("every device hears of a new read position, and a repeat says nothing", (t) => {
  const store = new DuetStore(folder(t)), service = new DuetService(store);
  store.getState().messagesByChannel.everything.length = 0;
  for (const id of ["a", "b"]) store.addMessage({ ...msg(id), id });
  const heard = [];
  service.activeSseClients = 1;
  service.emit = (e) => heard.push(e);
  service.markRead("everything", "b");
  service.markRead("everything", "b");
  service.markRead("everything", "a");
  const snaps = heard.filter((e) => e.type === "snapshot");
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].payload.channels.find((c) => c.id === "everything").lastReadMessageId, "b");
});

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));

// The real hooks and the real line, in a real browser. Rows are 300 px; the chat is 600 px high.
const page = `
${frameHelper}
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useFollowLatest } from "./followLatest";
import { useNewLine } from "./newLine";
import { NewLine } from "./components/NewLine";
const posts = [];
window.fetch = async (url, init) => { posts.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); };
let set;
function Chat() {
  const ref = useRef(null);
  const [s, setS] = useState({ channel: "init", live: [], marker: undefined });
  set = setS;
  const { followingRef, away, onScroll } = useFollowLatest(ref, s.channel);
  const { lineId } = useNewLine(ref, followingRef, s.channel, s.live, s.marker);
  return <div ref={ref} id="list" onScroll={onScroll} style={{ height: 600, overflowY: "auto", paddingTop: 80, paddingBottom: 100, boxSizing: "border-box" }}>
    <div id="rows">{s.live.flatMap(m => [lineId === m.id ? <NewLine key="line" /> : null, <div key={m.id} data-msg={m.id} style={{ height: 300 }}>{m.id}</div>])}</div>
    <i id="away">{String(away)}</i>
  </div>;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const make = (n, user = []) => Array.from({ length: n }, (_, i) => ({ id: "m" + i, role: user.includes(i) ? "user" : "assistant", content: "x", createdAt: "" + i }));
window.run = async () => {
  await drawn(30);
  createRoot(document.getElementById("root")).render(<Chat />);
  await wait(100); await drawn();
  const list = document.getElementById("list"), out = {};
  const line = () => document.querySelector("[data-new-line]");
  const gap = () => Math.round(list.scrollHeight - list.scrollTop - list.clientHeight);
  const lineAt = () => line() && Math.round(line().getBoundingClientRect().top - list.getBoundingClientRect().top);
  // A lot to read: ten messages, the reader saw the second.
  posts.length = 0;
  set({ channel: "a", live: make(10), marker: "m1" }); await wait(500); await drawn();
  out.manyLineAt = lineAt(); out.manyAway = document.getElementById("away").textContent;
  out.manyWords = line().textContent;
  // More arrives while open: the line stays.
  const before = out.manyLineAt;
  set({ channel: "a", live: make(12), marker: "m1" }); await wait(400); await drawn();
  out.stays = lineAt() === before && line().nextElementSibling.dataset.msg;
  // The reader sends something: gone.
  set({ channel: "a", live: [...make(12), { id: "mine", role: "user", content: "hi", createdAt: "z" }], marker: "m1" }); await wait(300);
  out.cleared = line() === null;
  // The reader scrolls down to the end: it is saved how far they got, and only forward.
  list.scrollTop = list.scrollHeight; await wait(1200);
  out.savedAtEnd = posts.at(-1) && posts.at(-1).messageId;
  out.postsForward = posts.map(p => p.messageId);
  // A little to read: three messages, the reader saw the second, so one is new. The chat opens at its end with the line in view.
  set({ channel: "b", live: make(3), marker: "m1" }); await wait(500); await drawn();
  out.fewGap = gap(); out.fewLineVisible = lineAt() !== null && lineAt() >= 0;
  // Nothing new: no line.
  set({ channel: "c", live: make(6), marker: "m5" }); await wait(400); await drawn();
  out.noneLine = line() === null; out.noneGap = gap();
  // From one chat with a line to another with one: sending clears that one too.
  set({ channel: "d", live: make(4), marker: "m1" }); await wait(300);
  const others = make(4).map(m => ({ ...m, id: "o" + m.id, role: m.id === "m0" ? "user" : m.role }));
  set({ channel: "e", live: others, marker: "om1" }); await wait(300);
  out.otherLine = line() !== null;
  set({ channel: "e", live: [...others, { id: "mine2", role: "user", content: "hi", createdAt: "z" }], marker: "om1" }); await wait(300);
  out.otherCleared = line() === null;
  // Coming back to a chat opens it again: the saved position is now at its end.
  set({ channel: "a", live: make(10), marker: "m9" }); await wait(400);
  out.reopenedNoLine = line() === null;
  return out;
};`;

test("the line opens near the top with a lot to read, at the end with a little, stays put and clears on sending", { skip: !browser && "no Edge or Chrome", timeout: 60_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-newline-page-"));
  const js = (await build({ stdin: { contents: page, resolveDir: "web/src", loader: "tsx" }, bundle: true, write: false, format: "iife",
    define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
    "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise((r) => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
    proc.kill();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.url.endsWith("p.html"));
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const call = (id, method, params) => new Promise((resolve) => {
    ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id === id) resolve(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call(3, "Emulation.setFocusEmulationEnabled", { enabled: true });
  await call(4, "Page.bringToFront");
  // The page is big; wait for it to finish loading, more so when many browsers run at once.
  for (let i = 0; i < 150; i++) {
    const { result: loaded } = await call(100 + i, "Runtime.evaluate", { expression: "typeof run", returnByValue: true });
    if (loaded.value === "function") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const { result, exceptionDetails } = await call(2, "Runtime.evaluate", { expression: "run()", awaitPromise: true, returnByValue: true });
  assert.ok(!exceptionDetails, JSON.stringify(exceptionDetails?.exception?.description ?? exceptionDetails));
  const r = result.value;
  // 80 px of padding at the top, plus 12 px of room.
  assert.ok(Math.abs(r.manyLineAt - 92) <= 3, `line at ${JSON.stringify(r)}`);
  assert.equal(r.manyAway, "true", "the jump-to-latest arrow is there");
  assert.match(r.manyWords, /New messages\s*New/);
  assert.equal(r.stays, "m2", "the line stays before the same message while more arrives");
  assert.equal(r.cleared, true);
  assert.equal(r.savedAtEnd, "mine", "the newest message is saved at the end");
  const order = [...Array.from({ length: 12 }, (_, i) => "m" + i), "mine"];
  assert.deepEqual(r.postsForward, [...r.postsForward].sort((a, b) => order.indexOf(a) - order.indexOf(b)), "only forward");
  assert.ok(r.postsForward.length >= 1);
  assert.ok(r.fewGap <= 2, `opened ${r.fewGap}px short of the end`);
  assert.equal(r.fewLineVisible, true);
  assert.equal(r.noneLine, true);
  assert.ok(r.noneGap <= 2);
  assert.equal(r.reopenedNoLine, true);
  assert.equal(r.otherLine, true);
  assert.equal(r.otherCleared, true, "sending clears the line also after coming from another chat with one");
});
