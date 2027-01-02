// Second independent check of docs/answered-questions.md. Each test states the behaviour the checker believes is right. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { SessionPush } from "../server/src/duet/push.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { askedInReply } from "../server/src/duet/waits.ts";
import { DuetStore } from "../server/src/store/db.ts";


const part = q => `### Part\n\nQuestion: ${q}\nMethod: Read the code and timed it.\nResult: It holds for all twelve samples; the spread was small and the slow path is only used at night. The numbers are in the table in the notes.\n`;
const REPORT = "# Findings\n\nI measured each part of the planner.\n\n" + ["Does the cache survive a reload?", "How long does a full sync take?", "Is the sort stable for equal dates?", "Does the export keep the accents?"].map(part).join("\n") + "\n" + "The remaining parts behave as the notes describe, and nothing in the logs points at another cause. ".repeat(9);
const WAITS = [
  "I'm drawing up the rota. Tell me if a driver ever works Sundays.",
  "I assumed one invoice per month. Tell me if the supplier ever bills twice.",
  "The form has one address field. Tell me if a member ever has two addresses.",
  "The work cannot go on without a second sample. If it happens again, tell me the time.",
  "Done.\n\nStill open:\n- The old parser or the new one (not measured).",
  "Done.\n\nStill open: gravel or bark has not been tried.",
  "Done.\n\nStill open:\n- Cron or a timer (only tried cron).",
  "Done.\n\nStill open:\n- Whether the licence holds for two servers is unconfirmed.",
  "Done.\n\nStill open:\n- Whether the landlord holds the phone contract is unconfirmed.",
  "Done.\n\nStill open:\n- Whether the office works Fridays is not confirmed, and the calls script needs it.",
  "Two routes: rewrite the sync, or patch it. Nothing more is needed until you choose. Say the word if you want me to do either.",
  "Nothing more is needed in the code. The site is unprotected though, and I could put a login in front. Say the word if you want me to do that.",
  "Nothing more is needed today. I can share the folder with Ben. Say the word if you want me to do that.",
  "Nothing more is needed for v1. I can rewrite the whole module. Say the word if you want me to do that.",
];
for (const text of WAITS) test("reply waits: " + JSON.stringify(text), () => assert.ok(askedInReply(text)));
const QUIET = [
  "The valve is replaced. Let me know if it ever happens again.", "Fixed. If the gate ever sticks at night, note the weather and tell me the time.",
  "Merged.\n\nStill open:\n- Whether the widget loads on an old tablet is untested.", "Merged.\n\nStill open: the fade was never tested on Android.",
  "The guide is written. Say the word if you want me to write a short version.", "All green. Tell me if you want me to add some examples.",
  "Until it's released, if you start the mower, listen for the click and tell me.",
];
// Reminders show again since the seventh and eighth check (2027-01-01): a step for the user can stand next to one in
// more wordings than a rule can name.
const REMINDER = /sticks at night|^Until/; // Alone beside finished work it makes no card since docs/if-then-cards.md.
for (const text of QUIET) test((REMINDER.test(text) ? "a reminder shows: " : "reply is quiet: ") + JSON.stringify(text), () => assert.equal(askedInReply(text) !== null, REMINDER.test(text)));

/** A T3 stand-in with one session that can run again and again. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-answered-"));
  const thread = { threadId: "work", projectId: "p", title: "Garden planner", link: "https://app.t3.codes/threads/example/work", status: "running",
    latestRunId: "r1", itemCount: 0, updatedAt: "0", createdAt: new Date(Date.now() + 1000).toISOString() };
  const items = [], sent = [], pushes = [], runs = [{ runId: "r1", ordinal: 1, status: "running", startedAt: "x" }];
  const add = item => {
    items.push({ itemId: "i" + items.length, position: items.length, runId: thread.latestRunId, status: "completed", kind: item.type, ...item });
    thread.itemCount = items.length; thread.updatedAt = String(Number(thread.updatedAt) + 1);
  };
  const begin = (text, more = {}) => {
    const n = runs.length + 1;
    runs.unshift({ runId: "r" + n, ordinal: n, status: "running", startedAt: "x" });
    Object.assign(thread, { latestRunId: "r" + n, status: "running" });
    add({ type: "user_message", role: "user", text, createdBy: "agent", creationSource: "mcp", ...more });
  };
  const client = {
    listProjects: async () => [{ id: "p", title: "Project" }], listThreads: async () => [{ ...thread }],
    getCapabilities: async () => [{ models: [] }], readEnvironment: async () => null,
    listEnvironmentLinks: async () => [], listScheduledTasks: async () => [], listPendingRequests: async () => [],
    readThread: async () => ({ thread: { ...thread }, items: [], runs, raw: { thread: {} } }),
    readThreadFromPosition: async (_, opts) => ({ thread: { ...thread }, runs, latestPosition: items.length - 1,
      items: items.filter(i => i.position > (opts.afterPosition ?? -1) && (opts.view === "activity" || /message/.test(i.type))).map(i => ({ ...i })) }),
    sendMessage: async (_, message) => { sent.push(message); begin(message); return { runId: thread.latestRunId }; },
  };
  const open = () => {
    const service = new DuetService(new DuetStore(dir));
    service.client = client;
    service.events.on("event", e => { if (e.type === "call_notice") w.calls.push(e.payload); });
    service.push = new SessionPush(service.store, async (_, body) => { pushes.push(JSON.parse(body)); });
    return service;
  };
  const w = { client, calls: [], dir, thread, items, sent, pushes, runs, add, begin, service: open() };
  w.service.push.subscribe({ endpoint: "https://web.push.apple.com/example", keys: {
    auth: Buffer.alloc(16).toString("base64url"), p256dh: Buffer.alloc(65).toString("base64url") } });
  // Zeus skips a check while another one is under way, such as the one after an answer.
  w.sync = async () => {
    while (w.service.syncInFlight) await new Promise(r => setTimeout(r, 5));
    await w.service.syncFromT3();
  };
  w.restart = () => { w.service.store.flush(); w.service = open(); };
  w.end = async (text, status = "completed") => {
    add({ type: "assistant_message", role: "assistant", text });
    thread.status = runs[0].status = status;
    await w.sync();
    await w.sync();
  };
  w.answer = async reply => {
    await w.service.resolveCard({ cardId: w.pending()[0].id, decision: "respond", answers: { reply } });
    await w.sync();
  };
  w.pending = () => w.service.getSnapshot().pendingCards;
  w.posts = () => w.service.getSnapshot().messagesByChannel.everything.filter(m => m.source === "proactive" && m.cards?.length);
  add({ type: "user_message", role: "user", text: "Plan the garden" });
  t.after(() => { w.service.store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return w;
}

const REVIEW = "Zeus is passing on a separate, automated review of your finished work.\n\n> 1. The sort compares only the month.";
const PRINTER = "Which printer are you using?";

/** Every place says the same: a waiting question, or a finished session. */
function agree(w, waits, call = false) {
  const snap = w.service.getSnapshot(), t = snap.t3.threads[0], last = w.posts().at(-1);
  const told = mode => /Garden planner.*NEEDS INPUT/.test(new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", threads: snap.t3.threads, projects: [],
    memories: [], rules: [], channel: { id: "everything", name: "Everything" }, userMessage: "hi", channelMessages: [] }).message);
  const places = { card: snap.pendingCards.length === 1, flag: Boolean(t.hasPendingRequest), words: Boolean(t.waitingFor), chat: /finished and asks/.test(last.content),
    alert: w.pushes.at(-1)?.title === "A session has a question", chief: told("chat"), chiefVoice: told("voice"),
    ...(call ? { call: /question|ask|answer/i.test(w.calls.at(-1)?.text ?? "") } : {}) };
  assert.deepEqual(places, Object.fromEntries(Object.keys(places).map(k => [k, waits])));
}
/** Asked, answered, and the session went on with it. Then another message starts a run, which ends with `then`. */
async function later(t, first, answer, then, started = REVIEW, more = {}) {
  const w = fixture(t);
  await w.sync();
  await w.end(first);
  assert.equal(w.pending().length, 1, "the first one shows");
  await w.answer(answer);
  await w.end("Good, noted.");
  w.begin(started, more);
  await w.end(then);
  return w;
}
const MINE = { createdBy: "user", creationSource: "web" };


const DONE = "The plan is drawn.\n\n";
// [name, question before, answer, later reply, started]
const DECISIONS = [
  ["new pictures to pick from", "Which cover photo do you like?", "The barn", "The review found that the barn photo is not ours to use. I took six new ones.\n\nWhich cover photo do you like?"],
  ["new designs in a list above it", "Which map style do you like?", "The flat one", "I redrew all three after the review:\n\n- A: shaded hills\n- B: plain lines\n- C: satellite\n\nWhich map style do you like?"],
  ["the earlier choice fell away", "Which header colour do you want?", "Blue", "Blue fails the contrast rule, so it is out.\n\nWhich header colour do you want?"],
  ["the earlier size is not possible", "What paper size do you want?", "A3", "The plotter takes no A3, so I took that out.\n\nWhat paper size do you want?"],
  ["the number no longer fits", "How many chairs do you want in the hall?", "40", "The hall holds 30 at most.\n\nHow many chairs do you want in the hall?"],
  ["the earlier answer turned out wrong", "Which label printer are you using?", "Brother", "No Brother answers on the network.\n\nWhich label printer are you using?"],
  ["a second page", "Do you want the column headings bold?", "No", "The invoice page is built.\n\nDo you want the column headings bold?", "Please build the invoice page."],
  ["another room", "Which wall paint colour do you want?", "White", "The bedroom is measured.\n\nWhich wall paint colour do you want?", "Please do the bedroom."],
  ["another trip", "Which airport hotel do you prefer near the station?", "Ibis", "The Lisbon trip is planned.\n\nWhich airport hotel do you prefer near the station?", "Plan Lisbon."],
  ["another guest list", "How many round tables do you want?", "Six", "The wedding sheet is ready.\n\nHow many round tables do you want?", "Now set up the wedding sheet."],
];
for (const [name, q, answer, then, started] of DECISIONS) test("new decision, same words: " + name, async t => agree(await later(t, DONE + q, answer, then, started), true));
for (const [name, q, answer, then, started] of [
  ["a yes to another step", "Should I send the March invoice?", "Yes", "April is ready.\n\nShould I send the March invoice?"],
  ["another month", "Who waters the tulips in May?", "Ben", "Done.\n\nWho waters the tulips in June?"],
  ["a labelled decision", "Which header colour do you want?", "Blue", "Done.\n\nDecision needed: which header colour do you want?"],
  ["choices under it", "Which header colour do you want?", "Blue", "Done.\n\nWhich header colour do you want?\n\n- teal\n- plum"],
  ["choices in the sentence", "Which header colour do you want?", "Blue", "Done.\n\nWhich header colour do you want, teal or plum?"],
  ["the review speaks of it", "Which header colour do you want?", "Blue", "Done.\n\nWhich header colour do you want?", REVIEW + "\n> 2. The header colour is unreadable."],
  ["an instruction with it", "Which label printer are you using?", "Brother", "Please plug in the printer.\n\nWhich label printer are you using?"],
  ["the user says it changed", "Which label printer are you using?", "Brother", "Noted.\n\nWhich label printer are you using?", "I bought a new label printer"],
]) test("a new question shows: " + name, async t => agree(await later(t, DONE + q, answer, then, started), true));

const steps = (w, n) => { for (let i = 0; i < n; i++) w.add({ type: "tool_call", text: "step " + i }); };
for (const n of [30, 99, 100, 101, 150, 320]) {
  test(`a new question after ${n} steps in one run`, async t => {
    const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
    w.begin("Please draw the shed."); steps(w, n);
    await w.end("Done.\n\nWhich roof shape do you want for the shed?");
    agree(w, true);
  });
  test(`the printer changed at the start of a run with ${n} steps`, async t => {
    const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
    w.begin("We sold the printer.", MINE); steps(w, n);
    await w.end("Noted.\n\n" + PRINTER);
    agree(w, true);
  });
  test(`... and that run asked nothing, the next one does (${n})`, async t => {
    const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
    w.begin("We sold the printer.", MINE); steps(w, n);
    await w.end("Noted.");
    w.begin(REVIEW);
    await w.end("Fixed.\n\n" + PRINTER);
    agree(w, true);
  });
}
test("a later run failed, then it asks again", async t => {
  const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
  w.begin(REVIEW); await w.end("Stopped.", "failed");
  w.begin(REVIEW); await w.end("Fixed.\n\n" + PRINTER);
  agree(w, true);
});
test("a message queued into the running run says the printer changed", async t => {
  const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
  w.begin(REVIEW); const run = w.runs[0];
  w.runs.unshift({ runId: "q", ordinal: w.runs.length + 1, status: "cancelled" });
  w.add({ type: "user_message", role: "user", text: "We sold the printer.", ...MINE, runId: run.runId });
  w.add({ type: "assistant_message", role: "assistant", text: "Fixed.\n\n" + PRINTER, runId: run.runId });
  run.status = "completed"; Object.assign(w.thread, { latestRunId: "q", status: "cancelled" });
  await w.sync(); await w.sync();
  agree(w, true);
});
const parkedNow = w => { w.parked = true; w.service.isParked = async () => w.parked; };
test("a parked run asks something new", async t => {
  const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
  parkedNow(w); w.begin(REVIEW); await w.end("The long test runs.\n\nWhich roof shape do you want for the shed?");
  agree(w, true);
});
test("a parked run brought news, and the run after it asks", async t => {
  const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
  parkedNow(w); w.begin("We sold the printer.", MINE); await w.end("The long test runs.");
  w.parked = false; w.begin(REVIEW); await w.end("Done.\n\n" + PRINTER);
  agree(w, true);
});
test("restarted and away for two runs, one of them about it", async t => {
  const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
  w.restart();
  w.begin("We sold the printer.", MINE); w.add({ type: "assistant_message", role: "assistant", text: "Noted." }); w.runs[0].status = "completed";
  w.begin(REVIEW); await w.end("Done.\n\n" + PRINTER);
  agree(w, true);
});
// Changed after the third check: a repeated question is always shown, and says that it was answered before.
test("a repeat shows over several reviews and a restart, as answered before", async t => {
  const w = await later(t, DONE + PRINTER, "Bambu X1", "Fixed the sort.");
  for (let i = 0; i < 3; i++) { w.begin(REVIEW); steps(w, 20); await w.end("Round " + i + ".\n\n" + PRINTER); agree(w, true); assert.ok(w.pending()[0].metadata.before); }
  w.restart(); w.begin(REVIEW); await w.end("Done.\n\nWhat printer do you use?"); agree(w, true); assert.ok(w.pending()[0].metadata.before);
  w.begin(REVIEW); await w.end("Done.\n\nWhich roof shape do you want for the shed?"); agree(w, true);
});
for (const [name, text, waits] of [
  ["a long report handed back, with a reminder", REPORT + "\n\nOver to you.\n\nLet me know if it ever happens again.", true],
  ["a long report handed back, with a gap", REPORT + "\n\nPlease answer these and I'll finish.\n\nStill open:\n- Whether it works on a real phone is untested.", true],
  ["a long report handed back, with an offer", REPORT + "\n\nI've stopped here.\n\nSay the word if you want me to write a short summary.", true],
  // Changed after the check, which expected no card. Its own finding was that a report hands its questions back in many
  // wordings no rule knows, so a report with questions and a remark is unclear, and what is unclear is shown.
  ["a long report with a reminder only", REPORT + "\n\nLet me know if it ever happens again.", true],
  // Changed after the fifth check: a heading that says more than a plain title is not read, so a gap below it shows.
  ["a long report with a gap only", REPORT + "\n\nStill open:\n- Whether the widget loads on a tablet is untested.", true],
]) test("everywhere the same: " + name, async t => { const w = fixture(t); await w.sync(); w.service.callWork.add("work"); await w.end(text); agree(w, waits, true); });
