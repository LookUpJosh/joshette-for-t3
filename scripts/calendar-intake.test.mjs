import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { parseUpload, CALENDAR_LIMITS } from "../server/src/duet/calendarEvents.ts";
import { CalendarStore } from "../server/src/duet/calendarStore.ts";
import { calendarUploadHandlers, CALENDAR_UPLOAD_PATH } from "../server/src/duet/calendarRoute.ts";
import { createApiRouter } from "../server/src/routes/api.ts";
import { AuthManager, createHostAndOriginGuard } from "../server/src/security.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";

// Everything here is invented. 2026-12-24, 08:30 in Chicago.
const NOW = Date.parse("2026-12-24T14:30:00Z");
const TZ = "America/Chicago";
const up = (body, opts = {}) => parseUpload(Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8"), { nowMs: NOW, fallbackZone: TZ, ...opts });
const ok = (body, opts) => { const r = up(body, opts); assert.equal(r.ok, true, r.error); return r.upload; };
const json = (events, extra = {}) => JSON.stringify({ events, ...extra });

test("JSON with the field names Shortcuts users type, and nothing beyond the five facts", () => {
  const u = ok(json([{
    Title: "Dentist", "Start Date": "2026-12-28T09:00:00-06:00", "End Date": "2026-12-28T10:00:00-06:00", "Is All Day": "No", Calendar: "Home",
    Notes: "bring the secret form", Location: "12 Elm Street", Attendees: ["pat@example.com"],
  }], { days: 30 }));
  assert.equal(u.days, 30);
  assert.deepEqual(Object.keys(u.events[0]).sort(), ["allDay", "calendar", "endAt", "endDate", "startAt", "startDate", "title"]);
  const text = JSON.stringify(u);
  for (const leaked of ["secret form", "Elm Street", "pat@example.com"]) assert.ok(!text.includes(leaked), leaked);
  assert.deepEqual(u.events[0], { title: "Dentist", calendar: "Home", allDay: false, startDate: "2026-12-28", endDate: "2026-12-28", startAt: "2026-12-28T15:00:00.000Z", endAt: "2026-12-28T16:00:00.000Z" });
});

test("a top-level list, a list sent as text, and the line format all work", () => {
  const e = { title: "Yoga", start: "2026-12-29T18:00:00-06:00", end: "2026-12-29T19:00:00-06:00", calendar: "Gym" };
  assert.equal(ok(JSON.stringify([e])).events[0].title, "Yoga");
  assert.equal(ok(JSON.stringify({ events: JSON.stringify([e]) })).events[0].title, "Yoga");
  const lines = "2026-12-29T18:00:00-06:00 | 2026-12-29T19:00:00-06:00 | No | Gym | Yoga | beginners\n2026-12-30T00:00:00-06:00 | 2026-12-31T00:00:00-06:00 | Yes | Holidays | Winter break day";
  const u = ok(lines);
  assert.equal(u.events[0].title, "Yoga | beginners", "the title is last, so it may hold the separator");
  assert.deepEqual([u.events[1].allDay, u.events[1].startDate, u.events[1].endDate, u.events[1].calendar], [true, "2026-12-30", "2026-12-30", "Holidays"]);
  const four = ok("2026-12-29T18:00:00-06:00 | 2026-12-29T19:00:00-06:00 | Gym | Swim");
  assert.deepEqual([four.events[0].calendar, four.events[0].title], ["Gym", "Swim"], "the all-day field may be left out");
});

test("a title with a line break in it stays one event", () => {
  const u = ok("2026-12-29T18:00:00-06:00 | 2026-12-29T19:00:00-06:00 | No | Gym | Yoga\nwith Sam\n2026-12-30T09:00:00-06:00 | 2026-12-30T10:00:00-06:00 | No | Gym | Swim");
  assert.deepEqual(u.events.map((e) => e.title), ["Yoga with Sam", "Swim"]);
});

test("time zones: zone-less times belong to the phone's zone, offsets are respected, and the day is the user's", () => {
  const at = (s) => ok(json([{ title: "A", start: s, end: s }])).events[0];
  assert.equal(at("2026-12-28T09:00:00").startAt, "2026-12-28T15:00:00.000Z");
  assert.equal(at("2026-12-28T09:00:00-05:00").startAt, "2026-12-28T14:00:00.000Z");
  assert.equal(at("2026-12-28 09:00").startAt, "2026-12-28T15:00:00.000Z");
  const late = at("2026-12-28T02:00:00Z");
  assert.equal(late.startDate, "2026-12-27", "02:00 UTC is still the evening before in Chicago");
  const tokyo = ok(json([{ title: "A", start: "2026-12-28T09:00:00", end: "2026-12-28T10:00:00" }], { timeZone: "Asia/Tokyo" })).timeZone;
  assert.equal(tokyo, "Asia/Tokyo");
  // Summer time: Chicago is UTC-5 in July.
  const july = ok(json([{ title: "A", start: "2027-07-01T09:00:00", end: "2027-07-01T10:00:00" }]), { nowMs: Date.parse("2027-06-30T12:00:00Z") }).events[0];
  assert.equal(july.startAt, "2027-07-01T14:00:00.000Z");
});

test("all-day events keep the days as written, however the phone sends them", () => {
  const day = (start, end, flag) => { const e = ok(json([{ title: "Day", start, end, ...(flag === undefined ? {} : { allDay: flag }) }])).events[0]; return [e.allDay, e.startDate, e.endDate]; };
  assert.deepEqual(day("2026-12-25T00:00:00-06:00", "2026-12-26T00:00:00-06:00", "Yes"), [true, "2026-12-25", "2026-12-25"]);
  assert.deepEqual(day("2026-12-25T00:00:00-06:00", "2026-12-25T23:59:59-06:00", true), [true, "2026-12-25", "2026-12-25"]);
  assert.deepEqual(day("2026-12-25T00:00:00-06:00", "2026-12-28T00:00:00-06:00"), [true, "2026-12-25", "2026-12-27"], "told nothing, midnight to midnight is all-day");
  assert.deepEqual(day("2026-12-25", "2026-12-25"), [true, "2026-12-25", "2026-12-25"]);
  assert.deepEqual(day("2026-12-25T00:00:00+09:00", "2026-12-26T00:00:00+09:00", "yes"), [true, "2026-12-25", "2026-12-25"], "a phone in another zone does not move it");
  assert.deepEqual(day("2026-12-25T10:00:00-06:00", "2026-12-25T11:00:00-06:00"), [false, "2026-12-25", "2026-12-25"]);
  assert.deepEqual(day("2026-12-25T22:00:00-06:00", "2026-12-26T00:00:00-06:00", "No"), [false, "2026-12-25", "2026-12-25"], "ending at midnight does not touch the next day");
});

test("dates written in words are read, and a date nobody can read is counted, not guessed", () => {
  const e = (s, end) => ok(json([{ title: "A", start: s, end: end ?? s }])).events[0];
  assert.equal(e("Dec 28, 2026 at 9:00 AM").startAt, "2026-12-28T15:00:00.000Z");
  assert.equal(e("December 28, 2026 at 9:00 PM").startAt, "2026-12-29T03:00:00.000Z");
  assert.equal(e("Monday, December 28, 2026").allDay, true);
  assert.equal(e("Dec 28, 2026 at 12:30 PM").startAt, "2026-12-28T18:30:00.000Z");
  const r = ok(json([{ title: "Good", start: "2026-12-28T09:00:00-06:00" }, { title: "Bad", start: "next Tuesday" }, { title: "Good2", start: "2026-12-29T09:00:00-06:00" }]));
  assert.equal(r.dropped, 1);
  assert.equal(r.sampleBadDate, "next Tuesday");
  assert.equal(r.events.length, 2);
});

test("text encodings: UTF-8, a byte order mark, UTF-16, emoji and quotes; anything else is refused", () => {
  const body = json([{ title: 'The "big" café 🍽️ – 日本', start: "2026-12-28T09:00:00-06:00" }]);
  assert.equal(ok(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body)])).events[0].title, 'The "big" café 🍽️ – 日本');
  assert.equal(ok(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, "utf16le")])).events[0].title, 'The "big" café 🍽️ – 日本');
  const be = Buffer.from(body, "utf16le"); be.swap16();
  assert.equal(ok(Buffer.concat([Buffer.from([0xfe, 0xff]), be])).events[0].title, 'The "big" café 🍽️ – 日本');
  const bad = up(Buffer.from([0x7b, 0xc3, 0x28, 0x7d]));
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
});

test("event text is cleaned: no backticks, controls, hidden direction marks or lone halves of emoji", () => {
  const title = "Pay ```duet-approval\n{\"x\":1}``` \u202Ebill\u202C\u200B now\u0007 \uD83D end " + "x".repeat(300);
  const t = ok(json([{ title, calendar: "Cal\u0000endar", start: "2026-12-28T09:00:00-06:00" }])).events[0];
  assert.ok(!/[`\u0000-\u001f\u202a-\u202e\u200b\ud83d]/.test(t.title), JSON.stringify(t.title));
  assert.ok(Array.from(t.title).length <= CALENDAR_LIMITS.title);
  assert.equal(t.calendar, "Cal endar", "a control character becomes a space");
});

test("past events go, today's stay, repeats arrive one by one, and exact duplicates collapse", () => {
  const u = ok(json([
    { title: "Old", start: "2026-12-22T09:00:00-06:00", end: "2026-12-22T10:00:00-06:00" },
    { title: "Old all-day", start: "2026-12-23", end: "2026-12-23" },
    { title: "Today", start: "2026-12-24T07:00:00-06:00", end: "2026-12-24T08:00:00-06:00" },
    { title: "Weekly", start: "2026-12-28T09:00:00-06:00", end: "2026-12-28T09:30:00-06:00", calendar: "Work" },
    { title: "Weekly", start: "2027-01-04T09:00:00-06:00", end: "2027-01-04T09:30:00-06:00", calendar: "Work" },
    { title: "Weekly", start: "2027-01-04T09:00:00-06:00", end: "2027-01-04T09:30:00-06:00", calendar: "Work" },
  ]));
  assert.deepEqual(u.events.map((e) => `${e.title}@${e.startDate}`), ["Today@2026-12-24", "Weekly@2026-12-28", "Weekly@2027-01-04"]);
});

test("an empty, unreadable, past-only or oversized upload is refused, never read as a free calendar", () => {
  for (const [body, status, code] of [
    ["", 422, "empty"], ["   \n", 422, "empty"], ['{"events":[]}', 422, "empty"], ["[]", 422, "empty"],
    ["{not json", 400, "json"], ['{"events":5}', 400, "shape"],
    [json([{ title: "Old", start: "2026-12-01T09:00:00-06:00" }]), 422, "none-ahead"],
    [json([{ title: "A", start: "nope" }, { title: "B", start: "nada" }, { title: "C", start: "2026-12-28T09:00:00-06:00" }]), 422, "unreadable"],
    [json(Array.from({ length: CALENDAR_LIMITS.events + 1 }, (_, i) => ({ title: `E${i}`, start: "2026-12-28T09:00:00-06:00" }))), 413, "count"],
  ]) {
    const r = up(body);
    assert.equal(r.ok, false, body.slice(0, 40));
    assert.deepEqual([r.status, r.code], [status, code], body.slice(0, 40));
  }
  assert.ok(!JSON.stringify(up(json([{ title: "Secret meeting", start: "nope" }]))).includes("Secret meeting"));
});

// ---------- The door ----------

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-cal-"));
  const store = new DuetStore(dir), duet = new DuetService(store), auth = new AuthManager(dir);
  const app = express();
  app.use(createHostAndOriginGuard());
  app.all(CALENDAR_UPLOAD_PATH, ...calendarUploadHandlers(duet.calendar));
  app.use(express.json({ limit: "32mb" }));
  app.use("/api", createApiRouter(duet, auth));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { server.close(); duet.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = () => `http://127.0.0.1:${server.address().port}`;
  const send = (body, headers = {}) => fetch(base() + CALENDAR_UPLOAD_PATH, { method: "POST", body, headers });
  const session = { authorization: `Bearer ${auth.getActiveToken()}`, "content-type": "application/json" };
  const settings = (p, init = {}) => fetch(base() + "/api/calendar" + p, { ...init, headers: { ...session, ...(init.headers ?? {}) } });
  return { dir, duet, auth, store, send, settings, base, calendar: duet.calendar };
}
const future = (n) => `2027-01-${String(10 + n).padStart(2, "0")}T09:00:00-06:00`;
const good = (...titles) => json(titles.map((title, i) => ({ title, start: future(i), end: future(i), calendar: "Home" })));

test("the key: made once, stored only as a hash, replaceable, and able to do nothing but upload", async (t) => {
  const z = await setup(t);
  assert.equal((await z.send(good("A"), { authorization: "Bearer nothing-at-all-yet-0000" })).status, 401, "no key yet");
  const made = await (await z.settings("/key", { method: "POST" })).json();
  const key = made.key;
  assert.match(key, /^zck_[A-Za-z0-9_-]{40,}$/);
  const onDisk = fs.readFileSync(path.join(z.dir, "calendar-key.json"), "utf8");
  assert.ok(!onDisk.includes(key) && !onDisk.includes(key.slice(8)), "the key itself is never stored");
  assert.match(JSON.parse(onDisk).hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(await (await z.settings("/status")).json()).includes(key), "nor shown again");

  assert.equal((await z.send(good("Plant sale"), { authorization: `Bearer ${key}` })).status, 200);
  assert.equal((await z.send(good("Plant sale"), { "x-zeus-calendar-key": key })).status, 200, "either header");
  assert.equal((await z.send(good("A"), { authorization: "Bearer " + key.slice(0, -1) + "x" })).status, 401);
  assert.equal((await z.send(good("A"), { authorization: `Bearer ${z.auth.getActiveToken()}` })).status, 401, "the sign-in is not the calendar key");

  // The key opens nothing else.
  for (const [route, init] of [["/api/snapshot"], ["/api/calendar/status"], ["/api/calendar/key", { method: "POST" }], ["/api/usage"]]) {
    assert.equal((await fetch(z.base() + route, { ...init, headers: { authorization: `Bearer ${key}` } })).status, 401, route);
  }

  const fresh = (await (await z.settings("/key", { method: "POST" })).json()).key;
  assert.notEqual(fresh, key);
  assert.equal((await z.send(good("A"), { authorization: `Bearer ${key}` })).status, 401, "replacing kills the old key at once");
  assert.equal((await z.send(good("A"), { authorization: `Bearer ${fresh}` })).status, 200);
});

test("turned off: the right key is told so, a wrong one learns nothing, and the copy is left alone", async (t) => {
  const z = await setup(t);
  const key = (await (await z.settings("/key", { method: "POST" })).json()).key;
  await z.send(good("Kept"), { authorization: `Bearer ${key}` });
  await z.settings("/enabled", { method: "POST", body: JSON.stringify({ enabled: false }) });
  const off = await z.send(good("Not kept"), { authorization: `Bearer ${key}` });
  assert.equal(off.status, 403);
  assert.equal((await z.send(good("x"), { authorization: "Bearer zck_wrongwrongwrongwrongwrong" })).status, 401);
  assert.deepEqual(z.calendar.read().copy.events.map((e) => e.title), ["Kept"]);
  await z.settings("/enabled", { method: "POST", body: JSON.stringify({ enabled: true }) });
  assert.equal((await z.send(good("Back"), { authorization: `Bearer ${key}` })).status, 200);
});

test("each upload replaces the last: moved and deleted events drop out, and a bad one changes nothing", async (t) => {
  const z = await setup(t);
  const key = (await (await z.settings("/key", { method: "POST" })).json()).key;
  const auth = { authorization: `Bearer ${key}` };
  await z.send(good("Stays", "Deleted later", "Moves"), auth);
  assert.equal(z.calendar.read().copy.events.length, 3);
  await z.send(json([{ title: "Stays", start: future(0) }, { title: "Moves", start: future(5) }]), auth);
  assert.deepEqual(z.calendar.read().copy.events.map((e) => `${e.title}@${e.startDate}`), ["Stays@2027-01-10", "Moves@2027-01-15"]);
  const before = fs.readFileSync(path.join(z.dir, "calendar.json"), "utf8");
  for (const body of ["", "[]", '{"events":[]}', "garbage"]) {
    const r = await z.send(body, auth);
    assert.ok(r.status >= 400, body);
    const said = await r.json();
    assert.match(said.kept, /last copy/);
  }
  assert.equal(fs.readFileSync(path.join(z.dir, "calendar.json"), "utf8"), before, "the copy is untouched");
  const status = await (await z.settings("/status")).json();
  assert.equal(status.eventCount, 2);
  assert.match(status.lastProblem.message, /./);
  await z.send(good("Fresh"), auth);
  assert.equal((await (await z.settings("/status")).json()).lastProblem, null, "a kept upload clears the problem");
});

test("size and count limits, checked before the body is read", async (t) => {
  const z = await setup(t);
  const key = (await (await z.settings("/key", { method: "POST" })).json()).key;
  const auth = { authorization: `Bearer ${key}` };
  const huge = "x".repeat(CALENDAR_LIMITS.bodyBytes + 10);
  assert.equal((await z.send(huge, auth)).status, 413);
  assert.equal((await z.send(huge, { authorization: "Bearer wrong" })).status, 401, "no key, no reading");
  const many = json(Array.from({ length: CALENDAR_LIMITS.events + 1 }, (_, i) => ({ title: `E${i}`, start: future(1) })));
  assert.equal((await z.send(many, auth)).status, 413);
  assert.equal((await z.send("x", { ...auth })).status, 422, "one unreadable line is no event");
  assert.equal((await fetch(z.base() + CALENDAR_UPLOAD_PATH, { method: "GET" })).status, 405);
  assert.equal(z.calendar.read(), null);
});

test("the key and the events never reach a log, a reply or the status", async (t) => {
  const z = await setup(t);
  const key = (await (await z.settings("/key", { method: "POST" })).json()).key;
  const heard = [];
  const saved = {};
  for (const m of ["log", "info", "warn", "error", "debug"]) { saved[m] = console[m]; console[m] = (...a) => heard.push(a.join(" ")); }
  let replies;
  try {
    replies = [
      await z.send(good("Zebra rodeo"), { authorization: `Bearer ${key}` }),
      await z.send("not json at all {", { authorization: `Bearer ${key}` }),
      await z.send(json([{ title: "Zebra rodeo", start: "bad zebra date" }]), { authorization: `Bearer ${key}` }),
      await z.send("x".repeat(CALENDAR_LIMITS.bodyBytes + 5), { authorization: `Bearer ${key}` }),
      await z.send(good("Zebra rodeo"), { authorization: `Bearer ${key}wrong` }),
    ];
  } finally { Object.assign(console, saved); }
  const said = (await Promise.all(replies.map((r) => r.text()))).join("\n") + (await (await z.settings("/status")).text());
  for (const secret of [key, "Zebra rodeo"]) {
    assert.ok(!heard.join("\n").includes(secret), "log: " + secret);
    assert.ok(!said.includes(secret), "reply: " + secret);
  }
  assert.deepEqual(heard, []);
});

test("the stored copy holds the five facts and nothing the phone should not have sent", async (t) => {
  const z = await setup(t);
  const key = (await (await z.settings("/key", { method: "POST" })).json()).key;
  await z.send(json([{ title: "Chess club", start: future(0), end: future(0), calendar: "Hobby", notes: "gate code 4431", location: "Oak Hall", attendees: ["lee@example.com"] }]), { authorization: `Bearer ${key}` });
  const disk = fs.readFileSync(path.join(z.dir, "calendar.json"), "utf8");
  for (const leak of ["4431", "Oak Hall", "lee@example.com", key]) assert.ok(!disk.includes(leak), leak);
  assert.ok(disk.includes("Chess club"));
  assert.equal(JSON.parse(disk).receivedAt.slice(0, 2), "20", "stamped by Zeus's clock, not the phone's");
  z.calendar.clear();
  assert.equal(fs.existsSync(path.join(z.dir, "calendar.json")), false);
});
