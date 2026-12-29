// The real T3's list of sessions gives no branch and no folder; only reading a session does. For you reads a session that
// ended, once for each end, for both that and the look for a pause. Invented data, the recording fake T3, temp folders,
// no ports, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { lawful, MIN, setup } from "./proactive-fake-t3.mjs";

const real = (o) => { const e = setup(o); e.t3.hooks.listOmits = true; return e; };
const WORK = { branch: "feat/trial-work", worktreePath: "C:/wt/trial-work" };
const reads = (e, id) => e.t3.calls.filter((c) => c.id === id && /^read/.test(c.m)).length;
const wait = (runId) => ({ runId, type: "dynamic_tool", kind: "dynamic_tool", text: JSON.stringify({ toolName: "mcp__t3-code__t3_background_wait",
  input: { taskIds: ["task1"] }, output: { structuredContent: { matched: ["task1"], unmatched: [] } } }, null, 2) });
const pausedWith = (e, over = {}) => { const id = e.finished({ ...WORK, ...over }); e.t3.add(id, { type: "user_message", kind: "user_message", role: "user", text: "Do the work" }); e.t3.add(id, wait(`${id}-r1`)); e.later(5 * MIN); return id; };
const brief = (e) => e.items().map((i) => [i.status, i.kind, i.subject.branch]);

test("the client keeps the branch and folder of a session it reads, and has none from a list that leaves them out", async () => {
  const c = new T3McpClient("http://127.0.0.1:1", "test"), base = { threadId: "a", projectId: "p1", title: "Trial", status: "completed", latestRunId: "r1", itemCount: 1 };
  c.callTool = async (name) => (name === "t3_thread_list" ? { threads: [base] } : { thread: { ...base, ...WORK }, items: [], recentRuns: [] });
  const [t] = await c.listThreads();
  assert.deepEqual([t.branch, t.worktreePath], [null, null]);
  for (const { thread } of [await c.readThread("a"), await c.readThreadFromPosition("a", { view: "activity" })]) assert.deepEqual([thread.branch, thread.worktreePath], [WORK.branch, WORK.worktreePath]);
});

test("a finished session on a feature branch is suggested with that branch after one read, and its review starts from the default branch", async () => {
  for (const status of ["completed", "idle"]) {
    const e = real(), id = e.finished({ ...WORK, status });
    await e.tick(20);
    assert.deepEqual(brief(e), [["suggested", "review", WORK.branch]]);
    const [card] = e.items();
    assert.match(card.noticed, /on branch feat\/trial-work/);
    assert.equal(card.subject.worktreePath, WORK.worktreePath);
    assert.equal(reads(e, id), 1, "one read for the branch and the pause together, however many looks");
    await e.tap(card.id, "start");
    const [{ p }] = e.t3.of("launchThread");
    assert.deepEqual([p.workspaceStrategy.type, p.workspaceStrategy.baseRef], ["worktree", "main"]);
    assert.match(p.message, /feat\/trial-work/);
    lawful(e);
  }
});

test("a finished session on the default branch or with no branch raises nothing, not even a held card, and is read once", async () => {
  // T3 names a folder for a session without a branch too (a scratch session).
  for (const over of [{ branch: "main", worktreePath: null }, { branch: "main", worktreePath: "C:/repo" }, { branch: null, worktreePath: null }, { branch: null, worktreePath: "C:/scratch/x" }]) {
    const e = real(), id = e.finished(over);
    await e.tick(10);
    assert.deepEqual(e.items(), [], JSON.stringify(over));
    assert.equal(reads(e, id), 1);
    lawful(e);
  }
});

test("a pause stays quiet whatever its branch, and the true end is offered after one more read", async () => {
  for (const [branch, def, over] of [[WORK.branch, "main"], ["x;curl example.invalid", "main"], [WORK.branch, null], [WORK.branch, "main", { pullRequests: [{ number: 7, checksState: "failing", state: "open" }] }]]) {
    const e = real();
    e.w.defaultBranch = def;
    const id = pausedWith(e, { branch, ...over });
    await e.tick(10);
    assert.deepEqual(e.items(), [], `${branch} ${def}`);
    assert.equal(reads(e, id), 1);
    e.w.defaultBranch = "main";
    Object.assign(e.t3.get(id).thread, { latestRunId: `${id}-r2`, branch: WORK.branch, pullRequests: [] });
    e.t3.add(id, { runId: `${id}-r2`, type: "assistant_message", kind: "assistant_message", role: "assistant", text: "Done." });
    e.later(5 * MIN);
    await e.tick(5);
    assert.deepEqual(brief(e), [["suggested", "review", WORK.branch]]);
    assert.equal(reads(e, id), 2);
    lawful(e);
  }
});

test("a failed session on a feature branch, and red checks on a pull request, are offered a diagnosis", async () => {
  for (const over of [{ status: "failed" }, { status: "error" }, { pullRequests: [{ number: 7, checksState: "failing", state: "open" }] }]) {
    const e = real(), id = e.finished({ ...WORK, ...over });
    await e.tick(10);
    assert.deepEqual(brief(e), [["suggested", "diagnose", WORK.branch]]);
    assert.equal(reads(e, id), 1);
    lawful(e);
  }
});

test("a failed session without a branch of its own is held as before, with the true reason", async () => {
  for (const [branch, why] of [["main", /worked on the default branch \(main\) itself/], [null, /no branch of its own/]]) {
    const e = real(), id = e.finished({ branch, worktreePath: null, status: "failed" });
    await e.tick(10);
    assert.deepEqual(e.items().map((i) => [i.status, i.code]), [["held", "unsafe"]]);
    assert.match(e.items()[0].why, why);
    assert.equal(reads(e, id), 1);
  }
});

test("an unsafe branch name from the read is held, never offered, shown or written down", async () => {
  for (const status of ["completed", "failed"]) {
    const e = real();
    e.finished({ branch: "a;git${IFS}push", worktreePath: "C:/wt/a", status });
    await e.tick(5);
    const [card] = e.items();
    assert.deepEqual([e.items().length, card.status, card.code, card.subject.branch, card.subject.branchUnsafe], [1, "held", "unsafe", undefined, true]);
    assert.ok(!JSON.stringify(e.p.view()).includes("IFS") && !fs.readFileSync(e.file, "utf8").includes("IFS"));
    await assert.rejects(e.tap(card.id, "start"), /can no longer be started/);
    assert.equal(e.t3.of("launchThread").length, 0);
  }
});

test("when T3 does not answer, nothing is raised or held, and a later look tries again", async () => {
  for (const status of ["completed", "failed"]) {
    const e = real(), id = e.finished({ ...WORK, status });
    e.t3.hooks.failRead = (x) => x === id;
    await e.tick(3);
    assert.deepEqual(e.items(), []);
    assert.equal(reads(e, id), 3, "asked once at each look");
    e.t3.hooks.failRead = null;
    await e.tick(3);
    assert.deepEqual(e.items().map((i) => i.status), ["suggested"]);
    assert.equal(reads(e, id), 4);
  }
});

test("a session that went on working after the list was read is not raised for its earlier end", async () => {
  for (const now of [{ status: "running" }, { latestRunId: "another-run" }]) {
    const e = real(), id = e.finished(WORK), stale = e.t3.listed(e.t3.get(id));
    Object.assign(e.t3.get(id).thread, now);
    e.p.deps.world = ((world) => () => ({ ...world(), threads: [stale] }))(e.p.deps.world);
    await e.tick(2);
    assert.deepEqual(e.items(), []);
  }
});

test("nothing is read for a session that would be left out anyway", async () => {
  const far = "pc~other~far";
  for (const [name, over, prepare] of [
    ["skipped", {}, (e, id) => e.w.skip.add(id)], ["waiting", {}, (e, id) => e.w.waiting.add(id)], ["Zeus's own", {}, (e, id) => e.p.guard.own.add(id)],
    ["a copy", { parentThreadId: "p" }], ["another computer", { threadId: far }], ["no project", { projectId: null }], ["no run", { latestRunId: null }],
    ["a job by its title", { title: "Zeus · Review: x" }], ["running", { status: "running" }], ["cancelled", { status: "cancelled" }],
    ["from before", {}, (e, id) => { e.t3.get(id).thread.updatedAt = "2026-12-24T13:00:00Z"; }], ["old", {}, (e) => e.later(7 * 60 * MIN)],
    ["just ended", {}, (e, id) => { e.t3.get(id).thread.updatedAt = new Date(e.clock.now).toISOString(); }],
    ["parked", {}, (e) => e.p.park("Sort the seed list")],
  ]) {
    const e = real(), id = e.finished({ ...WORK, ...over });
    if (name === "a copy") { const world = e.p.deps.world; e.p.deps.world = () => ({ ...world(), threads: [e.t3.listed(e.t3.get(id))] }); }
    prepare?.(e, id);
    await e.tick(1);
    assert.equal(reads(e, id), 0, name);
    assert.deepEqual(e.items(), [], name);
  }
});

test("Off reads nothing and writes no file, Pause reads nothing, and a tap on either during a read ends the look", async () => {
  const off = real({ fresh: true });
  off.finished(WORK); off.finished({ ...WORK, status: "failed" });
  await off.tick(5);
  assert.deepEqual([off.t3.calls, off.items(), fs.existsSync(off.file)], [[], [], false]);

  const paused = real();
  await paused.p.set({ paused: true });
  paused.t3.calls.length = 0;
  paused.finished(WORK);
  await paused.tick(5);
  assert.deepEqual([paused.t3.calls, paused.items()], [[], []]);

  for (const patch of [{ mode: "off" }, { paused: true }]) {
    const e = real();
    e.finished(WORK); e.finished(WORK);
    let turned = null, usage = 0;
    e.p.deps.usage = async () => { usage += 1; return 20; };
    e.t3.hooks.failRead = () => { turned ??= e.p.set(patch); return false; };
    await e.tick(1);
    await turned;
    await e.tick(3);
    assert.deepEqual([e.t3.of("readThreadFromPosition").length, e.items(), usage], [1, [], 0], "the second session is not read");
  }
});
