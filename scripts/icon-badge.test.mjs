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
function fakeCaches() {
  const boxes = new Map();
  return {
    boxes,
    has: async (name) => boxes.has(name),
    open: async (name) => {
      const box = boxes.get(name) ?? boxes.set(name, new Map()).get(name);
      return { match: async (k) => box.get(k)?.clone(), put: async (k, v) => { box.set(k, v); }, delete: async (k) => box.delete(k), keys: async () => [...box.keys()] };
    },
  };
}

/** The real alert worker, on a phone that has icon numbers or has none. */
function worker({ badges = true, caches = fakeCaches() } = {}) {
  const handlers = {}, shown = [], icon = { now: null, calls: [] };
  const navigator = badges ? {
    setAppBadge: async (n) => { icon.calls.push(n); icon.now = n; },
    clearAppBadge: async () => { icon.calls.push(0); icon.now = null; },
  } : {};
  const self = {
    navigator, location: { origin: "https://zeus.test" },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {}, openWindow: async () => {} },
    registration: { showNotification: async (title, options) => { shown.push({ title, ...options }); } },
  };
  const context = vm.createContext({ self, caches, Response, URL, Date, JSON, Promise, Number, String, encodeURIComponent,
    fetch: async () => ({ ok: true }) });
  vm.runInContext(fs.readFileSync(path.join(process.cwd(), "web/public/push-worker.js"), "utf8"), context);
  const push = async (payload) => {
    let work;
    handlers.push({ data: { json: () => payload }, waitUntil: (p) => { work = p; } });
    await work;
  };
  return { push, shown, icon, caches, navigator };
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
  assert.ok(!("reply" in a) && !("kind" in a), "nothing about the message leaves this computer");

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
  assert.doesNotMatch(JSON.stringify(alert), /secret plan|everything/, "nothing of the reply, nor where it is");
  assert.deepEqual(Object.keys(alert).sort(), ["badge", "badgeRev", "body", "device", "failed", "id", "threadId", "title"]);
  assert.equal(alert.badge, store.badge().count, "with the number, which counts this reply");

  assert.deepEqual(await told(reply({ streaming: true })), [], "not before it is finished");
  assert.deepEqual(await told(reply({ late: true })), [], "nor for one still awaited");
  assert.deepEqual(await told(reply({ source: "voice" })), [], "nor for one spoken in a call");
  assert.deepEqual(await told(store.addMessage({ channelId: "everything", role: "user", content: "Mine." })), []);

  // A device has this chat open and visible.
  service.setViewing("phone-page-1", "everything");
  assert.deepEqual(await told(reply()), [], "read as it arrives");
  service.setViewing("phone-page-1", null);
  assert.equal((await told(reply())).length, 1, "the page was hidden");
  service.setViewing("desk-page-1", "ch_other");
  assert.equal((await told(reply())).length, 1, "another chat is open, not this one");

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
