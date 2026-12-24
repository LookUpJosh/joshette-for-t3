// Every task change in a reply is saved, field by field, or the chat says it was not.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";

function desk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-tasks-"));
  let store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return {
    get store() { return store; },
    say: (block, channelId = "everything") => service.processStructuredOutputs(channelId, "Noted.\n\n```duet-loop\n" + (typeof block === "string" ? block : JSON.stringify(block)) + "\n```"),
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
  await d.say({ action: "update", title: "Water (#garden)", dueAt: "Monday" });
  assert.deepEqual(d.task("Water").map((l) => [l.channelId, l.dueAt]).sort(), [[garden.id, "Monday"], [undefined, undefined]].sort());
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
  assert.match(message, /2 more open tasks are not listed/);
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
