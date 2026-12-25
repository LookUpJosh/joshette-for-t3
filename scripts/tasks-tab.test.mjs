import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dueDate, dueWords, groupTasks, todayOf } from "../web/src/taskGroups.ts";
import { TasksView } from "../web/src/components/TasksView.tsx";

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

test("tasks are ordered by urgency: overdue, today, this week, later, no date; high first inside each", () => {
  const made = [task("Later low", "2027-02-01", "low"), task("No date"), task("Chapter 4 draft", "2026-12-22", "high"), task("Words only", "after the holidays", "high"),
    task("Today normal", "2026-12-24"), task("Week Sat", "2026-12-26"), task("Late normal", "2026-12-10"), task("Today high", "2026-12-24", "high"),
    task("Week Mon high", "2026-12-28", "high"), task("Later", "2026-12-31"), task("Done", "2026-12-01", "high", { status: "done" })];
  const groups = groupTasks(made, TODAY);
  assert.deepEqual(groups.map((g) => [g.label, g.tasks.map((t) => t.title)]), [
    ["Overdue", ["Chapter 4 draft", "Late normal"]],
    ["Today", ["Today high", "Today normal"]],
    ["This week", ["Week Mon high", "Week Sat"]],
    ["Later", ["Later", "Later low"]],
    ["No date", ["Words only", "No date"]],
  ]);
  // The overdue, high task that was made last still leads.
  assert.equal(groupTasks([...made.slice(0, 2), ...made.slice(3), made[2]], TODAY)[0].tasks[0].title, "Chapter 4 draft");
  assert.deepEqual(groupTasks([], TODAY), []);
});

const snapshot = (more = {}) => ({ connected: true, loops: [], pendingCards: [], coordinator: { threadId: "coord" }, voiceCoordinator: { threadId: null },
  t3: { threads: [], projects: [], scheduledTasks: [] }, settings: {}, ...more });
const noop = async () => {};
const draw = (snap) => renderToStaticMarkup(React.createElement(TasksView, { snapshot: snap, onResolveCard: noop, onOpenSession: () => {}, onOpenArtifact: () => {}, onInterruptSession: noop,
  onOpenNewSession: () => {}, onRunMorningBrief: noop, onRunEndOfDayWrapUp: noop, onAddLoop: noop, onUpdateLoop: noop, onEditLoop: noop, onDeleteLoop: noop, onCreateScheduledTask: noop,
  onDeleteScheduledTask: noop, onRunScheduledTaskNow: noop, onSyncNow: noop }));
const day = (offset) => { const d = new Date(Date.now() + offset * 86_400_000); return todayOf(d); };

test("the tab: one word for a header, what needs you first, then tasks by urgency, and sessions and routines as one row each", () => {
  const threads = [...Array(36)].map((_, i) => ({ threadId: `t${i}`, title: `Session number ${i}`, status: i < 3 ? "running" : "completed", providerInstanceId: "claudeAgent", model: "claude-opus-5-6" }));
  threads.push({ threadId: "coord", title: "Zeus Chief of Staff", status: "running" });
  const html = draw(snapshot({
    loops: [task("Order seed potatoes"), task("Send chapter 4 draft", day(-2), "high"), task("Pay the water bill", day(0)), task("Old one", day(-9), "normal", { status: "done" })],
    pendingCards: [{ id: "q1", kind: "t3_question", status: "pending", title: "Choice", threadId: "t1", requestId: "r1", projectTitle: "Recipe site", createdAt: "x",
      questions: [{ id: "q1", question: "Which search should the site use?", options: [{ label: "Inside the site" }, { label: "Hosted" }] }] }],
    t3: { threads, projects: [], scheduledTasks: [{ id: "s1", title: "Weekly tidy", prompt: "Tidy", enabled: true }] },
  }));
  const at = (words) => { const i = html.indexOf(words); assert.ok(i >= 0, `shows: ${words}`); return i; };
  const order = [">Tasks</h1>", 'aria-label="Check for changes"', 'aria-label="Add a task"', "Needs you", "Which search should the site use?", "Overdue", "Send chapter 4 draft", "2 days late",
    "Today", "Pay the water bill", "No date", "Order seed potatoes", "1 done", "36 sessions · 3 running", "3 routines"].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "in this order");
  // The words that were retired, the long header and the lists that moved out.
  for (const gone of ["Loops", "Automations", "ommitment", "Waiting for Your Review", "New T3 Session", "Session number 5", "claude-opus", "Weekly tidy", "Old one", "Track open", "What needs doing?"]) {
    assert.ok(!html.includes(gone), `not shown: ${gone}`);
  }
  assert.match(html, /class="zt-due zt-due-late">2 days late</);
  assert.match(html, /class="zt-due zt-due-today">Today</);
  assert.ok(!/\d{4}-\d\d-\d\d</.test(html), "no date as digits");
});

test("the tab with nothing in it says so, and when the computer can't be reached it does not say all is clear", () => {
  const empty = draw(snapshot());
  assert.match(empty, /Nothing on your plate\./);
  assert.ok(!empty.includes("Needs you"));
  assert.match(empty, /0 sessions/);
  const away = draw(snapshot({ connected: false }));
  assert.match(away, /can&#x27;t reach your computer/);
  assert.ok(!/all clear/i.test(away));
});
