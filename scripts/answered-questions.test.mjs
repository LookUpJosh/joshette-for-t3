// Answered questions stay answered, and remarks for later are no questions. What it must do: docs/answered-questions.md.
// All replies are made up, shaped after real ones.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sameQuestion } from "../server/src/duet/answered.ts";
import { CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { SessionPush } from "../server/src/duet/push.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { askedInReply } from "../server/src/duet/waits.ts";
import { DuetStore } from "../server/src/store/db.ts";

const REMINDERS = [
  "Checked.\n\n**From your log:** you made a test run at noon. It ended as planned, and no second run was needed. The frost case is untested. If the pump ever starts at night, press the switch and tell me the time.",
  "All four points hold up. The logging is on my branch, not released.\n\nThe frost case hasn't come up since the fix, so it is untested. If the pump ever starts at night, press the switch and tell me the time.",
  "Sounds good. If it starts at night, press the switch, listen for whether the hum stops, and tell me roughly when it was.",
  "The review was right, and the line is in now.\n\n- **Log line:** the log says \"already on\".\n- **Checks:** the new test passes.\n\nThe live app can't record it yet. Until it's released, if you press the switch, judge by ear whether the hum changed and tell me.",
  // "Without" that only describes.
  "The pump now starts without the old timer, and the log works without a network.\n\nUntil it's released, if you press the switch, judge by ear whether the hum changed and tell me.",
];
/** Nothing but finished work beside it: no card, see docs/if-then-cards.md. */
const ALONE = ["Fixed and tested. Let me know if this ever happens again.", "Fixed. If that happens again, let me know and I'll look into it."];
const GAPS = [
  "Done.\n\nStill open:\n- **Pi:** whether the small garden boards load the guard at all is unconfirmed.",
  "The report is updated.\n\nStill open:\n- **Gaps in the guard:** a script that waters or drains the bed from inside itself still gets past it. So does a stop spread over two commands.\n- **Real tests:** the script has only run on made-up beds.\n- **Pi:** whether the guard loads on the small board at all is unconfirmed.\n\nI agree with the review: start with the list.",
  "Done.\n\nStill open: whether it holds on a real phone is untested.",
  "All merged.\n\n## Still open\n\n- The fade was not checked on Android or on a tablet.\n- Whether the sound keeps playing behind the lock is not confirmed.",
];
const OFFERS = [
  "Good, then that's settled: the list first.\n\nNothing more is needed from me for that. I haven't put anything in place or told the gardener, since this was research only. Say the word if you want me to do either.",
  "The plan is written. Say the word if you'd like me to write a short version.",
  "Everything passes. Just say so if you want me to add more tests.",
];
/** Close to the ones above, and each waits for the user. */
const REAL = [
  "From your log: you have to pick a pump first. If it ever happens again, tell me the time.",
  "The repair hinges on a date from you. If it happens again, tell me the time.",
  "Done.\n\nStill open:\n- Whether the small boards load the guard at all is unconfirmed, so I have not merged.",
  "There is no going on without a photo of the valve. If it happens again, tell me the time.",
  "Without a log the work stops here. If it happens again, tell me the time.",
  "I need nothing else, but the rest fails without your measurements. If it happens again, tell me the time.",
  "Restart the app. If it ever happens again, tell me the time.",
  "If the pump ever asks for the code again, tell me the code.",
  "If it happens again, should I replace the pump?",
  "If you want it gone for good, tell me which bed to clear.",
  "I'm holding the release. If it happens again, tell me and I'll stop it.",
  "I can't continue until you've tested it. If it ever fails again, tell me the time.",
  "If the window comes back again, allow it and tell me.",
  "If it's okay to run it again, tell me.",
  "Now switch the pump on. If nothing happens, tell me.",
  "If the seeds have arrived, tell me when they came.\n\nI'm waiting for that before I plan the bed.",
  "## Still open\n\n- Weekly or daily watering.",
  "## Still open\n\n- Whether to water tonight or on Monday.",
  "## Still open\n\n- The timer is untested, so run it tonight or wait for Monday.",
  "Still open: who signs the lease is not confirmed.",
  "Still open: the fix is untested; keep the old pump or drop it.",
  "## Open questions\n\n- Whether the bed gets a fence or a hedge.",
  "Waiting on you:\n- Whether the gate is open is unconfirmed.",
  "The draft is ready. Say the word if you want me to send it.",
  "I could archive the bed plan or rename it. Say the word if you want me to do either.",
  "The release is built but not deployed. Say the word if you want me to do that.",
  "Say the word and I'll start.",
  "The old rows are still there. Say the word if you want me to delete them too.",
  "I'm blocked on the format. Say the word if you want me to write it as a table.",
  "If this ever happens again, tell me. Which pump do you have?",
  "If this ever happens again, tell me. Should I push the fix now?",
];

test("a list of gaps and an optional offer ask nothing; a reminder beside unfinished work still shows", () => {
  // Every rule that left reminders out also hid a step for the user: see docs/answered-questions.md.
  for (const text of REMINDERS) assert.ok(askedInReply(text), text);
  for (const text of [...GAPS, ...OFFERS, ...ALONE]) assert.equal(askedInReply(text), null, `${askedInReply(text)?.text} <- ${text}`);
});

test("what waits for the user is still a question", () => {
  for (const text of REAL) assert.ok(askedInReply(text), "missed: " + text);
});

test("a step between a thank-you and its reminder is in the question (eighth check)", () => {
  for (const [text, step] of [
    ["Good. If it drops again, that's the old cable. Swap it tonight and tell me when that was.", "Swap it tonight"],
    ["Good. If it drops again, the log shows it. Cancel the old contract today and tell me when that was.", "Cancel the old contract"],
    ["Got it. If it fails tonight, the backup covers us. Transfer the deposit tomorrow and tell me when that was.", "Transfer the deposit"],
    ["Thanks. If it freezes, I'll catch it. Book the plumber for Monday and tell me when the visit was.", "Book the plumber"],
    ["Thanks. If it freezes, the log catches it.\n\nMeasure the tank tonight and tell me when that was.", "Measure the tank"],
  ]) assert.ok(askedInReply(text)?.text.includes(step), `${askedInReply(text)?.text} <- ${text}`);
});

test("the same question in other words, and questions that only look the same", () => {
  const same = [
    ["Which printer are you using?", "What printer do you use?"],
    ["Do you want the prices rounded?", "Should the prices be rounded?"],
    ["Tell me which printer you use.", "Which printer are you using?"],
    ["Who waters the plants in August?", "Just to confirm, who waters the plants in August?"],
  ];
  const other = [
    ["Merge staging and delete main?", "Merge main and delete staging?"],
    ["Which printer are you using?", "Which scanner are you using?"],
    ["Which printer are you using?", "Where is the printer?"],
    ["Should the staging table have an index?", "Should the production table have an index?"],
    ["Should the header be blue?", "Should the header not be blue?"],
    ["Should the header be blue?", "Should the header be blue or green?"],
    ["Should the header be blue or green?", "Should the header be blue?"],
    ["Should the list replace the chart?", "Should the chart replace the list?"],
    ["Who waters the plants in August?", "Who waters the plants in September?"],
    ["Who waters Anna's plants on the balcony in August?", "Who waters plants on the balcony in August?"],
    ["How many beds do you want in 2026?", "How many beds do you want in 2027?"],
    ["Which one do you want?", "Which one do you want?"],
    ["Should it be blue?", "Should it be blue?"],
    ["What should I do?", "What should I do?"],
  ];
  for (const [a, b] of same) assert.ok(sameQuestion(a, b), `${a} = ${b}`);
  for (const [a, b] of other) assert.ok(!sameQuestion(a, b), `${a} is not ${b}`);
});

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
    service.push = new SessionPush(service.store, async (_, body) => { pushes.push(JSON.parse(body)); });
    return service;
  };
  const w = { dir, thread, items, sent, pushes, runs, add, begin, service: open() };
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
const ASK = "The plan is drawn.\n\nWhich printer are you using?";
const REVIEW = "Zeus is passing on a separate, automated review of your finished work.\n\n> 1. The sort compares only the month.";

/** Every place says the same: a waiting question, or a finished session. */
function agree(w, waits, why) {
  const snap = w.service.getSnapshot(), t = snap.t3.threads[0], last = w.posts().at(-1), alert = w.pushes.at(-1);
  assert.equal(snap.pendingCards.length, waits ? 1 : 0, "card: " + why);
  assert.equal(Boolean(t.hasPendingRequest), waits, "Sessions and Tasks: " + why);
  assert.equal(/finished and asks/.test(last.content), waits, "chat: " + why);
  assert.equal(alert?.title, waits ? "A session has a question" : "Session finished", "alert: " + why);
  for (const mode of ["chat", "voice"]) {
    const { message } = new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", threads: snap.t3.threads, projects: [], memories: [], rules: [],
      channel: { id: "everything", name: "Everything" }, userMessage: "hi", channelMessages: [] });
    assert.equal(/Garden planner.*NEEDS INPUT/.test(message), waits, `chief of staff, ${mode}: ${why}`);
  }
}

test("a gap and an offer are a finished session everywhere, and stay readable", async t => {
  for (const text of [GAPS[1], OFFERS[0]]) {
    const w = fixture(t);
    await w.sync();
    await w.end(text);
    agree(w, false, text);
    const card = w.posts().at(-1).cards[0];
    assert.equal(w.service.cardReply(card.id), text, "the whole reply opens from the card");
  }
});

test("an answered question that comes again says so, also reworded and after a restart", async t => {
  const w = fixture(t);
  await w.sync();
  await w.end(ASK);
  agree(w, true, "asked");
  assert.equal(w.pending()[0].metadata.before, undefined, "the first time it is new");
  await w.answer("Bambu X1");
  await w.end("Good, the plan fits that printer.");
  agree(w, false, "answered");
  w.begin(REVIEW);
  await w.end("The review was right. I fixed the sort.\n\nWhich printer are you using?");
  agree(w, true, "same words: never hidden");
  assert.ok(w.pending()[0].metadata.before);
  assert.match(w.posts().at(-1).content, /finished and asks again: Which printer.*\n\nYou answered this before\./);
  assert.doesNotMatch(fs.readFileSync(path.join(w.dir, "state.json"), "utf8"), /Bambu/, "the answer itself is not kept");
  w.restart();
  await w.sync();
  assert.ok(w.pending()[0].metadata.before, "after a restart");
  await w.end("Done.");
  w.begin(REVIEW);
  await w.end("The sort is fixed.\n\nWhat printer do you use?");
  assert.ok(w.pending()[0].metadata.before, "reworded");

  // A new question is new, also beside the old one.
  w.begin(REVIEW);
  await w.end("Fixed.\n\nWhich printer are you using? Which paper do you like?");
  agree(w, true, "a new one beside it");
  assert.equal(w.pending()[0].metadata.before, undefined);
  assert.match(w.pending()[0].metadata.question, /paper/);
});

test("without an answer, or after a week, nothing is said to be answered", async t => {
  const cases = {
    "put away": async w => { await w.service.resolveCard({ cardId: w.pending()[0].id, decision: "deny" }); },
    "moved on": async w => { w.begin(REVIEW); await w.end("Fixed the sort."); },
    "a week ago": async w => { await w.answer("Bambu X1"); await w.end("Good.");
      w.service.store.getState().watch.answered.work[0].at = new Date(Date.now() - 8 * 24 * 3_600_000).toISOString(); },
  };
  for (const [name, before] of Object.entries(cases)) {
    const w = fixture(t);
    await w.sync();
    await w.end(ASK);
    await before(w).catch(() => {});
    w.begin(REVIEW);
    await w.end("Done.\n\nWhich printer are you using?");
    agree(w, true, name);
    assert.equal(w.pending()[0].metadata.before, undefined, name);
  }
});

// Together with zeus/handed-back-questions.
const pad = "The measurements were taken over four weeks in the north garden and written down each evening by hand. ".repeat(3);
const QS = ["Which host should the site use?", "What budget is there?", "When does it start?"];
const back = QS.map((q, i) => `## Part ${i + 1}\n\n${pad}\n\n- **Question:** ${q.replace("should the site use", "does the site use")}\n- **Finding:** it is not in the settings\n\n${pad}`).join("\n\n");
test("handed-back endings still count, also beside a remark", () => {
  for (const end of ["I need these three first.", "These are yours to settle.", "Let me know and I'll finish it."]) for (const more of ["", "\n\nLet me know if this ever happens again."])
    assert.match(askedInReply(back + "\n\n" + end + more)?.text ?? "", /What budget/, end + more);
});
