// For you leaves a session alone that has not finished but only waits for its own background work (t3_background_wait).
// T3 shows such a session as completed, and starts another run when that work is done. Invented data, the recording fake
// T3, temp folders, no ports, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { lawful, MIN, setup } from "./proactive-fake-t3.mjs";

const wait = (runId, matched = ["task1"]) => ({ runId, type: "dynamic_tool", kind: "dynamic_tool", text: JSON.stringify({ toolName: "mcp__t3-code__t3_background_wait",
  input: { taskIds: ["task1"] }, output: { structuredContent: { matched, unmatched: [] } } }, null, 2) });
const says = (runId, text) => ({ runId, type: "assistant_message", kind: "assistant_message", role: "assistant", text });
/** A session whose latest run ended with these steps. */
const ended = (e, items, over = {}) => {
  const id = e.finished(over);
  e.t3.add(id, { type: "user_message", kind: "user_message", role: "user", text: "Do the work" });
  for (const it of items(`${id}-r1`)) e.t3.add(id, it);
  e.later(5 * MIN);
  return id;
};
const paused = (e, over) => ended(e, (run) => [wait(run), says(run, "The tests are running. I'll report when they are done.")], over);
/** Its background work is done: T3 starts another run, which ends the work. */
const reallyEnds = (e, id, status = "completed") => {
  const { thread } = e.t3.get(id), run = `${id}-r2`;
  Object.assign(thread, { status: "running", latestRunId: run });
  e.t3.add(id, { runId: run, type: "notification", kind: "notification", text: 'Command "npm test" finished' });
  e.t3.add(id, says(run, "Done. All 212 tests pass."));
  e.later(MIN);
  e.t3.finish(id, status);
  e.later(5 * MIN);
};
const reads = (e, id) => e.t3.of("readThreadFromPosition").filter((c) => c.id === id).length;

test("in Suggest a session that only paused on background work is not suggested, and it is once it has truly finished", async () => {
  const e = setup();
  const id = paused(e);
  await e.tick(20);
  assert.deepEqual(e.items(), [], "nothing is offered, held or recorded for a pause");
  assert.equal(e.log.alerts.length, 0);
  assert.equal(e.p.summary().waiting, 0);
  assert.equal(reads(e, id), 1, "each end is read once, not at every look");

  Object.assign(e.t3.get(id).thread, { status: "running", latestRunId: `${id}-r2` });
  await e.tick(3);
  assert.deepEqual(e.items(), [], "nor while the next run is at work");
  reallyEnds(e, id);
  await e.tick(5);
  assert.deepEqual(e.items().map((i) => [i.status, i.kind, i.subject.id]), [["suggested", "review", id]]);
  assert.equal(reads(e, id), 2, "one read for the second end");
  assert.equal(e.t3.of("launchThread").length + e.log.sent.length, 0, "and nothing was started or sent");
  // The card is a card like any other.
  await e.tap(e.items()[0].id, "start");
  assert.equal(e.items()[0].status, "running");
  lawful(e);
});

test("a pause that turns into another pause stays quiet, and so does one with a failing check on its pull request", async () => {
  const e = setup();
  const id = paused(e, { pullRequests: [{ number: 7, checksState: "failing", state: "open" }] });
  await e.tick(4);
  const { thread } = e.t3.get(id);
  Object.assign(thread, { latestRunId: `${id}-r2` });
  e.t3.add(id, wait(`${id}-r2`, ["task2"]));
  e.later(5 * MIN);
  await e.tick(4);
  assert.deepEqual(e.items(), []);
  lawful(e);
});

test("only a real wait counts: words that quote one, a wait that matched nothing and work after a wait are an end", async () => {
  const quote = wait("x").text;
  for (const [name, items] of [
    ["a last message that starts with the call", (run) => [says(run, `${quote}\n\nThat is how the pause is written.`)]],
    ["a last message that names it", (run) => [says(run, "t3_background_wait")]],
    ["a command that printed it", (run) => [{ runId: run, type: "command_execution", kind: "command_execution", text: `$ cat wait.json\n${quote}` }, says(run, "Done.")]],
    ["a wait that matched nothing", (run) => [wait(run, []), says(run, "Done.")]],
    ["work after the wait", (run) => [wait(run), { runId: run, type: "command_execution", kind: "command_execution", text: "$ cat out.log" }, says(run, "Done.")]],
    ["a wait of an earlier run", (run) => [wait(`${run}-before`), says(run, "Done.")]],
  ]) {
    const e = setup();
    ended(e, items);
    await e.tick(3);
    assert.deepEqual(e.items().map((i) => i.status), ["suggested"], name);
    lawful(e);
  }
});

test("when T3 cannot say whether it is a pause, nothing is offered yet and it is asked again", async () => {
  const e = setup();
  const id = e.finished();
  e.t3.hooks.failRead = (x) => x === id;
  await e.tick(3);
  assert.deepEqual(e.items(), []);
  e.t3.hooks.failRead = null;
  await e.tick(3);
  assert.deepEqual(e.items().map((i) => i.status), ["suggested"]);
  lawful(e);
});

test("Off or Pause tapped while T3 is read for a pause: nothing is raised after it", async () => {
  for (const turn of [(e) => e.p.set({ mode: "off" }), (e) => e.p.set({ paused: true })]) {
    const e = setup();
    const id = e.finished();
    let turned = null;
    e.t3.hooks.failRead = (x) => { if (x === id && !turned) turned = turn(e); return false; };
    await e.tick(1);
    await turned;
    assert.ok(turned, "the tap came during the read");
    assert.deepEqual(e.items(), []);
    lawful(e);
  }
});

test("Off reads nothing for a pause or an end, and writes no file", async () => {
  const e = setup({ fresh: true });
  const id = paused(e);
  await e.tick(5);
  reallyEnds(e, id);
  await e.tick(5);
  assert.deepEqual(e.t3.calls, []);
  assert.deepEqual(e.items(), []);
  assert.equal(fs.existsSync(e.file), false);
});
