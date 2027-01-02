import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { DuetStore } from "../server/src/store/db.ts";
import { LIVE_MESSAGES, MessageHistory, PAGE, searchMessages } from "../server/src/store/history.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { channelItems } from "../server/src/duet/contextBuilder.ts";
import { KeptRows, mergeMessages, slidOff } from "../web/src/olderMessages.ts";
import { clearAway, frameHelper, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const root = process.cwd();
const at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
const msg = (i, more = {}) => ({ id: `m${i}`, channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `message ${i}`, createdAt: at(i), ...more });
const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-history-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })); return dir; };
const live = (store) => store.getState().messagesByChannel.everything;

test("nothing is lost when the live list is full, and pages have no gaps or repeats", (t) => {
  const dir = folder(t), store = new DuetStore(dir), service = new DuetService(store);
  live(store).length = 0;
  store.addMessage(msg(0, { cards: [{ id: "c", kind: "t3_question", title: "Which?", status: "pending" }] }));
  store.addMessage(msg(1, { streaming: true }));
  for (let i = 2; i < 700; i++) store.addMessage(msg(i));
  assert.equal(live(store).length, LIVE_MESSAGES + 2);
  assert.deepEqual(live(store).slice(0, 3).map((m) => m.id), ["m0", "m1", "m450"], "an open question and an unfinished reply stay");
  let before, got = [], rounds = 0;
  for (;;) {
    const page = service.olderMessages("everything", before);
    assert.ok(page.messages.length <= PAGE);
    got = [...page.messages, ...got];
    before = got[0].id;
    if (!page.more || ++rounds > 50) break;
  }
  assert.deepEqual(got.map((m) => m.id), Array.from({ length: 448 }, (_, i) => `m${i + 2}`));
  store.flush();
  const again = new DuetStore(dir);
  assert.equal(live(again).length + again.history.all("everything").length, 700, "all are there after a restart");
});

test("if the history cannot be written, the messages stay where they are", (t) => {
  const store = new DuetStore(folder(t));
  live(store).length = 0;
  store.history.add = () => { throw new Error("disk full"); };
  const said = console.error; console.error = () => {};
  t.after(() => { console.error = said; });
  for (let i = 0; i < 260; i++) store.addMessage(msg(i));
  store.flush();
  assert.equal(live(store).length, 260);
});

test("a line cut off by a crash loses only itself, and a repeated message shows once", (t) => {
  const dir = folder(t), h = new MessageHistory(dir);
  h.add("everything", [msg(1), msg(2)]);
  fs.appendFileSync(path.join(dir, "history", "everything.jsonl"), '{"id":"m3","crea');
  h.add("everything", [msg(4), msg(2, { content: "newer" })]);
  assert.deepEqual(new MessageHistory(dir).all("everything").map((m) => m.id), ["m1", "m2", "m4"]);
  assert.equal(h.all("everything")[1].content, "newer");
});

test("what is added after a long history was read is there without reading it again, in order", (t) => {
  const dir = folder(t), h = new MessageHistory(dir), ids = () => h.all("everything").map((m) => m.id);
  h.add("everything", [msg(1), msg(2)]);
  assert.deepEqual(ids(), ["m1", "m2"]);
  const read = fs.readFileSync; let reads = 0;
  fs.readFileSync = (...a) => { reads++; return read(...a); };
  t.after(() => { fs.readFileSync = read; });
  h.add("everything", [msg(4), msg(5)]);
  assert.deepEqual(ids(), ["m1", "m2", "m4", "m5"]);
  assert.equal(reads, 0);
  // An older one, and a newer copy of one, need the whole file.
  h.add("everything", [msg(3)]); h.add("everything", [msg(2, { content: "newer" })]);
  assert.deepEqual(ids(), ["m1", "m2", "m3", "m4", "m5"]);
  assert.equal(h.all("everything")[1].content, "newer");
  // Another program wrote to it.
  fs.appendFileSync(path.join(dir, "history", "everything.jsonl"), JSON.stringify(msg(9)) + "\n");
  h.add("everything", [msg(10)]);
  assert.deepEqual(ids().slice(-2), ["m9", "m10"]);
});

test("a copy of state.json is kept once before anything moves", (t) => {
  const dir = folder(t), copy = path.join(dir, "state.before-history.json");
  const first = new DuetStore(dir); first.flush();
  assert.ok(!fs.existsSync(copy));
  const original = fs.readFileSync(path.join(dir, "state.json"), "utf8");
  const second = new DuetStore(dir);
  assert.equal(fs.readFileSync(copy, "utf8"), original);
  second.addMessage(msg(1)); second.flush();
  new DuetStore(dir);
  assert.equal(fs.readFileSync(copy, "utf8"), original);
});

test("a reaction on an old message is kept", (t) => {
  const dir = folder(t), store = new DuetStore(dir), service = new DuetService(store);
  live(store).length = 0;
  for (let i = 0; i < 300; i++) store.addMessage(msg(i));
  service.react("m3", "🎉", true);
  assert.equal(new DuetStore(dir).findMessage("m3").message.reactions[0].emoji, "🎉");
  assert.ok(!live(store).some((m) => m.id === "m3"));
});

test("search finds old words, best and newest first, and stays short", () => {
  const list = [msg(1, { content: "We picked the blue tiles for the kitchen." }), msg(2, { content: "Kitchen paint?" }), msg(3, { content: `${"x ".repeat(3000)} kitchen tile order ${"y ".repeat(3000)}` })];
  const hits = searchMessages(list, "what did we say about the kitchen tiles");
  assert.deepEqual(hits.map((h) => h.message.id), ["m3", "m1", "m2"]);
  assert.ok(hits.every((h) => h.excerpt.length < 340) && /kitchen tile order/.test(hits[0].excerpt));
  assert.deepEqual(searchMessages(list, "bicycle"), []);
});

test("the search command reads both the live chat and the history", (t) => {
  const dir = folder(t), store = new DuetStore(dir);
  live(store).length = 0;
  store.addMessage(msg(0, { content: "The boiler code is on the green label." }));
  for (let i = 1; i < 300; i++) store.addMessage(msg(i));
  store.flush();
  const before = fs.readFileSync(path.join(dir, "state.json"), "utf8");
  const run = (...args) => execFileSync(process.execPath, ["--import", "tsx", path.join(root, "server/src/lookup.ts"), dir, ...args], { encoding: "utf8" });
  const found = run("search", "boiler label");
  assert.match(found, /User \(m0\): The boiler code/);
  assert.match(run("around", "m0"), /message 3/);
  assert.match(run("search", "submarine"), /Nothing found/);
  assert.equal(fs.readFileSync(path.join(dir, "state.json"), "utf8"), before);
});

test("tasks and notes belong to their channel", (t) => {
  const store = new DuetStore(folder(t));
  const garden = store.createChannel({ name: "garden" });
  const mine = store.addLoop({ title: "Buy seeds", channelId: garden.id }), shared = store.addLoop({ title: "Call the bank" });
  const { channels } = store.getState();
  const see = (id) => channelItems(id, [], store.getState().loops.filter((l) => [mine.id, shared.id].includes(l.id)), channels).loops.map((l) => l.title);
  assert.deepEqual(see(garden.id), ["Buy seeds", "Call the bank"]);
  assert.deepEqual(see("everything").sort(), ["Buy seeds (#garden)", "Call the bank"]);
  assert.deepEqual(see("other"), ["Call the bank"]);
  store.deleteChannel(garden.id);
  assert.ok(store.getState().loops.some((l) => l.title === "Buy seeds" && !l.channelId), "deleting a channel keeps its tasks");
  store.flush();
});

test("merging keeps one of each, and only messages that slid off the start are kept", () => {
  const all = Array.from({ length: 260 }, (_, i) => msg(i));
  assert.deepEqual(mergeMessages([msg(1), msg(2, { content: "old" })], [msg(2), msg(3)]).map((m) => m.content), ["message 1", "message 2", "message 3"]);
  assert.deepEqual(slidOff(all, [...all.slice(3), msg(260)]).map((m) => m.id), ["m0", "m1", "m2"]);
  assert.deepEqual(slidOff(all, all.filter((m) => m.id !== "m258")), [], "one withdrawn near the end stays gone");
  assert.deepEqual(slidOff(all.slice(0, 50), all.slice(5, 50)), []);
});

test("an older row is drawn again only when something it shows changes", () => {
  const rows = new KeptRows(), m = msg(1); let drawn = 0;
  const draw = () => ++drawn;
  rows.row(m, draw, [false, "a"]); rows.row(m, draw, [false, "a"]);
  assert.equal(drawn, 1);
  rows.row(m, draw, [true, "a"]); rows.row({ ...m }, draw, [true, "a"]);
  assert.equal(drawn, 3);
  rows.row(m, draw, false); rows.row(m, draw, false);
  assert.equal(drawn, 5);
});

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));

// A chat box with the two real hooks. Like Safari, this page does not hold the reader's place by itself.
const page = `
${frameHelper}
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useFollowLatest } from "./followLatest";
import { useOlderMessages } from "./olderMessages";
const wait = ms => new Promise(r => setTimeout(r, ms));
Object.defineProperty(document, "hidden", { get: () => false });
const msg = i => ({ id: "m" + i, channelId: "everything", role: "user", content: "message " + i, createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString() });
const range = (a, b) => Array.from({ length: b - a }, (_, i) => msg(a + i));
let asked = [], fail = false, setLive;
window.fetch = async url => {
  const q = new URL(url, "http://x").searchParams, num = k => q.get(k) && +q.get(k).slice(1), near = q.get("around") ?? q.get("after");
  // As the server answers: the page before a message, the ones around it, or the ones after it.
  const at = num("around") ?? num("after"), end = near ? Math.min(1000, at + 41) : num("before") ?? 1000, start = q.get("after") ? at + 1 : Math.max(0, near ? at - 40 : end - 40);
  asked.push(end); await wait(30);
  if (fail) return new Response("{}", { status: 500 });
  const page = near && !(at < 1000) ? { messages: [], more: false, newer: false } : { messages: range(start, end), more: start > 0, newer: end < 1000 };
  return new Response(JSON.stringify(page), { status: 200, headers: { "content-type": "application/json" } });
};
let top;
// Read the first commit before the next batch can replace it.
const mount = async () => {
  await drawn(30);
  return new Promise(resolve => createRoot(document.getElementById("root")).render(<Chat mounted={resolve} />));
};
const Chat = ({ mounted }) => {
  React.useLayoutEffect(() => { mounted(document.querySelectorAll("[data-msg]").length); }, []);
  const box = React.useRef(null), [live, set] = React.useState(() => range(1000, 1250)); setLive = set;
  const f = useFollowLatest(box, "everything"), h = useOlderMessages(box, "everything", live, f.followingRef); top = h.top; window.find = h.find; window.following = f.followingRef;
  return <div ref={box} id="box" onScroll={() => { f.onScroll(); h.onScroll(); }}><div>{h.messages.map(m => <div key={m.id} data-msg={m.id} style={{ height: 40 + (+m.id.slice(1) * 37) % 160 }}>{m.content}</div>)}</div></div>;
};
window.old = async () => {
  const card = { ...msg(955), apart: true }; await mount(); await wait(100); flushSync(() => setLive(l => [card, ...l])); await wait(1200);
  const box = document.getElementById("box"), ids = () => [...box.querySelectorAll("[data-msg]")].map(e => +e.dataset.msg.slice(1)), out = { first: ids()[0] };
  for (let i = 0; i < 30 && ids()[0] > 900; i++) { box.scrollTop = 60; await wait(200); }
  return { ...out, reached: ids()[0] <= 900, once: ids().filter(i => i === 955).length, inOrder: ids().every((x, i, l) => !i || x === l[i - 1] + 1) };
};
// A card from long ago that still waits, found by the search: the chat opens around it, and scrolling goes on from there.
window.waits = async () => {
  const card = { ...msg(405), apart: true, content: "waits" }; await mount(); await wait(100); flushSync(() => setLive(l => [card, ...l])); await wait(1200);
  const box = document.getElementById("box"), ids = () => [...box.querySelectorAll("[data-msg]")].map(e => +e.dataset.msg.slice(1)), steady = l => l.every((x, i) => !i || x === l[i - 1] + 1);
  window.following.current = false; const found = await window.find("m405"), around = [ids()[0], ids().at(-1)], once = ids().filter(i => i === 405).length, live = box.querySelector('[data-msg="m405"]').textContent;
  for (let i = 0; i < 30 && ids()[0] > 300; i++) { box.scrollTop = 60; await wait(200); }
  for (let i = 0; i < 30 && ids().at(-1) < 500; i++) { box.scrollTop = box.scrollHeight; await wait(200); }
  return { found, around, once, live, both: ids()[0] <= 300 && ids().at(-1) >= 500 && steady(ids()) };
};
window.run = async () => {
  const out = {}; out.newestFirst = await mount();
  for (let i = 0; i < 60 && document.querySelectorAll("[data-msg]").length < 250; i++) await wait(50); await wait(200); await drawn();
  const box = document.getElementById("box"), ids = () => [...box.querySelectorAll("[data-msg]")].map(e => +e.dataset.msg.slice(1));
  const place = () => { const e = [...box.querySelectorAll("[data-msg]")].find(e => e.getBoundingClientRect().bottom > 0); return e.dataset.msg + "@" + Math.round(e.getBoundingClientRect().top); };
  const until = async f => { for (let i = 0; i < 100 && !f(); i++) await wait(50); await wait(60); };
  const steady = l => l.every((x, i) => !i || x === l[i - 1] + 1);
  out.quietAtStart = asked.length;
  box.scrollTop = 1200; await wait(20); const was = place(); await until(() => ids()[0] === 960);
  out.firstPage = ids()[0]; out.held = place() === was || [was, place()];
  const slid = place(); flushSync(() => setLive(l => [...l.slice(1), msg(1250)])); await wait(50);
  out.slideHeld = place() === slid && steady(ids());
  fail = true; box.scrollTop = 300; await until(() => top === "failed"); out.failed = top; const n = asked.length; box.scrollTop = 250; await wait(300); out.noRepeat = asked.length === n; fail = false;
  let jumps = 0;
  for (let i = 0; i < 80 && ids()[0] > 0; i++) {
    box.scrollTop = Math.max(60, box.scrollTop - 2500); await wait(20); const p = place(); await wait(330); if (place() !== p) jumps++;
    if (i === 0) { window.retry?.(); }
  }
  out.jumps = jumps; out.stoppedAfterFailure = ids()[0];
  box.scrollTop = box.scrollHeight; for (let i = 0; i < 100 && ids().length !== 250; i++) await wait(100); await wait(200);
  out.letGo = ids().length; out.atEnd = Math.abs(box.scrollHeight - box.scrollTop - box.clientHeight) < 2;
  // A quote's original, far back; one that is gone; one among the newest.
  window.following.current = false; const before = asked.length;
  out.found = await window.find("m405"); out.around = [ids()[0], ids().at(-1)]; out.requests = asked.length - before;
  out.gone = await window.find("nope"); out.stays = ids().includes(405) && steady(ids());
  out.here = await window.find("m1100"); out.back = [ids()[0], ids().at(-1)];
  return out;
};`;

test("older messages arrive above without moving the line being read", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async (t) => {
  assert.deepEqual(await inPage(t, "run"), { newestFirst: 24, quietAtStart: 0, firstPage: 960, held: true, slideHeld: true, failed: "failed", noRepeat: true, jumps: 0, stoppedAfterFailure: 0, letGo: 250, atEnd: true,
    found: true, around: [365, 445], requests: 1, gone: false, stays: true, here: true, back: [1001, 1250] });
});

async function inPage(t, what) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-history-"));
  const js = (await build({ stdin: { contents: page.replace("top = h.top;", "top = h.top; window.retry = h.retry;"), resolveDir: "web/src", loader: "tsx" }, bundle: true, write: false, format: "iife", define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><style>*{overflow-anchor:none}body{margin:0}#box{height:700px;overflow-y:auto}</style><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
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
  // Otherwise a headless window that counts as covered stops drawing, and nothing scrolls.
  ws.send(JSON.stringify({ id: 2, method: "Emulation.setFocusEmulationEnabled", params: { enabled: true } }));
  ws.send(JSON.stringify({ id: 3, method: "Page.bringToFront" }));
  const answer = await new Promise((resolve) => {
    ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id !== 1) return; if (m.result) resolve(m.result); else setTimeout(ask, 200); });
    // The page may still have been loading, and took the question with it.
    const ask = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "(async () => { while (!window." + what + ") await new Promise(r => setTimeout(r, 50)); return " + what + "(); })()", awaitPromise: true, returnByValue: true } }));
    ask();
  });
  assert.equal(answer.exceptionDetails, undefined, answer.exceptionDetails?.exception?.description);
  return answer.result.value;
}

test("scrolling back does not stop at an old card that still waits", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async (t) => {
  assert.deepEqual(await inPage(t, "old"), { first: 1000, reached: true, once: 1, inOrder: true });
});

test("an old card that still waits opens in its own place", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async (t) => {
  assert.deepEqual(await inPage(t, "waits"), { found: true, around: [365, 445], once: 1, live: "waits", both: true });
});
