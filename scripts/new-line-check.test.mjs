import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { build as buildStyles } from "vite";
import express from "express";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { createApiRouter } from "../server/src/routes/api.ts";
import { AuthManager } from "../server/src/security.ts";
import { clearAway, frameHelper, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";
import { phone } from "./lib/realZeus.mjs";

// An independent check of the "New" line: odd orders of hiding, answers, taps and clocks in the real app with a fake
// server, and the read position and icon number with the real one. See docs/new-line.md. All content is invented.

/** Another copy of the app to run the same cases on, for comparing with an earlier version. */
const WEB = path.resolve(process.env.ZEUS_CHECK_WEB ?? "web");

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
let ahead = 0, hidden = false, skew = 0, deaf = false;
const worker = Object.assign(new EventTarget(), { ready: new Promise(() => {}), getRegistration: async () => undefined, register: async () => undefined });
Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: worker });
/** What the alert worker tells an open page when an alert is tapped. */
const openChat = async id => { worker.dispatchEvent(new MessageEvent("message", { data: { zeusOpenChat: id } })); await wait(60); };
const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(200); };
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + ahead;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });

// What the server has.
let chat = [], past = [], marker, n = 0, auto = true, streams = [], reads = [], found, refuse = false;
// The clock of the computer, which the one of the phone may differ from.
const at = () => new Date(Date.now() + skew).toISOString();
const words = "An invented update about the garden shed and the paint for it. ";
const zeus = (more = {}) => { const m = { id: "m" + ++n, channelId: "everything", role: "assistant", source: "chat", content: words.repeat(6) + "#" + n, createdAt: at(), ...more }; chat = [...chat, m]; return m.id; };
const mine = (more = {}) => zeus({ role: "user", content: "An invented question " + n, deliveryStatus: "seen", ...more });
const finished = () => zeus({ source: "proactive", content: "Finished: Shed", cards: [{ id: "c" + n, kind: "session_event", title: "Finished: Shed " + n, body: "Painted it.", status: "completed", threadId: "t" + n, createdAt: at() }] });
const state = () => ({ ...SNAPSHOT, channels: SNAPSHOT.channels.map(c => c.id === "everything" ? { ...c, lastReadMessageId: marker } : c), messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: chat } });
window.fetch = async (url, init) => {
  const where = String(url).split("?")[0];
  if (where === "/api/auth/status") return json({ authenticated: true, envManaged: false });
  if (deaf) throw new TypeError("Failed to fetch");
  if (where === "/api/snapshot" || where === "/api/sync") return json(state());
  if (where === "/api/search") return json({ hits: chat.filter(m => m.id === found).map(m => ({ id: m.id, channelId: m.channelId, role: m.role, source: m.source, createdAt: m.createdAt, excerpt: "An invented hit" })) });
  if (where === "/api/channels/everything/read") { const id = JSON.parse(init.body ?? "{}").messageId; if (id) { reads.push(id); if (chat.findIndex(m => m.id === id) > chat.findIndex(m => m.id === marker)) marker = id; if (auto) tell(); } return json({}); }
  // What is no longer in the live list, a page at a time.
  if (where === "/api/channels/everything/older") { const end = past.findIndex(m => m.id === new URLSearchParams(String(url).split("?")[1]).get("before")), old = (end < 0 ? past : past.slice(0, end)).filter(m => !chat.some(c => c.id === m.id)); return json({ messages: old.slice(-60), more: old.length > 60 }); }
  if (where === "/api/chat" && refuse) return new Response(JSON.stringify({ error: "An invented refusal" }), { status: 400, headers: { "content-type": "application/json" } });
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
  root?.unmount(); chat = []; past = []; streams = []; reads = []; auto = true; hidden = false; skew = 0; deaf = false;
  ahead += 3600_000;
  for (let i = 0; i < count; i++) i % 3 === 1 ? mine() : zeus();
  marker = chat.at(-1).id;
  root = createRoot(document.getElementById("root")); root.render(<App />);
  // Hours have gone by on this clock: someone is at the screen again.
  await wait(50); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
  await until(() => document.querySelector("[data-msg=" + CSS.escape(marker) + "]")); await wait(900); await drawn();
};
/** Away for some minutes. Nothing gets through meanwhile, and on return not until the test says so. */
const leave = async () => { auto = false; reads = []; hidden = true; document.dispatchEvent(new Event("visibilitychange")); await wait(50); };
const comeBack = async (minutes = 20) => { ahead += minutes * 60_000; const had = streams.length; hidden = false; document.dispatchEvent(new Event("visibilitychange")); await until(() => streams.length > had); };
const send = async text => {
  const box = document.querySelector("textarea.duet-composer-input");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true })); await wait(60);
  document.querySelector('button[aria-label="Send"]').click(); await wait(300);
};
const flip = async (to, ms = 50) => { hidden = to; document.dispatchEvent(new Event("visibilitychange")); await wait(ms); };
const placed = () => until(line, 1500);
const long = n => Array.from({ length: n }, () => zeus());
const toEnd = () => { const l = list(); l.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 9000 })); l.scrollTop = l.scrollHeight; };
/** Opens the search and taps what it found. */
const search = async (ms = 300) => {
  const box = () => document.querySelector('input[aria-label="Search your chats"]');
  const open = () => [...document.querySelectorAll("button")].find(b => b.textContent.trim().startsWith("Search"));
  if (!open()) [...document.querySelectorAll("button[aria-label]")].find(b => /menu|sidebar/i.test(b.getAttribute("aria-label"))).click();
  await until(open); open().click(); await until(box);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box(), "invented"); box().dispatchEvent(new Event("input", { bubbles: true }));
  const hit = () => document.querySelector("[data-hit]");
  await until(hit); hit().click(); await wait(ms);
};
const touch = () => list().dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
const arrow = async () => { const b = document.querySelector('button[aria-label="Scroll to latest"]'); await until(() => !b.disabled); b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); b.click(); };
const cases = {
  async quickHides() {
    await start(); await leave(); const first = zeus(); zeus(); zeus(); await comeBack();
    for (let i = 0; i < 4; i++) { await flip(true); ahead += 5000; await flip(false); }
    await wait(900); const early = [...reads]; tell(); auto = true; await placed();
    return [before(), first, early];
  },
  async leftBeforeTheAnswer() {
    await start(); await leave(); const first = zeus(); zeus(); await comeBack(); await wait(900); const early = [...reads];
    await flip(true); zeus(); await comeBack(); await wait(900); early.push(...reads); tell(); auto = true; await placed();
    return [before(), first, early];
  },
  async answeredWhileHidden() {
    await start(); await leave(); const first = zeus(); zeus(); await comeBack(); await flip(true); tell(); await wait(900); const early = [...reads];
    ahead += 5000; await flip(false, 200); tell(); auto = true; await wait(900);
    return [before(), first, early];
  },
  async onlineWhileVisible() {
    await start(); auto = false; window.dispatchEvent(new Event("online")); await wait(100); const id = zeus(); tell(); auto = true; await wait(1000);
    return [line() === null, marker, id, gap()];
  },
  async onlineAfterReturn() {
    await start(); await leave(); const first = zeus(); zeus(); await comeBack(); window.dispatchEvent(new Event("online")); await wait(100); window.dispatchEvent(new Event("online")); await wait(900);
    const early = [...reads]; tell(); auto = true; await placed();
    return [before(), first, early];
  },
  async streamFails() {
    await start(); await leave(); const first = zeus(); zeus(); await comeBack(); await wait(100); deaf = true;
    const s = streams.at(-1), had = streams.length; s.readyState = 2; s.onerror?.(new Event("error")); await until(() => streams.length > had, 5000);
    await wait(800); const early = [...reads]; deaf = false; tell(); auto = true; await placed();
    return [before(), first, early, streams.length > had];
  },
  async otherChatMeanwhile() {
    await start(); await leave(); const first = zeus(); zeus(); await comeBack(); await openChat(OTHER); await wait(700); await openChat("everything"); await wait(700);
    const early = [...reads]; tell(); auto = true; await placed();
    return [before(), first, early];
  },
  async otherChatAtAnswer() {
    await start(); await leave(); const first = zeus(); zeus(); await comeBack(); await openChat(OTHER); tell(); auto = true; await wait(800);
    const none = line() === null, early = [...reads]; await openChat("everything"); await placed();
    return [before(), first, early, none];
  },
  async many() {
    await start(60); await leave(); for (let i = 0; i < 260; i++) zeus(); past = chat; chat = chat.slice(-200); await comeBack(); await wait(100); tell(); auto = true; await placed(); await wait(1000);
    return [before(), chat.find(m => m.role === "assistant").id, lineY(), marker === chat.at(-1).id, chat.length, reads];
  },
  // A question that still waits stays in the live list while everything around it moves to the history.
  async manyAndAnOldQuestion() {
    await start(60); const ask = zeus({ content: "Which paint?", cards: [{ id: "q1", kind: "approval", title: "Which paint?", body: "For the shed.", status: "pending", createdAt: at() }] }); zeus(); marker = chat.at(-1).id; tell(); await wait(900);
    await leave(); for (let i = 0; i < 260; i++) zeus();
    past = chat; chat = [{ ...chat.find(m => m.id === ask), apart: true }, ...chat.slice(-200)]; await comeBack(); await wait(100); tell(); auto = true; await placed(); await wait(500);
    return [before(), chat[1].id, lineY()];
  },
  async streamingWithWords() {
    await start(); await leave(); const first = zeus({ streaming: true, content: "An unfinished" }); await comeBack(); await wait(100); tell(); auto = true; await placed(); await wait(900);
    const early = [...reads], was = before(); chat = chat.map(m => m.id === first ? { ...m, streaming: false, content: "An unfinished sentence, finished." } : m); arrive(); tell(); await wait(900);
    return [was, before(), first, early, marker];
  },
  async sentElsewhereAfter() {
    await start(); await leave(); zeus(); await comeBack(); await wait(100); tell(); auto = true; await placed(); const was = Boolean(line()); mine(); arrive(); await wait(300);
    return [was, line() === null];
  },
  async restless() {
    await start(); await leave(); long(6); await comeBack(); await wait(100); tell(); auto = true; await placed(); await wait(900);
    const y = lineY(), n = reads.length; let drawn = 0; const seen = new MutationObserver(l => { drawn += l.length; }); seen.observe(document.body, { subtree: true, childList: true });
    for (let i = 0; i < 20; i++) { tell(); await wait(40); } await wait(800); seen.disconnect();
    return [drawn, reads.length - n, lineY() - y];
  },
  async readingGoesOn() {
    await start(); await leave(); const ids = long(8); await comeBack(); await wait(100); tell(); auto = true; await placed(); await wait(1000);
    const part = ids.indexOf(marker); list().dispatchEvent(new WheelEvent("wheel", { bubbles: true })); list().scrollTop = list().scrollHeight; await wait(1000);
    return [part, marker, ids.at(-1), before(), ids[0]];
  },
  // The reader touches the chat at its end, without going anywhere, while the missed messages are still to come.
  async touchedAtTheEnd() {
    await start(); await leave(); const ids = long(10); await comeBack(); await wait(100); const was = list().scrollTop;
    list().dispatchEvent(new TouchEvent("touchstart", { bubbles: true })); tell(); auto = true; await placed(); await wait(2000);
    return [before(), ids[0], lineY(), Math.round(list().scrollTop - was), ids.indexOf(marker), ids.length];
  },
  // The phone took one short message before it slept. The rest comes with the answer.
  async oneThenALot() {
    await start(); await leave(); const first = zeus({ content: "Done." }); arrive(); await wait(100); const ids = long(10); await comeBack(); await wait(500); tell(); auto = true; await wait(2500);
    return [before(), first, lineY(), ids.indexOf(marker), ids.length];
  },
  // A chat of few messages, and many missed.
  async shortChatALot() {
    await start(8); await leave(); const ids = long(40); await comeBack(); await wait(100); tell(); auto = true; await placed(); await wait(2500);
    return [before(), ids[0], lineY(), ids.indexOf(marker), ids.length];
  },
  async freshShortChatALot() {
    await start(8); root.unmount(); ahead += 600_000; const ids = long(40); root = createRoot(document.getElementById("root")); root.render(<App />); await placed(); await wait(2500);
    return [before(), ids[0], lineY(), ids.indexOf(marker), ids.length];
  },
  // The app was left on another screen. A tapped alert opens the chat, and the page hears of that before it is visible.
  async alertTapped() {
    await start(); await nav("Tasks"); await leave(); const first = zeus(); zeus(); zeus(); await openChat("everything"); await comeBack(); await wait(1000); const early = [...reads]; tell(); auto = true; await placed();
    return [before(), first, early];
  },
  async alertTappedInTheChat() {
    await start(); await leave(); const first = zeus(); zeus(); zeus(); await openChat("everything"); await comeBack(); await wait(1000); const early = [...reads]; tell(); auto = true; await placed();
    return [before(), first, early];
  },
  async clockAheadAndSent() {
    await start(); skew = -5000; await leave(); zeus(); zeus(); await comeBack(); await wait(50); await send("Sent at once"); tell(); auto = true; await wait(900);
    return [line() === null];
  },
  async clockBehindAndWroteElsewhere() {
    await start(); skew = 5000; await leave(); ahead += 20 * 60_000; mine(); marker = chat.at(-1).id; const first = zeus(); ahead += 2000; await comeBack(0); await wait(100); tell(); auto = true; await placed();
    return [before(), first];
  },
  // Second look: what mending the faults above could have broken.
  // What came before the phone slept has been read to its end by the time the answer says that there is nothing else.
  async readBeforeTheAnswer() {
    await start(); await leave(); const ids = []; for (let i = 0; i < 8; i++) { ids.push(zeus()); arrive(); } await wait(100); await comeBack(); await wait(300);
    const first = before(); toEnd(); await wait(500); const was = list().scrollTop; same(); auto = true; await wait(1200);
    return [first, ids[0], Math.round(list().scrollTop - was), gap(), marker, ids.at(-1), before()];
  },
  // Never away: the connection blinks, a chat with unread messages is opened meanwhile and read to its end.
  async readWhileTheConnectionBlinks() {
    await start(); await nav("Tasks"); const ids = long(8); tell(); await wait(200); auto = false; window.dispatchEvent(new Event("online")); await wait(100); await nav("Chat"); await wait(300);
    const first = before(); toEnd(); await wait(500); const was = list().scrollTop; same(); auto = true; await wait(1200);
    return [first, ids[0], Math.round(list().scrollTop - was), gap(), marker, ids.at(-1)];
  },
  async sentAndSwitched() {
    await start(); await leave(); zeus(); zeus(); await comeBack(); await send("Sent at once"); await openChat(OTHER); await openChat("everything"); tell(); auto = true; await wait(900);
    return [line() === null];
  },
  async switchedAgainAndAgain() {
    await start(); await leave(); const first = zeus({ content: "One." }); zeus({ content: "Two." }); await comeBack(); for (let i = 0; i < 6; i++) await openChat(i % 2 ? "everything" : OTHER);
    await wait(700); const early = [...reads]; tell(); auto = true; await placed(); await wait(1000);
    return [before(), first, early, marker, chat.at(-1).id];
  },
  // A tab opened in the background, and its stream starts anew there, as when Zeus is restarted.
  async openedHiddenAndReconnected() {
    await start(); await nav("Tasks"); await leave(); await openChat("everything");
    const s = streams.at(-1), had = streams.length; s.readyState = 2; s.onerror?.(new Event("error")); await until(() => streams.length > had, 5000); tell(); await wait(100);
    const first = zeus(); zeus(); await comeBack(); await wait(1000); const early = [...reads]; tell(); auto = true; await placed();
    return [before(), first, early];
  },
  async backgroundTab() {
    await start(); root.unmount(); hidden = true; root = createRoot(document.getElementById("root")); root.render(<App />); await wait(900);
    const first = zeus({ content: "One." }); arrive(); zeus({ content: "Two." }); arrive(); await wait(900); const early = reads.filter(id => id !== marker); await comeBack(); await placed(); await wait(1000);
    return [before(), first, early, marker, chat.at(-1).id];
  },
  async growsWhileReadingAbove() {
    await start(20); list().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -900 })); list().scrollTop -= 1500; await wait(300); const was = list().scrollTop, top = document.querySelector("[data-msg]").dataset.msg;
    for (let i = 0; i < 12; i++) { zeus(); arrive(); await wait(40); } await wait(500);
    return [Math.round(list().scrollTop - was), top === document.querySelector("[data-msg]").dataset.msg, line() === null, document.querySelectorAll("[data-msg]").length];
  },
  async sentThenLocked() {
    await start(); await send("Sent before locking"); await wait(900); await leave(); const first = zeus(); await comeBack(); await wait(100); tell(); auto = true; await placed();
    return [before(), first];
  },
  async sentWithoutConnection() {
    await start(); await leave(); zeus(); zeus(); await comeBack(); deaf = true; await send("Sent on a bad line"); await wait(500); deaf = false; await wait(1500); tell(); auto = true; await wait(900);
    return [line() === null, chat.filter(m => m.role === "user" && m.content === "Sent on a bad line").length];
  },
  async emptyReply() {
    await start(); await leave(); const id = zeus({ content: "", streaming: true }); await comeBack(); await wait(100); tell(); auto = true; await wait(900); const early = reads.includes(id);
    chat = chat.map(m => m.id === id ? { ...m, streaming: false, content: "Now it has words." } : m); arrive(); await wait(1000);
    return [early, marker, id, gap()];
  },
  async searchWhileWaiting() {
    await start(60); found = chat[20].id; await leave(); const first = zeus(); long(5); await comeBack(); await search(); await wait(900);
    const y = () => Math.round(document.querySelector('[data-msg="' + found + '"]')?.getBoundingClientRect().top ?? -1e6), was = y(); tell(); auto = true; await wait(1200);
    return [before(), first, was, y()];
  },
  async searchOpenAtTheAnswer() {
    await start(60); found = chat[20].id; await leave(); const first = zeus(); long(5); await comeBack(); await search(0); tell(); auto = true; await wait(1500);
    return [before(), first, Math.round(document.querySelector('[data-msg="' + found + '"]')?.getBoundingClientRect().top ?? -1e6)];
  },
  // With no touch before the second time away.
  async twiceUntouched() {
    await start(); await leave(); zeus(); zeus(); await comeBack(); await wait(100); tell(); auto = true; await placed(); await arrow(); await wait(1500); const read = marker === chat.at(-1).id;
    await leave(); const first = zeus(); zeus(); await comeBack(); await wait(100); tell(); auto = true; await wait(900);
    return [before(), first, read];
  },
  // Third look: leaving the line alone, and moving it on.
  // The phone was locked while a reply was being written. Only its first words had come.
  async replyGrew() {
    await start(); await leave(); const id = zeus({ streaming: true, content: "The first words" }); arrive(); await wait(100); await comeBack(); await wait(300); const at = before();
    chat = chat.map(m => m.id === id ? { ...m, streaming: false, content: words.repeat(60) } : m); tell(); auto = true; await wait(2000);
    return [at, before(), id, lineY(), marker === id];
  },
  async replyGrewAndMore() {
    await start(); await leave(); const id = zeus({ streaming: true, content: "The first words" }); arrive(); await wait(100); await comeBack(); await wait(300); touch();
    chat = chat.map(m => m.id === id ? { ...m, streaming: false, content: words.repeat(60) } : m); long(2); tell(); auto = true; await wait(2000);
    return [before(), id, marker, lineY()];
  },
  // One was there before the phone slept; the old stream gives out the rest in the moment of waking.
  async burstOnWaking() {
    await start(); await leave(); const first = zeus({ content: "Done." }); arrive(); await wait(100);
    const old = streams.at(-1), ids = []; ahead += 20 * 60_000; hidden = false; document.dispatchEvent(new Event("visibilitychange"));
    for (let i = 0; i < 10; i++) { ids.push(zeus()); old.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(chat.at(-1)) })); }
    await wait(1000); tell(); auto = true; await wait(2000);
    return [before(), first, lineY(), ids.indexOf(marker), ids.length];
  },
  async arrowThenNothing() {
    await start(); await leave(); for (let i = 0; i < 8; i++) { zeus(); arrive(); } await wait(100); await comeBack(); await wait(300); await arrow(); await wait(1500);
    const was = gap(); same(); auto = true; await wait(1200);
    return [was, gap(), marker, chat.at(-1).id];
  },
  // To the end by the arrow, which is not part of the chat's own list. Then more comes.
  async arrowThenMore() {
    await start(); await leave(); for (let i = 0; i < 8; i++) { zeus(); arrive(); } await wait(100); await comeBack(); await wait(300); await arrow(); await wait(1500);
    const was = gap(), next = zeus(); long(5); tell(); auto = true; await wait(1500);
    return [was, before(), next, lineY(), chat.findIndex(m => m.id === marker) >= chat.findIndex(m => m.id === next) - 1];
  },
  async readOnThenMore() {
    await start(); await leave(); for (let i = 0; i < 8; i++) { zeus(); arrive(); } await wait(100); await comeBack(); await wait(300); toEnd(); await wait(300);
    const early = [...reads], next = zeus(), more = long(5); tell(); auto = true; await wait(1500); const at = before(), y = lineY(), part = [next, ...more].indexOf(marker), old = chat.findIndex(m => m.id === marker) >= chat.findIndex(m => m.id === next) - 1;
    for (let i = 0; i < 4; i++) { zeus(); arrive(); await wait(100); } await wait(800); const stays = before(), y2 = lineY(); toEnd(); await wait(1200);
    return [at, next, y, early, part, old, stays, y2, marker, chat.at(-1).id];
  },
  async readOnAndAnsweredWhileHidden() {
    await start(); await leave(); for (let i = 0; i < 8; i++) { zeus(); arrive(); } await wait(100); await comeBack(); await wait(300); toEnd(); await wait(300); await flip(true);
    const next = zeus(); long(5); tell(); await wait(900); const early = [...reads]; ahead += 5000; await flip(false); tell(); auto = true; await wait(1500);
    return [before(), next, early, lineY(), chat.findIndex(m => m.id === marker) < chat.length - 2];
  },
  // The last one on screen turns out to be only a reaction and is taken away.
  async lastOneTakenAway() {
    await start(); await leave(); const first = zeus({ content: "One." }); arrive(); const gone = zeus({ content: "Two", streaming: true }); arrive(); await wait(100); await comeBack(); await wait(300); touch();
    chat = chat.filter(m => m.id !== gone); const next = zeus(); long(4); tell(); auto = true; await wait(1200);
    return [before(), first, next];
  },
  async hiddenOpenShownAtOnce() {
    await start(); await nav("Tasks"); await leave(); await openChat("everything"); const first = zeus({ content: "One." }); await comeBack(0); await wait(800); const early = [...reads]; tell(); auto = true; await placed(); await wait(1000);
    return [before(), first, early, marker];
  },
  // Fourth look: who counts as being at the end, and what counts as read there.
  // Zeus stopped waiting for a long reply and showed what there was (not being written any more); the whole takes its place.
  async previewBecameWhole() {
    await start(); await leave(); const id = zeus({ late: true, content: "What there is so far." }); arrive(); await wait(100); await comeBack(); await wait(300); const at = before(); touch();
    chat = chat.map(m => m.id === id ? { ...m, late: undefined, content: words.repeat(60) } : m); tell(); auto = true; await wait(2000);
    return [at, before(), id, lineY(), marker === id];
  },
  async previewUntouched() {
    await start(); await leave(); const id = zeus({ late: true, content: "What there is so far." }); arrive(); await wait(100); await comeBack(); await wait(300); const at = before();
    chat = chat.map(m => m.id === id ? { ...m, late: undefined, content: words.repeat(60) } : m); tell(); auto = true; await wait(2000);
    return [at, before(), id, lineY(), marker === id];
  },
  // A notice stands below a reply that is still being written.
  async grewInTheMiddle() {
    await start(); await leave(); const id = zeus({ streaming: true, content: "The first words" }); arrive(); zeus({ source: "proactive", content: "An invented notice." }); arrive(); await wait(100); await comeBack(); await wait(300); touch();
    chat = chat.map(m => m.id === id ? { ...m, streaming: false, content: words.repeat(60) } : m); long(2); tell(); auto = true; await wait(2000);
    return [before(), id, chat.findIndex(m => m.id === marker) < chat.findIndex(m => m.id === id)];
  },
  // The keyboard goes away by itself and the last of it fits: nobody went anywhere.
  async roomGrew() {
    await start(); await leave(); const first = zeus({ content: words.repeat(3) }); arrive(); zeus({ content: words.repeat(3) }); arrive(); await wait(100); list().style.maxHeight = "430px"; await wait(100); await comeBack(); await wait(400); const was = gap();
    list().style.maxHeight = ""; await wait(400); const now = gap(); const ids = long(6); tell(); auto = true; await wait(1500);
    return [was, now, before(), first, lineY(), ids.indexOf(marker)];
  },
  async roomGrewThenMoreCame() {
    await start(); await leave(); const first = zeus({ content: words.repeat(3) }); zeus({ content: words.repeat(3) }); await wait(100); list().style.maxHeight = "430px"; await wait(100); await comeBack(); await wait(300); tell(); auto = true; await wait(300); const was = gap();
    list().style.maxHeight = ""; await wait(200); const now = gap(); const big = zeus({ content: words.repeat(40) }); arrive(); await wait(3000);
    return [was, now, before(), first, lineY(), marker === big];
  },
  async olderOneChanged() {
    await start(); await leave(); const first = zeus({ content: "One." }); arrive(); await wait(100); await comeBack(); await wait(300); touch();
    chat = chat.map((m, i) => i === 3 ? { ...m, content: "Put right afterwards." } : m); tell(); auto = true; await wait(1000);
    return [before(), first, gap()];
  },
  // Pictures and the rest of a reply come in after the line stands, with nobody touching anything.
  async growsAfterTheAnswer() {
    await start(); await leave(); const first = zeus({ content: "One." }); const id = zeus({ content: words.repeat(14) }); await comeBack(); await wait(100); tell(); auto = true; await placed(); await wait(300);
    for (let i = 2; i < 7; i++) { chat = chat.map(m => m.id === id ? { ...m, content: words.repeat(14 * i) } : m); arrive(); await wait(250); } await wait(800);
    return [before(), first, lineY(), marker === id];
  },
  // The answer comes while the chat still glides to the end.
  async arrowAndAtOnceMore() {
    await start(); await leave(); for (let i = 0; i < 8; i++) { zeus(); arrive(); } await wait(100); const first = chat.at(-8).id; await comeBack(); await wait(1200); await arrow(); await wait(80);
    const next = zeus(); long(5); tell(); auto = true; await wait(2000);
    return [before(), first, next, lineY()];
  },
  // Fifth look: the buttons that ask for the end.
  // Zeus refuses what was sent before the answer, so nothing was sent after all.
  async refusedBeforeTheAnswer() {
    await start(); await leave(); const first = zeus(); const ids = [first, ...long(7)]; await comeBack(); refuse = true; await send("Not taken"); await wait(300); refuse = false; tell(); auto = true; await wait(1500);
    return [before(), first, lineY(), ids.indexOf(marker)];
  },
  // A reply's own suggestion, tapped while the line settles.
  async suggestionTapped() {
    await start(); await leave(); const first = zeus({ content: words.repeat(30), suggestions: ["An invented next step"] }); await comeBack(); await wait(100); tell(); auto = true; await placed(); const at = before();
    const b = [...document.querySelectorAll("button")].find(x => x.textContent.trim() === "An invented next step"); b?.click(); await wait(1800);
    return [Boolean(b), at, first, line() === null, gap(), marker === chat.at(-1).id];
  },
  async suggestionBeforeTheAnswer() {
    await start(); zeus({ content: "One.", suggestions: ["An invented next step"] }); marker = chat.at(-1).id; tell(); await wait(900); await leave(); long(3); await comeBack(); await wait(200);
    const b = [...document.querySelectorAll("button")].find(x => x.textContent.trim() === "An invented next step"); b?.click(); await wait(300); tell(); auto = true; await wait(1500);
    return [Boolean(b), line() === null, gap(), marker === chat.at(-1).id];
  },
  // To the end by the arrow while the line settles, and then more: the reader is not put back.
  async arrowWhileItSettles() {
    await start(); await leave(); const ids = long(8); await comeBack(); await wait(100); tell(); auto = true; await placed(); await arrow(); await wait(900);
    const was = gap(); zeus(); arrive(); await wait(1500);
    return [was, gap(), before(), ids[0], marker === chat.at(-1).id];
  },
  // Read to the end, and Zeus has only just begun to answer something: there are no words yet.
  async readOnAndAnEmptyReply() {
    await start(); await leave(); const first = zeus(); arrive(); await wait(100); await comeBack(); await wait(300); toEnd(); await wait(200);
    const id = zeus({ content: "", streaming: true }); tell(); auto = true; await wait(900); const at = before(); chat = chat.map(m => m.id === id ? { ...m, streaming: false, content: words.repeat(3) } : m); arrive(); await wait(1000);
    return [at, first, before(), gap(), marker === id];
  },
};
window.run = async () => { await drawn(30); const out = {}; for (const [name, go] of Object.entries(cases)) { try { out[name] = await go(); } catch (e) { out[name] = ["threw " + (e?.stack ?? e)]; } } return out; };`;

test("the New line in unusual orders, in the real app", { skip: !browser && "no Edge or Chrome", timeout: 600_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-newline-check-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const other = store.createChannel({ name: "garden" }).id;
  const snapshot = { ...service.getSnapshot(), connected: true };
  delete snapshot.made;
  await buildStyles({ configFile: path.join(WEB, "vite.config.ts"), logLevel: "silent", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const css = fs.readdirSync(path.join(dir, "web", "assets")).filter((f) => f.endsWith(".css")).map((f) => fs.readFileSync(path.join(dir, "web", "assets", f), "utf8")).join("\n");
  const js = (await build({ stdin: { contents: page.replaceAll("OTHER", JSON.stringify(other)).replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)), resolveDir: path.join(WEB, "src"), loader: "tsx" },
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

  const there = ([at, first, early]) => { assert.equal(at, first); assert.deepEqual(early, [], "nothing saved as read before the answer"); };
  const near = (y) => assert.ok(y > 40 && y < 200, `the line is ${y} px from the top of the screen`);
  await check("quickHides", "hidden and shown several times before the answer", there);
  await check("leftBeforeTheAnswer", "left again for long before the answer: still before the first one missed", there);
  await check("answeredWhileHidden", "the answer comes while hidden again", there);
  await check("onlineWhileVisible", "the connection comes back while the reader looks: no line, and it is saved as read", ([none, marker, id, gap]) => { assert.equal(none, true); assert.equal(marker, id); assert.ok(gap <= 2); });
  await check("onlineAfterReturn", "the connection comes back twice after the return", there);
  await check("streamFails", "the stream fails and is opened again", ([at, first, early, again]) => { assert.equal(again, true); there([at, first, early]); });
  await check("otherChatMeanwhile", "another chat and back before the answer", there);
  await check("otherChatAtAnswer", "another chat is open when the answer comes", ([at, first, early, none]) => { assert.equal(none, true); there([at, first, early]); });
  await check("many", "more than 200 missed: before the first one in the list, near the top", ([at, first, y, end]) => { assert.equal(at, first); near(y); assert.equal(end, false, "not all saved as read"); });
  await check("manyAndAnOldQuestion", "more than 200 missed while an old question still waits", ([at, first, y]) => { assert.equal(at, first); near(y); });
  await check("streamingWithWords", "a reply still being written: the line is above it, and it is saved as read once finished", ([was, at, first, early, marker]) => { assert.equal(was, first); assert.equal(at, first); assert.ok(!early.includes(first)); assert.equal(marker, first); });
  await check("sentElsewhereAfter", "sending from another device clears it", (x) => assert.deepEqual(x, [true, true]));
  await check("restless", "the same state twenty times over: nothing is drawn or saved again", ([drawn, saved, moved]) => { assert.ok(drawn < 20, `${drawn} changes`); assert.equal(saved, 0); assert.ok(Math.abs(moved) <= 1); });
  await check("readingGoesOn", "what is read after the line stands is saved, and the line stays", ([part, marker, last, at, first]) => { assert.ok(part >= 0 && part < 7, `${part}`); assert.equal(marker, last); assert.equal(at, first); });
  await check("touchedAtTheEnd", "a touch at the end of the chat while waiting: not carried past everything that was missed", ([at, first, y, moved, read, all]) => {
    assert.equal(at, first);
    assert.ok(moved <= 1 || y > 0, `moved ${moved} px, the line is at ${y} px`);
    assert.ok(read < all - 1, "all of it was saved as read unseen");
  });
  const lot = ([at, first, y, read, all]) => { assert.equal(at, first); near(y); assert.ok(read < all - 1, "all of it was saved as read unseen"); };
  await check("oneThenALot", "one came before the phone slept and a lot after: the line near the top, the rest not saved as read", lot);
  await check("freshShortChatALot", "a fresh open of a chat of few messages with many missed", lot);
  await check("shortChatALot", "back in a chat of few messages with many missed", lot);
  await check("alertTappedInTheChat", "an alert tapped with the chat already open", there);
  await check("alertTapped", "an alert tapped with another screen open", there);
  await check("clockAheadAndSent", "a phone clock 5 seconds ahead: sending before the answer keeps the line away", (x) => assert.deepEqual(x, [true]));
  await check("clockBehindAndWroteElsewhere", "a phone clock 5 seconds behind: what was written elsewhere does not keep it away", ([at, first]) => assert.equal(at, first));
  await check("readBeforeTheAnswer", "read to the end before an answer with nothing new: not taken back to the line", ([at, first, moved, gap, marker, last]) => { assert.equal(at, first); assert.ok(Math.abs(moved) <= 1 && gap <= 2, `moved ${moved} px, ${gap} px from the end`); assert.equal(marker, last); });
  await check("readWhileTheConnectionBlinks", "the same with a connection that blinks, never away", ([at, first, moved, gap, marker, last]) => { assert.equal(at, first); assert.ok(Math.abs(moved) <= 1 && gap <= 2, `moved ${moved} px, ${gap} px from the end`); assert.equal(marker, last); });
  await check("sentAndSwitched", "sent before the answer, then another chat and back: no line", (x) => assert.deepEqual(x, [true]));
  await check("switchedAgainAndAgain", "chats switched six times before the answer: the line, and reading is saved after it", ([at, first, early, marker, last]) => { there([at, first, early]); assert.equal(marker, last); });
  await check("openedHiddenAndReconnected", "opened while hidden, and the stream began anew while still hidden", there);
  await check("backgroundTab", "a tab opened in the background: the line when it is first shown, and reading is saved", ([at, first, early, marker, last]) => { there([at, first, early]); assert.equal(marker, last); });
  await check("growsWhileReadingAbove", "a chat grows past what was drawn while the reader is further up: nothing moves", ([moved, top, none, rows]) => { assert.ok(Math.abs(moved) <= 1, `${moved}`); assert.equal(top, true); assert.equal(none, true); assert.equal(rows, 32); });
  await check("sentThenLocked", "sent just before locking: the line is above the reply", ([at, first]) => assert.equal(at, first));
  await check("sentWithoutConnection", "sent with the connection down and tried again: one message, no line", (x) => assert.deepEqual(x, [true, 1]));
  await check("emptyReply", "a reply with no words yet: saved as read only once it is finished", ([early, marker, id, gap]) => { assert.equal(early, false); assert.equal(marker, id); assert.ok(gap <= 2); });
  await check("searchWhileWaiting", "a search result opened before the answer stays where it is", ([at, first, was, now]) => { assert.equal(at, first); assert.ok(was > 0 && was < 812, `${was}`); assert.ok(Math.abs(now - was) <= 2, `from ${was} to ${now}`); });
  await check("searchOpenAtTheAnswer", "a search result opened as the answer comes is what shows", ([at, first, y]) => { assert.equal(at, first); assert.ok(y > 0 && y < 812, `${y}`); });
  await check("twiceUntouched", "away twice, at the end by the arrow", ([at, first, read]) => { assert.equal(read, true); assert.equal(at, first); });
  await check("replyGrew", "a reply that had only its first words when the phone slept: the line near the top, the rest not saved as read", ([was, at, id, y, read]) => { assert.equal(was, id); assert.equal(at, id); near(y); assert.equal(read, false); });
  await check("replyGrewAndMore", "the same touched, with more after it: the unread rest is not passed over", ([at, id, marker]) => { assert.equal(at, id); assert.notEqual(marker, id); });
  await check("burstOnWaking", "the rest comes on the old stream while waking: the line near the top, not all saved as read", lot);
  await check("arrowThenNothing", "to the end with the arrow, then nothing new: left there, and saved", ([was, gap, marker, last]) => { assert.ok(was <= 2 && gap <= 2, `${was}, ${gap}`); assert.equal(marker, last); });
  await check("arrowThenMore", "to the end with the arrow, then more: not taken back to what was read", ([was, at, next, y, read]) => { assert.ok(was <= 2); assert.equal(at, next); near(y); assert.equal(read, true); });
  await check("readOnThenMore", "read on to the end, then more: the line moves on, stays, and reading is saved", ([at, next, y, early, part, old, stays, y2, marker, last]) => { there([at, next, early]); near(y); assert.ok(part < 5); assert.equal(old, true); assert.equal(stays, next); assert.equal(y2, y); assert.equal(marker, last); });
  await check("readOnAndAnsweredWhileHidden", "the same with the answer while hidden", ([at, next, early, y, part]) => { there([at, next, early]); near(y); assert.equal(part, true); });
  await check("lastOneTakenAway", "the last one on screen is taken away: the line does not go to the start of the chat", ([at, first, next]) => assert.ok(at === first || at === next, `${at}, not ${first} or ${next}`));
  await check("hiddenOpenShownAtOnce", "opened while hidden and shown at once", ([at, first, early, marker]) => { there([at, first, early]); assert.equal(marker, first); });
  const grown = ([was, at, id, y, read]) => { assert.equal(was, id); assert.equal(at, id); near(y); assert.equal(read, false, "saved as read unseen"); };
  await check("previewBecameWhole", "a preview that became the whole reply, touched at the end: the line above it, not saved as read", grown);
  await check("previewUntouched", "the same with nobody touching anything", grown);
  await check("grewInTheMiddle", "a reply that grew above a later notice, touched: its rest is not passed over", ([at, id, unread]) => { assert.equal(at, id); assert.equal(unread, true); });
  await check("roomGrew", "more room while waiting, nobody touched anything: the line stays before the first", ([was, now, at, first, y, read]) => { assert.ok(was > 40 && now <= 40, `${was}, ${now}`); assert.equal(at, first); near(y); assert.ok(read < 5); });
  await check("roomGrewThenMoreCame", "more room just after the answer, then a long one: not carried past it", ([was, now, at, first, y, read]) => { assert.ok(was > 40 && now <= 40, `${was}, ${now}`); assert.equal(at, first); near(y); assert.equal(read, false); });
  await check("olderOneChanged", "only an old message changed: the line stays", ([at, first, gap]) => { assert.equal(at, first); assert.ok(gap <= 2); });
  await check("growsAfterTheAnswer", "what is under the line grows, nobody touched anything: the line stays near the top", ([at, first, y, read]) => { assert.equal(at, first); near(y); assert.equal(read, false); });
  await check("arrowAndAtOnceMore", "the answer comes while gliding to the end: the line before the first or the next new one, near the top", ([at, first, next, y]) => { assert.ok(at === first || at === next, at); near(y); });
  await check("refusedBeforeTheAnswer", "what was sent before the answer is refused: the line near the top, the rest not saved as read", ([at, first, y, read]) => { assert.equal(at, first); near(y); assert.ok(read < 7); });
  await check("suggestionTapped", "a suggestion tapped while the line settles: no line, at the end, saved as read", ([found, at, first, none, gap, read]) => { assert.equal(found, true); assert.equal(at, first); assert.equal(none, true); assert.ok(gap <= 2); assert.equal(read, true); });
  await check("suggestionBeforeTheAnswer", "a suggestion tapped before the answer: the same", ([found, none, gap, read]) => { assert.equal(found, true); assert.equal(none, true); assert.ok(gap <= 2); assert.equal(read, true); });
  await check("arrowWhileItSettles", "to the end with the arrow while the line settles, then more: left at the end", ([was, gap, at, first, read]) => { assert.ok(was <= 2 && gap <= 2, `${was}, ${gap}`); assert.equal(at, first); assert.equal(read, true); });
  await check("readOnAndAnEmptyReply", "read to the end, then a reply with no words yet: the line does not vanish", ([at, first, later, gap, read]) => { assert.equal(at, first); assert.equal(later, first); assert.ok(gap <= 2); assert.equal(read, true); });
});

test("the read position and the icon number with the real server", { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-newline-real-")), web = path.join(dir, "web"), data = path.join(dir, "data"), closing = [];
  await buildStyles({ configFile: path.join(WEB, "vite.config.ts"), logLevel: "silent", build: { outDir: web, emptyOutDir: true } });
  const store = new DuetStore(data), auth = new AuthManager(data), duet = new DuetService(store);
  store.updateSettings({ onboarded: true });
  const chat = store.getState().messagesByChannel.everything; chat.length = 0;
  store.badge();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const say = (n, more = {}) => store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "An invented update about the garden shed. ".repeat(10) + n, ...more });
  await wait(5);
  for (let i = 0; i < 12; i++) { say(i); await wait(2); }
  store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  const app = express();
  app.use(express.json()); app.use("/api", createApiRouter(duet, auth)); app.use(express.static(web));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const site = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    for (const close of closing) await close();
    server.closeAllConnections(); await new Promise((r) => server.close(r)); duet.stop(); store.flush();
    await clearAway(dir);
  });
  const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: auth.getActiveToken() }) });
  const p = await phone({ closing, dir, site, cookie: login.headers.getSetCookie()[0].split(";")[0] });
  await p.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{
    let hidden = false, ahead = 0; const now = Date.now.bind(Date), Real = EventSource, open = []; Date.now = () => now() + ahead;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    window.icon = []; navigator.setAppBadge = async n => { icon.push(n); }; navigator.clearAppBadge = async () => { icon.push(0); };
    window.EventSource = class extends Real { constructor(u) { super(u); open.push(this); } };
    window.sleep = () => { hidden = true; document.dispatchEvent(new Event("visibilitychange")); open.forEach(s => s.close()); };
    window.wake = () => { ahead += 1200000; hidden = false; document.dispatchEvent(new Event("visibilitychange")); };
    window.list = () => { let el = document.querySelector("[data-msg]"); while (getComputedStyle(el).overflowY !== "auto") el = el.parentElement; return el; };
    window.before = () => { let el = document.querySelector("[data-new-line]")?.nextElementSibling; while (el && !el.dataset.msg) el = el.nextElementSibling; return el?.dataset.msg ?? null; };
  }` });
  await p.go(() => false);
  assert.ok(await p.until("document.querySelectorAll('[data-msg]').length >= 12", 15000));
  await wait(1200);
  const read = () => store.getState().channels.find((c) => c.id === "everything").lastReadMessageId;
  const dot = () => duet.getSnapshot().channels.find((c) => c.id === "everything").unreadCount;
  assert.equal(store.badge().count, 0);
  await p.js("sleep()"); await wait(200);
  const was = read(), missed = [];
  for (let i = 0; i < 9; i++) { missed.push(say("new " + i).id); await wait(2); }
  assert.equal(store.badge().count, 9);
  p.setHold((url) => url.startsWith("/api/events"));
  await p.js("wake()"); await wait(1500);
  await t.test("nothing is saved while the answer is on its way", () => { assert.equal(read(), was); assert.equal(store.badge().count, 9); assert.equal(dot(), 9); });
  p.setHold(null); p.release();
  assert.ok(await p.until("Boolean(before())", 5000)); await wait(1500);
  const at = await p.js("before()"), part = missed.indexOf(read()), count = store.badge().count, icon = await p.js("icon.at(-1)");
  await t.test("the line is before the first one missed, and the number is exactly what is left to read", () => {
    assert.equal(at, missed[0]); assert.ok(part >= 0 && part < 8, `read up to ${part}`);
    assert.equal(count, 8 - part); assert.equal(icon, count); assert.equal(dot(), count);
  });
  await p.js("list().scrollTop = list().scrollHeight"); await wait(1500);
  const end = await p.js("icon.at(-1)"), still = await p.js("before()");
  await t.test("read to the end: no number, no dot, the line stays", () => { assert.equal(read(), missed.at(-1)); assert.equal(store.badge().count, 0); assert.equal(end, 0); assert.equal(dot(), 0); assert.equal(still, missed[0]); });
  await p.js("sleep()"); await wait(200); await p.js("wake()"); await wait(2000);
  const none = await p.js("before()");
  await t.test("away again with nothing new: no line", () => assert.equal(none, null));
});
