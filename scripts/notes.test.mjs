// Notes: one current answer per subject, ended ones out of sight but findable, nothing left out in silence. All data is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { AuthManager } from "../server/src/security.ts";
import { createApiRouter } from "../server/src/routes/api.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { channelItems, CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { findNotes, noteLines, PREFERENCE_CHARS, PREFERENCES_IN_CALL, PREFERENCES_SHOWN, subjectKey } from "../server/src/duet/notes.ts";
import { parkedNotes } from "../server/src/duet/proactiveRules.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const block = (body) => "```duet-memory\n" + (typeof body === "string" ? body : JSON.stringify(body)) + "\n```";

function zeus(t, { empty = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-notes-")), store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  if (empty) store.getState().memories.length = 0;
  const notes = () => store.getState().memories, active = () => notes().filter((m) => !m.endedAt);
  return { dir, store, service, notes, active, by: (content) => notes().find((m) => m.content === content),
    says: (body, channelId = "everything", turn) => service.processStructuredOutputs(channelId, block(body), null, null, turn),
    see: (mode = "chat", channelId = "everything", extra = {}) => {
      const s = store.getState();
      return new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", channel: s.channels.find((c) => c.id === channelId), userMessage: "Hi", projects: [], threads: [],
        rules: [], channelMessages: [], ...channelItems(channelId, s.memories, [], s.channels), lookup: 'node "lookup.js" "data"', ...extra }).message;
    },
    lookup: (...args) => { store.flush(); return execFileSync(process.execPath, ["--import", "tsx", path.join(root, "server/src/lookup.ts"), dir, ...args], { encoding: "utf8", cwd: root }); } };
}
const friday = { category: "fact", content: "Deploys happen on Friday", subject: "deploy-day" }, tuesday = { ...friday, content: "Deploys happen on Tuesday" };
/** A note as it is kept. */
const kept = (n, extra = {}) => ({ id: `mem_${n}`, category: "fact", content: `Fact number ${n}`, createdAt: "2026-12-10T12:00:00.000Z", ...extra });

test("replacing a note ends the old one, links the two and keeps what was not said again", async (t) => {
  const z = zeus(t);
  await z.says({ category: "project", content: "The audio plan uses provider A", subject: "audio-plan", sourceRef: "art_audio" });
  const old = z.notes()[0];
  old.pinned = true;
  await z.says({ content: "The audio plan uses provider B", replaces: old.id });
  const now = z.by("The audio plan uses provider B");
  assert.deepEqual([old.replacedBy, old.endedAt], [now.id, now.createdAt]);
  assert.deepEqual([now.category, now.subject, now.sourceRef, now.pinned, now.endedAt], ["project", "audio-plan", "art_audio", true, undefined]);
  assert.deepEqual(z.active(), [now]);
  await z.says({ content: "No document any more", sourceRef: "", replaces: now.id });
  assert.equal(z.active()[0].sourceRef, undefined);
});

test("two active notes cannot share a subject, whatever its case or spacing, also in one reply", async (t) => {
  const z = zeus(t);
  await z.says([friday, tuesday]);
  assert.deepEqual(z.active().map((m) => m.content), ["Deploys happen on Friday"]);
  for (const subject of ["Deploy Day", "DEPLOY_DAY", " deploy  day ", "deploy–day", "ｄｅｐｌｏｙ day"]) {
    const out = await z.says({ ...tuesday, subject });
    assert.match(out.cleanText, /Not saved:.*Tuesday.*already have one.*Friday/, subject);
    assert.equal(out.saved, false);
  }
  const out = await z.service.processStructuredOutputs("everything", `${block({ content: "One", subject: "x y" })}\nAnd\n${block({ content: "Two", subject: "X-Y" })}`);
  assert.match(out.cleanText, /And[\s\S]*Not saved:.*“Two”/);
  assert.equal(z.active().length, 2);
  await z.says({ ...tuesday, replaces: z.by("Deploys happen on Friday").id });
  assert.deepEqual(z.active().filter((m) => subjectKey(m.subject) === "deployday").map((m) => m.content), ["Deploys happen on Tuesday"]);
  for (const s of ["STRASSE", "STRAẞE"]) assert.equal(subjectKey("Straße"), subjectKey(s)); assert.equal(subjectKey("ΟΣΑ"), subjectKey("ος α"));
  assert.throws(() => z.store.addMemory({ category: "fact", content: "Third", subject: "Deploy day" }), /already an active note/);
});

test("ending works alone, makes no empty note and frees the subject", async (t) => {
  const z = zeus(t);
  await z.says(friday);
  const old = z.notes()[0], out = await z.says({ end: old.id });
  assert.deepEqual([out.saved, out.cleanText, z.notes().length, Boolean(old.endedAt), old.replacedBy], [true, "", 1, true, undefined]);
  await z.says(tuesday);
  assert.deepEqual(z.active().map((m) => m.content), ["Deploys happen on Tuesday"]);
});

test("a wrong change is refused whole, with its reason, and stops no other", async (t) => {
  const z = zeus(t);
  await z.says([friday, { content: "The demo is on January 20", subject: "demo" }, { content: "Gone", subject: "gone" }]);
  const a = z.by("Deploys happen on Friday").id, gone = z.by("Gone").id;
  await z.says({ end: gone });
  const before = structuredClone(z.notes());
  for (const [body, why] of [
    [{ content: "x", replaces: "mem_none" }, /doesn't exist/], [{ content: "x", replaces: gone }, /already ended/], [{ end: gone }, /already ended/],
    [{ content: " ", replaces: a }, /readable words/], [{ content: "x", replaces: 7 }, /doesn't exist/], [{ content: "x", replaces: "" }, /doesn't exist/], [{ content: "x", replaces: a, subject: "Demo" }, /already have one/],
    [{ end: a, replaces: a }, /mixed up/], [{ end: a, content: "x" }, /mixed up/], [{ end: true }, /doesn't exist/],
    [{ content: "x", subject: "  " }, /subject/], [{ content: "x", subject: { a: 1 } }, /subject/], [{ content: "x", sourceRef: ["a"] }, /source/],
  ]) {
    const out = await z.says(body);
    assert.match(out.cleanText, why, JSON.stringify(body));
    assert.equal(out.saved, false);
    assert.deepEqual(z.notes(), before, JSON.stringify(body));
  }
  const out = await z.service.processStructuredOutputs("everything", `Done.\n${block([{ content: "Good one" }, tuesday, { content: {} }, "Good two"])}\n${block("{broken")}\n${block({ text: "Good three" })}\nBye.`);
  assert.deepEqual(z.active().slice(0, 3).map((m) => m.content), ["Good three", "Good two", "Good one"]);
  assert.match(out.cleanText, /Done\.[\s\S]*Bye\.[\s\S]*Tuesday.*readable words.*wrote wrongly/);
});

test("null is the same as left out, a source keeps its spaces, and a channel cannot be chosen", async (t) => {
  const z = zeus(t), a = z.store.createChannel({ name: "alpha" }).id;
  await z.says({ content: "One", subject: null, replaces: null, end: null, sourceRef: "plans/Audio  Plan.md" });
  const one = z.notes()[0];
  assert.deepEqual([one.subject, one.sourceRef], [undefined, "plans/Audio  Plan.md"]);
  assert.match(noteLines(z.notes(), false)[0], /READ plans\/Audio {2}Plan\.md FIRST/);
  assert.match((await z.says({ content: "Only here", replaces: one.id, channelId: a }, a)).cleanText, /can't be for one channel only/);
  assert.deepEqual(z.active(), [one]);
});

test("a note refused first and put right later in the same reply is not reported, nor one that is there already", async (t) => {
  const z = zeus(t);
  await z.says(friday);
  const out = await z.says([tuesday, { ...tuesday, replaces: z.notes()[0].id }, tuesday]);
  assert.deepEqual([out.cleanText, out.saved, z.active().length, z.store.getState().notesRefused ?? []], ["", true, 1, []]);
  assert.match((await z.says({ ...tuesday, sourceRef: "art_1" })).cleanText, /Not saved/);
  // Zeus gets back all it meant to save.
  assert.match(z.store.getState().notesRefused[0].tell, /"sourceRef":"art_1"/);
  // The words are there, but the note that was to go is not gone.
  await z.says({ content: "Other", subject: "other" });
  const failed = await z.says({ ...tuesday, replaces: z.by("Other").id });
  assert.equal(failed.saved, false); assert.match(failed.cleanText, /Not saved/); assert.ok(!z.by("Other").endedAt);
  // Nor when it goes later in the same reply, for something else.
  const mixed = await z.says([{ ...tuesday, replaces: z.by("Other").id }, { content: "Monday", replaces: z.by("Other").id }]);
  assert.match(mixed.cleanText, /Not saved:.*Tuesday/); assert.ok(z.by("Monday") && z.by("Other").endedAt);
});

test("a second writer with an old view cannot fork a note", async (t) => {
  const z = zeus(t);
  await z.says(friday);
  const a = z.notes()[0];
  await z.says({ content: "B", replaces: a.id });
  const b = z.by("B"), was = { ...a };
  await z.says({ content: "C", replaces: a.id });
  await z.says({ end: a.id });
  assert.deepEqual([{ ...a }, z.by("C")], [was, undefined]);
  // Zeus is told what stands there now.
  assert.ok(z.store.getState().notesRefused.every((r) => r.tell.includes(b.id)));
  await z.says({ content: "D", replaces: b.id });
  assert.deepEqual([a.replacedBy, b.replacedBy, z.active().map((m) => m.content)], [b.id, z.by("D").id, ["D"]]);
});

test("subjects count per channel, and a note for everyone counts in all of them", async (t) => {
  const z = zeus(t), a = z.store.createChannel({ name: "alpha" }).id, b = z.store.createChannel({ name: "beta" }).id;
  await z.says(friday, a); await z.says(tuesday, b);
  assert.equal(z.active().length, 2);
  for (const mode of ["chat", "voice"]) {
    assert.match(z.see(mode, a), /on Friday/); assert.doesNotMatch(z.see(mode, a), /on Tuesday/);
    assert.doesNotMatch(z.see(mode), /Deploys happen/);
  }
  assert.match((await z.says({ ...friday, content: "Any day" })).cleanText, /already have one.*in #/);
  const mine = z.by("Deploys happen on Friday");
  for (const from of [b, "everything"]) for (const body of [{ end: mine.id }, { content: "x", replaces: mine.id, channelId: a }]) assert.match((await z.says(body, from)).cleanText, /belongs to #alpha/);
  assert.equal(z.active().length, 2);
  // For everyone first, then from a channel.
  await z.says({ content: "Weigh in pounds", category: "preference", subject: "units" });
  assert.match((await z.says({ end: z.by("Weigh in pounds").id, channelId: a }, a)).cleanText, /not a note of that channel/);
  assert.equal(z.by("Weigh in pounds").endedAt, undefined);
  assert.match((await z.says({ content: "Weigh in stone", subject: "units" }, a)).cleanText, /already have one/);
  await z.says({ content: "Weigh in kilograms", replaces: z.by("Weigh in pounds").id }, a);
  const now = z.by("Weigh in kilograms");
  assert.deepEqual([now.channelId, now.category], [undefined, "preference"]);
  assert.match(z.see("chat", b), /kilograms/); assert.doesNotMatch(z.see("chat", b), /pounds/);
});

test("deleting a channel keeps its notes and makes no two of one subject", async (t) => {
  const z = zeus(t), a = z.store.createChannel({ name: "alpha" }).id, b = z.store.createChannel({ name: "beta" }).id;
  await z.says([friday, { content: "Plain" }, { content: "Was so", subject: "old" }], a); await z.says(tuesday, b);
  await z.says({ end: z.by("Was so").id }, a);
  assert.equal(z.store.deleteChannel(a), true);
  const moved = z.by("Deploys happen on Friday");
  assert.deepEqual([moved.channelId, moved.subject, moved.endedAt], [undefined, "deploy-day (#alpha)", undefined]);
  assert.equal(z.by("Deploys happen on Tuesday").subject, "deploy-day");
  assert.ok(z.by("Was so").endedAt && z.by("Plain"));
});

test("an ended note is out of both packets and everything that looks at notes, and lookup still finds it", async (t) => {
  const z = zeus(t);
  z.store.getState().memories.push(kept("demo", { content: "The demo is on January 20", subject: "demo-date", createdAt: "2027-01-01T12:00:00.000Z" }), kept("hold", { content: "Leave the audio importer on hold.", endedAt: "2027-01-02T12:00:00.000Z" }));
  const RealDate = Date, day8 = Date.parse("2027-01-08T12:00:00.000Z");
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [day8])); } static now() { return day8; } };
  try { await z.says({ content: "The demo is on January 27", replaces: "mem_demo" }); } finally { globalThis.Date = RealDate; }
  const now = z.by("The demo is on January 27");
  for (const mode of ["chat", "voice"]) {
    const text = z.see(mode);
    assert.match(text, new RegExp(`${now.id}, 2027-01-08.*January 27`));
    assert.doesNotMatch(text, /January 20|importer/);
  }
  assert.deepEqual(parkedNotes(z.notes()), []);
  assert.deepEqual(z.service.getSnapshot().memories.map((m) => m.id), [now.id]);
  assert.doesNotMatch(z.service.shadowSystem("everything"), /January 20/);
  z.service.reminders.now = () => Date.parse("2027-01-18T15:00:00.000Z");
  assert.ok(!JSON.stringify(z.service.reminders.plan({ loops: [], memories: z.notes() }).settle("").cards).includes("January 20"));
  const found = z.lookup("notes", "demo-date").trim().split("\n");
  assert.equal(found.length, 2);
  assert.match(found[0], /ACTIVE.*January 27/);
  assert.match(found[1], new RegExp(`ENDED 2027-01-08.*replaced by ${now.id}.*mem_demo, saved 2027-01-01.*January 20`));
  assert.match(z.lookup("notes", "importer hold"), /ENDED 2027-01-02, no longer true, fact, mem_hold/);
  assert.match(z.lookup("notes", "submarine"), /No note found/);
  z.store.deleteMemory(now.id);
  assert.match(z.lookup("notes", "mem_demo"), /deleted since/);
  assert.match(z.lookup("notes"), /^Use:/);
});

test("30 notes: all preferences are there, pinned ones lead, and the last line counts and names the rest", () => {
  const list = [...Array.from({ length: 25 }, (_, i) => kept(i, { subject: `topic-${i}` })), ...Array.from({ length: 4 }, (_, i) => kept(`p${i}`, { category: "preference", content: `Likes\n thing ${i}` })),
    kept("pin", { category: "workflow", pinned: true, content: "Pinned one" }), kept("end", { pinned: true, endedAt: "2026-12-11T00:00:00.000Z" })];
  for (const [voice, room] of [[false, 12], [true, 6]]) {
    const lines = noteLines(list, voice, "LOOK"), last = lines.at(-1);
    assert.match(lines[0], /^- \[workflow, mem_pin, 2026-12-10\] Pinned one$/);
    assert.deepEqual(lines.slice(1, 5).map((l) => l.replace(/^.*\] /, "")), ["Likes thing 0", "Likes thing 1", "Likes thing 2", "Likes thing 3"]);
    assert.equal(lines.length, 4 + room + 1);
    assert.match(last, new RegExp(`^- NOT SHOWN: ${30 - 4 - room} more active notes, about "topic-${room - 1}"`));
    assert.match(last, /"topic-24"/); assert.match(last, /LOOK notes "/); assert.doesNotMatch(last, /preference|topic-0"/);
    assert.match(noteLines(list, voice).at(-1), /can't search/);
  }
  assert.deepEqual(noteLines([], false), []);
});

test("a preference is never cut in silence, at the limit and past it", () => {
  const likes = (n) => Array.from({ length: n }, (_, i) => kept(`p${i}`, { category: "preference", content: `Likes thing ${i}.` }));
  for (const voice of [false, true]) {
    for (const n of [PREFERENCES_SHOWN - 1, PREFERENCES_SHOWN]) assert.ok(noteLines(likes(n), voice, "L").length === n && !noteLines(likes(n), voice, "L").join().includes("NOT SHOWN"));
    const over = noteLines(likes(PREFERENCES_SHOWN + 1), voice, "L");
    assert.equal(over.length, PREFERENCES_SHOWN + 1);
    assert.match(over.at(-1), /1 more active note, about "Likes thing 20\.".*1 of them is a preference.*ask which can go/);
    const max = PREFERENCE_CHARS[voice ? "voice" : "chat"];
    assert.doesNotMatch(noteLines([kept(1, { category: "preference", content: "a".repeat(max) })], voice)[0], /CUT/);
    assert.match(noteLines([kept(1, { category: "preference", content: "a".repeat(max + 5) })], voice, "L")[0], /… \[CUT, 5 more characters, look up: notes mem_1\]/);
  }
  const most = noteLines(likes(PREFERENCES_SHOWN).map((m) => ({ ...m, id: "mem_0123456789ab", content: "a".repeat(900) })), true, "L").join("\n");
  assert.ok(most.length <= PREFERENCES_IN_CALL && !most.includes("NOT SHOWN"), String(most.length));
  // With everything as long as it can be, the rest is named, not dropped.
  const long = noteLines(likes(PREFERENCES_SHOWN).map((m) => ({ ...m, content: "a".repeat(900), subject: `${m.id} `.padEnd(80, "s"), sourceRef: "r".repeat(300) })), true, 'node "C:/some/long/folder/lookup.js" "C:/some/long/folder/data"');
  assert.ok(long.slice(0, -1).join("\n").length <= PREFERENCES_IN_CALL);
  assert.ok(long.join("\n").length <= PREFERENCES_IN_CALL + 1500, String(long.join("\n").length));
  assert.match(long.at(-1), new RegExp(`NOT SHOWN: ${PREFERENCES_SHOWN + 1 - long.length} more.*only ${long.length - 1} fit`));
});

test("a note with a source says to read it first, and both prompts say to check what can change", async (t) => {
  const z = zeus(t);
  await z.says({ content: "The audio plan uses provider A", subject: "audio-plan", sourceRef: "art_audio" });
  await z.says({ content: "The audio plan changed, see the document", replaces: z.notes()[0].id });
  for (const mode of ["chat", "voice"]) {
    const text = z.see(mode);
    assert.match(text, /READ art_audio FIRST\] The audio plan changed/);
    assert.doesNotMatch(text, /provider A|when tools aren't needed|when you already know the answer/);
    assert.match(text, /only what cannot have changed since\. For a plan, a status/);
    assert.match(text, /haven't checked it since/); assert.match(text, / doc <id>/); assert.match(text, /"replaces"/); assert.match(text, /"end"/);
  }
});

test("a running conversation hears of each change, of the last note going and of one that was left out", () => {
  for (const mode of ["chat", "voice"]) {
    const m = new CoordinatorContextManager(), next = (memories) => m.buildEnvelope({ mode, coordId: "c", channel: { id: "everything", name: "Everything" }, userMessage: "Hi", projects: [], threads: [], rules: [], channelMessages: [], memories, lookup: "L" }).message;
    next([kept(1)]);
    assert.equal(next([kept(1)]), "Hi");
    assert.match(next([kept(2, { content: "Fact number 1", sourceRef: "art_1" })]), /Updated memory[\s\S]*mem_2.*READ art_1 FIRST/);
    const gone = next([]);
    assert.match(gone, /Updated memory:\n- No active notes/);
    // It never reached T3, so it is still news.
    m.notSent("c");
    assert.equal(next([]), gone);
    assert.equal(next([]), "Hi");
    const many = Array.from({ length: 20 }, (_, i) => kept(i));
    next(many);
    assert.match(next(many.slice(0, 19)), /NOT SHOWN/);
    // One that is only counted gives way to another that reads the same in the list.
    assert.match(next([...many.slice(0, 18), kept(99, { content: many[18].content })]), /Updated memory/);
    // Started again in a thread that may still hold old notes.
    assert.match(new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", channel: { id: "everything", name: "Everything" }, userMessage: "Hi", projects: [], threads: [], rules: [], channelMessages: [], memories: [] }).message, /Memory \(in place of any earlier list\):\n- No active notes/);
  }
});

/** Zeus on a pretend T3 that answers with these replies, one per turn. */
function talking(t, replies) {
  const z = zeus(t), id = "thread_zeus", sent = [], items = [];
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  client.callTool = async (name, args) => {
    const runId = `run${sent.length}`;
    if (name === "t3_thread_send") {
      sent.push(args.message);
      const now = `run${sent.length}`;
      for (const [type, role, text] of [["user_message", "user", args.message], ...[replies[sent.length - 1]].flat().flatMap((words, i) => [...(i ? [["dynamic_tool", undefined, "Looked"]] : []), ["assistant_message", "assistant", words]])]) items.push({ position: items.length, itemId: `i${items.length}`, sourceThreadId: id, runId: now, type, role, status: "completed", text });
      return { threadId: id, runId: now, delivery: "started" };
    }
    const page = items.filter((i) => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: id, status: "completed", itemCount: items.length, latestRunId: runId }, recentRuns: [{ runId, status: "completed" }], items: page, nextPosition: items.length - 1, hasMore: false };
  };
  const spoken = [];
  z.service.events.on("event", (e) => { if (e.type === "voice_sentence") spoken.push(e.payload.text); });
  Object.assign(z.service, { client, ensureCoordinatorThread: async () => id, ensureVoiceCoordinatorThread: async () => id, syncFromT3: async () => {}, collectReplies: async () => {}, capabilities: [],
    speak: async () => ({ buffer: Buffer.alloc(1), mimeType: "audio/mpeg" }) });
  return { ...z, sent, spoken, ask: (content, source = "chat", extra = {}) => z.service.sendChatMessage({ channelId: "everything", content, source, ...extra }) };
}

test("the Zeus that was refused is told in its next turn how to put it right, once", async (t) => {
  const z = talking(t, [`Noted.\n${block(tuesday)}`, "Yes.", "Fine."]);
  await z.says(friday);
  const reply = await z.ask("Deploys are on Tuesday now");
  assert.match(reply.content, /Not saved:.*Tuesday/);
  assert.doesNotMatch(reply.content, /mem_/);
  await z.ask("Yes, correct it");
  const [, second] = z.sent;
  assert.match(second, /NOT SAVED from your earlier reply/);
  assert.ok(second.includes(`"replaces":"${z.notes()[0].id}"`) && second.includes("Deploys happen on Tuesday") && second.includes("Deploys happen on Friday"));
  await z.ask("Thanks");
  assert.doesNotMatch(z.sent[2], /NOT SAVED/);
});

test("only the user's next message to that Zeus in that channel brings the refusal, with what has changed since", async (t) => {
  const z = talking(t, [`Noted.\n${block(tuesday)}`, "Yes.", "Yes.", "Yes.", "Yes."]), other = z.store.createChannel({ name: "beta" }).id;
  await z.says(friday);
  await z.ask("Deploys are on Tuesday now");
  await z.ask("Hello", "chat", { channelId: other });
  await z.ask("Hello", "voice");
  await z.ask("Check in", "checkin", { skipUserEcho: true });
  for (const text of z.sent.slice(1)) assert.doesNotMatch(text, /NOT SAVED/);
  await z.says({ content: "Deploys happen on Monday", replaces: z.by("Deploys happen on Friday").id });
  await z.ask("And?");
  assert.match(z.sent[4], new RegExp(`NOT SAVED[\\s\\S]*SINCE THEN ${z.by("Deploys happen on Friday").id} has ended\\. Active on that subject now: ${z.by("Deploys happen on Monday").id}`));
});

test("a call's reply that writes a note before it looks something up still saves it, once", async (t) => {
  const z = talking(t, [[`Let me check.\n\n${block({ content: "Likes tea" })}`, "All good."]]);
  await z.ask("I like tea. How is it going?", "voice");
  assert.deepEqual(z.notes().map((m) => m.content), ["Likes tea"]);
  assert.doesNotMatch(z.spoken.join(" "), /duet-|content/);
});

test("in a call a refusal is said aloud once, before the written part, and the call's Zeus is told", async (t) => {
  const z = talking(t, [`I've saved that.\n\n${block(tuesday)}\n\`\`\`duet-detail\nThe long written part.\n\`\`\``, "Sure."]);
  await z.says(friday);
  await z.ask("Deploys are on Tuesday now", "voice");
  const said = z.spoken.join(" ");
  assert.equal(said.match(/Not saved/g)?.length, 1, said);
  assert.doesNotMatch(said, /mem_|duet-|written part|"content"/);
  await z.ask("Fix it", "voice");
  assert.match(z.sent[1], /NOT SAVED from your earlier reply/);
});

test("a refusal outlives a restart, and a reply carried out again changes no note but still says what was refused", async (t) => {
  const z = zeus(t), turn = { key: "req1", base: 3, channelId: "everything", at: 0, source: "chat" };
  await z.says(friday);
  const body = [{ content: "New" }, tuesday];
  await z.says(body, "everything", turn);
  const before = structuredClone(z.notes());
  const again = await z.says(body, "everything", { ...turn, acting: true });
  assert.deepEqual(z.notes(), before);
  assert.match(again.cleanText, /Not saved:.*Tuesday/);
  // The same when it stopped before any action had begun.
  const { acting: _, ...early } = turn;
  assert.match((await z.says(body, "everything", early)).cleanText, /Not saved:.*Tuesday/);
  assert.deepEqual(z.notes(), before);
  z.store.flush();
  assert.equal(new DuetStore(z.dir).getState().notesRefused.length, 1);
});

test("notes from before load unchanged, and a replacement survives a restart, the spare copy and an older build", async (t) => {
  const z = zeus(t, { empty: false }), file = path.join(z.dir, "state.json");
  z.store.getState().memories.push(kept("old"), kept("old2", { category: "preference", pinned: true, channelId: "ch" }));
  z.store.flush();
  const was = JSON.parse(fs.readFileSync(file, "utf8")).memories;
  assert.deepEqual(new DuetStore(z.dir).getState().memories, was);
  await z.says({ content: "Another without a subject" }); await z.says({ content: "New words", subject: "s", sourceRef: "art_1", replaces: "mem_old" });
  z.store.flush();
  const saved = structuredClone(z.notes());
  // What 21.28 does with each note when it loads: everything but the words is passed on as it is.
  const older = JSON.parse(fs.readFileSync(file, "utf8"));
  older.memories = older.memories.filter((m) => m && typeof m === "object").map((m) => ({ ...m, content: String(m.content) }));
  fs.writeFileSync(file, JSON.stringify(older));
  const next = new DuetStore(z.dir);
  assert.deepEqual(next.getState().memories, saved);
  next.updateSettings({}); next.flush(); next.updateSettings({}); next.flush();
  fs.writeFileSync(file, "{broken");
  assert.deepEqual(new DuetStore(z.dir).getState().memories, saved);
});

test("the form for a note takes no fields it cannot honour, and a form sent again brings no ended note back", async (t) => {
  const z = zeus(t), auth = new AuthManager(z.dir), app = express();
  app.use(express.json()); app.use("/api", createApiRouter(z.service, auth)); app.use((err, _q, res, _n) => res.status(400).json({ error: err.message }));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  t.after(() => server.close());
  const post = async (body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/memories`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth.getActiveToken()}` }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  for (const extra of [{ subject: "deploy-day" }, { endedAt: "2020-01-01" }, { replacedBy: "mem_1" }]) assert.match((await post({ content: "x", ...extra })).error, /can't have/);
  assert.equal(z.notes().length, 0);
  const form = { content: "Beans need water", formId: "form_note_001" }, made = await post(form);
  assert.equal(made.status, 200);
  await z.says({ content: "Beans need a lot of water", replaces: made.memory.id });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await post(form)).snapshot.memories.map((m) => m.content), ["Beans need a lot of water"]);
    z.service.forms.clear();
  }
  assert.equal(z.notes().length, 2);
});

test("lookup finds a note by any of its words and says which channel it is in", () => {
  const notes = [kept(1, { subject: "voice-plan", channelId: "ch" }), kept(2, { content: "Café launch in spring" }), kept(3)];
  for (const words of ["Voice Plan", "voice-plan", "VOICE"]) assert.match(findNotes(notes, words, () => "garden"), /^- \[ACTIVE, fact, mem_1, saved 2026-12-10, #garden, subject: voice-plan\]/);
  assert.match(findNotes(notes, "café", String), /mem_2/);
  const many = [...Array.from({ length: 30 }, (_, i) => kept(i, { content: `The demo room ${i}` })), kept("old", { subject: "demo-date", content: "January 20", endedAt: "2026-12-12T12:00:00.000Z" })];
  assert.match(findNotes(many, "demo date", String), /^- \[ENDED 2026-12-12.*January 20/);
  assert.match(findNotes(many, "DemoDate", String), /January 20/);
  const all = findNotes(many, "demo", String);
  for (const m of many) assert.match(all, new RegExp(`\\b${m.id}\\b`));
  const long = kept("long", { category: "preference", content: `${"word ".repeat(600)}except on Sunday` });
  assert.match(findNotes([long], "mem_long", String), /except on Sunday$/);
});
