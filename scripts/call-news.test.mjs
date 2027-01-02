import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { CheckIns, FIRST_AFTER_MS, QUIET_MS, finishedLine, handedOn, threadIdsIn } from "../server/src/duet/checkIns.ts";
import { GAP_MS, isGap } from "../web/src/callNews.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const tool = { type: "dynamic_tool", status: "running", itemId: "t" }, thought = { type: "reasoning", status: "running" };

test("nothing is said without real work, and quick work stays silent", () => {
  const c = new CheckIns();
  assert.equal(c.next([thought, { type: "checkpoint" }], 0, 1e6), null);
  assert.equal(c.next([tool], 0, 2e6), null);
  assert.equal(c.next([tool], 0, 2e6 + FIRST_AFTER_MS - 1), null);
  assert.equal(c.next([tool], 0, 2e6 + FIRST_AFTER_MS), "On it.");
});

test("check-ins are sparse, then stop", () => {
  const c = new CheckIns(), said = [];
  let quiet = 1000;
  for (let now = 1000; now < 300_000; now += 500) {
    const line = c.next([tool], quiet, now);
    if (line) { said.push(now); quiet = now + 2000; }
  }
  assert.equal(said.length, QUIET_MS.length);
  assert.ok(said[0] >= 20_000 && said[1] - said[0] > 45_000 && said[2] - said[1] > 90_000, said.join());
});

test("only sessions the call really gave work to are followed", () => {
  const send = { ...tool, status: "completed", text: JSON.stringify({ toolName: "mcp__t3-code__t3_thread_send", input: { threadId: "mcp:thread-one", message: 'see "threadId": "mcp:not-this"' }, output: { threadId: "mcp:thread-one" } }) };
  const launch = JSON.stringify({ toolName: "mcp__t3-code__t3_thread_launch", input: { message: "x" }, output: [{ type: "text", text: JSON.stringify({ threadId: "mcp:new-thread" }) }] });
  assert.ok(handedOn(send));
  assert.deepEqual(threadIdsIn(send.text), ["mcp:thread-one"]);
  assert.deepEqual(threadIdsIn(launch), ["mcp:new-thread"]);
  assert.ok(!handedOn({ ...send, status: "failed" }) && !handedOn({ ...send, status: "running" }));
  assert.ok(!handedOn({ ...tool, status: "completed", text: JSON.stringify({ toolName: "mcp__t3-code__t3_thread_read", input: { threadId: "mcp:thread-one" } }) }));
  assert.deepEqual(threadIdsIn("{ cut off"), []);
});

test("the spoken update is short", () => {
  assert.equal(finishedLine("Fix login", "done", "All tests pass. Then a long story follows. " + "x".repeat(900)), "Quick update. Fix login is done. All tests pass.");
  assert.match(finishedLine("Fix login", "done", "no full stop anywhere ".repeat(30)), /The details are in the chat/);
  assert.match(finishedLine("Fix login", "failed", "secret stack trace."), /stopped with a problem\. The details/);
});

test("a gap needs an open mic and real quiet", () => {
  const s = { phase: "listening", pendingWords: "", sending: false, replied: true, handsFree: true, hidden: false, settingsOpen: false, listeningSince: 1000, lastSoundAt: 0 };
  assert.ok(isGap(s, 1000 + GAP_MS));
  for (const no of [{ phase: "speaking" }, { phase: "muted" }, { phase: "thinking" }, { pendingWords: "and" }, { sending: true }, { replied: false },
    { handsFree: false }, { hidden: true }, { settingsOpen: true }, { listeningSince: 1500 }, { lastSoundAt: 1500 }]) assert.ok(!isGap({ ...s, ...no }, 1000 + GAP_MS), JSON.stringify(no));
});

test("a long voice turn says it is on it, keeps that out of the message, and stops with the turn", async t => {
  const real = Date.now; let skew = 0;
  Date.now = () => real() + skew;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-news-")), store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { Date.now = real; service.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.updateSettings({ voiceCoordinatorThreadId: "voice-1" });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  let runs = 0, status = "running", items = [];
  client.callTool = async (name, args) => {
    if (name === "t3_thread_send") { runs++; status = "running"; items = []; return { runId: "run-" + runs }; }
    if (name !== "t3_thread_read") return {};
    const list = items.map((i, n) => ({ position: runs * 100 + n, itemId: `i${runs}-${n}`, runId: "run-" + runs, ...i })).filter(i => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: "voice-1", status: runs ? status : "idle" }, recentRuns: runs ? [{ runId: "run-" + runs, status }] : [], items: list, nextPosition: list.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: false };
  };
  Object.assign(service, { client, ensureVoiceCoordinatorThread: async () => "voice-1", syncFromT3: async () => {}, speak: async () => {} });
  service.setActiveSseClients(1);
  const said = [];
  service.events.on("event", e => { if (e.type === "voice_sentence" && e.payload.text) said.push(e.payload.text); });
  const until = async f => { for (let i = 0; i < 400 && !f(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(f(), said.join("|")); };
  const ask = q => service.sendChatMessage({ channelId: "everything", content: q, source: "voice" });
  const work = { type: "dynamic_tool", status: "running", text: "{}" }, answer = { type: "assistant_message", role: "assistant", status: "completed", text: "The build is green." };

  // Slow thinking alone, then a quick answer.
  let turn = ask("How is it?"); await until(() => runs === 1);
  items = [{ type: "reasoning", status: "running", text: "hm" }]; await new Promise(r => setTimeout(r, 200)); skew += 30_000; await new Promise(r => setTimeout(r, 200));
  items = [answer]; status = "completed"; await turn;
  assert.deepEqual(said.splice(0), ["The build is green."]);

  turn = ask("Check the build"); await until(() => runs === 2);
  items = [work]; await new Promise(r => setTimeout(r, 300)); assert.equal(said.length, 0);
  skew += FIRST_AFTER_MS; await until(() => said.length === 1);
  skew += 24_000; await until(() => said.length === 2);
  items = [{ ...work, status: "completed" }, answer]; status = "completed";
  assert.equal((await turn).content, "The build is green.");
  assert.deepEqual(said.splice(0), ["On it.", "Still working on it.", "The build is green."]);

  turn = ask("Once more"); await until(() => runs === 3);
  items = [work]; await new Promise(r => setTimeout(r, 200)); skew += 3000; await until(() => said.length === 1);
  await service.interruptCoordinator("voice", true);
  skew += 60_000; await turn;
  assert.deepEqual(said, ["On it."], "an interruption ends the check-ins");
});

test("work a call started is announced once, and other sessions are not", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-news-")), store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  service.client = { readFullItemText: async () => JSON.stringify({ toolName: "t3_thread_launch", output: { threadId: "mcp:mine-123" } }) };
  await service.noteCallWork("voice-1", { textTruncated: true, text: "{" });
  assert.deepEqual([...service.callWork], ["mcp:mine-123"]);
});

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));

// The real app in a call. The server, the recogniser and the sound are fake.
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { sharedVoicePlayer as player } from "./voiceAudio";
const wait = ms => new Promise(r => setTimeout(r, ms));
const json = b => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
// A headless window can call itself hidden, and Zeus says nothing then.
Object.defineProperty(document, "hidden", { get: () => false });
const chats = []; let stream;
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0];
  if (at === "/api/chat") { chats.push(JSON.parse(init.body).content); return json({ accepted: true }); }
  if (at === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/voice/warm") return json(SNAPSHOT);
  return json({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; setTimeout(() => this.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) })), 0); } close() {} };
const send = (type, payload) => stream.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload) }));
let mic = null, opened = 0;
window.SpeechRecognition = window.webkitSpeechRecognition = class {
  start() { mic = this; opened++; setTimeout(() => this.onaudiostart?.(), 5); }
  stop() { if (mic === this) mic = null; } abort() { this.stop(); }
};
navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("no", "NotFoundError"); };
const heard = words => mic.onresult({ results: [[{ transcript: words }]] });
const spoken = []; let reply = null;
player.unlock = () => {}; player.stop = () => { reply = null; }; player.playEarcon = () => {};
player.beginStream = (id, o) => { reply = o; o.onStart?.(); return true; };
player.pushStreamSentence = (id, seq, text, final) => { const o = reply; if (text) { spoken.push(text); o?.onChunk?.(text); } if (final) setTimeout(() => reply === o && o?.onEnd?.(), 30); };
player.speak = async (text, o) => { reply = o; o.onStart?.(); spoken.push("NEWS " + text + (mic ? " (mic open!)" : "")); await wait(60); if (reply === o) o.onEnd?.(); };
const button = name => [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === name);
const until = async (f, ms = 9000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await wait(30); } return false; };
const answer = async (id, text) => { send("voice_sentence", { messageId: id, channelId: "everything", seq: 0, text, final: true }); await wait(500); };
window.run = async () => {
  const out = {};
  createRoot(document.getElementById("root")).render(<App />);
  const talk = () => button("Talk to Zeus");
  if (!await until(talk)) throw Error("Talk to Zeus did not appear");
  talk().click(); await until(() => mic);
  send("call_notice", { id: "a", text: "Early work is done." });
  await wait(3800); out.beforeAnyReply = spoken.length;
  heard("Hello there."); await until(() => chats.length === 1); await answer("m1", "Hi.");
  const before = opened;
  out.saidInGap = await until(() => spoken.length === 2); out.backToListening = await until(() => mic && opened > before);
  send("call_notice", { id: "a", text: "Early work is done." }); send("call_notice", { id: "b", text: "The second job is done." });
  await wait(1500); heard("So I was thinking about"); await wait(1300);
  out.overTheUser = spoken.length > 2;
  await until(() => chats.length === 2); await wait(300); out.whileThinking = spoken.length > 2;
  await answer("m2", "Right."); await until(() => spoken.length >= 5, 5000);
  send("call_notice", { id: "c", text: "A third job is done." });
  await wait(300); button("Mute")?.click(); await wait(3800); out.muted = spoken.filter(s => /third/.test(s)).length;
  out.spoken = spoken; out.chats = chats;
  return out;
};`;

test("in a call, finished work waits for a gap and the call goes on", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-news-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--allow-file-access-from-files",
    "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill(); store.flush();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise(r => setTimeout(r, 200));
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.endsWith("p.html"));
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const answer = await new Promise(resolve => {
    // The page may still be on its way in when it is first asked; that question is lost with the empty page before it.
    const ask = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "(async () => { while (!window.run) await new Promise(r => setTimeout(r, 50)); return run(); })()", awaitPromise: true, returnByValue: true } }));
    ws.addEventListener("message", e => { const m = JSON.parse(e.data); if (m.id === 1) /context was destroyed|navigated/.test(m.error?.message) ? ask() : resolve(m.result); });
    ask();
  });
  assert.equal(answer.exceptionDetails, undefined, answer.exceptionDetails?.exception?.description);
  assert.deepEqual(answer.result.value, {
    beforeAnyReply: 0, saidInGap: true, backToListening: true, overTheUser: false, whileThinking: false, muted: 0,
    spoken: ["Hi.", "NEWS Early work is done.", "Right.", "NEWS The second job is done."],
    chats: ["Hello there.", "So I was thinking about"],
  });
});

test("a notice is spoken only in a call: with none open it is dropped, and it never waits for the next one", async () => {
  const { emitCallNotice, subscribeCallNotice } = await import("../web/src/callNews.ts");
  const heard = [];
  emitCallNotice({ id: "wait/1", text: "A session has a question for you." });
  const stop = subscribeCallNotice((n) => heard.push(n.id));
  assert.deepEqual(heard, [], "sent before the call opened: never heard");
  emitCallNotice({ id: "wait/2", text: "A session needs your approval." });
  assert.deepEqual(heard, ["wait/2"]);
  stop();
  emitCallNotice({ id: "wait/3", text: "Another one." });
  assert.deepEqual(heard, ["wait/2"], "after the call ends nothing is heard");
  // And the call only speaks it in a real quiet moment, never over the user's words.
  const mid = { phase: "listening", pendingWords: "half a sen", sending: false, replied: true, handsFree: true, hidden: false, settingsOpen: false, listeningSince: 1, lastSoundAt: 1 };
  assert.equal(isGap(mid, 1 + 2 * GAP_MS), false);
  assert.equal(isGap({ ...mid, pendingWords: "" }, 1 + 2 * GAP_MS), true);
});
