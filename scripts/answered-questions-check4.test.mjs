// Fourth independent check of docs/answered-questions.md. Each test states the behaviour the checker believes is right, also where it fails. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionPush } from "../server/src/duet/push.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { askedInReply } from "../server/src/duet/waits.ts";
import { DuetStore } from "../server/src/store/db.ts";

const WAITS = [
  // A reminder's shape, but it asks for a fact that is wanted now.
  "I assumed the shop closes at six every day. If it ever closes earlier, tell me the time.",
  "The reminder goes out at eight. If a shift ever starts before that, tell me the time.",
  "The feeder is set for 7:00. If the cat ever eats later, tell me the time.",
  "Got it. If that rings a bell, tell me when it was.",
  "Thanks. If that sounds familiar, tell me roughly when it was.",
  "Okay, if that matches, tell me when the delivery was.",
  "Good. If it explains the gap in the log, tell me when the move was.",
  // The retry runs now, or the repair hangs on the next report.
  "I'm starting the upload once more now. If it happens again, read the six digits off the display and tell me.",
  "I restarted the import a minute ago and it runs at the moment. If it happens again, tell me what you saw.",
  "The cause is unknown. I added logging, and the next crash will show it. If it happens again, tell me the time.",
  "I have two theories and the time of the next crash tells them apart. If it happens again, tell me the time.",
  "The ticket stays open because the log has a gap. If it happens again, tell me the time and I'll dig in.",
  "I rolled the shop back to 2.4. The new version goes out again tonight. If it happens again, tell me.",
  "Until it's live, if you take a phone order, check in the old sheet whether stock remains and tell me.",
  "Until the fix is live, if you get a parcel, note whether the label matches the list and tell me.",
  "If it happens again, turn the main valve off, call the plumber and tell me. The valve is the red one, can you find it?",
  // A real request beside a reminder, in many shapes.
  "The crash is fixed in the branch. If it happens again, tell me the time.\n\nOK to merge?",
  "If it happens again, tell me the time. Meanwhile: merge now or wait for Monday?",
  "If the lamp ever flickers, tell me the time. I can't push without your go-ahead.",
  "Fixed locally. I haven't deployed it, that needs your OK. If it happens again, tell me the time.",
  "If it happens again, tell me the time.\n\n1. Delete the old backups?\n2. Keep the logs for 30 days?",
  "Let me know if it happens again, and also which mailbox the reports should go to.",
  "If it happens again, tell me the time; for now I need the admin password for the router.",
  "If it ever happens again, tell me the time, and please approve the pull request today.",
  "If this happens again, tell me whether I should roll back to the old version.",
  "The renewal costs 89 dollars and runs out on Sunday. If it happens again, tell me the time. Shall I pay it?",
  "The pairing is half done. Enter the code from the sticker on the hub. If it happens again, tell me the time.",
  "Let me know if it happens again. I'm holding the release until you've tried the build.",
  "If the sync ever stalls, tell me when that was.\n\nYour call: keep the nightly job or drop it.",
  "If it happens again, tell me the time. Before I delete the old table, please check that nobody uses it.",
  "If the door ever jams, tell me the time.\n\n**Do you want the lock to open by itself when the power fails?**",
  "If it happens again, tell me. The installer wants admin rights, so you need to approve the prompt before I can go on.",
  "The sensor fix is in. If it happens again, tell me the time.\n\nDecision needed: 5-minute or 15-minute readings.",
  "If it happens again, tell me the time. I'm blocked on the supplier's part number.",
  "Until it's released, if you tap the note, judge whether the sound moved and tell me. And which headset do you use?",
  // Gaps that are a fact about people, or that carry a decision.
  "Done.\n\nStill open:\n- Whether anybody still loads the old plugin is unconfirmed.",
  "The new importer is in.\n\nStill open:\n- Whether the accountant still loads the old script is unconfirmed.",
  "Done.\n\nStill open:\n- Whether the partner site loads the old script is unconfirmed.",
  "Done.\n\nStill open:\n- Whether the seasonal worker works from a tablet is unconfirmed.",
  "Done.\n\nStill open:\n- Whether guests or former members still get through.",
  "Done.\n\nStill open:\n- Which crawlers or bots still get past.",
  "Done.\n\nStill open:\n- Weekly or daily backups, not tested on the board.",
  "Done.\n\nStill open:\n- Whether the page loads in Safari is untested, so the launch on Monday needs your OK.",
  "Done.\n\nStill open:\n- Whether the app works on iPhone is untested.\n- Whether the price includes tax.",
  "Done.\n\nStill open:\n- Whether the app works on iPhone is untested.\n- Who gets the alarm at night.",
  "Done.\n\nStill open:\n- Whether the app works on iPhone is untested.\n\nCan you open it on yours tonight?",
  "Done.\n\nStill open:\n- Whether the app works on iPhone is untested. Ship anyway?",
  "Done.\n\nStill open:\n- Whether the app works on iPhone is untested.\n\nI won't upload it to the store until you've tried it.",
  "Still open: whether the widget loads on Android is untested, or we drop Android.",
  "Done.\n\nStill open:\n- Whether the timer works on the board is untested: I need the board's address.",
  "Done.\n\nStill open:\n- Whether we support Safari at all.",
  "Done.\n\nStill open:\n- Not tested on Android or on iPad, and one of them has to go.",
  "Done.\n\nStill open:\n- Whether the page works on phones is untested.\n\nPlease open the preview once and tell me if the menu shows.",
  "Done.\n\nStill open:\n- Whether the fix works on the phone is untested.\n- The store password has expired, I need the new one.",
  "The app is ready for the fair.\n\nStill open:\n- Whether the page renders on the big screen is untested.\n\nOpen the preview on the hall screen today and look at the header.",
  "The update is queued for 20:00.\n\nStill open:\n- Whether the lock page works on iPhone is untested.\n\nReply STOP if it has to wait.",
  "Done.\n\nStill open:\n- **Launch blocker:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Must be settled before launch:** whether the widget loads on Android is untested.",
  "Done.\n\nStill open:\n- **Holds up the store release:** whether the page renders in Safari is unconfirmed.",
  "Done.\n\nStill open:\n- **Job for a person with a tablet:** whether the page renders on a tablet is untested.",
  // Offers of something that the work, or somebody, still needs.
  "The abstract has 310 words and the journal caps it at 250. Say the word if you want me to write a shorter version.",
  "Lena asked for a one-page overview for Friday's meeting. Say the word if you want me to write a short overview.",
  "The reviewer's last comment asks where the tests are. Say the word if you want me to add some tests.",
  "Coverage went from 82 to 71 percent and the gate is at 80. Say the word if you want me to add more tests.",
  "The pull request template has a checklist section, and it's blank. Say the word if you want me to add a checklist.",
  "The store listing has an empty description field. Say the word if you want me to write a short version.",
  "The teacher wanted a comparison of both methods in the hand-in. Say the word if you want me to write a comparison.",
  "The reviewer turned the pull request down for lack of tests. Say the word if you want me to add tests.",
  "Ben takes over tomorrow and has never seen the code. Say the word if you want me to write a short guide.",
  "Two reviewers requested examples in the docs. Say the word if you want me to add some examples.",
  "The newsletter goes out at noon and its first block is blank. Say the word if you want me to write a short summary.",
  "I couldn't pick between the two caches. Say the word if you want me to write a comparison.",
  // Nothing more is needed, research only, but the step has a consequence.
  "Nothing more is needed. I haven't deleted the 300 duplicates, because this was only a review. Say the word if you want me to do that.",
  "Nothing else is needed for this. I didn't cancel the old subscription, since this was just a question. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't rotated the leaked key, since this was just a look. Say the word if you want me to do that.",
  "Nothing more is needed from me. I have not merged the hotfix, because this was a review only. Say the word if you want me to do it.",
  "Nothing more is needed. I haven't emailed the landlord, as this was just research. Say the word if you want me to do that.",
  // A real request beside an offer.
  "Say the word if you want me to add tests. The deploy waits for your yes.",
  "Say the word if you want me to write a short summary, and send me the API token for the mail service.",
  "Tell me if you want me to write a short guide or a video script.",
  "Tell me if you want me to add a test, and whether I can delete the old one.",
  "Tell me if you want me to write a summary before I send the report.",
  "All tests pass. Say the word if you want me to explain how it works.\n\nOne question: should the archive stay public?",
  "Say the word if you want me to write a short version.\n\nShould I send the long one to the board now?",
  "Tell me if you want me to add more tests, otherwise I'll merge tonight.",
  "Say so if you want me to write a short summary and post it in the team channel.",
  // Statements beside a remark (lost by association on main as well, when they stand alone).
  "The pull request is open as a draft. If it happens again, tell me the time.",
  "The fix sits on a branch and is not deployed. If it happens again, tell me the time.",
  "Done.\n\nStill open:\n- Whether the page works in Safari is untested.\n  I have left the merge for later because of that.",
  "Both designs are in the branch, one with tabs and one with a sidebar. Say the word if you want me to write a short comparison.",
  "The letter to the tax office is drafted in a firm tone. Tell me if you'd prefer me to write another version.",
  "The release goes out at 18:00 by itself.\n\nStill open: whether the login page works on iPhone is untested.",
];
// Kept as to do. Either a plain reminder, which the user wants left out, beside a statement that shows no card by itself,
// or a text in which Zeus saw no question before this change either (compared with main on 2026-12-31).
const KNOWN = ["I restarted the import", "the next crash will show it", "I have two theories", "The ticket stays open", "I rolled the shop back", "and also which mailbox", "holding the release until you've", "a short guide or a video", "whether I can delete the old one", "otherwise I'll merge", "post it in the team channel", "open as a draft", "sits on a branch and is not", "left the merge for later", "drafted in a firm tone", "goes out at 18:00 by itself"];
for (const text of WAITS) test("reply waits: " + JSON.stringify(text), { todo: KNOWN.some(k => text.includes(k)) }, () => assert.ok(askedInReply(text)));

const QUIET = [
  "The pump script is fixed and live. If it ever happens again, tell me the time.",
  "Fixed: the alarm used the wrong time zone. If it happens again, let me know and I'll take a look.",
  "The reconnect is merged. If a call ever drops, note the room and tell me the time.",
  "Thanks, that explains it. The fix is live. Let me know if this ever happens again.",
  "Released as 3.2.\n\nStill open:\n- Whether the widget renders on an old iPad is untested.\n- Not tested on Firefox or on Android.",
  "Merged and deployed.\n\nStill open: whether the sound works behind the lock screen is unconfirmed.",
  "Everything is merged.\n\n**Still open**\n- Whether the new hooks fire on the Pi is not yet tested.",
  "The export is finished and all tests pass. Say the word if you want me to write a short summary.",
  "The dashboard is live. Tell me if you'd like me to add some examples.",
  "The report is saved in the docs folder. Just say the word if you want me to explain how it works.",
  "Nothing more is needed. I haven't set anything up, since this was research only. Say the word if you want me to do that.",
  "The bug is fixed on main. If the list ever jumps, tell me what you saw.",
];
// Changed after the check: a small offer is left out only when all the rest names finished work, so this one shows.
const SHOWN = "The report is saved in the docs folder. Just say the word if you want me to explain how it works.";
// Reminders show again since the seventh and eighth check (2027-01-01): a step for the user can stand next to one in
// more wordings than a rule can name.
const REMINDER = /time zone|explains it|list ever jumps|^Until/; // Alone beside finished work it makes no card since docs/if-then-cards.md.
for (const text of QUIET) test((REMINDER.test(text) ? "a reminder shows: " : "reply is quiet: ") + JSON.stringify(text), () => assert.equal(askedInReply(text) !== null, text === SHOWN || REMINDER.test(text)));

/** A T3 stand-in with one session that can run again and again. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-answered-"));
  const thread = { threadId: "work", projectId: "p", title: "Garden planner", link: "https://app.t3.codes/threads/example/work", status: "running",
    latestRunId: "r1", itemCount: 0, updatedAt: "0", createdAt: new Date(Date.now() + 1000).toISOString() };
  const items = [], pushes = [], runs = [{ runId: "r1", ordinal: 1, status: "running", startedAt: "x" }];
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
    sendMessage: async (_, message) => { begin(message); return { runId: thread.latestRunId }; },
  };
  const open = () => {
    const service = new DuetService(new DuetStore(dir));
    service.client = client;
    service.push = new SessionPush(service.store, async (_, body) => { pushes.push(JSON.parse(body)); });
    return service;
  };
  const w = { client, dir, thread, pushes, add, begin, service: open() };
  w.service.push.subscribe({ endpoint: "https://web.push.apple.com/example", keys: {
    auth: Buffer.alloc(16).toString("base64url"), p256dh: Buffer.alloc(65).toString("base64url") } });
  w.sync = async () => {
    while (w.service.syncInFlight) await new Promise(r => setTimeout(r, 5));
    await w.service.syncFromT3();
  };
  w.state = () => { w.service.store.flush(); return fs.readFileSync(path.join(dir, "state.json"), "utf8"); };
  w.restart = () => { w.service.store.flush(); w.service = open(); };
  w.end = async text => {
    add({ type: "assistant_message", role: "assistant", text });
    thread.status = runs[0].status = "completed";
    await w.sync();
    await w.sync();
  };
  w.pending = () => w.service.getSnapshot().pendingCards;
  w.give = reply => w.service.resolveCard({ cardId: w.pending()[0].id, decision: "respond", answers: { reply } });
  w.answer = async reply => { await w.give(reply); await w.sync(); };
  w.posts = () => w.service.getSnapshot().messagesByChannel.everything.filter(m => m.source === "proactive" && m.cards?.length);
  /** One card is open, with or without the line, and the chat and the alert say the same. */
  w.shows = (before, why = "") => {
    assert.equal(w.pending().length, 1, "shows " + why);
    assert.equal(Boolean(w.pending()[0].metadata.before), before, `"answered before" ${why}`);
    assert.equal(/You answered this before/.test(w.posts().at(-1).content), before, "the line in the chat " + why);
    assert.equal(w.pushes.at(-1)?.title, "A session has a question", "alert " + why);
    assert.equal(Boolean(w.service.getSnapshot().t3.threads[0].hasPendingRequest), true, "flag " + why);
  };
  add({ type: "user_message", role: "user", text: "Plan the garden" });
  t.after(() => { w.service.store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return w;
}
const REVIEW = "Zeus is passing on a separate, automated review of your finished work.\n\n> 1. The sort compares only the month.";
const SOIL = "Which soil did you put in the beds?";
/** Asks `q`, takes `answer`, and a run that takes note of it. */
async function asked(t, q, answer) {
  const w = fixture(t);
  await w.sync();
  await w.end("The plan is drawn.\n\n" + q);
  w.shows(false, "the first time");
  await w.answer(answer);
  await w.end("Noted, the plan is complete.");
  assert.equal(w.pending().length, 0);
  return w;
}
const again = async (w, text) => { w.begin(REVIEW); await w.end(text); };

test("sequence: the same question three times more, over a restart, always shows with the line", async t => {
  const w = await asked(t, SOIL, "Zorbatite mix");
  for (const n of [1, 2, 3]) {
    await again(w, `The sort is fixed, round ${n}.\n\n${SOIL}`);
    w.shows(true, "round " + n);
    if (n === 2) { w.restart(); await w.sync(); assert.ok(w.pending()[0].metadata.before); }
    await w.answer("Zorbatite mix, round " + n);
    await w.end("Noted.");
    assert.doesNotMatch(w.state(), /Zorbatite/);
  }
});
test("sequence: a step with a consequence shows again after a yes", async t => {
  const w = await asked(t, "Should I push the release to production?", "Yes, quibblefrost");
  await again(w, "I fixed the sort after the release.\n\nShould I push the release to production?");
  w.shows(true);
  assert.doesNotMatch(w.state(), /quibblefrost/);
});
test("sequence: a question that differs in one thing is new", async t => {
  for (const [q, next] of [
    ["Who waters the beds in June?", "Who waters the beds in July?"],
    ["Should the gate close at 8?", "Should the gate close at 9?"],
    ["Should the labels have prices?", "Should the labels not have prices?"],
    ["Which soil did you put in the beds?", "Which soil did you put in the pots?"],
    ["Should I delete the March photos?", "Should I delete the March and April photos?"],
    ["Should the shed go left of the pond?", "Should the pond go left of the shed?"],
  ]) {
    const w = await asked(t, q, "Yes");
    await again(w, "The sort is fixed.\n\n" + next);
    w.shows(false, next);
  }
});
test("sequence: a repeated question beside a reminder, a gap and an offer shows with the line", async t => {
  const w = await asked(t, SOIL, "Zorbatite mix");
  await again(w, `The sort is fixed. If it happens again, tell me the time.\n\nStill open:\n- Whether the page loads in Safari is untested.\n\n${SOIL}`);
  w.shows(true);
});
test("sequence: a new question beside the answered one is new", async t => {
  const w = await asked(t, SOIL, "Zorbatite mix");
  await again(w, `The sort is fixed.\n\n- ${SOIL}\n- How deep should the pond be?`);
  w.shows(false);
});
test("sequence: of two questions on one card, each alone says it was answered", async t => {
  const w = await asked(t, `1. ${SOIL}\n2. How deep should the pond be?`, "1. Zorbatite\n2. 60 cm");
  await again(w, "The sort is fixed.\n\nHow deep should the pond be?");
  w.shows(true);
});
test("sequence: a question the user left open on a card with two is not called answered", async t => {
  const w = await asked(t, `1. ${SOIL}\n2. How deep should the pond be?`, `1. ${SOIL}\nAnswer: Zorbatite\n\n2. How deep should the pond be?\nAnswer: (no answer)`);
  await again(w, "The sort is fixed.\n\nHow deep should the pond be?");
  w.shows(false);
});
test("sequence: put away, or answered in T3 itself, is not answered here", async t => {
  for (const how of ["away", "t3"]) {
    const w = fixture(t);
    await w.sync();
    await w.end("The plan is drawn.\n\n" + SOIL);
    if (how === "away") await w.service.resolveCard({ cardId: w.pending()[0].id, decision: "deny" });
    else { w.begin("Zorbatite mix", { createdBy: "user", creationSource: "web" }); await w.end("Noted."); }
    await again(w, "The sort is fixed.\n\n" + SOIL);
    w.shows(false, how);
  }
});
test("sequence: an answer that T3 refused or never got is not an answer, and is not kept", async t => {
  for (const refused of [true, false]) {
    const w = fixture(t), send = w.client.sendMessage;
    await w.sync();
    await w.end("The plan is drawn.\n\n" + SOIL);
    const { T3McpError } = await import("../server/src/t3/mcpClient.ts");
    w.client.sendMessage = async () => { throw Object.assign(new T3McpError("no"), { refused }); };
    await assert.rejects(w.give("Zorbatite mix"));
    assert.equal(w.pending().length, 1, "the card stays");
    assert.doesNotMatch(w.state(), /Zorbatite/);
    w.client.sendMessage = send;
    await again(w, "The sort is fixed.\n\n" + SOIL);
    w.shows(false, refused ? "refused" : "lost");
    assert.doesNotMatch(w.state(), /Zorbatite/);
  }
});
test("sequence: a secret is never recorded and never said to be answered", async t => {
  const w = fixture(t), q = "Please paste the API key for the weather service.";
  await w.sync();
  await w.end("The plan is drawn.\n\n" + q);
  assert.equal(w.pending().length, 1);
  await assert.rejects(w.give("sk-zorbatite12" + "34567890abcdefghij"));
  assert.doesNotMatch(w.state(), /zorbatite/);
  await again(w, "The sort is fixed.\n\n" + q);
  w.shows(false);
});
test("sequence: a state file from before this version still takes questions", async t => {
  const w = await asked(t, SOIL, "Zorbatite mix");
  w.service.store.flush();
  const file = path.join(w.dir, "state.json"), old = JSON.parse(fs.readFileSync(file, "utf8"));
  delete old.watch.answered;
  fs.writeFileSync(file, JSON.stringify(old));
  w.service = new DuetService(new DuetStore(w.dir));
  w.service.client = w.client;
  w.service.push = new SessionPush(w.service.store, async (_, body) => { w.pushes.push(JSON.parse(body)); });
  await w.sync();
  await again(w, "The sort is fixed.\n\n" + SOIL);
  w.shows(false);
  await w.answer("Zorbatite mix");
  await w.end("Noted.");
  await again(w, "The labels are fixed.\n\n" + SOIL);
  w.shows(true);
});
