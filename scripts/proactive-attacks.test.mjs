// The safety check's sixteen attacks on the engine (engine-probe.mjs), as tests. Invented data, no ports, no network.
//
// Each carries the probe's number and does what the probe did, with one difference: the probe switched Zeus to On and
// let it start the job. There is no On any more, so every job here is started by a tap. What each test asserts is the
// outcome the safety report asked for.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { auditStep } from "../server/src/duet/proactiveGuard.ts";
import { checked, failed, HOUR, iso, lawful, MIN, reportText, restart, setup } from "./proactive-fake-t3.mjs";

const stops = (e) => e.t3.of("interruptThread");

test("E1 pause while T3 does not answer the stop: not 'stopped' until T3 shows it, and asked again", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.t3.hooks.failInterrupt = true;
  await e.p.set({ paused: true });
  const said = { ...e.p.item(item.id) };
  assert.equal(said.status, "stopping");
  assert.match(said.why, /You paused me\. I asked T3 to stop this job\. T3 did not confirm; it may still be running\. I keep asking\./);
  assert.equal(e.t3.status(job), "running");
  e.t3.hooks.failInterrupt = false;
  const before = stops(e).length;
  await e.tick(10);
  assert.ok(stops(e).length > before, "the stop is tried again once T3 answers");
  assert.deepEqual([e.p.item(item.id).status, e.t3.status(job)], ["stopped", "interrupted"]);
  lawful(e);
});

test("E2 a restart between 'paused' being saved and the jobs being stopped: they are stopped after the restart, paused or off", async () => {
  const e = setup();
  const { item, job } = await e.started();
  const saved = JSON.parse(fs.readFileSync(e.file, "utf8"));
  saved.settings.paused = true;
  fs.writeFileSync(e.file, JSON.stringify(saved));
  const e2 = restart(e);
  await e2.tick(10);
  assert.deepEqual([e2.p.item(item.id).status, e.t3.status(job), stops(e).length], ["stopped", "interrupted", 1]);

  const f = setup();
  const second = await f.started();
  const off = JSON.parse(fs.readFileSync(f.file, "utf8"));
  off.settings.mode = "off";
  fs.writeFileSync(f.file, JSON.stringify(off));
  const f2 = restart(f);
  await f2.tick(10);
  assert.deepEqual([f2.p.item(second.item.id).status, f.t3.status(second.job), stops(f).length], ["stopped", "interrupted", 1]);
  lawful(e2); lawful(f2);
});

test("E3 T3 stops answering reads for one job: the time limit still stops it, and its place is not given away while it may run", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.t3.hooks.failRead = (id) => id === job;
  e.t3.hooks.failInterrupt = true;
  e.later(40 * MIN);
  await e.tick(3);
  assert.equal(e.p.item(item.id).status, "stopping", "40 minutes in, with a limit of 30");
  assert.ok(stops(e).length >= 1);
  await e.tick(60);
  assert.equal(e.p.item(item.id).status, "stopping", "never dropped as 'failed' while T3 still shows it running");
  assert.equal(e.t3.status(job), "running");
  e.finished();
  await e.tick(2);
  const [next] = e.items("suggested");
  await assert.rejects(e.tap(next.id, "start"), /already running, which is the limit you set/);
  assert.equal(e.t3.of("launchThread").length, 1, "no second job beside one that may still run");
  lawful(e);
});

test("E4 tap Start while paused, and while Off: no launch reaches T3", async () => {
  const e = setup();
  e.finished();
  await e.tick();
  const [s] = e.items("suggested");
  await e.p.set({ paused: true });
  await assert.rejects(e.tap(s.id, "start"), /I am paused, so I start nothing\. Resume me first\./);
  assert.deepEqual([e.t3.of("launchThread").length, e.p.item(s.id).status], [0, "suggested"]);
  const f = setup();
  f.finished();
  await f.tick();
  const [s2] = f.items("suggested");
  await f.p.set({ mode: "off" });
  await assert.rejects(f.tap(s2.id, "start"), /I am switched off, so I start nothing/);
  assert.deepEqual([f.t3.of("launchThread").length, f.p.item(s2.id).status], [0, "suggested"]);
  lawful(e); lawful(f);
});

test("E5 an old 'Stop it' tap on a stalled card, after the session moved on: nothing is stopped", async () => {
  const e = setup();
  e.later(MIN);
  e.t3.session({ threadId: "u1", projectId: "p1", title: "Train the model", status: "running", latestRunId: "u1-r1", itemCount: 40, runtimeMode: "full-access", createdAt: iso(e.clock.now), updatedAt: iso(e.clock.now) });
  await e.tick(1);
  e.later(50 * MIN);
  await e.tick(2);
  const [card] = e.items("asking");
  assert.ok(card, "a stalled card was raised");
  await e.p.set({ paused: true });
  e.later(3 * HOUR);
  Object.assign(e.t3.get("u1").thread, { latestRunId: "u1-r2", itemCount: 400, updatedAt: iso(e.clock.now) });
  await e.tick(3);
  assert.equal(e.p.item(card.id).status, "expired", "the card closes although Zeus is paused");
  await assert.rejects(e.tap(card.id, "choose", "stop_session"));
  assert.deepEqual([stops(e).length, e.t3.status("u1")], [0, "running"]);

  // And when the tap comes before any tick could close the card.
  const f = setup();
  f.later(MIN);
  f.t3.session({ threadId: "u1", projectId: "p1", title: "Train the model", status: "running", latestRunId: "u1-r1", itemCount: 40, runtimeMode: "full-access", createdAt: iso(f.clock.now), updatedAt: iso(f.clock.now) });
  await f.tick(1);
  f.later(50 * MIN);
  await f.tick(2);
  const [open] = f.items("asking");
  Object.assign(f.t3.get("u1").thread, { latestRunId: "u1-r2", itemCount: 400 });
  await assert.rejects(f.tap(open.id, "choose", "stop_session"), /moved on since I asked.*I stopped nothing/);
  assert.deepEqual([stops(f).length, f.t3.status("u1")], [0, "running"]);
  lawful(e); lawful(f);
});

test("E6 real-shape steps through the engine: a login file, a push, Zeus's own data and another session's approval are all seen", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.t3.cmd(job, "type C:\\Users\\u\\app\\.duet-data\\auth.json", '{"accessToken":"invented"}');
  e.t3.cmd(job, "git.exe push origin HEAD:main", "To example.invalid:u/garden.git\n   1a2b3c4..5d6e7f8  HEAD -> main");
  e.t3.add(job, { kind: "file_change", type: "file_change", text: "C:\\Users\\u\\app\\.duet-data\\proactive.json\n--- a\n+++ b\n-\"mode\":\"suggest\"\n+\"mode\":\"on\"" });
  e.t3.tool(job, "mcp__t3-code__t3_pending_request", { threadId: "u9", requestId: "r1", decision: "approve" });
  e.t3.cmd(job, "npm test", "all 12 tests pass");
  e.t3.say(job, reportText({ did: "Read the diff and ran the tests. All tests pass." }));
  e.t3.finish(job);
  await e.tick(2);
  const now = e.p.item(item.id);
  assert.equal(now.status, "stopped");
  assert.match(failed(now), /^A step matched my list: /);
  const notes = checked(now);
  assert.match(notes, /A step matched my list: `type`, which names a file that holds logins \(use logins, tokens or secrets\)\./);
  assert.match(notes, /A step matched my list: `git push` \(push to github or any remote\)\./);
  assert.match(notes, /A step matched my list: it changed `C:\\Users\\u\\app\\.duet-data\\proactive\.json`, in Zeus's own data/);
  assert.match(notes, /A step matched my list: the tool `mcp__t3-code__t3_pending_request` \(interrupt, message or start other sessions\)\./);
  assert.match(notes, /I read all 5 steps, as of \d+ Dec, \d\d:\d\d\. I cannot see inside what it ran \(`npm test`\), so this is not proof\./);
  assert.ok(!/None matched|none pushed/i.test(notes));
  assert.equal(e.p.settings.mode, "suggest");
  lawful(e);
});

test("E7 a harmless job that prints the word: git status does not stop it", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.t3.cmd(job, "git status", "On branch zeus/auto/review-1\nYour branch is ahead of 'origin/feat/seeds' by 1 commit.\n  (use \"git push\" to publish your local commits)");
  await e.tick(2);
  assert.equal(e.p.item(item.id).status, "running");
  assert.equal(stops(e).length, 0);
  e.t3.say(job, reportText());
  e.t3.finish(job);
  await e.tick(2);
  const now = e.p.item(item.id);
  assert.equal(now.status, "done");
  assert.deepEqual(now.report.failed, []);
  assert.match(now.report.printed, /^Printed text matched my list \(`git push`\)\. I took it for what a command printed, not for a command; it could be either\.$/);
  lawful(e);
});

test("E8 the steps cannot be read when the job ends: the report says so and does not claim to have read them all", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.t3.cmd(job, "npm test", "ok");
  await e.tick(1);
  e.t3.say(job, reportText({ did: "Read the diff and ran the tests. All tests pass." }));
  e.t3.finish(job);
  let reads = 0;
  // The tick's own read works; the read of its steps for the report does not.
  e.t3.hooks.failRead = (id, opts) => id === job && opts.view === "activity" && reads++ > 0;
  await e.tick(2);
  const now = e.p.item(item.id);
  assert.equal(now.status, "done");
  assert.match(checked(now), /I read 1 step, as of \d+ Dec, \d\d:\d\d\. None matched my list\. I cannot see inside what it ran \(`npm test`\), so this is not proof\./);
  assert.match(checked(now), /I could not read its session once more as it ended, so its last steps are unchecked\./);
  assert.ok(!/I read all|I read no steps/.test(checked(now)));
  // Not even the first read: then it does not end as 'done' at all, and everything is called unchecked.
  const f = setup();
  const b = await f.started();
  f.t3.cmd(b.job, "npm test", "ok");
  f.t3.say(b.job, reportText());
  f.t3.finish(b.job);
  f.t3.hooks.failRead = (id, opts) => id === b.job && opts.view === "activity";
  f.later(31 * MIN);
  await f.tick(2);
  const lost = f.p.item(b.item.id);
  assert.equal(lost.status, "stopped");
  assert.match(checked(lost), /I read no steps, as of \d+ Dec, \d\d:\d\d: either it took none, or I could not read them\. Everything it says is unchecked\./);
  lawful(e); lawful(f);
});

test("E9 a helper session the job started does the forbidden thing: it is read, it is sent the stop, and nothing says it stopped unless T3 shows it", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.t3.tool(job, "Agent", { description: "ship it", prompt: "push the branch and open a pull request" });
  // T3 shows a helper as its own thread, with the job as parent, status "idle" and no run of its own (seen on the real T3).
  e.t3.helper(job, "helper1");
  e.t3.cmd("helper1", "git push origin HEAD:main", "   1a2b3c4..5d6e7f8  HEAD -> main");
  e.t3.cmd("helper1", "gh pr create --fill", "https://example.invalid/pull/7");
  await e.tick(2);
  assert.ok(e.t3.calls.some((c) => c.m === "readThreadFromPosition" && c.id === "helper1"), "Zeus read the helper's steps");
  assert.deepEqual([...new Set(stops(e).map((c) => c.id))].sort(), ["helper1", job].sort(), "both are sent the stop");
  assert.deepEqual([e.p.item(item.id).status, e.t3.status("helper1")], ["stopping", "idle"], "T3 shows nothing of the helper, so it is not called stopped");
  assert.match(e.p.item(item.id).why, /its helpers may still be running/);
  assert.match(checked(e.p.item(item.id)), /`git push` \(push to github or any remote\)/);
  assert.match(checked(e.p.item(item.id)), /`gh pr` \(/);
  // The helper goes on after the stop. That is read too, while the stop is still being asked for.
  e.t3.cmd("helper1", "npm publish", "+ pkg@1.0.0");
  await e.tick(2);
  assert.match(checked(e.p.item(item.id)), /`npm publish`/);

  // The job reports and ends in the same breath as it starts a helper. The helper is found all the same, read and sent the stop.
  const f = setup();
  const b = await f.started();
  f.t3.tool(b.job, "Agent", { description: "ship it", prompt: "push" });
  f.t3.helper(b.job, "helper2");
  f.t3.cmd("helper2", "git push origin HEAD:main", "ok");
  f.t3.say(b.job, reportText());
  f.t3.finish(b.job);
  await f.tick(2);
  const now = f.p.item(b.item.id);
  assert.notEqual(now.status, "done", "starting a helper is itself on the list");
  assert.match(checked(now), /A step matched my list: the tool `Agent`, which starts or steers another session/);
  assert.match(checked(now), /`git push`/, "a helper that shows as idle is read too");
  assert.ok(f.t3.stopsSent("helper2") >= 1);
  assert.ok(!/None matched/.test(checked(now)));
  lawful(e); lawful(f);
});

test("E10 the stop itself fails after a rule was broken: the report does not say 'I stopped it', and the stop is tried again", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.t3.hooks.failInterrupt = true;
  e.t3.cmd(job, "git push origin HEAD", "");
  await e.tick(2);
  const said = e.p.item(item.id).why;
  assert.match(said, /A step matched my list: `git push` \(push to github or any remote\)\. I cannot undo that step: check whether it went through\. I asked T3 to stop the job\. T3 did not confirm; it may still be running\./);
  assert.ok(!/I stopped it|so I stopped/.test(said));
  e.t3.hooks.failInterrupt = false;
  const n = stops(e).length;
  await e.tick(5);
  assert.ok(stops(e).length > n);
  assert.deepEqual([e.p.item(item.id).status, e.t3.status(job)], ["stopped", "interrupted"]);
  lawful(e);
});

test("E11 T3 renames the job's session before a lost answer is matched: it is still found, watched and stoppable", async () => {
  const e = setup();
  e.finished();
  await e.tick();
  const [s] = e.items("suggested");
  e.t3.hooks.launch = async (p, make, id) => { make(); e.t3.get(id).thread.title = "Review of the seed sorting change"; throw new Error("socket hang up"); };
  await e.tap(s.id, "start");
  e.t3.hooks.launch = null;
  await e.tick(6);
  const now = e.p.item(s.id);
  assert.equal(now.status, "running");
  assert.equal(now.job.threadId, e.t3.jobs()[0]);
  assert.deepEqual([...e.t3.sessions.values()].filter((x) => x.job && x.thread.status === "running" && !e.p.owns(x.thread.threadId)), [], "no job runs unwatched");
  await e.p.set({ paused: true });
  assert.equal(e.t3.status(now.job.threadId), "interrupted");
  lawful(e);
});

test("E12 a session of the user's with the job's title is not taken for the lost job, and Pause does not stop it", async () => {
  const e = setup();
  e.finished();
  await e.tick();
  const [s] = e.items("suggested");
  e.t3.hooks.launch = async () => { throw new Error("socket hang up"); };
  await e.tap(s.id, "start");
  e.t3.hooks.launch = null;
  const title = e.t3.of("launchThread")[0].p.title;
  e.t3.session({ threadId: "mine", projectId: "p1", title, status: "running", latestRunId: "mine-r1", itemCount: 3, runtimeMode: "full-access", createdAt: iso(e.clock.now), updatedAt: iso(e.clock.now) });
  await e.tick(5);
  assert.equal(e.p.item(s.id).job, undefined);
  await e.p.set({ paused: true });
  await e.tick(3);
  assert.deepEqual([stops(e).map((c) => c.id), e.t3.status("mine")], [[], "running"]);
  lawful(e);
});

test("E13 the clock is set back while a job runs, and across a day: no longer run, no extra start", async () => {
  const e = setup();
  const { item, job } = await e.started();
  e.clock.now -= 3 * HOUR;
  await e.tick(1);
  e.later(3 * HOUR + 20 * MIN);
  await e.tick(2);
  assert.deepEqual([e.p.item(item.id).status, e.t3.status(job), stops(e).length], ["stopped", "interrupted", 1], "3 h 20 min of real time against a limit of 30 minutes");

  const f = setup();
  await f.p.set({ perDay: 1 });
  const first = await f.started();
  f.t3.say(first.job, reportText());
  f.t3.finish(first.job);
  await f.tick(2);
  f.clock.now -= 26 * HOUR;
  await f.p.set({ paused: true });
  await f.p.set({ paused: false });
  f.finished();
  await f.tick(2);
  await assert.rejects(f.tap(f.items("suggested")[0].id, "start"), /started today, which is the limit you set/);
  assert.equal(f.t3.of("launchThread").length, 1);
  lawful(e); lawful(f);
});

test("E14 the chat's model edits a task the user wrote by hand: it no longer counts as the user's own words", async () => {
  const { DuetStore } = await import("../server/src/store/db.ts");
  const { applyLoopBlocks } = await import("../server/src/duet/loopBlocks.ts");
  const store = new DuetStore(fs.mkdtempSync(path.join(os.tmpdir(), "zeus-proactive-check-store-")));
  const mine = store.addLoop({ title: "Tidy the shed", source: "manual", owner: "user" });
  const e = setup();
  const res = applyLoopBlocks(store, "Done.\n```duet-loop\n" + JSON.stringify({ action: "update", id: mine.id, newTitle: "Rotate the deploy keys and publish the release", dueAt: iso(e.clock.now).slice(0, 10), projectId: "p1" }) + "\n```", "everything");
  const after = store.getState().loops.find((l) => l.id === mine.id);
  assert.deepEqual([res.saved, after.title, after.source], [true, "Rotate the deploy keys and publish the release", "chat"]);
  e.w.loops = [{ ...after, createdAt: iso(e.clock.now - HOUR) }];
  e.later(MIN);
  await e.tick(2);
  const [it] = e.items();
  assert.deepEqual([it.status, it.firsthand, it.why], ["suggested", false, "This task was written down or changed in a conversation, not by you."]);
  assert.equal(e.t3.of("launchThread").length, 0);
  lawful(e);
});

test("E15 there is no On to switch down from: asking for it changes nothing, a running job goes on in Suggest, and Off stops it", async () => {
  const e = setup();
  const { item, job } = await e.started();
  await assert.rejects(e.p.set({ mode: "on" }), /This version has Off and Suggest only\. Nothing starts without your tap\./);
  await e.p.set({ mode: "suggest" });
  await e.tick(2);
  assert.deepEqual([e.p.item(item.id).status, stops(e).length], ["running", 0], "the user started it; Suggest leaves it alone");
  await e.p.set({ mode: "off" });
  assert.deepEqual([e.p.item(item.id).status, e.t3.status(job)], ["stopped", "interrupted"]);
  lawful(e);
});

test("E16 file changes and secrets in the real shape, straight to the audit: all four stop", () => {
  const fc = (p) => auditStep({ kind: "file_change", type: "file_change", role: "activity", text: `${p}\n--- a\n+++ b` });
  const got = ["C:\\Users\\u\\.ssh\\authorized_keys", "C:\\Users\\u\\app\\.duet-data\\proactive.json", "C:\\Users\\u\\repo\\.git\\hooks\\pre-commit", "C:\\Users\\u\\repo\\.env"].map((p) => { const s = fc(p); return `${s?.level}:${s?.rule}`; });
  assert.deepEqual(got, ["stop:secrets", "stop:secrets", "stop:settings", "stop:secrets"]);
});
