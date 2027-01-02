// The green dot stays while work a session started runs in the background. See docs/background-dot.md.
// Invented data, a made-up T3, temp folders, no ports, no network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { dotOf, inBackground, isReplying } from "../web/src/sessionState.ts";
import { threadStatusLabel } from "../web/src/spokenReply.ts";

const MIN = 60_000, HOUR = 60 * MIN;

/** `open` holds the sessions T3 has background work for. `wait` is what T3 says to the question, for answers of another kind. */
async function zeus(t) {
  const w = { threads: [], open: new Set(), asked: [], wait: null, dir: fs.mkdtempSync(path.join(os.tmpdir(), "zeus-dot-")) }, services = [];
  w.add = (id, over = {}) => {
    const th = { threadId: id, title: `Garden ${id}`, status: "completed", latestRunId: `${id}-run-1`, itemCount: 4, pendingRequestCount: 0,
      createdAt: new Date(Date.now() - HOUR).toISOString(), updatedAt: new Date().toISOString(), ...over };
    w.threads.push(th);
    return th;
  };
  w.zeus = async () => {
    const client = new T3McpClient("http://127.0.0.1:1", "test");
    client.callTool = async (name, args) => {
      if (name === "t3_thread_list") return { threads: w.threads.filter((x) => !args.statuses || args.statuses.includes(x.status)).map((x) => ({ ...x })) };
      if (name === "t3_thread_wait") {
        w.asked.push(args);
        if (w.wait) return w.wait(args);
        const th = w.threads.find((x) => x.threadId === args.threadId);
        return { threadId: th.threadId, runId: th.latestRunId, status: th.status, timedOut: th.status === "running" || w.open.has(th.threadId) };
      }
      if (name === "t3_thread_read") return { thread: { ...w.threads.find((x) => x.threadId === args.threadId) }, recentRuns: [], items: [], nextPosition: 0, hasMore: false };
      return {};
    };
    const store = new DuetStore(w.dir), service = new DuetService(store);
    store.updateSettings({ morningBriefEnabled: false, eodWrapEnabled: false, proactiveCheckInEnabled: false });
    service.client = client;
    services.push(service);
    return service;
  };
  t.after(() => { for (const s of services) { s.stop(); s.store.flush(); } fs.rmSync(w.dir, { recursive: true, force: true }); });
  w.service = await w.zeus();
  w.shown = (id, service = w.service) => service.getSnapshot().t3.threads.find((x) => x.threadId === id);
  w.sync = (service = w.service) => service.syncFromT3();
  return w;
}

/** Moves Zeus's clock on, for this test only. */
const realNow = Date.now;
let ahead = 0;
function later(t, ms) {
  ahead += ms;
  Date.now = () => realNow() + ahead;
  t.after(() => { ahead = 0; Date.now = realNow; });
}

test("green while the work runs, gray at the next check after it ended, and asked with a question that does not wait", async (t) => {
  const w = await zeus(t);
  w.add("tests"); w.add("done");
  w.open.add("tests");
  for (let i = 0; i < 3; i++) {
    await w.sync();
    assert.equal(w.shown("tests").background, true);
    assert.equal(w.shown("tests").status, "completed", "T3's own word is kept");
    assert.ok(!w.shown("done").background);
  }
  assert.deepEqual(w.asked.filter((a) => a.threadId === "done").length, 1, "a no is not asked again at once");
  assert.ok(w.asked.every((a) => a.untilDelegatedWorkSettled === true && a.timeoutMs <= 1000));
  // Done, failed and stopped all look the same: T3 has nothing open any more.
  w.open.clear();
  await w.sync();
  assert.ok(!w.shown("tests").background);
  const asked = w.asked.length;
  await w.sync();
  assert.equal(w.asked.length, asked, "and it is not asked again at once");
  // Someone writes to a session this one had handed work to: open again, without a new reply here.
  w.open.add("tests");
  later(t, 61_000);
  await w.sync();
  assert.equal(w.shown("tests").background, true);
});

test("a queued message that was withdrawn does not hide the work of the reply before it", async (t) => {
  const w = await zeus(t);
  w.add("tests", { status: "cancelled", latestRunId: "tests-run-2" }); w.add("plain", { status: "cancelled" });
  w.open.add("tests");
  await w.sync();
  assert.equal(w.shown("tests").background, true);
  assert.equal(dotOf(w.shown("tests")), "working");
  assert.ok(!w.shown("plain").background);
});

test("more sessions at work than are asked about at once all stay green", async (t) => {
  const w = await zeus(t);
  for (let i = 0; i < 15; i++) { w.add(`s${i}`); w.open.add(`s${i}`); }
  await w.sync(); await w.sync();
  for (let i = 0; i < 4; i++) { later(t, 50_000); await w.sync(); }
  assert.equal(w.threads.filter((th) => w.shown(th.threadId).background).length, 15);
});

test("the page hears of a change before T3 has answered the question", async (t) => {
  const w = await zeus(t), sent = [];
  let answer;
  w.add("tests");
  w.wait = () => new Promise((r) => { answer = r; });
  w.service.activeSseClients = 1;
  w.service.emit = (e) => { if (e.type === "snapshot") sent.push(e.payload.t3.threads.find((x) => x.threadId === "tests")); };
  const sync = w.sync();
  for (let i = 0; i < 200 && !answer; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.at(-1)?.status, "completed");
  answer({ runId: "tests-run-1", status: "completed", timedOut: true });
  await sync;
  assert.equal(sent.at(-1).background, true);
});

test("the next reply is a reply, and its own background work counts again", async (t) => {
  const w = await zeus(t), th = w.add("tests");
  w.open.add("tests");
  await w.sync();
  Object.assign(th, { status: "running", latestRunId: "tests-run-2" });
  await w.sync();
  assert.ok(!w.shown("tests").background);
  assert.equal(isReplying(w.shown("tests")), true);
  Object.assign(th, { status: "completed" });
  await w.sync();
  assert.equal(w.shown("tests").background, true);
});

test("only a clear yes about this very run counts", async (t) => {
  for (const [name, answer] of [
    ["an older T3 that only looks at the run", { runId: "a-run-1", status: "completed", timedOut: false }],
    ["nothing at all", {}],
    ["another run", { runId: "a-run-2", status: "completed", timedOut: true }],
    ["a run that is going", { runId: "a-run-1", status: "running", timedOut: true }],
    ["a run T3's restart cut off", { runId: "a-run-1", status: "interrupted", timedOut: false }],
    ["words", "still running"],
  ]) await t.test(name, async (t) => {
    const w = await zeus(t);
    w.add("a");
    w.wait = () => answer;
    await w.sync();
    assert.ok(!w.shown("a").background);
  });
});

test("a failed, stopped or running session, a helper and Zeus's own threads are not asked about", async (t) => {
  const w = await zeus(t);
  w.add("failed", { status: "failed" }); w.add("stopped", { status: "interrupted" }); w.add("busy", { status: "running" }); w.add("new", { status: "idle", latestRunId: null });
  w.add("thread:delegated-task:x", { parentThreadId: "busy", relationshipToParent: "subagent" });
  w.add("own", { title: "[zeus-internal] outcome" });
  w.add("chief", { title: "Zeus Chief of Staff" });
  w.service.store.updateSettings({ coordinatorThreadId: "chief" });
  for (const th of w.threads) w.open.add(th.threadId);
  await w.sync();
  assert.deepEqual(w.asked, []);
  assert.ok(w.threads.every((th) => !w.shown(th.threadId)?.background));
  assert.equal(dotOf(w.shown("failed")), "failed");
});

test("one missed answer changes nothing, two silent minutes do, and T3 out of reach does at once", async (t) => {
  const w = await zeus(t);
  w.add("tests");
  w.open.add("tests");
  await w.sync();
  w.wait = () => { throw new TypeError("fetch failed"); };
  await w.sync();
  assert.equal(w.shown("tests").background, true);
  w.wait = null;
  w.service.connectionError = "fetch failed";
  assert.ok(!w.shown("tests").background, "nobody knows while T3 is away");
  w.service.connectionError = null;
  assert.equal(w.shown("tests").background, true);
  w.wait = () => { throw new TypeError("fetch failed"); };
  later(t, 3 * MIN);
  assert.ok(!w.shown("tests").background);
  await w.sync();
  assert.ok(!w.shown("tests").background);
  // T3 answers again.
  w.wait = null;
  later(t, 2 * MIN);
  await w.sync();
  assert.equal(w.shown("tests").background, true);
});

test("a restart of Zeus asks again, and nothing about it is saved", async (t) => {
  const w = await zeus(t);
  w.add("still"); w.add("ended");
  w.open.add("still"); w.open.add("ended");
  await w.sync();
  w.service.store.flush();
  assert.doesNotMatch(fs.readFileSync(path.join(w.dir, "state.json"), "utf8"), /"background":\s*true/);
  w.service.stop();
  w.open.delete("ended");
  const again = await w.zeus();
  await w.sync(again);
  assert.equal(w.shown("still", again).background, true);
  assert.ok(!w.shown("ended", again).background);
});

test("never longer than 12 hours after the session last changed, whatever T3 says", async (t) => {
  const w = await zeus(t);
  w.add("old", { updatedAt: new Date(Date.now() - 13 * HOUR).toISOString() });
  w.add("tests");
  w.open.add("old"); w.open.add("tests");
  await w.sync();
  assert.ok(!w.shown("old").background);
  assert.equal(w.shown("tests").background, true);
  later(t, 13 * HOUR);
  await w.sync();
  assert.ok(!w.shown("tests").background);
});

test("many sessions at the first start are asked about a few at a time, and each gets its turn", async (t) => {
  const w = await zeus(t);
  for (let i = 0; i < 30; i++) w.add(`s${i}`);
  w.open.add("s29");
  await w.sync();
  assert.ok(w.asked.length <= 12, String(w.asked.length));
  // Sessions T3 fails to answer about do not keep the others waiting.
  const answer = (args) => { if (Number(args.threadId.slice(1)) < 20) throw new Error("no"); return { runId: `${args.threadId}-run-1`, status: "completed", timedOut: w.open.has(args.threadId) }; };
  w.wait = answer;
  for (let i = 0; i < 4; i++) await w.sync();
  assert.equal(w.shown("s29").background, true);
});

test("the dot: orange before green, green before gray, red for a failure, and words that tell the two greens apart", () => {
  const at = (status, over = {}) => ({ status, ...over });
  assert.equal(dotOf(at("completed", { background: true })), "working");
  assert.equal(dotOf(at("running")), "working");
  assert.equal(dotOf(at("completed", { background: true, hasPendingRequest: true })), "needs-you");
  assert.equal(dotOf(at("running", { hasPendingRequest: true })), "needs-you");
  assert.equal(dotOf(at("failed")), "failed");
  assert.equal(dotOf(at("failed", { background: true })), "failed");
  assert.equal(dotOf(at("completed")), "resting");
  assert.equal(dotOf(at("idle")), "resting");

  assert.equal(inBackground(at("completed", { background: true })), true);
  assert.equal(inBackground(at("completed", { background: true, hasPendingRequest: true })), false, "the label makes room for what is needed");
  assert.equal(inBackground(at("running")), false);
  assert.equal(threadStatusLabel(at("completed", { background: true })), "Background work");
  assert.equal(threadStatusLabel(at("completed", { background: true, hasPendingRequest: true })), "Needs input");
  assert.equal(threadStatusLabel(at("running")), "Working");
  assert.equal(threadStatusLabel(at("completed")), "Finished");
});

test("Zeus is told, in chat and in a call, and the session does not fall off the short list", async (t) => {
  const w = await zeus(t);
  for (let i = 0; i < 40; i++) w.add(`s${i}`, { updatedAt: new Date(Date.now() - 13 * HOUR).toISOString() });
  w.add("tests");
  w.open.add("tests");
  await w.sync();
  for (const mode of ["chat", "voice"]) {
    const told = () => new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", channel: { id: "everything", name: "Everything" }, userMessage: "What is running?",
      memories: [], rules: [], channelMessages: [], loops: [], ...w.service.everywhere() }).message;
    assert.match(told(), /\[completed, BACKGROUND WORK STILL RUNNING\] "Garden tests"/);
    assert.equal(told().match(/BACKGROUND WORK STILL RUNNING/g).length, 1);
  }
});

test("Sessions reports silence only after ten minutes of observable inactivity", async () => {
  const { quietLabel } = await import("../web/src/sessionState.ts");
  const th = { status: "running", updatedAt: new Date(0).toISOString() };
  assert.equal(quietLabel(th, 10 * MIN - 1, true), null);
  assert.equal(quietLabel(th, 10 * MIN, false), null);
  assert.equal(quietLabel(th, 10 * MIN, true), "No recent activity");
  for (const change of [{ updatedAt: new Date(9 * MIN).toISOString() }, { updatedAt: undefined },
    { background: true }, { hasPendingRequest: true }, { status: "failed" }, { outOfDate: true }])
    assert.equal(quietLabel({ ...th, ...change }, 10 * MIN, true), null);
});
