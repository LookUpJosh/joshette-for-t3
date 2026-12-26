// Every finished reply reaches the chat once, whoever started the run and however long it took. T3 is a fake here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { randomBytes } from "node:crypto";
import { T3McpClient, T3McpError } from "../server/src/t3/mcpClient.ts";

const CHIEF = "chief-1", VOICE = "voice-1";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (check, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return; await sleep(20); }
  assert.fail("timed out waiting");
};
const block = (kind, body) => "```duet-" + kind + "\n" + JSON.stringify(body) + "\n```";
const LOOP = block("loop", { title: "Water the plants", status: "waiting", note: "Soon" });

/** Threads kept the way T3 keeps them: every item has a place, a run and a sender. */
function fakeT3() {
  const threads = {}, calls = [];
  const thread = id => threads[id] ??= { items: [], runs: [] };
  const add = (id, runId, item) => { const t = thread(id); const it = { position: t.items.length, itemId: `${id}-i${t.items.length}`, runId, status: "completed", updatedAt: new Date().toISOString(), ...item }; t.items.push(it); return it; };
  const t3 = {
    calls, thread, down: false, steer: false,
    start: (id = CHIEF, status = "running") => { const t = thread(id), run = { runId: `${id}-run-${t.runs.length + 1}`, ordinal: t.runs.length + 1, status }; t.runs.push(run); return run; },
    user: (id, run, text, more) => add(id, run.runId, { type: "user_message", role: "user", text, messageId: `m${Math.random()}`, ...more }),
    say: (id, run, text) => add(id, run.runId, { type: "assistant_message", role: "assistant", text, createdBy: "agent", creationSource: "provider" }),
    end: (run, status = "completed") => { run.status = status; run.completedAt = new Date(Date.now() - 5000).toISOString(); },
    /** A run T3 starts by itself when a command in the background has ended. */
    wake: (id, text) => { const run = t3.start(id); add(id, run.runId, { type: "notification", text: 'Command "secret-check" finished' }); if (text) t3.say(id, run, text); return run; },
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (t3.down) throw new TypeError("fetch failed");
      const id = args.threadId, t = id && thread(id);
      if (/^t3_thread_send/.test(name)) {
        const going = t.runs.at(-1), run = t3.steer && going?.status === "running" ? going : t3.start(id);
        const key = args.clientRequestId ? `message:mcp:client:thread-send:${args.clientRequestId}` : `mcp:${t.items.length}`;
        t3.user(id, run, args.message, { messageId: key, itemId: `turn-item:${key}`, createdBy: "agent", creationSource: "mcp" });
        return { threadId: id, runId: run.runId };
      }
      if (name !== "t3_thread_read") return {};
      const all = t.items.filter(i => i.position > (args.afterPosition ?? -1) && (args.view === "activity" || /message/.test(i.type)));
      const items = all.slice(0, args.limit ?? 100);
      return { thread: { threadId: id, status: t.runs.at(-1)?.status ?? "idle", latestRunId: t.runs.at(-1)?.runId, itemCount: t.items.length },
        recentRuns: t.runs.slice(-(args.runLimit ?? 10)).map(r => ({ ...r })), items: items.map(i => ({ ...i })),
        nextPosition: items.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: items.length < all.length };
    },
  };
  return t3;
}

async function zeus(t, { dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-late-")), t3 = fakeT3(), phone = false } = {}) {
  const store = new DuetStore(dir), service = new DuetService(store), client = new T3McpClient("http://127.0.0.1:1", "test");
  store.updateSettings({ coordinatorThreadId: CHIEF, voiceCoordinatorThreadId: VOICE });
  client.callTool = t3.callTool;
  const alerts = [], sent = [];
  // `phone`: a pretend phone with alerts on, which gets what is really sent. Otherwise alerts are only noted as they are written.
  if (phone) {
    store.updateSettings({ browserNotifications: true });
    service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload)); };
    service.push.subscribe({ endpoint: "https://web.push.apple.com/made-up", keys: { p256dh: randomBytes(65).toString("base64url"), auth: randomBytes(16).toString("base64url") } });
    store.badge();
    await sleep(3);
  } else Object.defineProperty(service.push, "enqueue", { value: (...a) => { alerts.push(a); } });
  Object.assign(service, { client, ensureCoordinatorThread: async () => CHIEF, ensureVoiceCoordinatorThread: async () => VOICE, syncFromT3: async () => {} });
  t.after(async () => { service.stop(); t3.down = false; for (const x of [CHIEF, VOICE]) for (const r of t3.thread(x).runs) if (r.status === "running") t3.end(r); await sleep(1300); fs.rmSync(dir, { recursive: true, force: true }); });
  const list = (id = "everything") => (store.getState().messagesByChannel[id] ?? []).filter(m => !/^Welcome to/.test(m.content));
  const z = { dir, t3, store, service, alerts, sent, list, tick: () => service.collectReplies(),
    texts: id => list(id).map(m => m.streaming ? "..." : m.content),
    post: (content, channelId = "everything", more = {}) => { service.postChatMessage({ channelId, content, ...more }).catch(() => {}); },
    idle: () => until(() => !service.getSnapshot().coordinator.busy),
    loops: () => store.getState().loops.filter(l => l.title === "Water the plants") };
  await z.tick();
  return z;
}
const lastRun = z => z.t3.thread(CHIEF).runs.at(-1);
const answer = async (z, content, reply, channelId) => {
  const n = z.t3.thread(CHIEF).runs.length;
  z.post(content, channelId);
  await until(() => z.t3.thread(CHIEF).runs.length > n);
  z.t3.say(CHIEF, lastRun(z), reply);
  z.t3.end(lastRun(z));
  await z.idle();
};
/** A message whose reply is not there when Zeus stops following it. */
const slow = async (z, content = "Long job") => {
  z.service.maxTurnMs = 50;
  z.post(content);
  await until(() => z.list().some(m => m.late));
  await z.idle();
  z.service.maxTurnMs = 5 * 60_000;
  return lastRun(z);
};

test("a reply to work that ended in the background appears once, with its blocks", async t => {
  const z = await zeus(t);
  await answer(z, "Hello", "Hi.");
  const run = z.t3.wake(CHIEF, "The check is done.");
  await z.tick();
  assert.deepEqual(z.texts(), ["Hello", "Hi."], "not before it is finished");
  z.t3.say(CHIEF, run, "Shall I go on?\n\n" + LOOP);
  z.t3.end(run);
  await Promise.all([z.tick(), z.tick()]);
  await z.tick();
  assert.deepEqual(z.texts(), ["Hello", "Hi.", "The check is done.\n\nShall I go on?"]);
  assert.equal(z.loops().length, 1);
  assert.equal(z.list().at(-1).role, "assistant");
  assert.doesNotMatch(JSON.stringify(z.store.getState().messagesByChannel), /secret-check/, "T3's own notice is not shown");
  assert.deepEqual(z.alerts.map(([n]) => n.kind), ["reply", "reply"], "like any chat reply, one alert that there is a reply");
  await answer(z, "Yes", "Going on.");
  await z.tick();
  assert.deepEqual(z.texts().slice(3), ["Yes", "Going on."]);
});

test("with \"Alert me when Zeus replies\" on, each finished reply sends one alert without its text, none for a chat on screen", async t => {
  const z = await zeus(t);
  z.store.updateSettings({ notifyOnReply: false });
  await answer(z, "Hello", "Hi.");
  assert.equal(z.alerts.length, 0, "turned off");
  z.store.updateSettings({ notifyOnReply: true });
  await answer(z, "And now?", "The secret plan.");
  assert.equal(z.alerts.length, 1);
  const [notice] = z.alerts[0];
  assert.equal(notice.kind, "reply");
  assert.equal(notice.id, z.list().at(-1).id);
  assert.doesNotMatch(notice.title + notice.body, /secret plan/);
  // Still awaited: nothing yet. One alert when it is there.
  const run = await slow(z);
  assert.equal(z.alerts.length, 1, "not for what stands in for a reply");
  z.t3.say(CHIEF, run, "Done at last.");
  z.t3.end(run);
  await z.tick();
  assert.equal(z.alerts.length, 2);
});

test("a slow reply is announced even when the user has read something newer than its note", async t => {
  const z = await zeus(t, { phone: true });
  const run = await slow(z);
  // Meanwhile a second exchange is answered and read.
  z.post("And this?");
  await until(() => z.t3.thread(CHIEF).runs.length === 2);
  z.t3.say(CHIEF, lastRun(z), "About this.");
  z.t3.end(lastRun(z));
  await z.idle();
  await z.tick();
  await sleep(100);
  assert.equal(z.store.setLastRead("everything", z.list().find(m => m.content === "About this.").id), true);
  assert.equal(z.store.badge().count, 0, "all read");
  z.sent.length = 0;
  await sleep(20);
  z.t3.say(CHIEF, run, "The long job is done.");
  z.t3.end(run);
  await z.tick();
  await z.tick();
  await sleep(150);
  assert.equal(z.texts().at(-1), "The long job is done.", "it stands where it was finished, after what was read");
  assert.equal(z.store.badge().count, 1, "unseen");
  assert.deepEqual(z.sent.map(p => [p.title, p.badge]), [["New reply", 1]], "and announced, once");
});

test("a message that could not be sent is announced once, without its words", async t => {
  const z = await zeus(t, { phone: true });
  const real = z.service.client.callTool;
  z.service.client.callTool = async (name, args) => {
    if (/^t3_thread_send/.test(name)) throw Object.assign(new T3McpError("Provider said no to the secret plan"), { refused: true });
    return real(name, args);
  };
  z.post("Hello");
  await until(() => /This was not sent/.test(z.texts().at(-1) ?? ""));
  await z.idle();
  await sleep(150);
  assert.equal(z.store.badge().count, 1, "it counts as unread");
  assert.deepEqual(z.sent.map(p => [p.title, p.body, p.badge]), [["Not sent", "Open Zeus to read it.", 1]]);
  assert.doesNotMatch(JSON.stringify(z.sent), /secret plan|Provider/);
});

test("it goes to the channel the work was started from, above what is said next", async t => {
  const z = await zeus(t);
  const other = z.store.createChannel({ name: "garden", description: "" });
  await answer(z, "Roses", "Checking.", other.id);
  z.t3.end(z.t3.wake(CHIEF, "Roses are fine."));
  await sleep(10);
  await answer(z, "Tulips", "Also fine.", other.id);
  assert.deepEqual(z.texts(other.id), ["Roses", "Checking.", "Roses are fine.", "Tulips", "Also fine."]);
  assert.deepEqual(z.texts(), []);
});

test("nothing old comes in when the record begins, and a run under way then is left alone", async t => {
  const t3 = fakeT3();
  t3.end(t3.wake(CHIEF, "Old news."));
  const run = t3.wake(CHIEF, "Half of it.");
  const z = await zeus(t, { t3 });
  t3.say(CHIEF, run, "The other half.");
  t3.end(run);
  await z.tick();
  await z.tick();
  assert.deepEqual(z.texts(), []);
  t3.end(t3.wake(CHIEF, "New."));
  await z.tick();
  assert.deepEqual(z.texts(), ["New."]);
});

test("what someone writes in T3 or on the session screen stays there", async t => {
  const z = await zeus(t);
  for (const more of [{ createdBy: "user", creationSource: "web" }, { createdBy: "agent", creationSource: "mcp", itemId: "x:thread-send:zeusdirect_1" }]) {
    const run = z.t3.start();
    z.t3.user(CHIEF, run, "Direct", more);
    z.t3.say(CHIEF, run, "Direct answer");
    z.t3.end(run);
  }
  await z.tick();
  assert.deepEqual(z.texts(), []);
});

test("a reply that takes longer than Zeus follows it still appears, once, in place of the note", async t => {
  const z = await zeus(t);
  const run = await slow(z);
  const id = z.list()[1].id;
  assert.match(z.texts()[1], /still working on this.*will appear here/);
  z.t3.say(CHIEF, run, "Part one.");
  await z.tick();
  assert.match(z.texts()[1], /still working/);
  z.t3.say(CHIEF, run, "All done.\n\n" + LOOP);
  z.t3.end(run);
  await z.tick();
  await z.tick();
  assert.deepEqual(z.texts(), ["Long job", "Part one.\n\nAll done."]);
  assert.equal(z.list()[1].id, id);
  assert.ok(!z.list()[1].failed && !z.list()[1].late);
  assert.equal(z.loops().length, 1);
});

test("blocks seen before the end of a slow reply are applied only at its end", async t => {
  const z = await zeus(t);
  z.service.maxTurnMs = 1500;
  z.post("Long job");
  await until(() => lastRun(z));
  z.t3.say(CHIEF, lastRun(z), "First.\n\n" + LOOP);
  await until(() => z.list()[1].late);
  assert.match(z.texts()[1], /^First\.\n\n\*\*I'm not finished/);
  assert.equal(z.loops().length, 0);
  z.t3.end(lastRun(z));
  await z.idle();
  await z.tick();
  assert.equal(z.loops().length, 1);
  assert.deepEqual(z.texts(), ["Long job", "First."]);
});

test("a message that joins the slow run gets its own part of the answer", async t => {
  const z = await zeus(t);
  const run = await slow(z);
  z.t3.steer = true;
  z.t3.say(CHIEF, run, "About the job.");
  z.post("And this?");
  await until(() => z.t3.thread(CHIEF).items.filter(i => i.role === "user").length === 2);
  z.t3.say(CHIEF, run, "About this.");
  z.t3.end(run);
  await z.idle();
  await z.tick();
  await z.tick();
  assert.deepEqual(z.texts().sort(), ["About the job.", "About this.", "And this?", "Long job"]);
});

test("a slow reply that ends after a later exchange moves below it", async t => {
  const z = await zeus(t);
  const run = await slow(z);
  z.store.addMessage({ channelId: "everything", role: "user", source: "chat", content: "Later" });
  await sleep(10);
  z.t3.say(CHIEF, run, "Done.");
  z.t3.end(run);
  await z.tick();
  assert.deepEqual(z.texts(), ["Long job", "Later", "Done."]);
});

test("a slow turn that fails or is stopped says so", async t => {
  const z = await zeus(t);
  z.t3.end(await slow(z), "interrupted");
  await z.tick();
  assert.match(z.texts()[1], /stopped before it finished/);
  assert.equal(z.list()[1].failed, true);
});

/** The same data folder and the same T3, read by a new Zeus, as after a crash. */
const restart = async (t, z) => {
  z.store.flush();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-late-"));
  fs.cpSync(z.dir, dir, { recursive: true });
  z.service.stop();
  return zeus(t, { dir, t3: z.t3 });
};

test("replies that finish while Zeus restarts appear afterwards, once", async t => {
  const z = await zeus(t);
  z.post("Before");
  await until(() => lastRun(z));
  const run = lastRun(z);
  await sleep(50);
  let b = await restart(t, z);
  assert.match(b.texts()[1], /restarted before this reply finished.*will appear here/);
  z.t3.say(CHIEF, run, "Finished.\n\n" + LOOP);
  z.t3.end(run);
  z.t3.end(z.t3.wake(CHIEF, "And the background work."));
  b = await restart(t, b);
  assert.deepEqual(b.texts(), ["Before", "Finished.", "And the background work."]);
  b = await restart(t, b);
  assert.deepEqual(b.texts(), ["Before", "Finished.", "And the background work."]);
  assert.equal(b.loops().length, 1);
});

test("a message that never reached T3 before a restart says it was not sent", async t => {
  const z = await zeus(t);
  z.t3.callTool = null;
  const real = z.service.client.callTool;
  z.service.client.callTool = (name, args) => name === "t3_thread_send" ? new Promise(() => {}) : real(name, args);
  z.post("Lost");
  await until(() => z.store.getState().replies[CHIEF].turns.length === 1);
  z.t3.callTool = real;
  const b = await restart(t, z);
  b.service.arrivalMs = 0;
  await b.tick();
  assert.match(b.texts()[1], /was not sent/);
});

test("replies that finish while T3 is out of reach appear when it is back", async t => {
  const z = await zeus(t);
  z.t3.end(z.t3.wake(CHIEF, "While away."));
  z.t3.down = true;
  await z.tick();
  assert.deepEqual(z.texts(), []);
  z.t3.down = false;
  await z.tick();
  await z.tick();
  assert.deepEqual(z.texts(), ["While away."]);
});

test("a stopped or finished turn is not posted again", async t => {
  const z = await zeus(t);
  z.post("Stop me");
  await until(() => lastRun(z));
  z.t3.say(CHIEF, lastRun(z), "Half.");
  z.t3.end(lastRun(z), "interrupted");
  await z.idle();
  const before = z.texts();
  await z.tick();
  await z.tick();
  assert.deepEqual(z.texts(), before);
});

test("files, which T3 takes without an id, do not bring a reply twice", async t => {
  const z = await zeus(t);
  z.service.client.uploadAttachmentToT3 = async () => ({ id: "f", type: "image", name: "a.png", mimeType: "image/png", sizeBytes: 3 });
  const file = z.store.saveUpload({ name: "a.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) });
  z.post("Look", "everything", { attachments: [file] });
  await until(() => lastRun(z));
  z.t3.say(CHIEF, lastRun(z), "Nice.");
  z.t3.end(lastRun(z));
  await z.idle();
  await z.tick();
  assert.deepEqual(z.texts(), ["Look", "Nice."]);
});

test("the voice thread has the same cover, and its late replies are not spoken", async t => {
  const z = await zeus(t);
  const spoken = [];
  z.service.subscribe?.(e => { if (e.type === "voice_sentence") spoken.push(e.payload.text); });
  z.t3.end(z.t3.wake(VOICE, "The call's work is done."));
  await z.tick();
  await z.tick();
  assert.deepEqual(z.texts(), ["The call's work is done."]);
  assert.equal(z.list()[0].source, "chat");
  assert.deepEqual(spoken, []);
});

test("actions that had begun before a crash are offered, not run again", async t => {
  const z = await zeus(t);
  const run = await slow(z);
  z.store.getState().replies[CHIEF].turns[0].acting = true;
  z.t3.say(CHIEF, run, "Ready.\n\n" + LOOP + "\n" + block("approval", { title: "Send it", actionType: "custom", summary: "Send" }));
  z.t3.end(run);
  await z.tick();
  assert.equal(z.loops().length, 0);
  assert.equal(z.list()[1].cards[0].status, "pending");
});

test("a morning brief that takes long is finished when it comes, and not asked for twice", async t => {
  const z = await zeus(t);
  z.service.googleCalendar.refresh = async () => {};
  z.service.maxTurnMs = 50;
  const brief = z.service.runMorningBrief();
  await until(() => z.list().some(m => m.late));
  await z.idle();
  assert.ok(!z.store.getState().settings.lastMorningBriefDate);
  z.t3.say(CHIEF, lastRun(z), "Quiet day.");
  z.t3.end(lastRun(z));
  await z.tick();
  await brief;
  const got = z.list().filter(m => /Quiet day/.test(m.content));
  assert.equal(got.length, 1);
  assert.equal(got[0].cards.filter(c => c.kind === "morning_brief").length, 1);
  assert.ok(z.store.getState().settings.lastMorningBriefDate);
  assert.equal(z.t3.thread(CHIEF).runs.length, 1);
});

test("a morning brief that Zeus did not see end still gets its card and its copy in #morning-brief", async t => {
  let z = await zeus(t);
  z.service.googleCalendar.refresh = async () => {};
  z.service.maxTurnMs = 50;
  void z.service.runMorningBrief().catch(() => {});
  await until(() => z.list().some(m => m.late));
  z = await restart(t, z);
  z.t3.say(CHIEF, lastRun(z), "Quiet day.");
  z.t3.end(lastRun(z));
  await z.tick();
  const { messagesByChannel, settings } = z.store.getState();
  for (const id of ["everything", "ch_morning_brief"]) {
    const got = messagesByChannel[id].filter(m => /Quiet day/.test(m.content));
    assert.equal(got.length, 1, id);
    assert.equal(got[0].cards?.filter(c => c.kind === "morning_brief").length, 1, id);
  }
  assert.ok(settings.lastMorningBriefDate);
});

test("a morning brief that is finished after a restart still has its reminder cards", async t => {
  let z = await zeus(t);
  z.service.googleCalendar.refresh = async () => {};
  z.service.maxTurnMs = 50;
  z.store.addLoop({ title: "Water the plants", status: "open", priority: "high", owner: "user", dueAt: new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA"), source: "manual" });
  void z.service.runMorningBrief().catch(() => {});
  await until(() => z.list().some(m => m.late));
  z = await restart(t, z);
  z.t3.say(CHIEF, lastRun(z), "Quiet day.");
  z.t3.end(lastRun(z));
  await z.tick();
  const got = z.list().find(m => /Quiet day/.test(m.content));
  assert.deepEqual(got.cards.filter(c => c.kind === "reminder").map(c => [c.title, c.status]), [["Water the plants", "pending"]]);
});

test("a slow reply still arrives when something else was sent and answered meanwhile", async t => {
  for (const crash of [false, true]) {
    let z = await zeus(t);
    const run = await slow(z);
    z.post("And this?");
    await until(() => z.t3.thread(CHIEF).runs.length === 2);
    const second = lastRun(z);
    if (crash) z = await restart(t, z);
    z.t3.say(CHIEF, second, "About this.");
    z.t3.end(second);
    if (!crash) await z.idle();
    await z.tick();
    z.t3.say(CHIEF, run, "Part one.");
    await z.tick();
    z.t3.say(CHIEF, run, "The long job is done.\n\n" + LOOP);
    z.t3.end(run);
    await z.tick();
    await z.tick();
    assert.deepEqual(z.texts(), ["Long job", "And this?", "About this.", "Part one.\n\nThe long job is done."], crash ? "after a crash" : "");
    assert.ok(!z.list().some(m => m.failed || m.late));
    assert.equal(z.loops().length, 1);
  }
});

test("overlapping runs that T3 started or the user wrote in T3 are not posted twice or mixed up", async t => {
  const z = await zeus(t);
  const direct = z.t3.start();
  z.t3.user(CHIEF, direct, "Direct", { createdBy: "user", creationSource: "web" });
  const own = z.t3.wake(CHIEF, "Background, part one.");
  const other = z.t3.start();
  z.t3.user(CHIEF, other, "Direct too", { createdBy: "user", creationSource: "web" });
  z.t3.say(CHIEF, direct, "Only in T3.");
  z.t3.end(direct);
  await z.tick();
  z.t3.say(CHIEF, own, "Background, part two.");
  z.t3.end(own);
  await z.tick();
  z.t3.say(CHIEF, other, "Only in T3 too.");
  z.t3.end(other);
  await z.tick();
  await z.tick();
  assert.deepEqual(z.texts(), ["Background, part one.\n\nBackground, part two."]);
});

test("a message sent while T3 is away waits, on disk, and goes out once when it is back", async t => {
  const z = await zeus(t);
  z.t3.down = true;
  z.post("Water the garden");
  assert.match(fs.readFileSync(path.join(z.dir, "state.json"), "utf8"), /Water the garden/, "saved before it is accepted");
  await z.idle();
  assert.deepEqual(z.list().map(m => [m.content, m.deliveryStatus]), [["Water the garden", "waiting"]]);
  z.t3.down = false;
  z.service.sendWaiting();
  await until(() => lastRun(z));
  z.t3.say(CHIEF, lastRun(z), "Done.");
  z.t3.end(lastRun(z));
  await z.idle();
  assert.deepEqual(z.texts(), ["Water the garden", "Done."]);
  assert.equal(z.t3.thread(CHIEF).runs.length, 1);
});

test("an end-of-day wrap-up that Zeus did not see end still gets its card", async t => {
  let z = await zeus(t);
  z.service.maxTurnMs = 50;
  void z.service.runEndOfDayWrapUp().catch(() => {});
  await until(() => z.list().some(m => m.late));
  z = await restart(t, z);
  z.t3.say(CHIEF, lastRun(z), "Good day's work.");
  z.t3.end(lastRun(z));
  await z.tick();
  const got = z.list().filter(m => /Good day's work/.test(m.content));
  assert.equal(got.length, 1);
  assert.match(got[0].cards?.find(c => c.kind === "morning_brief")?.title ?? "", /^Evening summary/);
  assert.ok(z.store.getState().settings.lastEodWrapDate);
});

test("a photo that cannot be handed to T3: the message waits while T3 is away, and otherwise says what was left out", async t => {
  const z = await zeus(t), file = z.store.saveUpload({ name: "beans.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) });
  let why = new TypeError("fetch failed");
  z.service.client.uploadAttachmentToT3 = async () => { throw why; };
  z.post("Look", "everything", { attachments: [file] });
  await until(() => z.list()[0]?.deliveryStatus === "waiting");
  assert.equal(z.t3.thread(CHIEF).runs.length, 0, "not sent without the photo");
  why = new Error("too large");
  z.service.sendWaiting();
  await until(() => lastRun(z));
  z.t3.say(CHIEF, lastRun(z), "No photo here.");
  z.t3.end(lastRun(z));
  await z.idle();
  assert.ok(z.texts().some(x => /“beans\.png” could not be handed to T3 Code, so I have not seen it/.test(x)), z.texts().join(" | "));
});
