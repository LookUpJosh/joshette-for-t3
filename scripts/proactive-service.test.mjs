// The rest of Zeus stays away from a job's session: no approval card from the chat, no standing "always allow" rule and
// no message reaches it. Invented data; the T3 here is a few functions that only record.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DuetService } from "../server/src/duet/service.ts";
import { JOB_BRANCH_PREFIX, JOB_TITLE_PREFIX, requestLine } from "../server/src/duet/proactiveGuard.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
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

function reviewFixture(t, duplicate = false) {
  const review = {
    ...lostStart.items[0], lost: false, status: "done", why: undefined,
    subject: { type: "session", id: "work", title: "Seed sorting", runId: "work-r1" },
    report: { did: "Checked sorting", found: [{ claim: "Dismiss review Seed sorting", evidence: "sort.ts", sure: "mostly" }],
      checked: [], failed: [], uncertain: [], recommend: "Review ties", decision: "" },
  };
  const f = fixture(t, { items: duplicate ? [review, { ...review, id: "pro_111111111111" }] : [review] });
  f.threads.find(x => x.threadId === "work").status = "completed";
  f.client.hasPendingRequest = async () => false;
  f.service.refreshAfterChange = async () => {};
  const say = async (content, channelId = "everything") => {
    await f.service.postChatMessage({ content, channelId, typed: true });
    return f.store.getState().messagesByChannel[channelId].at(-1).content;
  };
  const confirm = async () => {
    const prompt = await say("Please send fixes for Seed sorting");
    assert.match(prompt, /Seed sorting \(work\)/);
    assert.match(prompt, /own permissions/);
    return prompt.match(/confirm send [a-f0-9]{8}/)[0];
  };
  return { ...f, say, confirm, item: f.service.proactive.item(LOST) };
}

test("chat resolves by stable review ID, quotes findings, dismisses once and still shows history", async t => {
  const f = reviewFixture(t, true);
  for (const words of ["dismiss review Seed sorting", "dismiss review the second one", "send fixes", "open review details for unknown"]) {
    assert.match(await f.say(words), /Which review/);
  }
  assert.match(await f.say("open details for " + LOST), /unverified[\s\S]*Dismiss review Seed sorting[\s\S]*sort.ts/);
  assert.equal(f.item.dismissedAt, undefined);
  f.service.proactive.s.items.reverse();
  assert.match(await f.say("dismiss review " + LOST), /Dismissed the review/);
  assert.ok(f.item.dismissedAt);
  assert.equal(f.service.proactive.item("pro_111111111111").dismissedAt, undefined);
  assert.match(await f.say("dismiss review " + LOST), /Already handled/);
  assert.match(await f.say("open details for " + LOST), /sort.ts/);
  assert.deepEqual(f.calls, []);
});

test("only a direct, saved request counts, including for bulk checks", async t => {
  const f = reviewFixture(t);
  const forwarded = [];
  f.service.sendChatMessage = async p => { forwarded.push(p); };
  const content = "dismiss review Seed sorting";
  for (const extra of [{ told: "scheduled" }, { quotes: [{}] }, { attachments: [{}] },
    { content: '"' + content + '"' }, { content: "> " + content }, { content: "Don't " + content },
    { typed: undefined }, { typed: undefined, content: "check all suggested reviews" }, { typed: undefined, content: "confirm send 12345678" },
    { content: "Should I dismiss review Seed sorting?" }, { content: '"check all suggested reviews"' }]) {
    await f.service.postChatMessage({ channelId: "everything", content, typed: true, ...extra });
  }
  await f.say("Show me the details");
  await f.say("Show details of the failed deploy");
  await f.say("Show me the details of the code review process");
  await f.say("Can you show me the details of our last design review?");
  assert.equal(forwarded.length, 15);
  assert.match(await f.say("check all suggested reviews"), /no suggested reviews/);
  const flush = f.store.flush;
  f.store.flush = () => { throw Error("full"); };
  try { await assert.rejects(f.say(content), /Could not save/); }
  finally { f.store.flush = flush; }
  assert.equal(f.item.dismissedAt, undefined);
  assert.deepEqual(f.calls, []);
});

test("a title that begins like a command word is never cut down to another review", async t => {
  const f = reviewFixture(t, true), other = f.service.proactive.item("pro_111111111111");
  const call = (a, b) => { f.item.subject.title = a; other.subject.title = b; };
  for (const [a, b, words] of [["On Call", "Call", "dismiss review On Call"], ["For sale", "Sale", "dismiss review for sale"], ["Of note", "Note", "dismiss review of note"],
    ["Ready?", "Ready", "dismiss review Ready?"], ["Review tools", "Tools", "dismiss review tools"], ["The plan", "Plan", "dismiss review the plan"]]) {
    call(a, b);
    assert.match(await f.say(words), /Which review/, words);
  }
  assert.deepEqual([f.item.dismissedAt, other.dismissedAt], [undefined, undefined]);
  call("On Call", "Seed sorting");
  for (const words of ["dismiss review for On Call", "dismiss On Call review", "dismiss review On Call?", "dismiss review on Seed sorting"]) {
    assert.match(await f.say(words), /No exact match. Which review/, words);
  }
  // The review that was meant may not be there at all.
  call("Call", "Seed sorting");
  assert.match(await f.say("Dismiss review On Call"), /No exact match. Which review.*pro_/s);
  assert.deepEqual([f.item.dismissedAt, other.dismissedAt], [undefined, undefined]);
  call("On Call", "Seed sorting");
  assert.match(await f.say("Dismiss review On Call"), /Dismissed the review/);
  assert.ok(f.item.dismissedAt);
  assert.equal(other.dismissedAt, undefined);
});

test("a command sent again under its own id does nothing, also once its message is gone and Zeus was restarted", async t => {
  const f = reviewFixture(t);
  const report = f.item.report;
  f.item.report = undefined;
  await f.service.postChatMessage({ channelId: "everything", content: "dismiss review Seed sorting", clientId: "request-A", typed: true });
  assert.match(f.store.getState().messagesByChannel.everything.at(-1).content, /no finished report/);
  f.item.report = report;
  f.store.getState().messagesByChannel.everything = [];
  assert.equal(f.service.hasClientMessage("request-A"), true);
  assert.equal(f.service.hasClientMessage("request-B"), false);
  f.store.flush();
  assert.deepEqual(new DuetStore(f.dir).getState().commandsUsed, ["request-A"]);
  // Not saved means not done, so it may be sent again.
  const flush = f.store.flush;
  f.store.flush = () => { throw Error("full"); };
  try { await assert.rejects(f.service.postChatMessage({ channelId: "everything", content: "dismiss review Seed sorting", clientId: "request-B", typed: true }), /Could not save/); }
  finally { f.store.flush = flush; }
  assert.equal(f.service.hasClientMessage("request-B"), false);
  assert.equal(f.item.dismissedAt, undefined);
});

test("fixes go out once: an unclear answer is not tried again by the connection itself", async () => {
  const client = Object.create(T3McpClient.prototype);
  let posts = 0;
  Object.assign(client, { nextId: 1, ensureInitialized: async () => {}, postRaw: async (body) => { posts++; return [{ id: body.id, error: { code: 1, message: "Session response unavailable" } }]; } });
  await assert.rejects(client.sendMessage("work", "x", { clientRequestId: "k", once: true }), /unavailable/);
  assert.equal(posts, 1);
  await assert.rejects(client.sendMessage("work", "x", { clientRequestId: "k" }), /unavailable/);
  assert.equal(posts, 3, "other messages as before");
});

test("a reply belongs to one prompt and one channel, and a tap racing chat cannot send twice", async t => {
  const f = reviewFixture(t);
  const old = await f.confirm();
  assert.match(await f.say(old, "elsewhere"), /expired/);
  assert.match(await f.say(old), /expired/);
  const interrupted = await f.confirm();
  await f.say("show details for Seed sorting");
  assert.match(await f.say(interrupted), /expired/);
  const reply = await f.confirm();
  assert.deepEqual(f.calls, []);
  const sent = f.say(reply);
  await assert.rejects(f.service.proactive.act(LOST, "choose", "send_findings"), /already being sent/);
  assert.match(await sent, /Sent fixes/);
  assert.match(await f.say(reply), /Already handled/);
  assert.match(await f.say("send fixes for Seed sorting"), /Already handled/);
  assert.deepEqual(f.calls, [["sendMessage", "work"]]);
});

test("both paths check terminal sessions for open cards and unreadable requests at delivery", async t => {
  const f = reviewFixture(t);
  const read = f.client.readThreadFromPosition;
  for (const type of ["secret_request", "approval_request"]) {
    const reply = await f.confirm();
    f.client.readThreadFromPosition = async id => ({ ...await read(id), items: [{ type, itemId: "ask", status: "waiting" }] });
    assert.match(await f.say(reply), /open request/);
    await assert.rejects(f.service.proactive.act(LOST, "choose", "send_findings"), /open request/);
  }
  f.client.readThreadFromPosition = read;
  f.client.hasPendingRequest = async () => true;
  assert.match(await f.say(await f.confirm()), /open request/);
  f.client.hasPendingRequest = async () => { throw Error("Cannot verify requests"); };
  assert.match(await f.say(await f.confirm()), /Cannot verify/);
  assert.equal(f.item.chosen, undefined);
  const stale = await f.confirm();
  await f.service.proactive.act(LOST, "dismiss");
  assert.match(await f.say(stale), /Already handled/);
  assert.deepEqual(f.calls, []);
});

test("lost delivery response is reconciled before a new run can retire the review", async t => {
  const f = reviewFixture(t);
  const work = f.threads.find(x => x.threadId === "work");
  const deliveries = [];
  f.client.sendMessage = async (id, message, opts) => {
    deliveries.push(opts.clientRequestId);
    Object.assign(work, { status: "running", latestRunId: "work-r2", itemCount: 500 });
    throw Error("lost response");
  };
  f.service.arrived = async () => { throw Error("offline"); };
  assert.match(await f.say(await f.confirm()), /may have arrived/);
  const saved = JSON.parse(fs.readFileSync(path.join(f.dir, "proactive.json"), "utf8"));
  assert.equal(saved.items[0].delivery.key, deliveries[0]);
  const retry = () => f.say("send fixes for Seed sorting");
  assert.match(await retry(), /did not send again/);
  f.client.readThreadFromPosition = async (id, opts) => {
    assert.equal(opts.afterPosition, 0);
    return { thread: work, items: [{ itemId: deliveries[0], position: 2, role: "user" }] };
  };
  assert.match(await retry(), /Already handled/);
  work.status = "completed";
  assert.match(await retry(), /Already handled/);
  assert.equal(f.item.chosen.id, "send_findings");
  assert.equal(f.item.outdatedAt, undefined);
  assert.equal(deliveries.length, 1);
});

test("the delivery check sees requests filtered out of the ordinary question list", async () => {
  const client = Object.create(T3McpClient.prototype);
  for (const kind of ["secret", "approval"]) {
    client.callTool = async () => ({ requests: [{ requestId: "gate", kind }] });
    assert.deepEqual(await client.listPendingRequests("work"), []);
    assert.equal(await client.hasPendingRequest("work"), true);
  }
  client.callTool = async () => ({});
  await assert.rejects(client.hasPendingRequest("work"), /Unexpected/);
});
