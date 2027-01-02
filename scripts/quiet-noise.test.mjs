// No notice for a session that only waits for its own background work, and none for a scheduled check-in without news.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";

const CHIEF = "chief-1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (check()) return;
  assert.fail("waited too long for: " + check);
};

/** As T3 records it: the call and its answer in one text. */
const waitCall = (matched, { waiting, asText = true } = {}) => ({ type: "dynamic_tool", text: JSON.stringify({ toolName: "mcp__t3-code__t3_background_wait",
  input: { taskIds: ["task1"], ...(waiting === undefined ? {} : { waiting }) },
  output: { ...(asText ? { content: JSON.stringify({ matched, unmatched: matched.length ? [] : ["task1"] }) } : {}), structuredContent: { matched, unmatched: [] } } }, null, 2) });
const says = (text) => ({ type: "assistant_message", text });
const command = (text = "$ npm test") => ({ type: "command_execution", text });

async function zeus(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-quiet-")), threads = {}, reads = [], sent = [];
  const world = { reads, sent, threads, activityFails: 0, taskThread: null };
  const thread = (id, title = "Budget import") => threads[id] ??= { id, title, items: [], runs: [], createdAt: new Date(Date.now() + 1000).toISOString() };
  const add = (id, run, item) => { const { items } = thread(id); items.push({ position: items.length, itemId: `${id}-i${items.length}`, runId: run.runId, status: "completed", ...item }); };
  world.start = (id, title) => { const th = thread(id, title), run = { runId: `${id}-run-${th.runs.length + 1}`, ordinal: th.runs.length + 1, status: "running", startedAt: "x" }; th.runs.push(run);
    if (id !== CHIEF && !th.items.length) add(id, run, { type: "user_message", role: "user", text: "Do the work" });
    return run; };
  world.end = (id, run, items, status = "completed") => { for (const it of items) add(id, run, it); run.status = status; run.completedAt = new Date(Date.now() - 5000).toISOString(); };
  const show = (th) => ({ threadId: th.id, title: th.title, status: th.runs.at(-1)?.status ?? "idle", latestRunId: th.runs.at(-1)?.runId ?? null, itemCount: th.items.length, createdAt: th.createdAt });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  client.callTool = async (name, args) => {
    if (name === "t3_thread_list") return { threads: Object.values(threads).map(show) };
    if (name === "run_scheduled_task_now") return { threadId: world.taskThread };
    if (/^t3_thread_send/.test(name)) {
      const run = world.start(args.threadId);
      add(args.threadId, run, { type: "user_message", role: "user", text: args.message, messageId: `message:${args.clientRequestId}`, createdBy: "agent", creationSource: "mcp" });
      return { threadId: args.threadId, runId: run.runId };
    }
    if (name !== "t3_thread_read") return {};
    reads.push(args);
    if (args.view === "activity" && args.threadId !== CHIEF && world.activityFails-- > 0) throw new TypeError("fetch failed");
    const th = thread(args.threadId);
    const all = th.items.filter((i) => i.position > (args.afterPosition ?? -1) && (args.view === "activity" || /message/.test(i.type)));
    const items = all.slice(0, args.limit).map((i) => ({ ...i, text: i.text.slice(0, args.maxCharsPerItem), textTruncated: i.text.length > args.maxCharsPerItem }));
    return { thread: show(th), recentRuns: th.runs.map((r) => ({ ...r })), items, nextPosition: items.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: items.length < all.length };
  };
  thread(CHIEF, "Zeus");
  const store = new DuetStore(dir), service = new DuetService(store);
  store.updateSettings({ coordinatorThreadId: CHIEF, browserNotifications: true, morningBriefEnabled: false, eodWrapEnabled: false, proactiveCheckInEnabled: true, proactiveCheckInIntervalMin: 30 });
  service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload)); };
  service.push.subscribe({ endpoint: "https://web.push.apple.com/made-up", keys: { p256dh: randomBytes(65).toString("base64url"), auth: randomBytes(16).toString("base64url") } });
  Object.assign(service, { client, ensureCoordinatorThread: async () => CHIEF });
  store.badge();
  // The icon's number counts only what is written after this moment.
  await sleep(5);
  t.after(async () => { service.stop(); for (const r of threads[CHIEF].runs) r.status = "completed"; await sleep(1300); store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  await service.syncFromT3();
  await service.collectReplies();
  const list = () => store.getState().messagesByChannel.everything.filter((m) => !/^Welcome to/.test(m.content));
  return Object.assign(world, { store, service, list,
    cards: () => list().flatMap((m) => m.cards ?? []).filter((c) => c.kind === "session_event"),
    sync: async () => { await service.syncFromT3(); await service.push.drain(); await sleep(60); },
    /** The scheduler's own check, when the half hour is over, a session is at work and a page is open. */
    due: () => { service.activeSseClients = 1; service.lastCheckInFingerprint = ""; service.lastCheckInAtMs = Date.now() - 31 * 60_000; return service.checkScheduledProactiveJobs(); },
    /** The model's answer to what Zeus has just sent. */
    answer: async (...items) => {
      await until(() => threads[CHIEF].runs.at(-1)?.status === "running");
      const run = threads[CHIEF].runs.at(-1);
      world.end(CHIEF, run, items);
      await until(() => !service.getSnapshot().coordinator.busy);
      await service.push.drain(); await sleep(60);
    },
    prompt: () => threads[CHIEF].items.findLast((i) => i.type === "user_message").text });
}

// ---- Sessions that wait for their own background work ----

test("a session that only pauses on t3_background_wait is not told as finished, and the run that ends the work is", async (t) => {
  for (const [name, call] of [["as text", waitCall(["task1"])], ["as an object", waitCall(["task1"], { asText: false })],
    ["cut short", { ...waitCall(["task1"]), text: waitCall(["task1"]).text + " ".repeat(9000) }]]) await t.test(name, async (t) => {
    const z = await zeus(t);
    const first = z.start("work");
    await z.sync();
    z.end("work", first, [command("$ npm test\nCommand running in background with ID: task1."), call, says("The full test suite is running. I'll report when it is done.")]);
    for (let i = 0; i < 4; i++) await z.sync();
    assert.deepEqual([z.cards().length, z.sent.length, z.store.badge().count], [0, 0, 0], "a pause is no end");

    const second = z.start("work");
    await z.sync();
    z.end("work", second, [{ type: "notification", text: 'Command "npm test" finished' }, says("Done. All 212 tests pass.")]);
    for (let i = 0; i < 3; i++) await z.sync();
    assert.deepEqual(z.cards().map((c) => c.title), ["Finished: Budget import"]);
    assert.match(z.cards()[0].body, /All 212 tests pass/);
    assert.equal(z.sent.filter((p) => p.title === "Session finished").length, 1, "and one alert");
  });
});

test("the run that follows a pause is told even when Zeus never saw it running", async (t) => {
  const z = await zeus(t);
  z.end("work", z.start("work"), [waitCall(["task1"]), says("Waiting for the build.")]);
  await z.sync();
  assert.equal(z.cards().length, 0);
  z.end("work", z.start("work"), [says("Done. The build works.")]);
  await z.sync();
  assert.equal(z.cards().length, 1);
});

test("a session that did not end on such a wait is told as before, with one more read when it ends and none after", async (t) => {
  for (const [name, items] of [
    ["no wait at all", [command()]],
    ["nothing matched", [waitCall([])]],
    ["the wait was taken back", [waitCall(["task1"]), waitCall(["task1"], { waiting: false })]],
    ["the result came during the run, and more was done", [waitCall(["task1"]), command("$ cat out.log")]],
  ]) await t.test(name, async (t) => {
    const z = await zeus(t);
    const run = z.start("work");
    await z.sync();
    z.end("work", run, [...items, says("Done. The importer works.")]);
    z.reads.length = 0;
    await z.sync();
    assert.deepEqual([z.cards().length, z.sent.length], [1, 1]);
    assert.equal(z.reads.filter((r) => r.view === "activity" && r.threadId === "work").length <= 1, true);
    z.reads.length = 0;
    await z.sync();
    assert.equal(z.reads.filter((r) => r.threadId === "work").length, 0, "an idle session is not read again");
  });
});

test("a pause that failed, or that asks the user something, is still told", async (t) => {
  const z = await zeus(t);
  z.end("work", z.start("work"), [waitCall(["task1"])], "failed");
  z.end("asks", z.start("asks", "Thumbnails"), [waitCall(["task1"]), says("The tests are running. Which format do you want for the thumbnails, PNG or WebP?")]);
  for (let i = 0; i < 3; i++) await z.sync();
  assert.equal(z.cards().filter((c) => c.status === "failed").length, 1);
  assert.equal(z.store.getAllPendingCards().filter((c) => c.wait === "reply").length, 1);
});

test("words that quote the wait are no wait: the session is told as finished, with its card and one alert", async (t) => {
  const quote = waitCall(["task1"]).text, name = "mcp__t3-code__t3_background_wait";
  for (const [what, items] of [
    ["a last message that starts with the call word for word", [command(), says(`${quote}\n\nThis is how a pause is written.`)]],
    ["a last message that is only its name", [says(name)]],
    ["a message of the user's that quotes it", [{ type: "user_message", role: "user", text: quote }, says("Done. I explained the call.")]],
    ["a command that printed it", [command(`$ cat wait.json\n${quote}`), says("Done. The file is there.")]],
    ["a file that holds it", [{ type: "file_change", text: `wait.json\n${quote}` }, says("Done. I wrote the file.")]],
  ]) await t.test(what, async (t) => {
    const z = await zeus(t);
    const run = z.start("work");
    await z.sync();
    z.end("work", run, items);
    for (let i = 0; i < 3; i++) await z.sync();
    assert.deepEqual(z.cards().map((c) => c.title), ["Finished: Budget import"]);
    assert.deepEqual(z.sent.map((p) => p.title), ["Session finished"]);
  });
  // The same words after a real wait change nothing: it is still a pause.
  const z = await zeus(t);
  z.end("work", z.start("work"), [waitCall(["task1"]), says(`I called ${name} and wait for the tests.`)]);
  for (let i = 0; i < 3; i++) await z.sync();
  assert.deepEqual([z.cards().length, z.sent.length], [0, 0]);
});

test("what counts as the wait is the kind of the step, not its words", async () => {
  const { isParked } = await import("../server/src/duet/quiet.ts");
  const { text } = waitCall(["task1"]), name = "mcp__t3-code__t3_background_wait";
  const parked = (it) => isParked([{ runId: "r", status: "completed", text, ...it }], "r");
  for (const it of [{ type: "dynamic_tool" }, { kind: "dynamic_tool" }, { type: "mcp_tool_call", toolName: name }, { toolName: name }]) assert.equal(parked(it), true, JSON.stringify(it));
  for (const it of [{ type: "assistant_message" }, { type: "user_message" }, { type: "command_execution" }, { type: "file_change" }, { type: "notification", title: name }, {}]) assert.equal(parked(it), false, JSON.stringify(it));
});

test("a read that fails is tried again before a pause is taken for an end", async (t) => {
  const z = await zeus(t);
  const run = z.start("work");
  await z.sync();
  z.end("work", run, [waitCall(["task1"]), says("Waiting for the tests.")]);
  z.activityFails = 1;
  for (let i = 0; i < 3; i++) await z.sync();
  assert.deepEqual([z.cards().length, z.sent.length], [0, 0]);
});

// ---- Scheduled check-ins ----

test("a scheduled check-in without news says nothing: no message, no number, no alert, and it counts as run", async (t) => {
  for (const [name, reply] of [["the marker", [says("NO_UPDATE")]], ["in bold", [says("**NO_UPDATE**\n")]],
    ["after words between its steps", [says("Let me look at the sessions."), command("t3_thread_list"), says("NO_UPDATE")]]]) await t.test(name, async (t) => {
    const z = await zeus(t);
    z.start("work");
    await z.sync();
    const shown = [];
    z.service.events.on("event", (e) => { if (e.type === "message" || e.type === "toast") shown.push(e); });
    const before = Date.now();
    await z.due();
    assert.ok(z.service.lastCheckInAtMs >= before, "the time of this run is kept");
    await until(() => z.threads[CHIEF].runs.length === 1);
    assert.equal(z.list().length, 0, "not even while it is written");
    assert.match(z.prompt().split("quick proactive check-in").at(-1), /NO_UPDATE/, "Zeus is told the rule");
    await z.answer(...reply);
    await z.service.collectReplies();
    assert.deepEqual([z.list().length, z.sent.length, z.store.badge().count, shown.length], [0, 0, 0, 0]);
    assert.ok(z.service.lastCheckInAtMs >= before);
    // Half an hour has not passed again.
    await z.service.checkScheduledProactiveJobs();
    assert.equal(z.threads[CHIEF].runs.length, 1);
  });
});

test("a scheduled check-in with news is posted and told as before", async (t) => {
  for (const [reply, text] of [["The deploy is stuck: Budget import needs your yes.", /^The deploy is stuck/],
    ["Budget import is blocked by a failing check.\n\nNO_UPDATE is not what I'd say here.", /blocked by a failing check/]]) {
    const z = await zeus(t);
    z.start("work");
    await z.sync();
    await z.due();
    await z.answer(says(reply));
    assert.equal(z.list().length, 1);
    assert.match(z.list()[0].content, text);
    assert.deepEqual([z.list()[0].streaming, z.list()[0].source], [false, "checkin"]);
    assert.deepEqual([z.sent.map((p) => p.title), z.store.badge().count], [["New reply"], 1]);
  }
});

test("a scheduled check-in whose reply comes late follows the same rule", async (t) => {
  for (const [reply, count] of [["NO_UPDATE", 0], ["The deploy is stuck and needs you.", 1]]) {
    const z = await zeus(t);
    z.start("work");
    await z.sync();
    z.service.maxTurnMs = 50;
    await z.due();
    await until(() => z.threads[CHIEF].runs.length === 1 && !z.service.getSnapshot().coordinator.busy);
    assert.equal(z.list().length, 0, "that it takes long is no news");
    z.end(CHIEF, z.threads[CHIEF].runs[0], [says(reply)]);
    await z.service.collectReplies();
    await z.service.push.drain(); await sleep(60);
    assert.deepEqual([z.list().length, z.sent.length], [count, count]);
  }
});

test("a check-in the user asks for always answers, and is not told to be silent", async (t) => {
  const z = await zeus(t);
  const done = z.service.runProactiveCheckIn();
  await until(() => z.list().length === 1);
  assert.equal(z.list()[0].streaming, true, "it shows at once that it is at work");
  await until(() => z.threads[CHIEF].runs.length === 1);
  assert.doesNotMatch(z.prompt().split("quick proactive check-in").at(-1), /NO_UPDATE/);
  // A model that remembers the rule from an earlier run.
  await z.answer(says("NO_UPDATE"));
  await done;
  assert.deepEqual(z.list().map((m) => m.content), ["I checked just now. Nothing needs you."]);
  assert.deepEqual([z.list()[0].streaming, z.sent.length], [false, 1]);
});

test("a routine that T3 runs in a session of its own is silent without news, and always told after \"Run now\"", async (t) => {
  const z = await zeus(t);
  const run = async (text) => { const r = z.start("routine", "Session check"); await z.sync(); z.end("routine", r, [command(), says(text)]); await z.sync(); };
  await run("NO_UPDATE");
  assert.deepEqual([z.cards().length, z.sent.length, z.store.badge().count], [0, 0, 0]);
  z.taskThread = "routine";
  await z.service.runScheduledTaskNow("task");
  await run("NO_UPDATE");
  assert.equal(z.cards().length, 1);
  assert.match(z.cards()[0].body, /Nothing needs you/);
  await run("NO_UPDATE");
  assert.equal(z.cards().length, 1, "the next one runs by itself again");
  await run("The nightly export failed. It needs a new password.");
  assert.equal(z.cards().length, 2);
});

test("a routine that T3 runs in Zeus's own thread follows the same rule", async (t) => {
  const z = await zeus(t);
  const run = async (text) => { const r = z.start(CHIEF); z.end(CHIEF, r, [{ type: "notification", text: "Scheduled" }, says(text)]); await z.service.syncFromT3(); await z.service.collectReplies(); await z.service.push.drain(); await sleep(60); };
  await run("NO_UPDATE");
  assert.deepEqual([z.list().length, z.sent.length], [0, 0]);
  z.taskThread = CHIEF;
  await z.service.runScheduledTaskNow("task");
  await run("NO_UPDATE");
  assert.deepEqual(z.list().map((m) => m.content), ["I checked just now. Nothing needs you."]);
  await run("The nightly export failed.");
  assert.equal(z.list().length, 2);
});

/** No word of Zeus's own rules, and nothing that says all is well. */
const plainlyFailed = (text) => { assert.doesNotMatch(text, /NO_UPDATE|Nothing needs you|\bnull\b|undefined/i); assert.match(text, /stopped|failed|error|could not|did not|didn't|without/i, text); };

test("a check-in that fails after writing only the marker is told as failed, in plain words", async (t) => {
  await t.test("the scheduled one", async (t) => {
    const z = await zeus(t);
    z.start("work");
    await z.sync();
    await z.due();
    await until(() => z.threads[CHIEF].runs.at(-1)?.status === "running");
    z.end(CHIEF, z.threads[CHIEF].runs.at(-1), [says("NO_UPDATE")], "failed");
    await until(() => !z.service.getSnapshot().coordinator.busy);
    await z.service.push.drain(); await sleep(60);
    assert.equal(z.list().length, 1);
    plainlyFailed(z.list()[0].content);
    for (const p of z.sent) assert.doesNotMatch(JSON.stringify(p), /NO_UPDATE|Nothing needs you/);
  });
  await t.test("one the user asked for", async (t) => {
    const z = await zeus(t);
    const done = z.service.runProactiveCheckIn();
    await until(() => z.threads[CHIEF].runs.at(-1)?.status === "running");
    z.end(CHIEF, z.threads[CHIEF].runs.at(-1), [says("NO_UPDATE")], "failed");
    await done;
    assert.equal(z.list().length, 1);
    assert.equal(z.list()[0].streaming, false);
    plainlyFailed(z.list()[0].content);
  });
  await t.test("one whose reply comes late", async (t) => {
    const z = await zeus(t);
    z.start("work");
    await z.sync();
    z.service.maxTurnMs = 50;
    await z.due();
    await until(() => z.threads[CHIEF].runs.length === 1 && !z.service.getSnapshot().coordinator.busy);
    z.end(CHIEF, z.threads[CHIEF].runs[0], [says("NO_UPDATE")], "failed");
    await z.service.collectReplies();
    await z.service.push.drain(); await sleep(60);
    assert.equal(z.list().length, 1);
    plainlyFailed(z.list()[0].content);
  });
  await t.test("a routine in a session of its own", async (t) => {
    const z = await zeus(t);
    const r = z.start("routine", "Session check");
    await z.sync();
    z.end("routine", r, [command(), says("NO_UPDATE")], "failed");
    await z.sync();
    const [card] = z.cards();
    assert.deepEqual([z.cards().length, card.status, card.title], [1, "failed", "Attention: Session check stopped (failed)"]);
    assert.equal(card.body, "No final reply was available.\nNext: Inspect the stopped run before retrying.");
    assert.equal(z.sent.length, 1);
    assert.doesNotMatch(JSON.stringify([z.list(), z.sent]), /NO_UPDATE|Nothing needs you/);
  });
  await t.test("a routine in Zeus's own thread", async (t) => {
    const z = await zeus(t);
    z.end(CHIEF, z.start(CHIEF), [{ type: "notification", text: "Scheduled" }, says("NO_UPDATE")], "failed");
    await z.service.syncFromT3(); await z.service.collectReplies(); await z.service.push.drain(); await sleep(60);
    assert.deepEqual(z.list().map((m) => m.content), ["**A check-in stopped before it was finished.** It left no news. Open the Zeus thread in T3 Code for details."]);
  });
});

test("the marker counts only when it is all the last message says", async () => {
  const { isQuiet, withoutMarker } = await import("../server/src/duet/quiet.ts");
  for (const quiet of ["NO_UPDATE", " `NO_UPDATE`. ", "no_update", 'NO_UPDATE\n\n```duet-loop\n{"action":"done","id":"x"}\n```']) assert.ok(isQuiet(quiet), quiet);
  for (const news of ["", null, "NO_UPDATE, but the deploy failed", "The deploy failed.\nNO_UPDATE", "No update yet from the build"]) assert.ok(!isQuiet(news), String(news));
  assert.equal(withoutMarker("The deploy failed.\n\nNO_UPDATE"), "The deploy failed.");
  assert.equal(withoutMarker("  a\n b"), "  a\n b");
});

test("the brief and the evening summary are never told to be silent", () => {
  const source = fs.readFileSync("server/src/duet/service.ts", "utf8");
  for (const part of ["composeMorningBrief(): Promise", "composeEndOfDayWrapUp(): Promise"]) {
    const body = source.slice(source.indexOf(part), source.indexOf("sendChatMessage(", source.indexOf(part)) + 300);
    assert.doesNotMatch(body, /QUIET|quiet:/);
  }
});

// ---- Beside For you ----

test("with For you Off, a pause and a silent check-in go by without a call or a file of For you's", async (t) => {
  const z = await zeus(t), callTool = z.service.client.callTool, calls = [];
  z.service.client.callTool = (...args) => { calls.push(args[0]); return callTool(...args); };
  const forYou = async () => { const before = calls.length; await z.service.proactive.tick(); assert.deepEqual(calls.slice(before), []); };
  assert.equal(z.service.proactive.settings.mode, "off");
  const run = z.start("work");
  await z.sync(); await forYou();
  await z.due();
  await z.answer(says("NO_UPDATE"));
  await forYou();
  z.end("work", run, [waitCall(["task1"]), says("Waiting for the tests.")]);
  await z.sync(); await forYou();
  assert.deepEqual([z.list().length, z.sent.length, z.store.badge().count], [0, 0, 0]);
  z.end("work", z.start("work"), [says("Done. The build works.")]);
  await z.sync(); await forYou();
  assert.deepEqual([z.cards().length, z.sent.length], [1, 1], "the real end is told");
  assert.equal(z.service.getSnapshot().proactive.mode, "off");
  z.store.flush();
  assert.equal(fs.existsSync(path.join(z.store.dataDir, "proactive.json")), false);
});

test("the look for a pause leaves a For you job's session alone", async (t) => {
  const z = await zeus(t);
  z.service.proactive.guard.own.add("job");
  const run = z.start("job", "Review of the import");
  await z.sync();
  z.reads.length = 0;
  z.end("job", run, [waitCall(["task1"]), says("Waiting for the tests.")]);
  await z.sync();
  assert.equal(z.reads.filter((r) => r.threadId === "job").length, 0, "only For you reads its own jobs");
  assert.deepEqual([z.cards().length, z.sent.length], [0, 0]);
});

test("in Suggest, For you offers nothing for a pause, while the page stays quiet too, and offers the check once the work has ended", async (t) => {
  const z = await zeus(t), forYou = z.service.proactive;
  await forYou.set({ mode: "suggest" }, { understood: true });
  const offered = () => forYou.view().items.map((i) => [i.status, i.subject.id]);
  const look = async () => { forYou.lastLook = 0; await forYou.tick(); };
  // Finished a while ago, on a branch of its own, in a project: what For you offers a check for.
  const list = z.service.client.callTool;
  z.service.client.callTool = async (name, args) => {
    const got = await list(name, args);
    if (name === "t3_thread_list") for (const th of got.threads) if (th.threadId === "work") Object.assign(th, { projectId: "p1", projectTitle: "Garden", branch: "feat/import", updatedAt: new Date(Date.now() + 1000).toISOString() });
    return got;
  };
  forYou.deps.defaultBranch = () => "main";
  forYou.now = () => Date.now() + 5 * 60_000;
  const run = z.start("work");
  await z.sync(); await look();
  z.end("work", run, [waitCall(["task1"]), says("Waiting for the tests.")]);
  for (let i = 0; i < 3; i++) { await z.sync(); await look(); }
  assert.deepEqual([offered(), z.cards().length, z.sent.length], [[], 0, 0]);
  z.end("work", z.start("work"), [says("Done. All tests pass.")]);
  await z.sync(); await look();
  assert.deepEqual(offered(), [["suggested", "work"]]);
  assert.equal(z.cards().length, 1);
});

test("only a result that came from a command of its own names the run before it", async t => {
  const z = await zeus(t);
  const finish = async (text, notice) => {
    z.end("garden", z.start("garden"), [...(notice ? [{ type: "notification", text: notice }] : []), says(text)]);
    await z.sync();
  };
  const wake = 'Command "npm test" finished';
  await finish("Done. The tests pass.");
  await finish("Done. All 212 tests pass.", wake);
  await finish("Done. The tests pass.", "Scheduled");
  (z.store.getState().askedRuns ??= {}).garden = Date.now();
  await finish("Done. The tests pass.", wake);
  const cards = z.cards();
  assert.equal(cards.length, 4, "each has a card of its own");
  assert.deepEqual(cards.map(c => c.metadata.follows), [undefined, cards[0].metadata.resultRun, undefined, undefined]);
});
