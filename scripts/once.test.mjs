// What the user sends or allows happens once: not twice after a lost answer, and not silently never.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { AuthManager } from "../server/src/security.ts";
import { createApiRouter } from "../server/src/routes/api.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService, extractNextStreamableVoiceChunk } from "../server/src/duet/service.ts";
import { splitIntoSpeechChunks } from "../web/src/voiceAudio.ts";
import { T3McpClient, T3McpError } from "../server/src/t3/mcpClient.ts";

/** T3 as far as this needs it. `t3.lose` makes the next answers get lost although the call worked. */
function desk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-once-"));
  const t3 = { items: [], schedules: [], calls: [], lose: 0, away: false, uploads: "ok" };
  let store, service;
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  const lost = () => new TypeError("fetch failed");
  client.callTool = async (name, args) => {
    if (t3.away) throw lost();
    t3.calls.push([name, args]);
    if (name === "t3_thread_send") t3.items.push({ position: t3.items.length + 1, itemId: "m" + t3.items.length, role: "user", type: "user_message", text: args.message, createdAt: new Date().toISOString(), messageId: `message:mcp:client:thread-send:${args.clientRequestId}` });
    if (name === "schedule_task") t3.schedules.push({ id: "s" + t3.schedules.length, title: args.title, prompt: args.prompt, schedule: args.schedule });
    if (name === "t3_thread_send" || name === "schedule_task") { if (t3.lose-- > 0) throw lost(); return { threadId: args.threadId, runId: "r1" }; }
    if (name === "list_scheduled_tasks") return { tasks: t3.schedules, scheduledTasks: t3.schedules };
    if (name === "t3_pending_request") return { requests: [] };
    if (name === "t3_thread_read") return { thread: { threadId: args.threadId, status: "idle", itemCount: t3.items.length }, recentRuns: [], items: t3.items, nextPosition: t3.items.length, hasMore: false };
    return {};
  };
  const open = () => {
    store = new DuetStore(dir); service = new DuetService(store);
    Object.assign(service, { client, refreshAfterChange: async () => {}, assertNoOpenCard: async () => {}, threads: [{ threadId: "garden", title: "Garden", status: "idle", projectId: null }] });
  };
  open();
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return {
    dir, t3, get store() { return store; }, get service() { return service; }, restart: () => { store.flush(); open(); },
    count: (name) => t3.calls.filter(([n]) => n === name).length,
    reply: async (...blocks) => {
      const out = await service.processStructuredOutputs("everything", "Here.\n\n" + blocks.map((b) => "```duet-approval\n" + JSON.stringify(b) + "\n```").join("\n\n"));
      store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: out.cleanText, cards: out.cards });
      return out;
    },
  };
}
const water = { actionType: "send_message", title: "Garden", summary: "Tell the garden session to water", payload: { threadId: "garden", message: "Water the beans" } };
const daily = { actionType: "schedule_task", title: "Watering", summary: "Water every day", payload: { title: "Watering", prompt: "Water the beans", schedule: { type: "fixed_time", timeOfDay: "9:05", weekdays: [1, 2, 3, 4, 5] } } };

test("Allow once whose answer got lost: the message is in the session once, and the card says it went", async (t) => {
  const z = desk(t), { cards: [card] } = await z.reply(water);
  z.t3.lose = 1;
  const done = await z.service.resolveCard({ cardId: card.id, decision: "allow_once" });
  assert.equal(done.status, "approved");
  assert.equal(z.count("t3_thread_send"), 1);
});

test("Allow once tapped again after a restart in the middle does not send or schedule a second time", async (t) => {
  const z = desk(t), { cards } = await z.reply(water, daily);
  for (const card of cards) {
    // T3 did it, and Zeus stopped before it could write that down.
    const left = z.service.resolveCard({ cardId: card.id, decision: "allow_once" });
    await left;
    const kept = z.store.findCard(card.id).card;
    kept.status = "pending";
  }
  z.restart();
  for (const card of cards) await z.service.resolveCard({ cardId: card.id, decision: "allow_once" });
  assert.equal(z.t3.items.length, 1);
  assert.equal(z.t3.schedules.length, 1);
});

test("a schedule says when it runs, and one without a time or a task is never made up", async (t) => {
  const z = desk(t);
  const { cards: [card] } = await z.reply(daily);
  assert.match(card.body, /Every weekday at 09:05/);
  await z.service.resolveCard({ cardId: card.id, decision: "allow_once" });
  assert.deepEqual(z.t3.schedules[0].schedule, { type: "fixed_time", timeOfDay: "09:05", weekdays: [1, 2, 3, 4, 5] });
  for (const payload of [{ prompt: "Water" }, { schedule: daily.payload.schedule }, { prompt: "Water", schedule: { type: "fixed_time", timeOfDay: "25:00" } }, { prompt: "Water", schedule: "every day" }]) {
    const { cards, cleanText } = await z.reply({ ...daily, payload });
    assert.deepEqual(cards, []);
    assert.match(cleanText, /Not saved:.*Water every day/);
  }
  assert.equal(z.t3.schedules.length, 1);
});

test("a yes to something only Zeus itself can do reaches Zeus", async (t) => {
  const z = desk(t), said = [];
  z.service.postChatMessage = async (m) => { said.push(m.content); return {}; };
  const { cards: [card] } = await z.reply({ actionType: "custom", title: "Plan", summary: "Use the blue plan", payload: {} });
  await z.service.resolveCard({ cardId: card.id, decision: "allow_once" });
  assert.deepEqual(said, ["Approved: Use the blue plan"]);
});

test("a message to a session arrives once, however often the phone asks", async (t) => {
  const z = desk(t);
  z.t3.lose = 1;
  await z.service.sendToSession("garden", "Water the beans", false, undefined, "send-12345678");
  await z.service.sendToSession("garden", "Water the beans", false, undefined, "send-12345678", true);
  z.restart();
  await z.service.sendToSession("garden", "Water the beans", false, undefined, "send-12345678", true);
  assert.equal(z.t3.items.length, 1);
  await z.service.sendToSession("garden", "Water the beans", false, undefined, "send-87654321");
  assert.equal(z.t3.items.length, 2, "the same words sent on purpose are a new message");
});

test("a session message with a file Zeus cannot hand over is not sent without it", async (t) => {
  const z = desk(t), file = z.service.saveUpload({ name: "beans.txt", mimeType: "text/plain", buffer: Buffer.from("beans") });
  z.service.client.uploadAttachmentToT3 = async () => { throw new Error("no room"); };
  await assert.rejects(z.service.sendToSession("garden", "Look at this", false, [file], "send-12345678"), /“beans\.txt” could not be handed to T3 Code/);
  assert.equal(z.t3.items.length, 0);
});

test("a thumb while T3 is away is not shown as answered, and says so", async (t) => {
  const z = desk(t);
  const msg = z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Shall I start on the beans?" });
  z.service.answerDelayMs = 1;
  z.service.connectionError = "it cannot be reached";
  z.service.react(msg.id, "👍", true);
  for (let i = 0; i < 200 && !["failed", "sent"].includes(msg.reactionAnswer?.state); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(msg.reactionAnswer.state, "failed");
  assert.match(msg.reactionAnswer.note, /cannot be reached.*not sent/);
});

test("a brief asked for just before a restart is made after it, an old one is not", async (t) => {
  const z = desk(t);
  let made = 0;
  for (const [ago, want] of [[60_000, 1], [3_600_000, 1]]) {
    z.store.updateSettings({ briefAskedAt: new Date(Date.now() - ago).toISOString() });
    z.restart();
    z.service.runMorningBrief = async () => { made++; };
    z.service.checkMorningBrief({ ...z.store.getState().settings, morningBriefEnabled: false }, "2026-12-24", 0, Date.now());
    assert.equal(made, want);
  }
});

test("saving over a document that changed meanwhile keeps the other text as a version", async (t) => {
  const z = desk(t), art = z.store.createArtifact({ title: "Plan", type: "doc", content: "One", summary: "", pinnedToSidebar: false });
  const auth = new AuthManager(z.dir), app = express();
  auth.isAuthenticated = () => true;
  app.use(express.json());
  app.use("/api", createApiRouter(z.service, auth));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const site = `http://127.0.0.1:${server.address().port}/api`;
  const headers = { "content-type": "application/json" };
  const send = async (method, at, body) => { const r = await fetch(site + at, { method, headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const began = art.updatedAt;
  await new Promise((r) => setTimeout(r, 5));
  await send("PATCH", `/artifacts/${art.id}`, { content: "Two, from the laptop", began });
  await send("PATCH", `/artifacts/${art.id}`, { content: "Three, from the phone", began });
  const now = z.store.getState().artifacts.find((a) => a.id === art.id);
  assert.equal(now.content, "Three, from the phone");
  assert.deepEqual(now.versions.map((v) => v.content).sort(), ["One", "Two, from the laptop"]);

  // Tasks: nothing newer is written over unseen, and nothing is cut without a word.
  const long = await send("POST", "/loops", { title: "x".repeat(201) });
  assert.match(long.body.error, /up to 200/);
  const { body: { loop } } = await send("POST", "/loops", { title: "Beans", notes: "Old" });
  await send("PATCH", `/loops/${loop.id}`, { notes: "From the laptop" });
  const clash = await send("PATCH", `/loops/${loop.id}`, { notes: "From the phone", was: { notes: "Old" } });
  assert.match(clash.body.error, /changed meanwhile to “From the laptop”/);
  await send("PATCH", `/loops/${loop.id}`, { notes: "From the phone", was: { notes: "From the laptop" } });
  assert.equal(z.store.getState().loops.find((l) => l.id === loop.id).notes, "From the phone");
});

test("speech does not pause inside a number, a file name, a time or a list number", () => {
  const all = (text) => { const out = []; for (let at = 0, next; (next = extractNextStreamableVoiceChunk(text, at, false)); at = next.nextOffset) out.push(next.chunk); return out; };
  assert.deepEqual(all("Open app.tsx at 9 a.m. tomorrow. Then ask Dr. Bean, i.e. the boss. "), ["Open app.tsx at 9 a.m. tomorrow.", "Then ask Dr. Bean, i.e. the boss."]);
  assert.deepEqual(all("We meet at 9 a.m. The shop is in the U.S. mail. "), ["We meet at 9 a.m.", "The shop is in the U.S. mail."]);
  assert.deepEqual(all("1. Water the beans.\n2. Feed the cat.\n"), ["1. Water the beans.", "2. Feed the cat."]);
  assert.deepEqual(all("Is it done? No. Not yet. "), ["Is it done?", "No.", "Not yet."]);
  const whole = "Version 20.1 of app.tsx is out today, e.g. for the phone. Three and a half is 3.5 and that is fine.";
  assert.deepEqual(splitIntoSpeechChunks(whole), ["Version 20.1 of app.tsx is out today, e.g. for the phone.", "Three and a half is 3.5 and that is fine."]);
  assert.equal(splitIntoSpeechChunks(whole).join(" "), whole);
});

test("a photo sent with the same words as an earlier one is not taken for that one", async (t) => {
  const z = desk(t), files = ["a", "b"].map((n) => z.service.saveUpload({ name: n + ".txt", mimeType: "text/plain", buffer: Buffer.from(n) }));
  const wire = (fail = "") => {
    z.service.client.uploadAttachmentToT3 = async (_, f) => ({ ...f, id: "t3_" + f.name });
    z.service.client.sendThreadAttachments = async (threadId, atts, message = "") => {
      if (fail === "before") throw new TypeError("fetch failed");
      z.t3.items.push({ position: z.t3.items.length + 1, itemId: "f" + z.t3.items.length, role: "user", type: "user_message", text: message, createdAt: new Date().toISOString(), files: atts.map((a) => a.name) });
      if (fail === "after") throw new TypeError("fetch failed");
      return { threadId };
    };
  };
  const names = () => z.t3.items.map((i) => i.files[0]);
  wire(); await z.service.sendToSession("garden", "What about this?", false, [files[0]], "photo-1111111");
  wire("before"); await assert.rejects(z.service.sendToSession("garden", "What about this?", false, [files[1]], "photo-2222222"));
  z.restart(); wire(); await z.service.sendToSession("garden", "What about this?", false, [files[1]], "photo-2222222", true);
  assert.deepEqual(names(), ["a.txt", "b.txt"]);
  // T3 had it, and only the answer got lost: then it is not sent again, also after a restart.
  wire("after"); await z.service.sendToSession("garden", "", false, [files[0]], "photo-3333333");
  z.restart(); wire(); await z.service.sendToSession("garden", "", false, [files[0]], "photo-3333333", true);
  assert.deepEqual(names(), ["a.txt", "b.txt", "a.txt"]);
});

test("a yes to something Zeus itself must do settles the card at once, and is told once also after a restart", async (t) => {
  const z = desk(t), told = [];
  const slow = () => { z.service.postChatMessage = (m) => { told.push(m.clientId); z.store.addMessage({ channelId: "everything", role: "user", source: "chat", content: m.content, clientId: m.clientId }); return new Promise(() => {}); }; };
  slow();
  const { cards: [card] } = await z.reply({ actionType: "custom", title: "Seeds", summary: "Order seeds", payload: {} });
  const done = await Promise.race([z.service.resolveCard({ cardId: card.id, decision: "allow_once" }), new Promise((r) => setTimeout(r, 1000))]);
  assert.equal(done?.status, "approved");
  // Zeus stopped before it could write down that the card is settled.
  z.store.findCard(card.id).card.status = "pending";
  z.restart(); slow();
  await z.service.resolveCard({ cardId: card.id, decision: "allow_once" });
  assert.equal(told.length, 1);
});

test("an action a rule runs by itself can be tried again when it did not work", async (t) => {
  const z = desk(t);
  z.store.addRule({ name: "Send", description: "", actionType: "send_message", mode: "auto_allow", enabled: true });
  const real = z.service.client.sendMessage;
  z.service.client.sendMessage = async () => { throw new TypeError("fetch failed"); };
  const { cards: [card] } = await z.reply(water);
  assert.equal(card.status, "pending");
  assert.match(card.body, /did not confirm it, so it may already have been done/);
  assert.doesNotMatch(card.subtitle, /Auto-allowed/, "nothing was allowed yet");
  z.service.client.sendMessage = real;
  assert.equal((await z.service.resolveCard({ cardId: card.id, decision: "allow_once" })).status, "approved");
  assert.equal(z.t3.items.length, 1);
});

test("an answer T3 got but never confirmed is not called unsent, and goes once", async (t) => {
  const z = desk(t);
  z.service.connectionError = null;
  const ask = (id) => { z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "", cards: [{ id, kind: "t3_question", title: "Garden asks", body: "", status: "pending", wait: "reply", threadId: "garden", requestId: id, questions: [{ id: "reply", question: "Which door?" }], metadata: { run: null }, createdAt: new Date().toISOString() }] }); return z.store.findCard(id).card; };
  const one = ask("card_one"); z.t3.lose = 1;
  await z.service.resolveCard({ cardId: one.id, decision: "respond", answers: { reply: "Blue door" } });
  assert.match(one.body, /Answered from Zeus/);
  assert.equal(z.t3.items.length, 1);
  // Now T3 stays away for longer than Zeus asks.
  const two = ask("card_two"), read = z.service.readTail; z.t3.lose = 1;
  z.service.readTail = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(z.service.resolveCard({ cardId: two.id, decision: "respond", answers: { reply: "Red door" } }), /did not confirm/);
  assert.equal(two.metadata.unsure, true);
  z.service.readTail = read;
  await z.service.closeMovedOnReplies(z.service.client, [{ threadId: "garden", latestRunId: "r2" }]);
  assert.match(two.body, /Answered from Zeus/);
  assert.equal(two.metadata.arrived, true);
  assert.equal(z.t3.items.length, 2);
});

test("a brief that was written just before a restart is not written again", (t) => {
  const z = desk(t), at = Date.now() - 60_000;
  let made = 0;
  z.store.updateSettings({ briefAskedAt: new Date(at).toISOString() });
  z.store.getState().replies = { zeus: { from: 0, turns: [{ key: "k", base: 0, channelId: "everything", at: at + 5000, brief: true, done: true }] } };
  z.restart();
  z.service.runMorningBrief = async () => { made++; };
  z.service.checkMorningBrief({ ...z.store.getState().settings, morningBriefEnabled: false }, "2026-12-24", 0, Date.now());
  assert.equal(made, 0);
});

test("a changed answer is not taken for the one that arrived before it", async (t) => {
  for (const moved of [false, true]) {
    const z = desk(t); z.service.connectionError = null;
    const id = "card_door", read = z.service.readTail;
    z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "", cards: [{ id, kind: "t3_question", title: "Garden asks", body: "", status: "pending", wait: "reply", threadId: "garden", requestId: "q", questions: [{ id: "reply", question: "Which door?" }], metadata: { run: null }, createdAt: new Date().toISOString() }] });
    const card = z.store.findCard(id).card, say = (reply) => z.service.resolveCard({ cardId: id, decision: "respond", answers: { reply } });
    z.t3.lose = 1;
    z.service.readTail = async () => { throw new TypeError("fetch failed"); };
    await assert.rejects(say("Red door"), /did not confirm/);
    z.service.readTail = read;
    if (moved) { const real = z.service.client.readThread.bind(z.service.client); z.service.client.readThread = async (...a) => { const r = await real(...a); r.thread.latestRunId = "r2"; return r; }; }
    await assert.rejects(say("Green door"), /earlier answer had arrived, so this one was not sent/);
    assert.deepEqual(z.t3.items.map((i) => i.text), ["Red door"]);
    assert.deepEqual([card.status, card.metadata.other], ["resolved", true]);
    assert.doesNotMatch(JSON.stringify(card), /Red door|Green door/, "answers are not kept on the card");
  }
});

test("a wrap-up asked for just before a restart is made after it, one that was written is not", (t) => {
  const z = desk(t), at = Date.now() - 60_000;
  let made = 0;
  for (const [turns, want] of [[[], 1], [[{ key: "k", base: 0, channelId: "everything", at: at + 5000, wrap: true, done: true }], 1]]) {
    z.store.updateSettings({ morningBriefEnabled: false, eodWrapEnabled: false, proactiveCheckInEnabled: false, eodAskedAt: new Date(at).toISOString() });
    z.store.getState().replies = { zeus: { from: 0, turns } };
    z.restart();
    z.service.runEndOfDayWrapUp = async () => { made++; };
    void z.service.checkScheduledProactiveJobs();
    assert.equal(made, want);
    assert.equal(z.store.getState().settings.eodAskedAt, null);
  }
});

test("a form sent again after a restart is not carried out a second time", async (t) => {
  const z = desk(t), add = () => z.service.once("form-12345678", async () => z.store.addMemory({ category: "fact", content: "Beans need water", pinned: false }));
  const first = await add(), n = z.store.getState().memories.length;
  z.restart();
  assert.equal((await add()).id, first.id);
  assert.equal(z.store.getState().memories.length, n);
});

test("what came back into the box but had arrived is known after a reload too, and only that leaves it", async () => {
  const had = globalThis.localStorage, box = new Map();
  globalThis.localStorage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => void box.set(k, String(v)), removeItem: (k) => void box.delete(k) };
  try {
    let n = 0;
    const open = () => import(`../web/src/drafts.ts?page=${++n}`);
    const old = JSON.stringify({ messageId: "a", text: "Beans" }), fresh = JSON.stringify({ messageId: "b", text: "Peas" });
    let page = await open();
    const send = { chat: "Water the beans", "quotes:chat": `[${old}]` };
    for (const [key, text] of Object.entries(send)) { page.setDraft(key, text); page.markUnsure(key, "send-1", text); }
    page = await open();
    for (const [key, text] of Object.entries(send)) assert.equal(page.draftNow(key), text);
    // Another quote was cited meanwhile. The box keeps them in one list.
    page.setDraft("quotes:chat", `[${old},${fresh}]`);
    page = await open();
    assert.equal(page.dropArrived("chat", () => false), false);
    for (const key of Object.keys(send)) assert.equal(page.dropArrived(key, (id) => id === "send-1"), true, key);
    page = await open();
    assert.deepEqual([page.draftNow("chat"), page.draftNow("quotes:chat")], ["", `[${fresh}]`]);
  } finally { globalThis.localStorage = had; }
});
