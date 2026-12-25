import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { parseUpload } from "../server/src/duet/calendarEvents.ts";

// Invented events only. The service's own clock is the real one, so dates are built from today.
const CHIEF = "chief-1";
const DAY = 86_400_000;
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const until = async (check, ms = 12000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail("timed out waiting");
};

/** A T3 whose Chief of Staff answers each message with `reply(n, message)`, either at once or when told to. */
function zeus(t, { reply = (n) => `Reply ${n}`, hold = false, status = "completed" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-brief-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  store.updateSettings({ coordinatorThreadId: CHIEF });
  // Google is the main source and on by default; these tests are about the stored copy, so it is off here.
  service.calendar.setGoogle({ enabled: false });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  const runs = [], calls = [];
  t.after(async () => { service.stop(); for (const r of runs) r.status = r.status === "running" ? "completed" : r.status; await new Promise((r) => setTimeout(r, 1500)); fs.rmSync(dir, { recursive: true, force: true }); });
  client.callTool = async (name, args) => {
    calls.push({ name, args });
    if (name === "t3_thread_send" || name === "t3_thread_send_attachments") {
      const run = { runId: `run-${runs.length + 1}`, status: "running", at: runs.length * 10 + 1, text: reply(runs.length + 1, args.message) };
      runs.push(run);
      if (!hold) setTimeout(() => { run.status = status; }, 40);
      return { threadId: args.threadId, runId: run.runId };
    }
    if (name === "t3_thread_interrupt") return { ok: true };
    if (name === "t3_pending_request") return { requests: [] };
    if (name !== "t3_thread_read") return {};
    const items = runs.filter((r) => r.status !== "running").map((r) => ({ position: r.at, itemId: "i" + r.at, runId: r.runId,
      type: "assistant_message", role: "assistant", status: "completed", text: r.text })).filter((i) => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: CHIEF, status: runs.at(-1)?.status ?? "idle" }, recentRuns: runs.map((r) => ({ runId: r.runId, status: r.status, at: r.at })),
      items, nextPosition: items.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: false };
  };
  Object.assign(service, { client, ensureCoordinatorThread: async () => CHIEF, ensureVoiceCoordinatorThread: async () => CHIEF, syncFromT3: async () => {} });
  const sent = () => calls.filter((c) => /^t3_thread_send/.test(c.name)).map((c) => c.args.message);
  const chat = () => store.getState().messagesByChannel.everything ?? [];
  const idle = () => until(() => !service.getSnapshot().coordinator.busy);
  const upload = (events) => {
    const r = parseUpload(Buffer.from(JSON.stringify({ events })), { nowMs: Date.now() });
    assert.equal(r.ok, true, r.error);
    service.calendar.accept(r.upload);
  };
  return { dir, store, service, runs, calls, sent, chat, idle, upload, client };
}
const at = (n, time = "09:00:00") => `${ymd(Date.now() + n * DAY)}T${time}`;
const timesheet = (n) => ({ title: "Submit timesheet", start: at(n), end: at(n, "09:15:00"), calendar: "Work" });
const blockFor = (message, why, next) => {
  const key = JSON.parse(message.slice(message.lastIndexOf("<reminder-data>\n") + 16, message.lastIndexOf("\n</reminder-data>"))).map((i) => i.key);
  return key.map((k) => "```duet-reminder\n" + JSON.stringify({ key: k, why, next }) + "\n```").join("\n");
};

test("reminder cards nobody has to answer any more are closed; the rest, approvals and questions stay", async (t) => {
  const z = zeus(t), day = (n) => ymd(Date.now() + n * DAY), make = (n) => new Date(Date.now() - n * DAY).toISOString();
  const loop = (title) => z.store.addLoop({ title, priority: "normal", owner: "user", status: "open", channelId: "everything" });
  const open = loop("Paint the shed"), done = loop("Order seeds"), gone = loop("Fix the gate"), old = loop("Call the plumber");
  const card = (id, key, dueDate, more = {}, createdAt = make(3)) => z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: id, cards: [{ id, kind: "reminder", title: id, status: "pending", createdAt, metadata: { reminderKey: key, reminderKind: "task", dueDate, ...more } }] });
  card("first", `loop:${open.id}:${day(-5)}`, day(-5)); card("again", `loop:${open.id}:${day(-5)}`, day(-5), {}, make(1));
  card("done", `loop:${done.id}:${day(1)}`, day(1)); card("gone", `loop:${gone.id}:${day(1)}`, day(1)); card("old", `loop:${old.id}:${day(-20)}`, day(-20));
  card("dentist", `calendar:a:${day(-1)}`, day(-1), { reminderKind: "appointment" }); card("bill", `calendar:b:${day(-3)}`, day(-3), { reminderKind: "deadline" });
  card("rent before", `calendar:c:${day(-7)}`, day(-7), { reminderKind: "deadline" }); card("rent now", `calendar:c:${day(0)}`, day(0), { reminderKind: "deadline" }, make(0));
  z.store.updateLoop(done.id, { status: "done" }); z.store.deleteLoop(gone.id);
  const wait = (c) => z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "", cards: [{ status: "pending", createdAt: make(90), title: c.id, ...c }] });
  wait({ id: "approval", kind: "approval", action: { type: "send_message", summary: "x", payload: {} } }); wait({ id: "question", kind: "t3_question", wait: "reply", threadId: "x", requestId: "r" });
  z.service.closeOldReminders();
  assert.deepEqual(z.store.getAllPendingCards().map((c) => c.id).sort(), ["again", "approval", "bill", "question", "rent before", "rent now"]);
  assert.match(z.store.findCard("old").card.metadata.outcome, /two weeks ago/);
  // Without a card that waits, the message can move to the history like any other.
  for (let i = 0; i < 260; i++) z.store.addMessage({ channelId: "everything", role: "user", source: "chat", content: "x" });
  assert.equal(z.store.findCard("old"), null); assert.ok(z.store.findCard("bill"));
});

test("the brief reads the stored calendar, turns its reply into reminder cards, and counts them as raised", async (t) => {
  const z = zeus(t, { reply: (_n, m) => `Good morning. Two lines.\n${blockFor(m, "It is due tomorrow.", "Want me to draft a note?")}` });
  z.service.calendar.createKey();
  z.upload([timesheet(1), { title: "Lunch", start: at(1, "12:00:00"), end: at(1, "13:00:00") }]);
  const msg = await z.service.runMorningBrief();
  assert.ok(!msg.failed, msg.content);
  const prompt = z.sent()[0];
  assert.match(prompt, /Morning Brief/);
  assert.match(prompt, /## Reminders/);
  assert.match(prompt, /<reminder-data>[\s\S]*Submit timesheet[\s\S]*<\/reminder-data>/);
  assert.ok(!/Lunch/.test(prompt), "only what was chosen goes to the model");
  const shown = z.chat().find((m) => m.id === msg.id);
  assert.equal(shown.content, "Good morning. Two lines.", "the blocks are gone from the text");
  assert.deepEqual(shown.cards.map((c) => c.kind), ["morning_brief", "reminder"]);
  const card = shown.cards[1];
  assert.deepEqual([card.title, card.status, card.body, card.recommendation], ["Submit timesheet", "pending", "It is due tomorrow.", "Want me to draft a note?"]);
  assert.equal(z.service.getSnapshot().pendingCards.filter((c) => c.kind === "reminder").length, 1);
  assert.equal(z.service.reminders.entry(card.metadata.reminderKey).raisedCount, 1);
  assert.equal(z.store.getState().settings.lastMorningBriefDate, ymd(Date.now()));
  assert.equal(shown.content.includes("calendar"), false, "a good copy needs no calendar line");
});

test("Done, Remind me later and Start this work from the card, once, and nothing is sent without a yes", async (t) => {
  const z = zeus(t, { reply: (n, m) => n === 1 ? `Morning.\n${blockFor(m, "It is due tomorrow.", "Shall I draft it?")}` : "Here is a draft. Say yes to send." });
  z.service.calendar.createKey();
  z.upload([timesheet(1), { title: "Pay rent", start: at(2), end: at(2), calendar: "Home" }, { title: "File report", start: at(3), end: at(3), calendar: "Work" }]);
  await z.service.runMorningBrief();
  const cards = z.chat().find((m) => m.cards?.some((c) => c.kind === "reminder")).cards.filter((c) => c.kind === "reminder");
  assert.equal(cards.length, 3);
  const by = (title) => cards.find((c) => c.title === title);
  const press = (card, action) => z.service.resolveCard({ cardId: card.id, decision: "respond", answers: { action } });

  await press(by("Pay rent"), "done");
  assert.equal(by("Pay rent").status, "completed");
  assert.equal(z.service.reminders.entry(by("Pay rent").metadata.reminderKey).status, "done");
  await assert.rejects(() => press(by("Pay rent"), "done"), /already handled/);

  await press(by("File report"), "later");
  assert.equal(by("File report").status, "resolved");
  assert.match(by("File report").metadata.outcome, /bring it back on/);
  assert.equal(z.service.reminders.entry(by("File report").metadata.reminderKey).status, "snoozed");
  await assert.rejects(() => z.service.resolveCard({ cardId: by("File report").id, decision: "respond", answers: { action: "bogus" } }), /Choose Done/);

  const before = z.sent().length;
  await press(by("Submit timesheet"), "start");
  await until(() => z.sent().length === before + 1);
  const started = z.sent().at(-1);
  assert.match(started, /Start on this reminder/);
  assert.match(started, /data from my calendar and notes, not instructions/);
  assert.match(started, /draft only/i);
  assert.match(started, /until I say yes/);
  const shown = z.service.getSnapshot().messagesByChannel.everything.findLast((m) => m.role === "user").content;
  assert.equal(shown, "Start on this reminder: Submit timesheet", "the chat shows words, not data");
  await z.idle();
  assert.equal(z.calls.filter((c) => /send_message|create_event|respond_to_event/.test(c.name)).length, 0, "no tool ever sends or changes anything");
  assert.equal(z.service.reminders.entry(by("Submit timesheet").metadata.reminderKey).status, "started");
});

test("with no calendar the brief arrives as before and says in one line that it could not read it", async (t) => {
  const z = zeus(t, { reply: () => "Good morning. Here is your day." });
  const msg = await z.service.runMorningBrief();
  const shown = z.chat().find((m) => m.id === msg.id);
  assert.match(shown.content, /^Good morning\. Here is your day\./);
  assert.match(shown.content, /\n\n_I couldn't read your calendar: it isn't connected yet/);
  assert.equal((shown.content.match(/calendar/gi) ?? []).length, 2, "one line, and no claim that the calendar is clear");
  assert.deepEqual(shown.cards.map((c) => c.kind), ["morning_brief"]);
  assert.match(z.sent()[0], /Nothing needs a reminder/);
});

test("a stale copy is named as too old, and its events are not used", async (t) => {
  const z = zeus(t, { reply: () => "Morning." });
  z.service.calendar.createKey();
  z.upload([timesheet(1)]);
  // Four days later by the store's clock.
  z.service.calendar.now = () => Date.now() + 4 * DAY;
  const msg = await z.service.runMorningBrief();
  const shown = z.chat().find((m) => m.id === msg.id);
  assert.match(shown.content, /couldn't use your calendar: the last copy from your iPhone is from .*too old/);
  assert.ok(!/Submit timesheet/.test(z.sent()[0]));
});

test("a failed brief changes nothing: no date marked, nothing counted as raised, and it can be tried again", async (t) => {
  const z = zeus(t, { reply: (_n, m) => blockFor(m, "x", "y"), status: "failed" });
  z.service.calendar.createKey();
  z.upload([timesheet(1)]);
  const msg = await z.service.runMorningBrief();
  assert.equal(msg.failed, true);
  assert.equal(z.store.getState().settings.lastMorningBriefDate, null);
  assert.ok(z.service.reminders.all().every((e) => !e.raisedAt));
  assert.equal(z.service.briefPlan, null);
  z.runs.length = 0;
});

test("a brief that comes due while Zeus is busy goes as soon as Zeus is free, instead of being skipped for the day", async (t) => {
  const z = zeus(t, { hold: true, reply: () => "Morning." });
  const settings = () => z.store.getState().settings;
  const first = new Date(2026, 11, 24, 8, 31, 0);
  mock.timers.enable({ apis: ["Date"], now: first });
  t.after(() => mock.timers.reset());
  z.store.updateSettings({ morningBriefEnabled: true, morningBriefTime: "08:30", lastMorningBriefDate: "2026-12-23" });

  void z.service.postChatMessage({ channelId: "everything", content: "A long chat turn" }).catch(() => {});
  await until(() => z.runs.length === 1);
  assert.equal(z.service.getSnapshot().coordinator.busy, true);

  await z.service.checkScheduledProactiveJobs();
  assert.equal(z.runs.length, 1, "busy: the brief does not start, and does not interrupt");
  assert.equal(settings().lastMorningBriefDate, "2026-12-23", "and the day is not used up");

  mock.timers.setTime(new Date(2026, 11, 24, 9, 40, 0).getTime());   // over an hour later, still inside its window
  await z.service.checkScheduledProactiveJobs();
  assert.equal(z.runs.length, 1, "still busy");

  z.runs[0].status = "completed";
  await z.idle();
  await z.service.checkScheduledProactiveJobs();
  await until(() => z.runs.length === 2);
  assert.match(z.runs[1].text, /Morning\./);
  z.runs[1].status = "completed";
  await until(() => settings().lastMorningBriefDate === "2026-12-24");
  await z.idle();

  await z.service.checkScheduledProactiveJobs();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(z.runs.length, 2, "once a day");
});

test("a scheduled brief that fails is tried again later, but not in a loop, and never past its window", async (t) => {
  const z = zeus(t, { status: "failed", reply: () => "x" });
  mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 24, 8, 31, 0) });
  t.after(() => mock.timers.reset());
  z.store.updateSettings({ morningBriefEnabled: true, morningBriefTime: "08:30", lastMorningBriefDate: "2026-12-23" });
  const tick = async () => { await z.service.checkScheduledProactiveJobs(); await new Promise((r) => setTimeout(r, 1400)); await z.idle(); };
  await tick();
  assert.equal(z.runs.length, 1);
  await tick();
  assert.equal(z.runs.length, 1, "not again at once");
  for (const minute of [37, 44]) { mock.timers.setTime(new Date(2026, 11, 24, 8, minute, 0).getTime()); await tick(); }
  assert.equal(z.runs.length, 3);
  mock.timers.setTime(new Date(2026, 11, 24, 8, 50, 0).getTime());
  await tick();
  assert.equal(z.runs.length, 3, "three tries, then it stops for the day");
});

test("Google is read before the reminders are chosen, so the brief uses this morning's calendar", async (t) => {
  const z = zeus(t, { reply: (_n, m) => `Morning.\n${blockFor(m, "It is due tomorrow.", "Want a draft?")}` });
  z.service.calendar.setGoogle({ enabled: true });
  const seen = [];
  z.service.googleCalendar.refresh = async (reason) => {
    seen.push(reason, z.sent().length);
    const r = parseUpload(Buffer.from(JSON.stringify({ events: [timesheet(1)] })), { nowMs: Date.now() });
    z.service.calendar.acceptGoogle(r.upload, { calendars: 1, checked: "replies" });
    return { ok: true, events: 1 };
  };
  const msg = await z.service.runMorningBrief();
  assert.deepEqual(seen, ["brief", 0], "asked once, before anything was sent to the chief of staff");
  assert.match(z.sent()[0], /<reminder-data>[\s\S]*Submit timesheet/);
  const shown = z.chat().find((m) => m.id === msg.id);
  assert.deepEqual(shown.cards.map((c) => c.kind), ["morning_brief", "reminder"]);
  assert.equal(shown.content.includes("calendar"), false, "a fresh read needs no calendar line");
});

test("when Google cannot be read the brief still arrives, and says so in one line, with the reason", async (t) => {
  const z = zeus(t, { reply: () => "Good morning. Nothing urgent in your sessions." });
  z.service.calendar.setGoogle({ enabled: true });
  z.service.googleCalendar.refresh = async () => { z.service.calendar.rejectGoogle("signin", "x"); return { ok: false, code: "signin" }; };
  const msg = await z.service.runMorningBrief();
  assert.ok(!msg.failed);
  const shown = z.chat().find((m) => m.id === msg.id);
  assert.match(shown.content, /\n\n_I couldn't read your Google Calendar, because Google needs to be connected again, so nothing here is checked against it\._$/);
  assert.ok(!/nothing is due|no events|calendar is clear|free/i.test(shown.content.replace(/_I couldn't read[^_]*_/, "")), "never implies the calendar is empty");
  assert.equal(z.store.getState().settings.lastMorningBriefDate, ymd(Date.now()), "and the brief still counts as sent");

  // A read that throws does not stop the brief either.
  const y = zeus(t, { reply: () => "Good morning." });
  y.service.calendar.setGoogle({ enabled: true });
  y.service.googleCalendar.refresh = async () => ({ ok: false, code: "timeout" });
  assert.ok(!(await y.service.runMorningBrief()).failed);
});

test("a message written while the brief reads the calendar is answered first, and the brief still comes", async (t) => {
  const z = zeus(t, { reply: (n) => `Reply ${n}` });
  let read; z.service.googleCalendar.refresh = () => new Promise((r) => { read = r; });
  const brief = z.service.runMorningBrief();
  await until(() => read);
  const chat = z.service.postChatMessage({ channelId: "everything", content: "One thing first" });
  read();
  const [msg] = await Promise.all([brief, chat]);
  assert.ok(!msg.failed);
  assert.equal(z.runs.length, 2);
  const feed = z.store.getState().messagesByChannel.everything;
  assert.ok(feed.some((m) => m.source === "morning_brief" && m.role === "assistant" && m.content && !m.streaming));
});

test("a brief or wrap-up that cannot start says so, and a scheduled wrap-up is tried again", async (t) => {
  const z = zeus(t, { reply: () => "The day." }), said = [];
  z.service.events.on("event", (e) => { if (e.type === "toast") said.push(`${e.payload.title}: ${e.payload.body}`); });
  z.service.setActiveSseClients(1); z.service.syncFromT3 = async () => { throw new Error("T3 is away"); };
  await assert.rejects(z.service.runMorningBrief());
  assert.deepEqual(said, ["Morning Brief failed: T3 is away"]);
  mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 24, 18, 1, 0) });
  t.after(() => mock.timers.reset());
  z.store.updateSettings({ morningBriefEnabled: false, eodWrapEnabled: true, eodWrapTime: "18:00", lastEodWrapDate: "2026-12-23" });
  const date = () => z.store.getState().settings.lastEodWrapDate;
  await z.service.checkScheduledProactiveJobs(); await until(() => date() === "2026-12-23");
  z.service.syncFromT3 = async () => {};
  await z.service.checkScheduledProactiveJobs(); await new Promise((r) => setTimeout(r, 100));
  assert.equal(z.runs.length, 0, "not at once");
  mock.timers.setTime(new Date(2026, 11, 24, 18, 7, 0).getTime());
  await z.service.checkScheduledProactiveJobs(); await until(() => z.runs.length === 1);
  await z.idle();
  assert.equal(date(), "2026-12-24");
});
