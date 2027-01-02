// The number on the app's icon: counted in one place by Zeus, sent with every alert, and only ever set as it is.
// The phone is a fake here: no test can show that a real icon changes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { randomBytes } from "node:crypto";
import { DuetStore } from "../server/src/store/db.ts";
import { SessionPush } from "../server/src/duet/push.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { showBadge } from "../web/src/badge.ts";
import { zeus as realZeus, phone as realPhone, browser, wait } from "./lib/realZeus.mjs";
import { lab } from "./lib/lab.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const device = (name) => ({ endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: randomBytes(65).toString("base64url"), auth: randomBytes(16).toString("base64url") } });

function setup(t, dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"))) {
  const store = new DuetStore(dir), sent = [];
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.updateSettings({ browserNotifications: true });
  const push = new SessionPush(store, async (_sub, payload) => { sent.push(JSON.parse(payload)); });
  // The count begins when the feature is first used. What was there before does not count.
  store.badge();
  let n = 0;
  const zeus = (content, more = {}, channelId = "everything") =>
    store.addMessage({ channelId, role: "assistant", source: "chat", content, createdAt: new Date(Date.now() + ++n).toISOString(), ...more });
  const user = (content, channelId = "everything") =>
    store.addMessage({ channelId, role: "user", content, createdAt: new Date(Date.now() + ++n).toISOString() });
  const alert = async (id) => { sent.length = 0; push.enqueue({ id, title: "Done", body: "", threadId: "t", failed: false }); await push.drain(); return sent.at(-1); };
  return { dir, store, push, sent, zeus, user, alert };
}

/** A phone's store for small things, as the worker and the page use it. */
const turnOver = () => new Promise((r) => setImmediate(r));
function fakeCaches() {
  const boxes = new Map();
  return {
    boxes,
    has: async (name) => boxes.has(name),
    open: async (name) => {
      const box = boxes.get(name) ?? boxes.set(name, new Map()).get(name);
      // Reading and writing take a moment, as on a phone, so two things under way at once can cross.
      return { match: async (k) => { await turnOver(); return box.get(k)?.clone(); }, put: async (k, v) => { await turnOver(); box.set(k, v); }, delete: async (k) => box.delete(k), keys: async () => [...box.keys()] };
    },
  };
}

/** The real alert worker, on a phone that has icon numbers or has none. */
/** Locks as a browser gives them, shared by a page and its worker. */
function fakeLocks() {
  let last = Promise.resolve();
  return { request: (_name, a, b) => { const work = b ?? a; return (last = last.then(work, work)); } };
}

function worker({ badges = true, caches = fakeCaches(), locks } = {}) {
  const handlers = {}, shown = [], icon = { now: null, calls: [] }, opened = [], told = [], pages = [];
  const navigator = badges ? {
    setAppBadge: async (n) => { icon.calls.push(n); icon.now = n; },
    clearAppBadge: async () => { icon.calls.push(0); icon.now = null; },
    ...(locks ? { locks } : {}),
  } : {};
  const self = {
    navigator, location: { origin: "https://zeus.test" },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, openWindow: async (url) => { opened.push(url.replace("https://zeus.test", "")); },
      matchAll: async () => pages.map((name) => ({ postMessage: (m) => told.push([name, m]) })) },
    registration: { showNotification: async (title, options) => { shown.push({ title, ...options }); } },
  };
  // The worker's few seconds of patience with a lock are a few hundredths here.
  const context = vm.createContext({ self, caches, Response, URL, Date, JSON, Promise, Number, String, encodeURIComponent, AbortController,
    setTimeout: (fn, ms, ...more) => setTimeout(fn, Math.min(ms, 60), ...more), clearTimeout,
    fetch: async () => ({ ok: true }) });
  vm.runInContext(fs.readFileSync(path.join(process.cwd(), "web/public/push-worker.js"), "utf8"), context);
  const push = (payload) => {
    let work;
    handlers.push({ data: { json: () => payload }, waitUntil: (p) => { work = p; } });
    return work;
  };
  /** A tap on the alert that push showed last. */
  const tap = async () => {
    let work;
    handlers.notificationclick({ notification: { close() {}, data: shown.at(-1).data }, waitUntil: (p) => { work = p; } });
    await work;
  };
  return { push, tap, shown, icon, caches, navigator, opened, told, pages };
}

test("counts what Zeus said and the user has not seen: a card once, never the user's own, never a half-written reply", (t) => {
  const { store, zeus, user } = setup(t);
  assert.equal(store.badge().count, 0);
  user("Hello");
  assert.equal(store.badge().count, 0, "the user's own message");
  const writing = zeus("", { streaming: true });
  assert.equal(store.badge().count, 0, "still being written");
  store.updateMessage("everything", writing.id, { content: "Hi.", streaming: false });
  assert.equal(store.badge().count, 1, "finished");
  const awaited = zeus("Still working on this.", { late: true });
  assert.equal(store.badge().count, 1, "stands in for a reply that has not come");
  store.updateMessage("everything", awaited.id, { content: "Here it is.", late: undefined });
  assert.equal(store.badge().count, 2);
  zeus("A session paused and needs your input.", { source: "proactive", cards: [{ id: "c1", kind: "t3_question", status: "pending", title: "Q", createdAt: new Date().toISOString() }] });
  assert.equal(store.badge().count, 3, "a message with a question card is one message");
  zeus("Spoken in a call.", { source: "voice" });
  store.addMessage({ channelId: "everything", role: "system", content: "A note." });
  zeus("   ");
  assert.equal(store.badge().count, 3, "heard, not from Zeus, or empty");
  const other = store.createChannel({ name: "garden" });
  zeus("Roses are fine.", {}, other.id);
  assert.equal(store.badge().count, 4, "every chat counts");
});

test("what was there before the feature does not count", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"));
  const store = new DuetStore(dir);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 5; i++) store.addMessage({ channelId: "everything", role: "assistant", content: "Old " + i, createdAt: new Date(Date.now() - 60_000 + i).toISOString() });
  assert.equal(store.badge().count, 0);
});

test("each alert carries the exact number as it is when sent, and reading on another device lowers it", async (t) => {
  const { store, push, zeus, alert, sent } = setup(t);
  push.subscribe(device("phone"));
  const first = zeus("One."), second = zeus("Two.");
  const a = await alert("a");
  assert.equal(a.badge, 2);
  assert.equal(a.badgeRev, store.badge().rev);
  assert.ok(!("reply" in a) && !("kind" in a) && a.channelId === undefined, "nothing about a message leaves this computer");

  // Written while two were unseen, sent after the computer had read one: the number is the one at sending.
  push.enqueue({ id: "b", title: "Done", body: "", threadId: "t", failed: false });
  assert.equal(store.setLastRead("everything", first.id), true);
  sent.length = 0;
  await push.drain();
  assert.equal(sent[0].badge, 1);
  assert.ok(sent[0].badgeRev > a.badgeRev, "a newer number has a larger rev");

  assert.equal(store.setLastRead("everything", second.id), true);
  assert.equal(store.badge().count, 0);
  assert.equal(store.setLastRead("everything", first.id), false, "reading never goes back");
  assert.equal(store.badge().count, 0);
  const c = await alert("c");
  assert.equal(c.badge, 0, "zero is sent too, so the phone takes the number off");
  const d = await alert("d");
  assert.equal(d.badgeRev, c.badgeRev, "the same number keeps its rev");
});

test("a seen message that goes away, or whose place a reply takes, is handled", (t) => {
  const { store, zeus } = setup(t);
  const a = zeus("One."), placeholder = zeus("Still working.", { late: true, failed: true });
  store.setLastRead("everything", placeholder.id);
  assert.equal(store.badge().count, 0);
  // The reply arrives in the place of what the user saw.
  store.unsee("everything", placeholder.id);
  store.updateMessage("everything", placeholder.id, { content: "Done: all good.", late: undefined, failed: undefined });
  assert.equal(store.getState().channels.find((c) => c.id === "everything").lastReadMessageId, a.id);
  assert.equal(store.badge().count, 1);
  store.setLastRead("everything", placeholder.id);
  assert.equal(store.badge().count, 0);
  // The last message seen is removed: what came before it stays seen.
  store.removeMessage("everything", placeholder.id);
  assert.equal(store.badge().count, 0);
  zeus("New.");
  assert.equal(store.badge().count, 1);
});

test("the phone sets the number it is given and never adds: an alert that arrives late cannot bring an old number back", async () => {
  const w = worker();
  await w.push({ id: "1", title: "Done", body: "", badge: 2, badgeRev: 100 });
  assert.equal(w.icon.now, 2);
  await w.push({ id: "2", title: "Done", body: "", badge: 3, badgeRev: 110 });
  assert.equal(w.icon.now, 3);
  // Sent before the one above, delivered after it.
  await w.push({ id: "late", title: "Done", body: "", badge: 2, badgeRev: 100 });
  assert.equal(w.icon.now, 3, "the older number is ignored");
  assert.equal(w.shown.length, 3, "its alert is still shown");
  // The same alert twice changes nothing.
  await w.push({ id: "2", title: "Done", body: "", badge: 3, badgeRev: 110 });
  assert.equal(w.icon.now, 3);

  // The app is opened and the messages are read: the page sets zero, with the same store as the worker.
  await showBadge({ count: 0, rev: 120 }, w.navigator, w.caches);
  assert.equal(w.icon.now, null, "zero takes the number off");
  await w.push({ id: "late2", title: "Done", body: "", badge: 3, badgeRev: 110 });
  assert.equal(w.icon.now, null, "an alert from before the reading does not put it back");
  await w.push({ id: "3", title: "Done", body: "", badge: 1, badgeRev: 130 });
  assert.equal(w.icon.now, 1);
  // And the page ignores a snapshot older than the last alert.
  await showBadge({ count: 5, rev: 90 }, w.navigator, w.caches);
  assert.equal(w.icon.now, 1);
  assert.ok(w.icon.calls.every((n) => Number.isInteger(n)), "only whole numbers were ever set");
});

test("a phone without icon numbers, or an alert without one, behaves as before", async () => {
  const none = worker({ badges: false });
  await none.push({ id: "1", title: "Done", body: "b", threadId: "t", device: "d", badge: 4, badgeRev: 10 });
  assert.deepEqual(none.shown.map((s) => [s.title, s.body, s.tag]), [["Zeus - Done", "b", "1"]]);
  assert.equal(none.caches.boxes.has("zeus-badge"), false, "nothing is kept either");

  // An alert from a Zeus that sends no number.
  const old = worker();
  await old.push({ id: "1", title: "Done", body: "" });
  assert.equal(old.shown.length, 1);
  assert.deepEqual(old.icon.calls, []);

  // The icon refuses, as when alerts are not allowed: the alert is shown all the same.
  const refused = worker();
  refused.navigator.setAppBadge = async () => { throw new DOMException("no", "NotAllowedError"); };
  await refused.push({ id: "1", title: "Done", body: "", badge: 1, badgeRev: 10 });
  assert.equal(refused.shown.length, 1);

  // The page: no feature, no store, no number, a refusal. None of them throws or sets anything.
  await showBadge({ count: 2, rev: 5 }, {}, undefined);
  await showBadge(undefined, none.navigator, undefined);
  await showBadge({ count: 2, rev: 5 }, { setAppBadge: async () => { throw new Error("no"); }, clearAppBadge: async () => {} }, undefined);
  const calls = [];
  await showBadge({ count: 2, rev: 5 }, { setAppBadge: async (n) => { calls.push(n); }, clearAppBadge: async () => { calls.push(0); } }, undefined);
  assert.deepEqual(calls, [2], "without a store the number is still set");
});

test("a restart keeps the number, and what comes after it is still newer", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"));
  const first = setup(t, dir);
  const a = first.zeus("One.");
  first.zeus("Two.");
  first.store.setLastRead("everything", a.id);
  const before = first.store.badge();
  assert.equal(before.count, 1);
  first.store.flush();

  const store = new DuetStore(dir);
  const after = store.badge();
  assert.deepEqual(after, before, "the same number, and it is not taken for a new one");
  await sleep(2);
  store.addMessage({ channelId: "everything", role: "assistant", content: "Three." });
  const next = store.badge();
  assert.equal(next.count, 2);
  assert.ok(next.rev > before.rev);
  store.flush();
});

test("\"Alert me when Zeus replies\" is on unless turned off, only for devices with alerts on, says nothing of the reply, and stays quiet for a chat on screen", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"));
  const store = new DuetStore(dir), service = new DuetService(store), sent = [];
  t.after(async () => { service.stop(); await sleep(50); store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  assert.equal(store.getState().settings.notifyOnReply, true, "on in a new Zeus");
  // Already in the chat when this version first starts: not counted, and nothing is sent about it.
  const old = store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "From before.", createdAt: new Date(Date.now() - 5000).toISOString() });
  store.updateSettings({ browserNotifications: true });
  service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload)); };
  service.alertReply("everything", store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Nobody has alerts on." }));
  await service.push.drain();
  assert.deepEqual(sent, [], "no device has alerts on, so nothing goes anywhere");
  assert.equal(store.getState().push?.queue.length ?? 0, 0, "and nothing waits for one that turns them on later");
  store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  service.push.subscribe(device("phone"));
  assert.equal(service.getSnapshot().badge.count, 0);
  service.alertReply("everything", old);
  await sleep(20);
  await service.push.drain();
  assert.deepEqual(sent, [], "nothing about a reply from before");
  const reply = (more = {}) => store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "The secret plan is ready.", ...more });
  const told = async (msg) => { sent.length = 0; service.alertReply("everything", msg); await sleep(20); await service.push.drain(); return [...sent]; };

  store.updateSettings({ notifyOnReply: false });
  assert.deepEqual(await told(reply()), [], "turned off: no alert");
  // An older Zeus's settings have no such switch at all: it counts as on.
  delete store.getState().settings.notifyOnReply;
  assert.equal((await told(reply())).length, 1);
  // All alerts turned off, which is the only mute there is.
  store.updateSettings({ browserNotifications: false });
  assert.deepEqual(await told(reply()), [], "the switch for all alerts is respected");
  store.updateSettings({ browserNotifications: true });
  const msg = reply();
  const [alert] = await told(msg);
  assert.equal(alert.title, "New reply");
  assert.equal(alert.body, "Open Zeus to read it.");
  assert.doesNotMatch(JSON.stringify(alert), /secret plan/, "nothing of the reply");
  assert.deepEqual(Object.keys(alert).sort(), ["badge", "badgeRev", "body", "channelId", "device", "failed", "id", "threadId", "title"]);
  assert.equal(alert.channelId, "everything", "the chat to open on a tap, by its id, apart from the words shown");
  // The dots in the menu say the same as the icon.
  const snap = service.getSnapshot();
  assert.equal(snap.channels.reduce((n, c) => n + c.unreadCount, 0), snap.badge.count);
  assert.ok(snap.badge.count > 0 && snap.channels.find((c) => c.id === "everything").unreadCount === snap.badge.count);
  assert.equal(alert.badge, store.badge().count, "with the number, which counts this reply");

  assert.deepEqual(await told(reply({ streaming: true })), [], "not before it is finished");
  assert.deepEqual(await told(reply({ late: true })), [], "nor for one still awaited");
  assert.deepEqual(await told(reply({ source: "voice" })), [], "nor for one spoken in a call");
  assert.deepEqual(await told(store.addMessage({ channelId: "everything", role: "user", content: "Mine." })), []);

  // A device has this chat open and visible, and reads the reply as it arrives.
  service.setViewing("phone-page-1", "everything");
  const read = reply();
  assert.deepEqual(await told(read), [], "not while it is on screen");
  store.setLastRead("everything", read.id);
  service.setViewing("phone-page-1", null);
  await sleep(30);
  await service.push.drain();
  assert.deepEqual(sent, [], "and never once it was read");
  assert.equal(store.getState().push.queue.length, 0);
  assert.equal((await told(reply())).length, 1, "the page is hidden");
  service.setViewing("desk-page-1", "ch_other");
  assert.equal((await told(reply())).length, 1, "another chat is open, not this one");
  service.setViewing("desk-page-1", null);

  // Read on some device before the alert went out: it is dropped.
  const quick = reply();
  sent.length = 0;
  service.push.enqueue({ id: quick.id, title: "New reply", body: "Open Zeus to read it.", threadId: "", failed: false, kind: "reply", reply: { channelId: "everything", messageId: quick.id } });
  store.setLastRead("everything", quick.id);
  await service.push.drain();
  assert.deepEqual(sent, []);

  // Turned off again while one waits.
  const waiting = reply();
  service.push.enqueue({ id: waiting.id, title: "New reply", body: "Open Zeus to read it.", threadId: "", failed: false, kind: "reply", reply: { channelId: "everything", messageId: waiting.id } });
  store.updateSettings({ notifyOnReply: false });
  await service.push.drain();
  assert.deepEqual(sent, []);
});

test("the real app: a hidden page shows the number and marks nothing seen; looking at the chat takes it off", { skip: !browser && "no browser" }, async (t) => {
  const z = await realZeus(t, (store) => {
    store.badge();
    for (const [i, content] of ["One.", "Two.", "Three."].entries()) {
      store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content, createdAt: new Date(Date.now() + 1000 + i).toISOString() });
    }
    store.addMessage({ channelId: "everything", role: "user", content: "Mine.", createdAt: new Date(Date.now() + 2000).toISOString() });
  });
  const count = async () => (await (await fetch(`${z.site}/api/snapshot`, { headers: { cookie: z.cookie } })).json()).badge.count;
  assert.equal(await count(), 3);
  const p = await realPhone(z);
  // An installed app with icon numbers, open but not on screen.
  await p.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__icon = { now: "untouched", calls: [] }; window.__hidden = true;
    Object.defineProperty(navigator, "setAppBadge", { configurable: true, value: async (n) => { __icon.calls.push(n); __icon.now = n; } });
    Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: async () => { __icon.calls.push(0); __icon.now = null; } });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => window.__hidden });` });
  await p.go(null);
  assert.ok(await p.until(`window.__icon?.now === 3`), "the number from Zeus is put on the icon");
  assert.ok(await p.until(`document.querySelectorAll("[data-msg]").length >= 4`));
  await wait(1500);
  assert.equal(await count(), 3, "a hidden page has seen nothing");
  assert.deepEqual(JSON.parse(await p.js(`fetch("/api/snapshot").then(r => r.json()).then(s => JSON.stringify(s.settings.notifyOnReply))`)), true);
  assert.ok(!p.asked().some((u) => u.endsWith("/read")), "and has not said it did");
  assert.ok(p.asked().includes("/api/viewing"), "it says which chat it shows, or that it shows none");

  await p.js(`window.__hidden = false; document.dispatchEvent(new Event("visibilitychange")); 1`);
  assert.ok(await p.until(`window.__icon.now === null`), "seen: the number is taken off");
  assert.equal(await count(), 0);
  assert.deepEqual(await p.js(`__icon.calls.filter((n, i, all) => n !== all[i - 1])`), [3, 0], "set as given, then cleared, nothing in between");
});

test("a tap on a reply's alert goes to the chat the reply is in, with the app closed or open elsewhere; other alerts as before", async () => {
  const w = worker();
  await w.push({ id: "r1", title: "New reply", body: "Open Zeus to read it.", threadId: "", channelId: "ch_garden", badge: 1, badgeRev: 5 });
  assert.equal(w.shown[0].title + " " + w.shown[0].body, "Zeus - New reply Open Zeus to read it.", "the words shown name no chat");
  // The app is closed: it starts in that chat.
  await w.tap();
  assert.deepEqual(w.opened, ["/?channel=ch_garden"]);
  assert.deepEqual(w.told, []);
  // The app is open, on whatever chat: its page is told where to go.
  w.pages.push("open page");
  await w.tap();
  assert.equal(JSON.stringify(w.told), JSON.stringify([["open page", { zeusOpenChat: "ch_garden" }]]));
  assert.equal(w.opened.length, 2);

  // Alerts that are not about a reply open what they always opened, and tell no page anything.
  w.told.length = w.opened.length = 0;
  await w.push({ id: "q", title: "T3 question", body: "", threadId: "", questionId: "card_1" });
  await w.tap();
  await w.push({ id: "f", title: "Done", body: "", threadId: "thread-9" });
  await w.tap();
  await w.push({ id: "t", title: "Test alert", body: "", threadId: "" });
  await w.tap();
  assert.deepEqual(w.opened, ["/?question=card_1", "/?session=thread-9", "/"]);
  assert.deepEqual(w.told, []);
});

/** A real click with the mouse on the middle of what `find` (an expression) gives. */
async function click(p, find) {
  const at = JSON.parse(await p.js(`(() => { const el = ${find}; if (!el) return "null"; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`));
  assert.ok(at, "nothing to click: " + find);
  for (const type of ["mousePressed", "mouseReleased"]) await p.cdp("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
}
const settings = async (z) => (await (await fetch(`${z.site}/api/snapshot`, { headers: { cookie: z.cookie } })).json()).settings;

test("the real app on a desktop: the switch shows on, turns off with a click, stays off after a reload, and then no reply sends an alert", { skip: !browser && "no browser" }, async (t) => {
  const z = await realZeus(t, () => {});
  const p = await realPhone(z);
  await p.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const box = `[...document.querySelectorAll("label")].find((l) => l.textContent.includes("Alert me when Zeus replies"))?.querySelector("input")`;
  const open = async () => {
    await p.go(null);
    assert.ok(await p.until(`Boolean(document.querySelector('[aria-label="Open settings"]'))`), "the app is up");
    await click(p, `document.querySelector('[aria-label="Open settings"]')`);
    assert.ok(await p.until(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Alerts & briefs")`), "Settings opened");
    await click(p, `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Alerts & briefs")`);
    assert.ok(await p.until(`Boolean(${box})`), "the switch is there");
    // The panel above it grows once it has loaded and moves the switch down, maybe between measuring and clicking.
    assert.ok(await p.until(`Boolean(document.querySelector('[data-fy="controls"] button'))`), "and what is above it has loaded");
  };
  await open();
  assert.equal(await p.js(`${box}.checked`), true, "on unless turned off");
  assert.equal((await settings(z)).notifyOnReply, true);
  assert.ok(await p.until(`true`) && p.asked().includes("/api/viewing"), "and the page says which chat it shows");

  await click(p, box);
  assert.ok(await p.until(`${box}.checked === false`), "the click turns it off");
  assert.equal((await settings(z)).notifyOnReply, false, "and Zeus has it");

  await open();
  assert.equal(await p.js(`${box}.checked`), false, "still off after a reload");
  await wait(600);
  assert.ok(!p.asked().includes("/api/viewing"), "turned off, the page no longer says which chat it shows");

  // What that Zeus saved, read by a Zeus of our own with a pretend phone: a finished reply sends nothing.
  for (let i = 0; i < 100 && !/"notifyOnReply":\s*false/.test(fs.readFileSync(path.join(z.data, "state.json"), "utf8")); i++) await wait(100);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"));
  fs.copyFileSync(path.join(z.data, "state.json"), path.join(dir, "state.json"));
  const store = new DuetStore(dir), service = new DuetService(store), sent = [];
  t.after(async () => { service.stop(); await sleep(50); store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  assert.equal(store.getState().settings.notifyOnReply, false, "saved on disk");
  store.updateSettings({ browserNotifications: true });
  service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload)); };
  service.push.subscribe(device("phone"));
  const reply = () => store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "A reply." });
  service.alertReply("everything", reply());
  await sleep(20);
  await service.push.drain();
  assert.deepEqual(sent, [], "no alert");
  // The click back on brings them back.
  await click(p, box);
  assert.ok(await p.until(`${box}.checked === true`));
  assert.equal((await settings(z)).notifyOnReply, true);
  store.updateSettings({ notifyOnReply: (await settings(z)).notifyOnReply });
  service.alertReply("everything", reply());
  await sleep(20);
  await service.push.drain();
  assert.equal(sent.length, 1);
});

test("the real app: started from a reply's alert it opens that chat, an open app goes there when told, and a chat that is gone gives the main one", { skip: !browser && "no browser" }, async (t) => {
  let garden;
  const z = await realZeus(t, (store) => {
    store.badge();
    garden = store.createChannel({ name: "garden" }).id;
    store.addMessage({ channelId: garden, role: "assistant", source: "chat", content: "Roses are fine.", createdAt: new Date(Date.now() + 1000).toISOString() });
    store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Main chat here.", createdAt: new Date(Date.now() + 1000).toISOString() });
  });
  const snap = async () => (await fetch(`${z.site}/api/snapshot`, { headers: { cookie: z.cookie } })).json();
  const dots = async () => Object.fromEntries((await snap()).channels.map((c) => [c.id, c.unreadCount]));
  assert.deepEqual([(await dots())[garden], (await dots()).everything, (await snap()).badge.count], [1, 1, 2], "a dot on each chat, two on the icon");
  const p = await realPhone(z);
  const shows = (text) => `[...document.querySelectorAll("[data-msg]")].some((m) => m.textContent.includes(${JSON.stringify(text)}))`;
  const tell = (id) => p.js(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { zeusOpenChat: ${JSON.stringify(id)} } })); 1`);

  // Closed, then opened by the tap.
  await p.go(null, `/?channel=${garden}`);
  assert.ok(await p.until(shows("Roses are fine.")), "the chat the reply is in");
  assert.equal(await p.js(shows("Main chat here.")), false);
  assert.equal(await p.js(`location.search`), "", "the address is tidied, so a reload is an ordinary start");
  // Seen there: that chat's dot goes, the other stays, and the icon says one.
  for (let i = 0; i < 100 && (await snap()).badge.count !== 1; i++) await wait(50);
  assert.deepEqual([(await dots())[garden], (await dots()).everything, (await snap()).badge.count], [0, 1, 1]);

  // Open on the main chat when a tap comes.
  await p.go(null);
  assert.ok(await p.until(shows("Main chat here.")));
  for (let i = 0; i < 100 && (await snap()).badge.count !== 0; i++) await wait(50);
  await tell(garden);
  assert.ok(await p.until(shows("Roses are fine.")), "the open app goes to the reply's chat");
  assert.deepEqual([(await dots())[garden], (await dots()).everything, (await snap()).badge.count], [0, 0, 0], "no dot anywhere, nothing on the icon");

  // The chat has been deleted since.
  await tell("ch_gone");
  assert.ok(await p.until(shows("Main chat here.")), "the main chat, from an open app");
  await tell(garden);
  assert.ok(await p.until(shows("Roses are fine.")));
  await p.go(null, "/?channel=ch_gone");
  assert.ok(await p.until(shows("Main chat here.")), "and from a closed one");
});

test("two things handled at once cannot bring an old number back: looking up, comparing and setting are one step", async () => {
  // A phone wakes and gets two alerts together, the newer one first. No locks in this browser: the worker's own take turns.
  const w = worker();
  await w.push({ id: "0", title: "Done", body: "", badge: 1, badgeRev: 10 });
  await Promise.all([w.push({ id: "b", title: "Done", body: "", badge: 3, badgeRev: 12 }), w.push({ id: "a", title: "Done", body: "", badge: 2, badgeRev: 11 })]);
  assert.equal(w.icon.now, 3, "the newer number stays");
  assert.equal(w.shown.length, 3, "all three alerts are shown");
  const inOrder = worker();
  await Promise.all([inOrder.push({ id: "a", title: "Done", body: "", badge: 2, badgeRev: 11 }), inOrder.push({ id: "b", title: "Done", body: "", badge: 3, badgeRev: 12 })]);
  assert.equal(inOrder.icon.now, 3);

  // The open app reads everything while a late alert is being handled, in either order. They share the browser's lock.
  for (const pageFirst of [true, false]) {
    const both = worker({ locks: fakeLocks() });
    const page = () => showBadge({ count: 0, rev: 20 }, both.navigator, both.caches);
    const late = () => both.push({ id: "c", title: "Done", body: "", badge: 4, badgeRev: 15 });
    await Promise.all(pageFirst ? [page(), late()] : [late(), page()]);
    assert.equal(both.icon.now, null, "what the page read last stands, page first: " + pageFirst);
    assert.equal(both.shown.length, 1);
  }

  // The page alone, without locks: two snapshots at once.
  const calls = [], nav = { setAppBadge: async (n) => { calls.push(n); }, clearAppBadge: async () => { calls.push(0); } }, store = fakeCaches();
  await Promise.all([showBadge({ count: 3, rev: 12 }, nav, store), showBadge({ count: 2, rev: 11 }, nav, store)]);
  assert.deepEqual(calls, [3]);
  // A step that fails does not block the ones after it.
  const stuck = worker();
  stuck.navigator.setAppBadge = async () => { throw new Error("no"); };
  await stuck.push({ id: "x", title: "Done", body: "", badge: 2, badgeRev: 5 });
  stuck.navigator.setAppBadge = async (n) => { stuck.icon.now = n; };
  await stuck.push({ id: "y", title: "Done", body: "", badge: 3, badgeRev: 6 });
  assert.equal(stuck.icon.now, 3);
});

test("one event posted to the main chat and to its own chats counts once, and seeing any copy is seeing it", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  t.after(async () => { service.stop(); await sleep(50); store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  store.badge();
  await sleep(3);
  const project = store.createChannel({ name: "garden", linkedProjectId: "p1" }).id;
  assert.ok(store.getState().channels.some((c) => c.id === "ch_pr_watch"), "the chat for pull requests is there");
  const card = { id: "card_1", kind: "session_event", status: "info", title: "PR", createdAt: new Date().toISOString() };
  const look = () => { const s = service.getSnapshot(); return { icon: s.badge.count, dots: Object.fromEntries(s.channels.filter((c) => c.unreadCount).map((c) => [c.id, c.unreadCount])) }; };
  const agree = (where) => { const { icon, dots } = look(); assert.equal(icon > 0, Object.keys(dots).length > 0, "a number exactly when there is a dot: " + where); };

  // In the main chat, the project's chat and the one for pull requests.
  service.postSessionEvent({ threadId: "t1", title: "Build", projectId: "p1" }, "**PR #1** was merged.", card, true);
  assert.deepEqual(look(), { icon: 1, dots: { everything: 1, [project]: 1, ch_pr_watch: 1 } }, "one on the icon, a dot on each chat that shows it");
  agree("posted");
  // Something else, only in the project's chat.
  const own = store.addMessage({ channelId: project, role: "assistant", source: "chat", content: "Roses are fine." });
  assert.equal(look().icon, 2);

  // Seen in the main chat: it is seen everywhere.
  store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  assert.deepEqual(look(), { icon: 1, dots: { [project]: 1 } }, "its copies no longer count, the other message does");
  agree("one copy seen");
  store.setLastRead(project, own.id);
  assert.deepEqual(look(), { icon: 0, dots: {} });
  agree("all seen");

  // The other way round: seen in its own chat first.
  service.postSessionEvent({ threadId: "t1", title: "Build", projectId: "p1" }, "**PR #2** checks are green.", { ...card, id: "card_2" }, true);
  assert.equal(look().icon, 1);
  store.setLastRead("ch_pr_watch", store.getState().messagesByChannel.ch_pr_watch.at(-1).id);
  assert.deepEqual(look(), { icon: 0, dots: {} });
  // Two events are two.
  service.postSessionEvent({ threadId: "t1", title: "Build", projectId: "p1" }, "**PR #3** was merged.", { ...card, id: "card_3" }, true);
  service.postSessionEvent({ threadId: "t2", title: "Other", projectId: null }, "**Other** finished.", { ...card, id: "card_4" });
  assert.equal(look().icon, 2);
  assert.equal(look().dots.everything, 2);
  agree("two events");
});

test("a phone put away without saying so: the alert waits for it, then goes out once; read meanwhile it is dropped; a restart keeps it", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"));
  const sent = [];
  const start = () => {
    const store = new DuetStore(dir), service = new DuetService(store);
    store.updateSettings({ browserNotifications: true });
    service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload).id); };
    service.viewingMs = 400;
    service.push.graceMs = 400;
    return { store, service };
  };
  let { store, service } = start();
  t.after(async () => { service.stop(); await sleep(50); store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  service.push.subscribe(device("phone"));
  store.badge();
  await sleep(3);
  const reply = () => store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Checked. All fine." });
  const held = () => store.getState().push.queue.filter((j) => j.held).map((j) => j.notice.id);

  // The phone showed the chat, then went dark without a word. The reply comes soon after.
  service.setViewing("phone-page", "everything");
  const first = reply();
  service.alertReply("everything", first);
  await sleep(150);
  assert.deepEqual(sent, [], "it may still be looking");
  assert.deepEqual(held(), [first.id], "the alert waits");
  await sleep(500);
  assert.deepEqual(sent, [first.id], "nobody shows the chat any more: it goes out, by itself");
  await sleep(300);
  await service.push.drain();
  assert.deepEqual(sent, [first.id], "once");
  assert.equal(store.getState().push.queue.length, 0);

  // It really was looking, and the reply was read: nothing is sent.
  sent.length = 0;
  service.setViewing("phone-page", "everything");
  const second = reply();
  service.alertReply("everything", second);
  await sleep(100);
  store.setLastRead("everything", second.id);
  await sleep(600);
  assert.deepEqual(sent, []);
  assert.equal(store.getState().push.queue.length, 0, "dropped, not kept");

  // Another device does watch the chat and keeps saying so, without having the reply on screen.
  const third = reply();
  service.setViewing("desk-page", "everything");
  service.alertReply("everything", third);
  for (let i = 0; i < 5; i++) { await sleep(200); service.setViewing("desk-page", "everything"); }
  assert.deepEqual(sent, [], "nothing while a device really shows the chat");
  assert.deepEqual(held(), [third.id]);

  // Zeus stops and starts again with the alert still waiting.
  store.flush();
  service.stop();
  ({ store, service } = start());
  assert.deepEqual(held(), [third.id], "kept across the restart");
  await service.push.drain();
  assert.deepEqual(sent, [], "whoever was watching gets a moment to say so again");
  await sleep(700);
  assert.deepEqual(sent, [third.id], "nobody did: it goes out");
  await sleep(500);
  await service.push.drain();
  assert.deepEqual(sent, [third.id], "once");
  // Told that the page is hidden, there is nothing to wait for.
  service.setViewing("phone-page", "everything");
  const fourth = reply();
  service.alertReply("everything", fourth);
  await sleep(50);
  service.setViewing("phone-page", null);
  await sleep(100);
  assert.deepEqual(sent, [third.id, fourth.id]);
});

test("a lock that refuses, or that is never given, does not leave the number stuck, and the step is never done twice", async () => {
  const refusing = { request: async () => { throw new DOMException("no", "SecurityError"); } };
  const never = { request: () => new Promise(() => {}) };
  // Given only long after the wait is over, although it was called off.
  const tardy = { request: (_name, _options, work) => new Promise((r) => setTimeout(r, 200)).then(work) };
  for (const [how, locks] of [["refuses", refusing], ["is never given", never], ["comes far too late", tardy]]) {
    const w = worker({ locks });
    await w.push({ id: "1", title: "Done", body: "", badge: 2, badgeRev: 10 });
    assert.equal(w.icon.now, 2, "the worker sets the number when the lock " + how);
    assert.equal(w.shown.length, 1);
    await showBadge({ count: 0, rev: 11 }, w.navigator, w.caches, 60);
    assert.equal(w.icon.now, null, "and so does the page");
    await w.push({ id: "old", title: "Done", body: "", badge: 5, badgeRev: 9 });
    assert.equal(w.icon.now, null, "the older number is still ignored");
    await sleep(350);
    assert.deepEqual(w.icon.calls, [2, 0], "each change was made once, when the lock " + how);
  }
  // A lock that works is used, and waited for as long as it takes within the time allowed.
  const slow = { request: (_name, _options, work) => new Promise((r) => setTimeout(r, 20)).then(work) };
  const fine = worker({ locks: slow });
  await Promise.all([fine.push({ id: "b", title: "Done", body: "", badge: 3, badgeRev: 12 }), fine.push({ id: "a", title: "Done", body: "", badge: 2, badgeRev: 11 })]);
  assert.deepEqual(fine.icon.calls, [3]);
});

test("somebody is at the screen only after a touch, a key, a pointer movement or coming to the app; a call counts throughout", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { present, noteActivity, onComeBack, holdPresent, IDLE_MS } = await import("../web/src/presence.ts?fresh=" + Math.random());
  assert.equal(IDLE_MS, 5 * 60_000);
  let back = 0;
  const stop = onComeBack(() => { back++; });
  assert.equal(present(), true, "opening the app is something a person did");
  t.mock.timers.tick(IDLE_MS - 1000);
  assert.equal(present(), true);
  noteActivity();
  assert.equal(back, 0, "someone who never left has not come back");
  t.mock.timers.tick(IDLE_MS + 1);
  assert.equal(present(), false, "five minutes without a sign");
  noteActivity();
  assert.equal(present(), true);
  assert.equal(back, 1, "what waited for them hears of it at once, once");
  // A call: nobody touches the screen for a long time.
  const end = holdPresent();
  t.mock.timers.tick(30 * 60_000);
  assert.equal(present(), true, "in a call the person is there");
  end();
  assert.equal(present(), true, "and still just after it");
  t.mock.timers.tick(IDLE_MS + 1);
  assert.equal(present(), false);
  stop();
  noteActivity();
  assert.equal(back, 1);
});

test("the real app on a desktop left open with nobody there: a reply is not marked read and the phone is told; back at the screen it counts as read at once", { skip: !browser && "no browser" }, async (t) => {
  const z = await lab(t);
  const p = await realPhone(z);
  await p.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  // The page's clock can be moved on, to make minutes pass in which nobody touched anything.
  await p.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `window.__later = 0; { const real = Date.now.bind(Date); Date.now = () => real() + window.__later; }` });
  const shows = (text) => `[...document.querySelectorAll("[data-msg]")].some((m) => m.textContent.includes(${JSON.stringify(text)}))`;
  const count = () => z.store.badge().count;
  const said = () => z.hits.filter((h) => h.url === "/viewing").map((h) => h.body.channelId);
  const alerts = () => z.sent.map((a) => a.title);
  await p.go(null);
  assert.ok(await p.until(`Boolean(document.querySelector('[aria-label="Open settings"]'))`), "the app is up");
  assert.ok(await p.until(`true`) && await (async () => { for (let i = 0; i < 100 && !said().length; i++) await wait(50); return said().at(-1) === "everything"; })(), "it says it shows the main chat");

  // Someone is there: as in 19.1, a reply at the end of the chat is read as it arrives, and the phone hears nothing.
  z.reply("First reply.");
  assert.ok(await p.until(shows("First reply.")));
  for (let i = 0; i < 100 && count(); i++) await wait(50);
  assert.equal(count(), 0, "read by the person at the screen");
  await wait(300);
  assert.deepEqual(alerts(), []);

  // Six minutes in which nobody touched anything. The window is still open and visible.
  await p.js(`window.__later += 6 * 60_000; 1`);
  z.reply("Second reply.");
  assert.ok(await p.until(shows("Second reply.")), "the page shows it, and scrolls to it by itself");
  await wait(2500);
  assert.equal(count(), 1, "nobody saw it, so it is not read");
  assert.ok(!z.hits.slice(-20).some((h) => /\/read$/.test(h.url) && h.body?.messageId === z.store.getState().messagesByChannel.everything.at(-1).id), "and the page did not say it was");
  // Within its next regular report the page says that nobody is there, and the phone is told.
  for (let i = 0; i < 600 && !alerts().length; i++) await wait(50);
  assert.deepEqual(alerts(), ["New reply"], "the phone is told");
  assert.equal(z.sent[0].badge, 1);
  assert.equal(said().at(-1), null, "the page said it shows the chat to nobody");

  // Back at the screen: one key.
  const before = z.hits.length;
  await p.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
  await p.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
  for (let i = 0; i < 60 && count(); i++) await wait(50);
  assert.equal(count(), 0, "what is on screen counts as read at once");
  assert.ok(z.hits.slice(before).some((h) => h.url === "/viewing" && h.body.channelId === "everything"), "and the page shows the chat to somebody again");
  // A real movement of the pointer counts too; the page moving under a still pointer does not.
  await p.js(`window.__later += 6 * 60_000; 1`);
  z.reply("Third reply.");
  assert.ok(await p.until(shows("Third reply.")));
  await wait(1500);
  assert.equal(count(), 1);
  await p.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 400, y: 300 });
  await p.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 420, y: 310 });
  for (let i = 0; i < 60 && count(); i++) await wait(50);
  assert.equal(count(), 0);
  assert.deepEqual(alerts().length, 1, "read before its own alert went out: no second alert");
});

test("while an alert waits, a check that changes nothing writes nothing to disk", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-"));
  const store = new DuetStore(dir), service = new DuetService(store), sent = [];
  t.after(async () => { service.stop(); await sleep(50); store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  store.updateSettings({ browserNotifications: true });
  service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload).id); };
  service.push.subscribe(device("phone"));
  store.badge();
  await sleep(3);
  service.setViewing("desk-page", "everything");
  const held = store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Held." });
  service.alertReply("everything", held);
  await sleep(50);
  assert.equal(store.getState().push.queue.length, 1);
  assert.match(fs.readFileSync(path.join(dir, "state.json"), "utf8"), new RegExp(held.id), "the waiting alert is on disk, for a restart");
  let writes = 0;
  const flush = store.flush.bind(store);
  store.flush = () => { writes++; flush(); };
  for (let i = 0; i < 10; i++) await service.push.drain();
  assert.equal(writes, 0, "ten regular checks with one alert waiting");
  // Something does change: a second alert.
  service.alertReply("everything", store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Held too." }));
  await sleep(50);
  assert.equal(writes, 1, "a change is written, once");
  for (let i = 0; i < 5; i++) await service.push.drain();
  assert.equal(writes, 1);
  store.flush = flush;
  service.push.graceMs = 0;
  service.setViewing("desk-page", null);
  await sleep(80);
  assert.equal(sent.length, 2, "and both still go out");
});

test("a device's alert history holds what was sent or given up, not replies that were read first; a test alert reads its own line", async (t) => {
  const { store, push, zeus } = setup(t);
  const phone = device("phone");
  push.subscribe(phone);
  const history = () => store.getState().push.devices[0].history;
  store.updateSettings({ notifyOnSessionComplete: true });
  push.enqueue({ id: "finished-1", title: "Done", body: "", threadId: "t", failed: false });
  assert.deepEqual(history(), [], "written, not yet sent: no line");
  await push.drain();
  assert.deepEqual(history().map((a) => [a.id, a.kind, Boolean(a.accepted)]), [["finished-1", "finished", true]]);
  assert.ok(history()[0].queued <= history()[0].accepted, "with the time it was written");

  // Twenty-five replies, each read on the computer before its alert went out.
  for (let i = 0; i < 25; i++) {
    const m = zeus("Reply " + i);
    push.enqueue({ id: m.id, title: "New reply", body: "Open Zeus to read it.", threadId: "", failed: false, kind: "reply", reply: { channelId: "everything", messageId: m.id } });
    store.setLastRead("everything", m.id);
    await push.drain();
  }
  assert.deepEqual(history().map((a) => a.id), ["finished-1"], "the real alert has not been pushed out of the short history");
  // Given up for another reason: it has a line that says why.
  store.updateSettings({ notifyOnSessionComplete: false });
  push.enqueue({ id: "finished-2", title: "Done", body: "", threadId: "t", failed: false });
  await push.drain();
  assert.deepEqual(history().map((a) => [a.id, a.skipped]), [["finished-1", undefined], ["finished-2", "turned off"]]);

  // "Send test": while it is on its way another alert goes out to the same device.
  store.updateSettings({ notifyOnSessionComplete: true });
  let during = true;
  push.send = async (_sub, payload) => {
    if (JSON.parse(payload).title === "Test alert" && during) {
      during = false;
      push.enqueue({ id: "finished-3", title: "Done", body: "", threadId: "t", failed: false });
      await push.drain();
    }
  };
  const result = await push.test(phone.endpoint);
  assert.equal(result.last.kind, "test", "it reports on its own alert");
  assert.ok(result.last.accepted);
  assert.deepEqual(history().map((a) => a.kind), ["finished", "finished", "finished", "test"]);
  // One that fails says so on its own line too.
  push.send = async () => { throw Object.assign(new Error("x"), { statusCode: 500 }); };
  await assert.rejects(push.test(phone.endpoint), /Push provider failed \(500\)/);
  assert.deepEqual([history().at(-1).kind, history().at(-1).error, history().at(-1).accepted], ["test", "500", undefined]);
});

test("with the internet or the provider out, an alert is tried again ever more slowly until it is too old, and goes out once", async (t) => {
  const { store, push } = setup(t);
  const phone = device("phone"), tries = [], sent = [];
  let fail = () => Object.assign(new Error("fetch failed"), {});
  push.send = async (_sub, payload) => { tries.push(Date.now()); const e = fail(); if (e) throw e; sent.push(JSON.parse(payload).id); };
  push.retryMs = 30;
  push.retryMaxMs = 240;
  push.subscribe(phone);
  store.updateSettings({ notifyOnSessionComplete: true });
  const queue = () => store.getState().push.queue;
  const history = () => store.getState().push.devices[0]?.history ?? [];
  push.enqueue({ id: "a", title: "Done", body: "", threadId: "t", failed: false });
  await push.drain();
  // Checks come much more often than the tries: a try is not made before its time.
  for (let i = 0; i < 20; i++) { await push.drain(); await sleep(5); }
  assert.ok(tries.length >= 2 && tries.length <= 4, "tries so far: " + tries.length);
  await sleep(1300);
  assert.ok(tries.length >= 7, "it goes on trying by itself, well past five tries: " + tries.length);
  assert.equal(queue().length, 1, "and is still waiting");
  assert.deepEqual(history(), [], "nothing is written down while it may still go out");
  const gaps = tries.slice(1).map((at, i) => at - tries[i]);
  assert.ok(gaps[0] >= 25 && gaps[1] >= 50 && gaps[2] >= 100, "each wait is longer than the last: " + gaps);
  assert.ok(gaps.slice(4).every((g) => g >= 200 && g < 600), "up to a longest wait: " + gaps);
  // The provider is back.
  fail = () => null;
  await sleep(400);
  assert.deepEqual(sent, ["a"]);
  const done = tries.length;
  for (let i = 0; i < 5; i++) await push.drain();
  await sleep(300);
  assert.equal(tries.length, done, "sent once, and never again");
  assert.equal(queue().length, 0);
  assert.deepEqual(history().map((a) => [a.id, Boolean(a.accepted), a.error]), [["a", true, undefined]]);

  // Busy (429) and broken (503) are waited out too. A plain refusal (400) is final at once.
  for (const [code, kept] of [[429, 1], [503, 1], [400, 0]]) {
    fail = () => Object.assign(new Error("x"), { statusCode: code });
    push.enqueue({ id: "c" + code, title: "Done", body: "", threadId: "t", failed: false });
    await push.drain();
    assert.equal(queue().length, kept, "after a " + code);
    fail = () => null;
    await sleep(120);
  }
  assert.deepEqual(sent, ["a", "c429", "c503"]);
  assert.deepEqual(history().at(-1).error, "400");

  // Too old: it is dropped, and its line says what stood in the way.
  fail = () => Object.assign(new Error("fetch failed"), {});
  push.enqueue({ id: "old", title: "Done", body: "", threadId: "t", failed: false });
  await push.drain();
  queue()[0].expires = Date.now() + 100;
  await sleep(500);
  assert.equal(queue().length, 0);
  assert.deepEqual([history().at(-1).id, history().at(-1).skipped, history().at(-1).error], ["old", "expired", "network"]);

  // The provider says the device is gone: it stops at once, for everything that waits for it.
  fail = () => Object.assign(new Error("gone"), { statusCode: 410 });
  push.enqueue({ id: "g1", title: "Done", body: "", threadId: "t", failed: false });
  push.enqueue({ id: "g2", title: "Done", body: "", threadId: "t", failed: false });
  const at = tries.length;
  await push.drain();
  await sleep(300);
  assert.equal(tries.length, at + 1, "one try, no more");
  assert.equal(store.getState().push.devices.length, 0);
  assert.equal(queue().length, 0);
});

test("a saved queue of either kind is read, waits its time, and an alert the phone has confirmed is not sent again; the number is exact", async (t) => {
  const first = setup(t), phone = device("phone");
  first.push.subscribe(phone);
  const replies = ["One", "Two", "Three"].map((x) => first.zeus(x));
  const job = (m, more) => ({ notice: { id: m.id, title: "New reply", body: "To " + m.id, threadId: "", failed: false, kind: "reply", reply: { channelId: "everything", messageId: m.id } },
    endpoint: phone.endpoint, expires: Date.now() + 60_000, attempts: 1, ...more });
  // One of a build that called it `next`, one of a build that calls it `retryAt`, and one from before either.
  first.store.getState().push.queue = [job(replies[0], { next: Date.now() + 250 }), job(replies[1], { retryAt: Date.now() + 250 }), job(replies[2], {})];
  first.store.flush();
  const store = new DuetStore(first.dir), sent = [], push = new SessionPush(store, async (_sub, body) => { sent.push(JSON.parse(body)); });
  push.graceMs = 0;
  await push.drain();
  assert.deepEqual(sent.map((a) => a.id), [replies[2].id], "the other two are not tried before their time");
  assert.equal(sent[0].badge, 3);
  // The answer to the earlier try got lost, but the phone has shown the first one.
  push.acknowledge({ id: replies[0].id, received: Date.now(), displayed: Date.now() });
  assert.equal(store.getState().push.queue.length, 1);
  await sleep(500); await push.drain();
  assert.deepEqual(sent.map((a) => a.id), [replies[2].id, replies[1].id]);
  assert.equal(sent[1].badge, 3, "each reply counts once, however often its alert was tried");
  assert.equal(store.getState().push.queue.length, 0);
  assert.ok(!store.getState().push.devices[0].history.some((a) => a.skipped || a.error));
  store.flush();
});

test("an end-of-day wrap-up is one on the icon, though it is in two chats", (t) => {
  const { store, zeus } = setup(t), service = new DuetService(store);
  assert.ok(store.getState().channels.some((c) => c.id === "ch_morning_brief"));
  service.presentBrief(zeus("Good day's work.", { source: "morning_brief" }), true);
  const { badge, channels } = service.getSnapshot();
  assert.equal(badge.count, 1);
  assert.deepEqual(channels.filter((c) => c.unreadCount).map((c) => [c.id, c.unreadCount]).sort(), [["ch_morning_brief", 1], ["everything", 1]]);
  store.setLastRead("ch_morning_brief", store.getState().messagesByChannel.ch_morning_brief.at(-1).id);
  assert.equal(service.getSnapshot().badge.count, 0);
  service.stop();
});

test("after an outage the replies of one chat are one alert, and other alerts still go out each by itself", async (t) => {
  const { store, push, zeus } = setup(t), garden = store.createChannel({ name: "garden" }).id, sent = [];
  let out = true;
  push.send = async (sub, payload) => { if (out) throw new Error("fetch failed"); sent.push([sub.endpoint.split("/").pop(), JSON.parse(payload)]); };
  push.retryMs = push.retryMaxMs = 60;
  push.subscribe(device("phone"));
  push.subscribe(device("tablet"));
  store.updateSettings({ notifyOnSessionComplete: true, notifyOnNeedsInput: true });
  const reply = async (text, channelId = "everything") => {
    const m = zeus(text, {}, channelId);
    push.enqueue({ id: m.id, title: "New reply", body: "Open Zeus to read it.", threadId: "", failed: false, kind: "reply", reply: { channelId, messageId: m.id } });
    await push.drain();
  };
  for (const text of ["One.", "Two.", "Three.", "Four."]) await reply(text);
  await reply("Roses.", garden);
  // Two questions say the same words, but each opens its own card.
  for (const id of ["q1", "q2"]) {
    zeus("A question.", { cards: [{ id, kind: "t3_question", status: "pending", title: "Q", createdAt: new Date().toISOString() }] });
    push.enqueue({ id, questionId: id, title: "T3 question", body: "Open Zeus to answer a pending question.", threadId: "", failed: false });
  }
  push.enqueue({ id: "f1", title: "Session finished", body: "Beds", threadId: "t1", failed: false });
  await push.drain();
  assert.deepEqual(sent, []);
  out = false;
  for (let i = 0; i < 60 && store.getState().push.queue.length; i++) { await sleep(20); await push.drain(); }
  await sleep(200);
  assert.equal(store.getState().push.queue.length, 0);
  for (const name of ["phone", "tablet"]) {
    const got = sent.filter(([to]) => to === name).map(([, a]) => a);
    assert.deepEqual(got.map((a) => a.questionId ?? a.channelId ?? a.id).sort(), ["everything", "f1", garden, "q1", "q2"].sort(), name);
    assert.equal(got.at(-1).badge, 7, "the number still counts every one of them");
  }
  // With no outage each reply has its own alert, as before.
  sent.length = 0;
  await reply("Five.");
  await reply("Six.");
  assert.equal(sent.filter(([to]) => to === "phone").length, 2);
});

test("a reply that comes right after a restart waits until the open pages have said what they show, then goes out once or not at all", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-badge-")), store = new DuetStore(dir), service = new DuetService(store), sent = [];
  t.after(async () => { service.stop(); await sleep(50); store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  store.updateSettings({ browserNotifications: true });
  service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload).id); };
  service.tryAutoConnectLocal = async () => {};
  service.detectTailscaleHttpsUrl = async () => {};
  service.viewingMs = 600;
  service.push.graceMs = 500;
  service.push.subscribe(device("phone"));
  store.badge();
  await sleep(3);
  await service.start();
  const reply = () => { const m = store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Checked." }); service.alertReply("everything", m); return m; };
  // The app is open on this chat, but its next report is still to come.
  const first = reply();
  await sleep(150);
  assert.deepEqual(sent, [], "nobody has had the time to say what they show");
  service.setViewing("phone-page", "everything");
  store.setLastRead("everything", first.id);
  await sleep(600);
  assert.deepEqual(sent, [], "it was on screen and read");
  assert.equal(store.getState().push.queue.length, 0);

  // Another start, and this time nobody is there.
  service.setViewing("phone-page", null);
  service.push.started();
  const second = reply();
  await sleep(150);
  assert.deepEqual(sent, []);
  await sleep(600);
  assert.deepEqual(sent, [second.id], "it goes out by itself, once");
  // Later on nothing waits.
  const third = reply();
  await sleep(60);
  assert.deepEqual(sent, [second.id, third.id]);
});

test("a chat with unread replies is deleted on one device: the others are told the new number at once", async (t) => {
  const z = await lab(t), garden = z.store.createChannel({ name: "garden" }).id;
  z.reply("Roses are fine.", garden);
  z.reply("Main chat.");
  const stop = new AbortController(), res = await fetch(`${z.site}/api/events`, { headers: { cookie: z.cookie }, signal: stop.signal });
  let heard = "";
  void (async () => { for await (const part of res.body) heard += Buffer.from(part).toString("utf8"); })().catch(() => {});
  z.closing.push(async () => stop.abort());
  for (let i = 0; i < 100 && !/"badge":\{"count":2/.test(heard); i++) await sleep(20);
  assert.match(heard, /"badge":\{"count":2/, "the other device starts with two");
  heard = "";
  const gone = await fetch(`${z.site}/api/channels/${garden}`, { method: "DELETE", headers: { cookie: z.cookie, origin: z.site } });
  assert.equal((await gone.json()).badge.count, 1);
  for (let i = 0; i < 50 && !heard.includes('"badge"'); i++) await sleep(20);
  assert.match(heard, /"badge":\{"count":1/, "and hears of one without asking");
});
