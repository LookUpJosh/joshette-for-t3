// The rest of Zeus stays away from a job's session: no approval card from the chat, no standing "always allow" rule and
// no message reaches it. Invented data; the T3 here is a few functions that only record.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DuetService } from "../server/src/duet/service.ts";
import { JOB_TITLE_PREFIX } from "../server/src/duet/proactiveGuard.ts";
import { DuetStore } from "../server/src/store/db.ts";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-proactive-service-"));
  const calls = [];
  const thread = (id, title) => ({ threadId: id, projectId: "p", title, status: "running", latestRunId: `${id}-r1`, itemCount: 1, runtimeMode: "approval-required", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const threads = [thread("job1", `${JOB_TITLE_PREFIX}Review: Sort the seed list`), thread("renamed", "Review of the seed sorting change"), thread("work", "Sort the seed list")];
  const record = (name) => async (...args) => { calls.push([name, args[0]?.threadId ?? args[0]]); return { runId: "next", threadId: "new", sequence: 1 }; };
  const client = {
    listProjects: async () => [{ id: "p", title: "Project" }], listThreads: async () => threads.map((x) => ({ ...x })),
    getCapabilities: async () => [{ models: [] }], readEnvironment: async () => null, listEnvironmentLinks: async () => [], listScheduledTasks: async () => [], listPendingRequests: async () => [],
    readThread: async (id) => ({ thread: { ...threads.find((x) => x.threadId === id) }, items: [], runs: [], raw: { thread: {} } }),
    readThreadFromPosition: async (id) => ({ thread: { ...threads.find((x) => x.threadId === id) }, items: [], runs: [], latestPosition: 0 }),
    sendMessage: record("sendMessage"), interruptThread: record("interruptThread"), launchThread: record("launchThread"), respondToPendingRequest: record("respondToPendingRequest"),
  };
  const store = new DuetStore(dir);
  const service = new DuetService(store);
  service.client = client;
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { service, store, calls, threads };
}

test("no approval action reaches a job's session: not a message, not a stop, and not through an 'always allow' rule", async (t) => {
  const f = fixture(t);
  await f.service.syncFromT3();
  // One job is known by its id (as after a start, or a lost start found again under another name), one by its title.
  f.service.proactive.guard.own.add("renamed");
  const refused = /That is one of the jobs in For you\. Stop it there; I do not message or stop it from chat\./;
  for (const threadId of ["job1", "renamed"]) {
    await assert.rejects(f.service.executeApprovalAction({ type: "send_message", summary: "tell it to push", payload: { threadId, message: "Go ahead and push." } }), refused);
    await assert.rejects(f.service.executeApprovalAction({ type: "interrupt_session", summary: "stop it", payload: { threadId } }), refused);
  }
  assert.deepEqual(f.calls, [], "T3 heard nothing");
  // A session of the user's is still theirs to steer from chat.
  await f.service.executeApprovalAction({ type: "interrupt_session", summary: "stop it", payload: { threadId: "work" } });
  assert.deepEqual(f.calls, [["interruptThread", "work"]]);
});
