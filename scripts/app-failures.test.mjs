import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));

// The real app, in a page where only the server is fake.
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { sharedVoicePlayer } from "./voiceAudio";
const wait = ms => new Promise(r => setTimeout(r, ms));
const say = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const streams = [];
let answers = {}, sent = [];
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0];
  if (at === "/api/chat") sent.push(JSON.parse(init.body));
  const answer = answers[at];
  if (answer) return answer();
  if (at === "/api/auth/status") return say(200, { authenticated: true, envManaged: false });
  if (at === "/api/uploads") return say(200, { id: "u1", type: "image", name: "holiday.png", mimeType: "image/png", sizeBytes: 3, url: "data:," });
  if (at === "/api/snapshot" || at === "/api/sync") return say(200, SNAPSHOT);
  return say(200, {});
};
window.EventSource = class extends EventTarget {
  static CLOSED = 2;
  readyState = 1;
  constructor() { super(); streams.push(this); setTimeout(() => this.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(SNAPSHOT) })), 0); }
  close() { this.readyState = 2; }
};
const busy = () => say(400, { error: "Zeus is currently finishing a turn. Wait a moment." });
let root;
const open = async () => { root?.unmount(); root = createRoot(document.getElementById("root")); root.render(<App />); await wait(600); };
const text = () => document.body.innerText;
const until = async f => { for (let i = 0; i < 100 && !f(); i++) await wait(50); return Boolean(f()); };
window.run = async () => {
  const out = {};
  answers["/api/auth/status"] = () => say(502, {});
  await open();
  out.unreachable = /unreachable/i.test(text()) && /retry/i.test(text());
  delete answers["/api/auth/status"];
  await open();

  const box = document.querySelector("textarea");
  const type = async words => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true })); await wait(60);
  };
  const files = new DataTransfer();
  files.items.add(new File(["abc"], "holiday.png", { type: "image/png" }));
  const input = [...document.querySelectorAll("input[type=file]")].find(i => !i.capture);
  input.files = files.files; input.dispatchEvent(new Event("change", { bubbles: true })); await wait(300);
  const pictures = () => document.querySelectorAll('img[alt="holiday.png"]').length;
  out.attached = pictures();
  answers["/api/chat"] = busy;
  await type("Do not lose me");
  document.querySelector('button[aria-label="Send"]')?.click(); await wait(400);
  out.words = box.value; out.pictures = pictures(); out.reason = /finishing a turn/.test(text());
  delete answers["/api/chat"];
  document.querySelector('button[aria-label="Send"]')?.click(); await wait(400);
  out.after = box.value; out.left = pictures(); out.sent = sent.map(m => [m.content, m.attachments?.length]);
  out.reasonGone = !/finishing a turn/.test(text());

  // While Zeus is busy the message box is as always: no Stop, and sending works.
  const show = patch => streams.at(-1).dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ ...SNAPSHOT, ...patch }) }));
  const now = new Date().toISOString(), busyNow = { ...SNAPSHOT.coordinator, busy: true };
  show({ coordinator: busyNow }); await wait(200);
  const button = name => document.querySelector('button[aria-label="' + name + '"]');
  const from = sent.length; let asAlways = !button("Stop") && Boolean(button("Talk to Zeus"));
  for (const words of ["First extra", "Second extra"]) { await type(words); asAlways &&= !button("Stop"); button("Send").click(); await wait(150); }
  out.whileBusy = sent.slice(from).map(m => m.content); out.asAlways = asAlways && !box.disabled;
  show({ coordinator: busyNow, messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: [...SNAPSHOT.messagesByChannel.everything,
    { id: "w1", channelId: "everything", role: "user", source: "chat", content: "First extra", deliveryStatus: "waiting", createdAt: now }] } });
  await wait(200); out.waiting = /First extra\\s*(React\\s*)?Waiting/.test(text());
  let refuse; answers["/api/chat"] = () => new Promise(r => { refuse = () => r(busy()); });
  await type("Refused"); button("Send").click(); await wait(100); await type("Typed since"); refuse(); await wait(200);
  out.bothKept = box.value; delete answers["/api/chat"]; await type(""); show({}); await wait(200);

  // Only Send in the message box marks words as the user's own: a suggested reply is Zeus's.
  show({ messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: [...SNAPSHOT.messagesByChannel.everything,
    { id: "s1", channelId: "everything", role: "assistant", source: "chat", content: "And now?", suggestions: ["Dismiss review Seed sorting"], createdAt: now }] } });
  await wait(200); document.querySelector(".duet-suggest").click(); await wait(200);
  out.typed = [sent[0].typed, sent.at(-1).content, "typed" in sent.at(-1)]; show({}); await wait(200);

  // The end of a double tap on Send lands on whatever took its place.
  await type("Once"); button("Send").click(); await wait(20); show({ coordinator: busyNow }); await wait(100);
  button("Talk to Zeus")?.click(); await wait(100); out.doubleTap = button("Talk to Zeus") ? "no call" : "a call started"; show({}); await wait(100);

  // Drafts: on another screen, in another chat, and after the message box was gone while a send failed.
  const now2 = () => document.querySelector("textarea.duet-composer-input");
  const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(200); };
  await type("Half a thought"); await nav("Tasks"); out.boxGone = !now2(); await nav("Chat"); out.keptOnTasks = now2()?.value;
  out.onDisk = /Half a thought/.test(localStorage.getItem("zeus-drafts"));
  let drop; answers["/api/chat"] = () => new Promise(r => { drop = () => r(busy()); });
  button("Send").click(); await wait(50); out.heldWhileSending = /sending.*Half a thought/.test(localStorage.getItem("zeus-drafts"));
  await nav("Tasks"); drop(); await wait(200); out.toldElsewhere = /was not sent/.test(text());
  await nav("Chat"); out.keptAfterFailure = now2()?.value; delete answers["/api/chat"];
  const channel = async name => { [...document.querySelectorAll("aside button, nav button, button")].find(b => b.innerText.trim().startsWith(name)).click(); await wait(300); };
  await channel("pr-watch"); out.otherChat = now2()?.value; await channel("Everything"); out.back = now2()?.value;
  button("Send").click(); await wait(200); out.cleared = [now2().value, localStorage.getItem("zeus-drafts")];
  await nav("Tasks");
  answers["/api/loops"] = () => { throw new TypeError("Failed to fetch"); };
  // The form to add a task opens from the plus.
  button("Add a task").click(); await wait(100);
  const field = document.querySelector('form[aria-label="Add a task"] input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "Rent"); field.dispatchEvent(new Event("input", { bubbles: true })); await wait(50);
  field.form.requestSubmit(); await wait(200); out.formSays = [/Not saved. Zeus isn't reachable/.test(text()), field.value]; await nav("Chat");

  let stops = 0;
  sharedVoicePlayer.unlock = () => {};
  sharedVoicePlayer.speak = async (_, o) => { stops++; await wait(100); o.onBlocked?.(); };
  const listen = [...document.querySelectorAll("button")].find(b => /listen/i.test(b.title + b.ariaLabel + b.innerText));
  const label = () => listen.title + "|" + listen.ariaLabel + "|" + listen.innerText;
  const before = label(); listen.click(); await wait(40); out.playing = label() !== before; await wait(300);
  out.listenBack = label() === before; out.spoke = stops;

  const count = streams.length;
  streams.at(-1).readyState = 0; streams.at(-1).dispatchEvent(new Event("error")); streams.at(-1).onerror?.(new Event("error"));
  await wait(3500); out.leftToBrowser = streams.length === count;
  streams.at(-1).readyState = 2; streams.at(-1).onerror?.(new Event("error"));
  out.reopened = await until(() => streams.length === count + 1);
  return out;
};`;

test("nothing typed is lost and the app comes back when Zeus fails", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-app-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  store.addMessage({ channelId: "everything", role: "user", source: "chat", content: "Hello" });
  store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "A finished reply." });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: "web/src", loader: "tsx" },
    bundle: true, write: false, format: "iife", loader: { ".svg": "dataurl", ".png": "dataurl" }, external: ["*.css"],
    define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--allow-file-access-from-files", "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9, method: "Browser.close" }));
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
    unreachable: true,
    attached: 1, words: "Do not lose me", pictures: 1, reason: true,
    after: "", left: 0, sent: [["Do not lose me", 1], ["Do not lose me", 1]], reasonGone: true,
    whileBusy: ["First extra", "Second extra"], asAlways: true, waiting: true, bothKept: "Refused\nTyped since",
    typed: [true, "Dismiss review Seed sorting", false],
    doubleTap: "no call", boxGone: true, keptOnTasks: "Half a thought", onDisk: true, heldWhileSending: true, toldElsewhere: true, keptAfterFailure: "Half a thought",
    otherChat: "", back: "Half a thought", cleared: ["", "{}"], formSays: [true, "Rent"],
    playing: true, listenBack: true, spoke: 1,
    leftToBrowser: true, reopened: true,
  });
});
