// Every task change in a reply is saved, field by field, or the chat says it was not.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { replaceBlocks } from "../server/src/duet/fences.ts";
import { settleDueDate } from "../server/src/duet/dueDate.ts";
import { loopCandidates } from "../server/src/duet/reminderRules.ts";
import { byUrgency, CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { computerTimeZone, dayInZone } from "../server/src/duet/dates.ts";

function desk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-tasks-"));
  let store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return {
    get store() { return store; },
    say: (block, channelId = "everything") => service.processStructuredOutputs(channelId, "Noted.\n\n```duet-loop\n" + (typeof block === "string" ? block : JSON.stringify(block)) + "\n```"),
    reply: (text) => service.processStructuredOutputs("everything", text),
    task: (title) => store.getState().loops.filter((l) => l.title === title),
    restart: () => { store.flush(); store = new DuetStore(dir); service = new DuetService(store); },
  };
}

test("the reported update: a due date under the name \"due\" is saved, and is still there after a restart", async t => {
  const d = desk(t);
  await d.say({ action: "add", title: "Submit work hours", priority: "high", owner: "user", dueAt: "2026-12-24", notes: "From the list" });
  const { cleanText } = await d.say({ action: "update", title: "Submit work hours", status: "open", priority: "normal", owner: "user", due: "2026-12-25", notes: "Due Friday" });
  assert.equal(cleanText, "Noted.");
  d.restart();
  const [task, ...more] = d.task("Submit work hours");
  assert.equal(more.length, 0);
  assert.deepEqual([task.dueAt, task.priority, task.notes], ["2026-12-25", "normal", "Due Friday"]);
});

test("other names for the due date work, and the right name wins", async t => {
  const d = desk(t);
  for (const key of ["dueDate", "due_date", "due_at", "deadline", "DueAt"]) {
    await d.say({ action: "update", title: "Rent", [key]: `by ${key}` });
    assert.equal(d.task("Rent")[0].dueAt, `by ${key}`);
  }
  await d.say({ action: "update", title: "Rent", dueAt: "right", due: "wrong" });
  assert.equal(d.task("Rent")[0].dueAt, "right");
});

test("only what a change names is changed", async t => {
  const d = desk(t);
  await d.say({ action: "add", title: "Rent", priority: "high", owner: "zeus", dueAt: "2027-01-01", notes: "Bank", threadId: "t1" });
  const before = { ...d.task("Rent")[0] };
  for (const action of ["update", "add"]) {
    await d.say({ action, title: "Rent", notes: action });
    assert.deepEqual({ ...d.task("Rent")[0], updatedAt: 0 }, { ...before, notes: action, updatedAt: 0 });
  }
  await d.say({ action: "update", title: "Rent", dueAt: null, notes: "" });
  assert.deepEqual([d.task("Rent")[0].dueAt, d.task("Rent")[0].notes, d.task("Rent")[0].priority], [undefined, undefined, "high"]);
});

test("closing keeps the notes given with it, and a finished task can be reopened", async t => {
  const d = desk(t);
  await d.say({ action: "add", title: "Rent", notes: "Old" });
  await d.say({ action: "done", title: "Rent", notes: "Paid on Friday" });
  assert.deepEqual([d.task("Rent")[0].status, d.task("Rent")[0].notes], ["done", "Paid on Friday"]);
  await d.say({ action: "update", title: "Rent", status: "open" });
  assert.deepEqual(d.task("Rent").map((l) => [l.status, l.completedAt]), [["open", undefined]]);
});

test("a similar title never closes or renames the wrong task", async t => {
  const d = desk(t);
  await d.say([{ title: "Call the bank" }, { title: "Call the bank about the loan" }, { title: "Order seeds for spring" }].map((x) => ({ action: "add", ...x })));
  await d.say({ action: "done", title: "Call the bank about the loan today" });
  assert.equal(d.store.getState().loops.filter((l) => l.status === "done").length, 0, "it fits two");
  const { cleanText } = await d.say({ action: "done", title: "Call" });
  assert.match(cleanText, /Not saved.*no open task called “Call”/);
  await d.say({ action: "update", title: "Order seeds", dueAt: "May 1" });
  assert.equal(d.task("Order seeds for spring")[0].dueAt, "May 1", "it fits one, and keeps its name");
});

test("the main chat can change a channel's task by the title it sees, or by its id", async t => {
  const d = desk(t), garden = d.store.createChannel({ name: "garden", description: "" });
  await d.say({ action: "add", title: "Water" }, garden.id);
  await d.say({ action: "add", title: "Water" });
  await d.say({ action: "update", title: "Water (#garden)", dueAt: "2027-05-01" });
  assert.deepEqual(d.task("Water").map((l) => [l.channelId, l.dueAt]).sort(), [[garden.id, "2027-05-01"], [undefined, undefined]].sort());
  const { id } = d.task("Water").find((l) => l.channelId);
  await d.say({ action: "update", id, title: "Water the roses", priority: "high" });
  assert.deepEqual(d.task("Water the roses").map((l) => [l.id, l.channelId, l.priority]), [[id, garden.id, "high"]]);
});

test("a change that cannot be read is said, not swallowed", async t => {
  const d = desk(t);
  assert.match((await d.say('{"action":"add","title":"Rent",')).cleanText, /^Noted\.\n\n\*\*Not saved:\*\*/);
  assert.equal(d.store.getState().loops.length, 0);
});

test("Zeus is shown each task's id, and told when some are left out", () => {
  const loops = Array.from({ length: 14 }, (_, i) => ({ id: `loop_${i}`, title: `Task ${i}`, status: "open", priority: "normal", owner: "user", createdAt: "", updatedAt: "" }));
  const { message } = new CoordinatorContextManager().buildEnvelope({ mode: "chat", threadId: "t", userMessage: "Hi", channel: { id: "everything", name: "everything" },
    channelMessages: [], projects: [], threads: [], memories: [], rules: [], loops });
  assert.match(message, /id:loop_3\] Task 3/);
  assert.match(message, /2 more open, by title only: "Task 12"; "Task 13"\./);
  assert.match(message, /14 open tasks in all/);
});

const day = (n) => dayInZone(Date.now() + n * 86_400_000, computerTimeZone());
const task = (title, more = {}) => ({ id: `loop_${title}`, title, status: "open", priority: "normal", owner: "user", createdAt: "", updatedAt: "", ...more });

test("late and nearly due tasks come first, whatever their priority, and a finished one never comes", () => {
  const loops = [task("someday", { priority: "high" }), task("far", { dueAt: day(30) }), task("vague", { dueAt: "after the holidays" }), task("done", { status: "done", dueAt: day(0) }),
    task("soon", { priority: "low", dueAt: day(2) }), task("late", { priority: "low", dueAt: day(-1) }), task("garden", { channelId: "ch_g", dueAt: day(0) })];
  assert.deepEqual(byUrgency(loops).map((l) => l.title), ["late", "garden", "soon", "someday", "far", "vague"]);
  assert.deepEqual(byUrgency(loops, "ch_g").map((l) => l.title)[0], "garden");
});

test("on a call Zeus knows every open task, so it never says nothing is left", () => {
  const loops = [...Array.from({ length: 39 }, (_, i) => task(`Task ${i}`, { priority: "high" })), task("File the taxes", { priority: "low", dueAt: day(0) })];
  const { message } = new CoordinatorContextManager().buildEnvelope({ mode: "voice", coordId: "t", userMessage: "What's left?", channel: { id: "everything", name: "everything" },
    channelMessages: [], projects: [], threads: [], memories: [], rules: [], loops, lookup: 'node "lookup.js" "data"' });
  assert.match(message, new RegExp(`Open Loops:\n- \\[low, open, owner:user, due:${day(0)} TODAY, id:loop_File the taxes\\]`));
  for (const l of loops) assert.ok(message.includes(l.title), l.title);
  assert.match(message, /40 open tasks in all/);
  assert.match(message, /lookup\.js" "data" tasks/);
});

test("Zeus can read every task with its notes", async t => {
  const d = desk(t);
  await d.say({ action: "add", title: "Pay the plumber", notes: "Invoice is on the fridge", dueAt: day(1) });
  d.store.flush();
  const out = execFileSync(process.execPath, ["--import", "tsx", "server/src/lookup.ts", d.store.dataDir, "tasks"], { encoding: "utf8" });
  assert.match(out, new RegExp(`due:${day(1)} tomorrow.*Pay the plumber \\(Invoice is on the fridge\\)`));
});

test("a save that fails is tried again by itself, and steady changes do not hold it back", async t => {
  const d = desk(t), file = path.join(d.store.dataDir, "state.json"), write = d.store.writeNow.bind(d.store);
  const saved = () => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  let fails = 1;
  d.store.writeNow = (s) => { if (fails-- > 0) throw new Error("disk busy"); write(s); };
  d.store.addLoop({ title: "Keep me" });
  await new Promise((r) => setTimeout(r, 3000));
  assert.match(saved(), /Keep me/);
  d.store.addLoop({ title: "Keep me too" });
  for (let i = 0; i < 30; i++) { await new Promise((r) => setTimeout(r, 100)); d.store.scheduleSave(); }
  assert.match(saved(), /Keep me too/);
});

test("an action or a state Zeus made up is said, and lists of notes are kept", async t => {
  const d = desk(t);
  assert.match((await d.say({ action: "delete", title: "Rent" })).cleanText, /can't “delete” a task/);
  assert.equal(d.store.getState().loops.length, 0);
  await d.say({ action: "add", title: "Rent", status: "In Progress", notes: ["Bank", "Landlord"] });
  assert.deepEqual([d.task("Rent")[0].status, d.task("Rent")[0].notes], ["open", "Bank\nLandlord"]);
  await d.say({ action: "done", title: "Rent for the garage" });
  assert.equal(d.task("Rent")[0].status, "open", "another task");
  const garden = d.store.createChannel({ name: "garden", description: "" });
  await d.say({ action: "add", title: "Water (#garden)" });
  assert.equal(d.task("Water")[0].channelId, garden.id);
});

test("a due date in words becomes the day it meant, and a moment is the day it is here", () => {
  // 2026-12-24 is a Thursday.
  for (const [text, want] of [["tomorrow", "2026-12-25"], ["Today 5pm", "2026-12-24 5pm"], ["by Friday", "2026-12-25"], ["Monday, 9 AM", "2026-12-28 9 AM"], ["tonight", "2026-12-24 tonight"],
    ["2026-12-31", "2026-12-31"], ["Friday next week", "2027-01-01"], ["Sunday next week, noon", "2027-01-03 noon"], ["Friday after next", "Friday after next"], ["today's close", "2026-12-24 close"], ["next week", "next week"], ["Friday, Jan 8", "Friday, Jan 8"], ["Friday the 8th", "Friday the 8th"], ["before Christmas", "before Christmas"]]) assert.equal(settleDueDate(text, "2026-12-24"), want);
  const day = (dueAt) => loopCandidates([{ id: "l", title: "Rent", status: "open", dueAt }], "2026-12-24", "America/Chicago")[0]?.dueDate;
  assert.equal(day("2026-12-26T02:00:00Z"), "2026-12-25");
  assert.equal(day("2026-12-26"), "2026-12-26");
});

const run = (kind, text) => { const got = []; const rest = replaceBlocks(text, kind, (x) => (got.push(x), "")); return [got, rest.trim().replace(/\n+/g, "\n")]; };
const F = "```";
test("a document keeps the code blocks in it, and the chat keeps what follows", () => {
  const doc = [`{"title":"Runbook"}`, "---", "Step one:", F + "bash", "npm test", F, "Step two."].join("\n");
  assert.deepEqual(run("artifact", [F + "duet-artifact", doc, F, "", "Saved it."].join("\n")), [[doc], "Saved it."]);
  const plain = doc.replace(F + "bash", F);
  assert.deepEqual(run("artifact", [F + "duet-artifact", plain, F].join("\n")), [[plain], ""]);
  assert.deepEqual(run("artifact", ["`" + F + "duet-artifact", doc, "`" + F, "After"].join("\n")), [[doc], "After"]);
  const short = '{"title":"A"}\n---\nText';
  const after = ["Then run", F + "js", "go()", F, "Bye"].join("\n");
  assert.deepEqual(run("artifact", [F + "duet-artifact", short, F, after].join("\n")), [[short], after]);
  const loop = [F + "duet-loop", '{"title":"B"}', F].join("\n");
  assert.deepEqual(run("artifact", [F + "duet-artifact", short, F, loop].join("\n")), [[short], loop]);
});

test("blocks closed badly are still read, and never shown as code", () => {
  const json = '{"action":"add","title":"Rent"}';
  for (const text of [F + "duet-loop\n" + json, F + "duet-loop " + json + " " + F, "~~~duet-loop\n" + json + "\n~~~", F + "json duet-loop\n" + json + "\n" + F]) {
    assert.deepEqual(run("loop", "Hi\n" + text + (text.endsWith(json) ? "\nBye" : "")), [[json], text.endsWith(json) ? "Hi\nBye" : "Hi"], text);
  }
});

test("a whole reply: the document is complete, and a card that cannot be read is said", async t => {
  const d = desk(t);
  const { cleanText, cards } = await d.reply(["Here.", F + "duet-artifact", '{"title":"Runbook","type":"doc"}', "---", "One", F + "sh", "ls", F, "Two", F, F + "duet-approval", "{oops", F, F + "duet-detail", "More", F].join("\n"));
  assert.equal(d.store.getState().artifacts.find((a) => a.title === "Runbook").content, ["One", F + "sh", "ls", F, "Two"].join("\n"));
  assert.equal(cards.length, 1);
  assert.match(cleanText, /^Here\.\s+\*\*Not saved:\*\* a card to approve[\s\S]*```duet-detail\nMore/);
});

test("code in the chat after a document is not part of the document", () => {
  const doc = '```duet-artifact\n{"title":"T"}\nThe text\n```\n';
  assert.deepEqual(run("artifact", doc + "Run this:\n```\nnpm start\n```\nBye"), [['{"title":"T"}\nThe text'], "Run this:\n```\nnpm start\n```\nBye"]);
  assert.deepEqual(run("artifact", doc + "\nRun this\n\n```\nnpm start\n```\n\nBye")[1], "Run this\n```\nnpm start\n```\nBye");
  for (const inner of ["Steps:\n```\nnpm start\n```\nThe end", "Steps\n\n```\none\n```\n\nThen:\n\n```\ntwo\n```"]) {
    assert.deepEqual(run("artifact", "```duet-artifact\n" + inner + "\n```\nBye"), [[inner], "Bye"]);
  }
  const two = "Steps:\n```\none\n```\nThe end";
  assert.deepEqual(run("artifact", "```duet-artifact\n" + two + "\n```\nRun this:\n```\nnpm start\n```\nBye"), [[two], "Run this:\n```\nnpm start\n```\nBye"]);
});
