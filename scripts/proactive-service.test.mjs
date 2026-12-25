// The rest of Zeus stays away from a job's session: no approval card from the chat, no standing "always allow" rule and
// no message reaches it. Invented data; the T3 here is a few functions that only record.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DuetService } from "../server/src/duet/service.ts";
import { JOB_BRANCH_PREFIX, JOB_TITLE_PREFIX, requestLine } from "../server/src/duet/proactiveGuard.ts";
import { DuetStore } from "../server/src/store/db.ts";

function fixture(t, saved) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-proactive-service-"));
  // What Zeus has on record of its own jobs, as it would find it after a restart.
  if (saved) fs.writeFileSync(path.join(dir, "proactive.json"), JSON.stringify({ version: 1, rev: 1, settings: { mode: "off" }, since: new Date().toISOString(), parked: [], learned: {}, ...saved }));
  const calls = [], reads = [];
  const thread = (id, title) => ({ threadId: id, projectId: "p", title, status: "running", latestRunId: `${id}-r1`, itemCount: 1, runtimeMode: "approval-required", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const threads = [thread("job1", `${JOB_TITLE_PREFIX}Review: Sort the seed list`), thread("renamed", "Review of the seed sorting change"), thread("work", "Sort the seed list"),
    // A helper of job1 as T3 lists one, and a copy the user made of job1's session.
    { ...thread("helper1", "ship it"), parentThreadId: "job1", relationshipToParent: "subagent", status: "idle", latestRunId: null }, { ...thread("copy1", "My own look"), parentThreadId: "job1", relationshipToParent: "fork" },
    // A session whose first line is a job's request line, a helper and a copy of it.
    thread("hidden", "Seed list, second look"), { ...thread("kid", "ship it"), parentThreadId: "hidden", relationshipToParent: "subagent", status: "idle", latestRunId: null },
    { ...thread("kidcopy", "ship it, mine"), parentThreadId: "hidden", relationshipToParent: "fork" },
    // Sessions of the user's that only look like a job: by branch, by title, by quoting the mark.
    { ...thread("branchy", "Tidy up"), branch: `${JOB_BRANCH_PREFIX}review-1a2b3c4d` }, thread("namesake", `${JOB_TITLE_PREFIX}my own notes on naming`), thread("quoter", "Improve the For you rules"),
    thread("spaced", "Notes"), thread("unreadable", "Something else")];
  const firsts = { hidden: `${requestLine(LOST)}\nYou are doing one piece of quiet background work.`, quoter: `Read this design note:\n\n${requestLine(LOST)}\nYou are doing one piece of quiet background work.`,
    spaced: ` ${requestLine(LOST)}\nrest`, work: "Please sort the seed list by month.", kid: "Push the branch.", kidcopy: "Push the branch.", branchy: "x", namesake: "notes" };
  const record = (name) => async (...args) => { calls.push([name, args[0]?.threadId ?? args[0]]); return { runId: "next", threadId: "new", sequence: 1 }; };
  const client = {
    listProjects: async () => [{ id: "p", title: "Project" }], listThreads: async () => threads.map((x) => ({ ...x })),
    getCapabilities: async () => [{ models: [] }], readEnvironment: async () => null, listEnvironmentLinks: async () => [], listScheduledTasks: async () => [], listPendingRequests: async () => [],
    readThread: async (id) => {
      reads.push(id);
      if (id === "unreadable" || client.down) throw new Error("T3 is busy");
      return { thread: { ...threads.find((x) => x.threadId === id) }, items: firsts[id] ? [{ role: "user", kind: "user_message", text: firsts[id] }] : [], runs: [], raw: { thread: {} } };
    },
    readThreadFromPosition: async (id) => ({ thread: { ...threads.find((x) => x.threadId === id) }, items: [], runs: [], latestPosition: 0 }),
    sendMessage: record("sendMessage"), interruptThread: record("interruptThread"), launchThread: record("launchThread"), respondToPendingRequest: record("respondToPendingRequest"),
  };
  const store = new DuetStore(dir);
  const service = new DuetService(store);
  service.client = client;
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  const send = (threadId) => service.executeApprovalAction({ type: "send_message", summary: "tell it", payload: { threadId, message: "Go ahead and push." } });
  const stop = (threadId) => service.executeApprovalAction({ type: "interrupt_session", summary: "stop it", payload: { threadId } });
  return { service, store, calls, reads, threads, client, send, stop, dir };
}
const LOST = "pro_0123456789ab";
const REFUSED = /That is one of the jobs in For you\. Stop it there; I do not message or stop it from chat\./;
/** A start the user tapped for that T3 never confirmed: Zeus has its request id and no session. */
const lostStart = { items: [{ id: LOST, key: "review:s1:r1", kind: "review", status: "failed", lost: true, startedBy: "user", subject: { type: "session", id: "s1", title: "Sort the seed list" }, noticed: "x", firsthand: true,
  createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), why: "T3 did not confirm the start." }] };

test("no approval action reaches a job's session or a helper's: not a message, not a stop, and not through an 'always allow' rule", async (t) => {
  const f = fixture(t);
  await f.service.syncFromT3();
  // Zeus knows its jobs by the sessions it started: one still has its title, one T3 has renamed.
  f.service.proactive.guard.own.add("job1");
  f.service.proactive.guard.own.add("renamed");
  for (const threadId of ["job1", "renamed", "helper1"]) {
    await assert.rejects(f.send(threadId), REFUSED, threadId);
    await assert.rejects(f.stop(threadId), REFUSED, threadId);
  }
  assert.deepEqual(f.calls, [], "T3 heard nothing");
  assert.deepEqual(f.reads, [], "and it took no read of T3 to know them");
  // A session of the user's is still theirs to steer from chat, and so is the copy they made of a job's session.
  await f.stop("work");
  await f.stop("copy1");
  assert.deepEqual(f.calls, [["interruptThread", "work"], ["interruptThread", "copy1"]]);
});

test("Off with no job on record: the chat's stop and send work as before, with no read of T3 for it, also for a session that only looks like a job and when T3 cannot be read", async (t) => {
  const f = fixture(t);
  await f.service.syncFromT3();
  assert.equal(f.service.proactive.settings.mode, "off");
  assert.equal(f.service.proactive.guard.own.size, 0);
  // By title, by branch, by quoting the mark, and with a job's own first line that belongs to no start Zeus has on record.
  for (const threadId of ["work", "namesake", "branchy", "quoter", "spaced", "hidden", "kid", "unreadable", "nosuch"]) await f.stop(threadId);
  assert.deepEqual(f.calls.map((c) => c[1]), ["work", "namesake", "branchy", "quoter", "spaced", "hidden", "kid", "unreadable", "nosuch"], "every stop went out");
  assert.deepEqual(f.reads, [], "and no stop cost a read of T3");
  f.calls.length = 0;
  for (const threadId of ["work", "namesake", "branchy", "quoter"]) await f.send(threadId);
  assert.deepEqual(f.calls.map((c) => c.join(" ")), ["sendMessage work", "sendMessage namesake", "sendMessage branchy", "sendMessage quoter"]);
  assert.deepEqual(f.reads, ["work", "namesake", "branchy", "quoter"], "a message costs the one read it always did (is a card open there?), and none for For you");
  // T3 cannot be read at all: the stop still goes out.
  f.calls.length = 0; f.client.down = true;
  await f.stop("work");
  assert.deepEqual(f.calls, [["interruptThread", "work"]]);
  assert.ok(!fs.readdirSync(f.dir).some((n) => /proactive/.test(n)), "and nothing was written for For you");
});

test("a start T3 never confirmed: its session is a job by the first line of its first message, with that request's id; a look-alike is not; when T3 cannot be read a stop still goes out and a message does not", async (t) => {
  const f = fixture(t, lostStart);
  await f.service.syncFromT3();
  assert.equal(f.service.proactive.guard.own.size, 0, "Zeus holds no session for it");
  for (const threadId of ["hidden", "kid"]) {
    await assert.rejects(f.send(threadId), REFUSED, threadId);
    await assert.rejects(f.stop(threadId), REFUSED, threadId);
  }
  assert.deepEqual(f.calls, [], "T3 heard nothing");
  // The mark quoted further down, the line with a space before it, a title, a branch, and a copy of the job's helper: the user's own.
  for (const threadId of ["quoter", "spaced", "namesake", "branchy", "kidcopy", "work"]) await f.stop(threadId);
  assert.deepEqual(f.calls.map((c) => c[1]), ["quoter", "spaced", "namesake", "branchy", "kidcopy", "work"]);
  // It has to look and cannot: the user's stop is not held back by that, words to a session are.
  f.calls.length = 0;
  await f.stop("unreadable");
  assert.deepEqual(f.calls, [["interruptThread", "unreadable"]]);
  await assert.rejects(f.send("unreadable"), /I could not check whether that session is one of the jobs in For you, so I sent nothing\./);
  assert.deepEqual(f.calls, [["interruptThread", "unreadable"]]);
});
