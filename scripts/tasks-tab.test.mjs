import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dueDate, dueWords, groupTasks, todayOf, watchDay } from "../web/src/taskGroups.ts";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";
import { TasksView } from "../web/src/components/TasksView.tsx";
import { GlassNav } from "../web/src/components/GlassNav.tsx";
import { Sidebar } from "../web/src/components/Sidebar.tsx";
import { ProactiveReportCard } from "../web/src/components/ProactiveTaskCard.tsx";

const TODAY = "2026-12-24";
let n = 0;
const task = (title, dueAt, priority = "normal", more = {}) => ({ id: `loop_${++n}`, title, status: "open", priority, owner: "user", ...(dueAt ? { dueAt } : {}),
  createdAt: `2026-12-01T10:00:${String(n).padStart(2, "0")}Z`, updatedAt: "2026-12-01T10:00:00Z", ...more });

test("dates are said in words: late in days, today, tomorrow, the weekday, then the date", () => {
  const say = (due) => dueWords(due, TODAY);
  assert.deepEqual(say("2026-12-22"), { text: "2 days late", tone: "late" });
  assert.deepEqual(say("2026-12-23"), { text: "1 day late", tone: "late" });
  assert.deepEqual(say("2026-12-24"), { text: "Today", tone: "today" });
  assert.deepEqual(say("2026-12-24 17:00"), { text: "Today 17:00", tone: "today" });
  assert.deepEqual(say("2026-12-25"), { text: "Tomorrow", tone: "plain" });
  assert.deepEqual(say("2026-12-26"), { text: "Sat", tone: "plain" });
  assert.deepEqual(say("2026-12-30"), { text: "Wed", tone: "plain" });
  assert.deepEqual(say("2026-12-31"), { text: "Dec 31", tone: "plain" });
  assert.deepEqual(say("2027-01-04"), { text: "Jan 4", tone: "plain" });
  assert.deepEqual(say("2028-03-01"), { text: "Mar 1, 2028", tone: "plain" });
  // Across a month and a year.
  assert.deepEqual(dueWords("2026-12-31", "2027-01-02"), { text: "2 days late", tone: "late" });
  // What is not a date is shown as it was written, and is never called late.
  assert.deepEqual(say("after the holidays"), { text: "after the holidays", tone: "plain" });
  assert.deepEqual(say("2026-13-45x"), { text: "2026-13-45x", tone: "plain" });
  assert.equal(say(""), null);
  // A task's details give the date itself, in words too.
  assert.equal(dueDate("2026-12-23", TODAY), "Wed, Dec 23");
  assert.equal(dueDate("2027-01-04 09:30", TODAY), "Mon, Jan 4, 2027 09:30");
  assert.equal(dueDate("after the holidays", TODAY), "after the holidays");
  assert.equal(say(undefined), null);
  assert.match(todayOf(new Date(2026, 0, 5)), /^2026-01-05$/);
});

test("tasks are ordered by urgency: overdue, today, this week, later, no date; by date inside each, then high first", () => {
  const made = [task("Later low", "2027-02-01", "low"), task("No date"), task("Chapter 4 draft", "2026-12-22", "high"), task("Words only", "after the holidays", "high"),
    task("Today normal", "2026-12-24"), task("Week Sat", "2026-12-26"), task("Late normal", "2026-12-10"), task("Today high", "2026-12-24", "high"),
    task("Week Mon high", "2026-12-28", "high"), task("Later", "2026-12-31"), task("Done", "2026-12-01", "high", { status: "done" })];
  const groups = groupTasks(made, TODAY);
  assert.deepEqual(groups.map((g) => [g.label, g.tasks.map((t) => t.title)]), [
    ["Overdue", ["Late normal", "Chapter 4 draft"]],
    ["Today", ["Today high", "Today normal"]],
    ["This week", ["Week Sat", "Week Mon high"]],
    ["Later", ["Later", "Later low"]],
    ["No date", ["Words only", "No date"]],
  ]);
  // The order does not depend on the order they were made in.
  assert.deepEqual(groupTasks([...made.slice(0, 2), ...made.slice(3), made[2]], TODAY)[0].tasks.map((t) => t.title), ["Late normal", "Chapter 4 draft"]);
  assert.deepEqual(groupTasks([], TODAY), []);
});

const snapshot = (more = {}) => ({ connected: true, loops: [], pendingCards: [], channels: [{ id: "everything", name: "Everything", icon: "sun", unreadCount: 0 }], groups: [], artifacts: [],
  coordinator: { threadId: "coord" }, voiceCoordinator: { threadId: null },
  t3: { threads: [], projects: [], scheduledTasks: [], pendingRequests: [], linkedEnvironments: [] }, settings: {}, ...more });
const noop = async () => {};
const draw = (snap) => renderToStaticMarkup(React.createElement(TasksView, { snapshot: snap, onResolveCard: noop, onOpenSession: () => {}, onOpenArtifact: () => {}, onInterruptSession: noop,
  onOpenNewSession: () => {}, onRunMorningBrief: noop, onRunEndOfDayWrapUp: noop, onAddLoop: noop, onUpdateLoop: noop, onEditLoop: noop, onDeleteLoop: noop, onCreateScheduledTask: noop,
  onDeleteScheduledTask: noop, onRunScheduledTaskNow: noop, onSyncNow: noop }));
const day = (offset) => { const d = new Date(Date.now() + offset * 86_400_000); return todayOf(d); };

test("the tab: one word for a header, Important first, then tasks by urgency, More rows, and sticky bottom quick-add bar", () => {
  const threads = [...Array(36)].map((_, i) => ({ threadId: `t${i}`, title: `Session number ${i}`, status: i < 3 ? "running" : "completed", providerInstanceId: "claudeAgent", model: "claude-opus-5-6" }));
  threads.push({ threadId: "coord", title: "Zeus Chief of Staff", status: "running" });
  const html = draw(snapshot({
    loops: [task("Order seed potatoes"), task("Send chapter 4 draft", day(-2), "high"), task("Pay the water bill", day(0)), task("Old one", day(-9), "normal", { status: "done" })],
    pendingCards: [{ id: "q1", kind: "t3_question", status: "pending", title: "Choice", threadId: "t1", requestId: "r1", projectTitle: "Recipe site", createdAt: "x",
      questions: [{ id: "q1", question: "Which search should the site use?", options: [{ label: "Inside the site" }, { label: "Hosted" }] }] }],
    t3: { threads, projects: [], scheduledTasks: [{ id: "s1", title: "Weekly tidy", prompt: "Tidy", enabled: true, schedule: { type: "fixed_time", timeOfDay: "15:00", weekdays: [5] }, nextRunAt: "2027-01-01T15:00:00" }, { id: "s2", title: "Paused tidy", enabled: false }], pendingRequests: [], linkedEnvironments: [] },
  }));
  const at = (words) => { const i = html.indexOf(words); assert.ok(i >= 0, `shows: ${words}`); return i; };
  const order = [">Tasks</h1>", 'aria-label="Check for changes"', 'aria-label="Background review controls"', "Important", "Which search should the site use?", "Overdue", "Send chapter 4 draft", "2 days late",
    "Today", "Pay the water bill", "To do without a due date · 1", "Background reviews · Off", "Scheduled · 1", "Weekly tidy", "Every Friday at 15:00", "Next run", "Manage schedules", "Resolved · 1", 'placeholder="Add a task..."'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "in this order");
  // The words that were retired, the long header and the lists that moved out.
  for (const gone of ["Loops", "Automations", "ommitment", "Waiting for Your Review", "New T3 Session", "36 sessions · 3 running", "Session number 5", "Order seed potatoes", "claude-opus", "Paused tidy", "Old one", "Track open", "What needs doing?"]) {
    assert.ok(!html.includes(gone), `not shown: ${gone}`);
  }
  assert.match(html, /aria-expanded="false" data-fy="history-toggle"/);
  assert.match(html, /class="zt-due zt-due-late">2 days late</);
  assert.match(html, /class="zt-due zt-due-today">Today</);
  assert.ok(!/\d{4}-\d\d-\d\d</.test(html), "no date as digits");
});

test("the tab with nothing in it says so, and when the computer can't be reached it does not say all is clear", () => {
  const empty = draw(snapshot());
  assert.match(empty, /Nothing on your plate\./);
  assert.ok(!empty.includes('aria-label="Important"'));
  assert.doesNotMatch(empty, /0 sessions/);
  const away = draw(snapshot({ connected: false }));
  assert.match(away, /can&#x27;t reach your computer/);
  assert.ok(!/all clear/i.test(away));
});

test("GlassNav has 3-tab glass pill (Chat, Tasks, Make) plus separate Sessions button and no For you tab", () => {
  const html = renderToStaticMarkup(React.createElement(GlassNav, { tab: "tasks", needsYou: true, computerOpen: false, onSelect: () => {}, onComputer: () => {} }));
  const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Main", "Chat", "Tasks, needs your input", "Make", "Sessions on your computer"]);
  assert.ok(!/For you/i.test(html), "For you tab is gone");
});

test("Sidebar removes For you dock button and folds proactive waiting into Tasks badge", () => {
  const html = renderToStaticMarkup(React.createElement(Sidebar, {
    snapshot: snapshot({ proactive: { mode: "suggest", paused: false, waiting: 2, running: 0, rev: 1 } }),
    activeNav: { kind: "tasks" },
    themePreference: "system",
    onSelectNav: () => {},
    onOpenNewSession: () => {},
    onOpenNewChannel: () => {},
    onOpenSettings: () => {},
    onToggleGroup: () => {},
    onChangeTheme: () => {},
    onOpenSearch: () => {},
  }));
  assert.ok(!/For you/i.test(html), "no For you button in Sidebar");
  assert.match(html, />2<\/span>/, "proactive waiting count folded into Tasks badge");
});

test("ProactiveReportCard leads with its summary and keeps actions behind details", () => {
  const base = {
    id: "pro_1", key: "k1", kind: "review", status: "done",
    subject: { type: "session", id: "s1", title: "Sort the seed list" },
    noticed: 'Session "Sort the seed list" finished.', firsthand: true,
    createdAt: "2026-12-24T10:00:00Z", endedAt: "2026-12-24T10:05:00Z",
    label: "Review", terms: "", after: [], options: [],
    report: { did: "Read the diff.", found: [], recommend: "", decision: "", uncertain: [], failed: [], checked: [] },
  };
  const zeroFindingsHtml = renderToStaticMarkup(React.createElement(ProactiveReportCard, {
    item: base, now: Date.parse("2026-12-24T10:10:00Z"), busy: null, reportCaution: "Caution",
    onAct: () => {}, onOpenSession: () => {}, onOpenArtifact: () => {},
  }));
  assert.match(zeroFindingsHtml, /Ready for review/);
  assert.match(zeroFindingsHtml, /Independent reviewer: /);
  assert.match(zeroFindingsHtml, /aria-expanded="false" data-fy="toggle-details"/);
  assert.doesNotMatch(zeroFindingsHtml, /data-fy="send-fixes"|data-fy="dismiss-report"/);
  assert.ok(!/What I found|I recommend/i.test(zeroFindingsHtml));

  const stoppedHtml = renderToStaticMarkup(React.createElement(ProactiveReportCard, {
    item: { ...base, status: "stopped", why: "Stopped by Zeus.", report: { ...base.report, failed: ["Stopped by Zeus."], ownFailed: ["Stopped by Zeus."] } },
    now: Date.parse("2026-12-24T10:10:00Z"), busy: null, reportCaution: "Caution",
    onAct: () => {}, onOpenSession: () => {}, onOpenArtifact: () => {},
  }));
  assert.match(stoppedHtml, /Stopped/);
  assert.match(stoppedHtml, /Stopped by Zeus/);
  assert.ok(!stoppedHtml.includes("Independent reviewer: Stopped by Zeus."), "Zeus's own stop sentence is not prefixed as the reviewer's words");
});

// ---- Round two ----

test("inside a group the calendar decides, then importance; an important row says so in a word", () => {
  // Tomorrow is the 25th. Three due tomorrow, one of them high, among others this week.
  const made = [task("Tue normal", "2026-12-29"), task("Wed high", "2026-12-30", "high"), task("Tomorrow high", "2026-12-25", "high"), task("Tomorrow low", "2026-12-25", "low"),
    task("Sat normal", "2026-12-26"), task("Sun high", "2026-12-27", "high"), task("Tomorrow normal", "2026-12-25")];
  const week = groupTasks(made, TODAY).find((g) => g.key === "week").tasks;
  assert.deepEqual(week.map((t) => t.title), ["Tomorrow high", "Tomorrow normal", "Tomorrow low", "Sat normal", "Sun high", "Tue normal", "Wed high"]);
  assert.deepEqual(week.map((t) => t.dueAt), [...week.map((t) => t.dueAt)].sort(), "never out of date order");
  // Without dates, importance is all there is to go by.
  assert.deepEqual(groupTasks([task("Plain"), task("Urgent", undefined, "high"), task("Whenever", undefined, "low")], TODAY)[0].tasks.map((t) => t.title), ["Urgent", "Plain", "Whenever"]);

  const html = draw(snapshot({ loops: [task("Send chapter 4 draft", day(2), "high"), task("Pay the water bill", day(1)), task("Done and high", day(1), "high", { status: "done" })] }));
  const rows = [...html.matchAll(/<div class="zt-row[^"]*"[^>]*>(.*?)(?=<div class="zt-row|<\/section|$)/gs)].map((m) => m[1]);
  const row = (title) => rows.find((r) => r.includes(title)) ?? "";
  assert.match(row("Send chapter 4 draft"), /<span class="zt-high">High<\/span>/);
  assert.doesNotMatch(row("Pay the water bill"), /zt-high/);
  assert.equal((html.match(/class="zt-high"/g) ?? []).length, 1, "only the open, important one");
});

test("a due time written as a moment elsewhere is shown in the phone's own day and time, never raw", () => {
  const at = new Date(2026, 11, 25, 21, 31, 19, 738);
  const words = dueWords(at.toISOString(), TODAY);
  assert.deepEqual(words, { text: "Tomorrow 21:31", tone: "plain" });
  assert.equal(dueDate(at.toISOString(), TODAY), "Fri, Dec 25 21:31");
  assert.equal(groupTasks([task("Timed", at.toISOString())], TODAY)[0].key, "week");
  // Just after midnight here is today here, whatever day that is elsewhere.
  assert.equal(groupTasks([task("Early", new Date(2026, 11, 24, 0, 20).toISOString())], TODAY)[0].key, "today");
  assert.doesNotMatch(JSON.stringify([words, dueWords(new Date(2026, 11, 24, 0, 20).toISOString(), TODAY)]), /Z"|\.\d{3}/);
});

test("the day is looked at again just after midnight and when the app comes back", () => {
  let now = new Date(2026, 11, 24, 23, 59, 30), timers = [], back = null, stopped = 0;
  const days = [];
  const stop = watchDay((d) => days.push(d), {
    now: () => now, setTimeout: (run, ms) => { const t = { run, ms }; timers.push(t); return t; }, clearTimeout: (t) => { timers = timers.filter((x) => x !== t); },
    onBack: (b) => { back = b; return () => { stopped++; }; },
  });
  assert.deepEqual(days, ["2026-12-24"]);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 31_000, "one second into the next day");
  // Midnight passes with the app open.
  now = new Date(2026, 11, 25, 0, 0, 1);
  timers[0].run();
  assert.deepEqual(days, ["2026-12-24", "2026-12-25"]);
  assert.equal(timers.length, 1, "and waits for the next one");
  // The phone slept through two nights: its timer never ran. Coming back is enough.
  now = new Date(2026, 11, 27, 8, 0, 0);
  back();
  assert.deepEqual(days, ["2026-12-24", "2026-12-25", "2026-12-27"]);
  // Coming back on the same day changes nothing.
  back();
  assert.equal(days.length, 3);
  stop();
  assert.deepEqual([timers.length, stopped], [0, 1]);
});

test("on a phone: Tasks regroups when the day changes, and runs on under the top controls with the chat's fade", { timeout: 240_000, skip: !browser }, async (t) => {
  const z = await zeus(t, (store) => {
    const d = new Date(), tomorrow = todayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1));
    store.getState().loops.push(task("Pay the water bill", tomorrow));
    for (let i = 0; i < 30; i++) store.getState().loops.push(task(`Chore number ${i}`));
  });
  await t.test("in the browser", async () => {
    const p = await phone(z);
    await p.go(null);
    assert.ok(await p.until(`[...document.querySelectorAll("nav button, .duet-nav button")].some((b) => /Tasks/.test(b.textContent + (b.getAttribute("aria-label") ?? "")))`), "the app is up");
    await p.js(`[...document.querySelectorAll("nav button, .duet-nav button")].find((b) => /Tasks/.test(b.textContent + (b.getAttribute("aria-label") ?? ""))).click()`);
    assert.ok(await p.until(`!!document.querySelector("[data-tasks-page] [data-task]")`), "the tasks are there");
    const group = `(() => { const row = [...document.querySelectorAll("[data-task]")].find((r) => r.textContent.includes("Pay the water bill")); let el = row; while (el && !el.querySelector(".zt-group")) el = el.parentElement; return [...el.querySelectorAll(".zt-group")].filter((g) => g.compareDocumentPosition(row) & 4).at(-1).textContent.split(" \u00b7 ")[0] + " | " + row.querySelector(".zt-due").textContent; })()`;
    assert.equal(await p.js(group), "This week | Tomorrow");

    // Midnight passes while the app is open: the phone's clock is moved on a day, and the app comes back to the front.
    await p.js(`(() => { const Real = Date, skip = 86400000; window.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [Real.now() + skip])); } static now() { return Real.now() + skip; } }; window.dispatchEvent(new Event("focus")); })()`);
    assert.ok(await p.until(`(${group.slice(0, -2)})() === "Today | Today"`), `regrouped without leaving the tab (${await p.js(group)})`);

    const undated = `[...document.querySelectorAll("[data-tasks-page] button")].find(b => b.textContent.includes("To do without a due date"))`;
    assert.equal(await p.js(`${undated}.getAttribute("aria-expanded")`), "false");
    await p.js(`${undated}.click()`);
    assert.ok(await p.until(`document.querySelector("[data-tasks-page]").textContent.includes("Chore number 0")`));

    // The page is not cut off under the top controls: it scrolls on behind them and fades as the chat does.
    // This Zeus has no T3, so a notice about that sits under the controls. It is put away here: the page is what is measured.
    await p.js(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Connect"); if (b) b.parentElement.parentElement.style.display = "none"; })()`);
    await wait(300);
    const seen = JSON.parse(await p.js(`JSON.stringify((() => { const page = document.querySelector("[data-tasks-page]"), bar = document.querySelector("[data-chat-bar]"), fade = document.querySelector(".duet-top-fade");
      page.scrollTop = 400;
      const glass = Math.max(...[...bar.querySelectorAll(".duet-glass, .duet-lens")].map((g) => g.getBoundingClientRect().bottom));
      const rows = [...page.querySelectorAll("[data-task]")].map((r) => r.getBoundingClientRect());
      return { pageTop: Math.round(page.getBoundingClientRect().top), glass: Math.round(glass), fade: fade ? Math.round(fade.getBoundingClientRect().height) : 0, fadeTop: fade ? Math.round(fade.getBoundingClientRect().top) : -1,
        under: rows.filter((r) => r.top < glass && r.bottom > 0).length, scrolled: page.scrollTop }; })())`));
    assert.equal(seen.pageTop, 0, "the scrolling page reaches the top of the screen");
    assert.ok(seen.scrolled > 300, "it scrolls");
    assert.ok(seen.under > 0, `rows pass behind the top controls (${JSON.stringify(seen)})`);
    assert.ok(seen.fade >= 40 && seen.fadeTop === 0, `the chat's fade is over them (${JSON.stringify(seen)})`);
    // At rest nothing of the page sits under the controls.
    const rest = JSON.parse(await p.js(`JSON.stringify((() => { const page = document.querySelector("[data-tasks-page]"); page.scrollTop = 0;
      const glass = Math.max(...[...document.querySelectorAll("[data-chat-bar] .duet-glass, [data-chat-bar] .duet-lens")].map((g) => g.getBoundingClientRect().bottom));
      return { h1: Math.round(page.querySelector("h1").getBoundingClientRect().top), glass: Math.round(glass) }; })())`));
    assert.ok(rest.h1 >= rest.glass, `the heading starts below the controls (${JSON.stringify(rest)})`);
  });
});
