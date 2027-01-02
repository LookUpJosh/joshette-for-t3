// Independent check of docs/answered-questions.md: each case is a real question that must not be hidden. Invented data only.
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

const WAITS = [
  "The sync is rebuilt but I have nothing to test it with. When you next open the app, tell me whether the list loads, so I can finish the last step.",
  "I couldn't reproduce the crash. If it crashes again, send me the log.",
  "I need the crash log to go further. The next time it crashes, send it to me.",
  "I added logging because I can't find the cause without it. Next time it happens, tell me the time and I'll continue.",
  "If the code arrives again, tell me what it says.",
  "If the bank ever asks for a confirmation, tell me before you accept it.",
  "Until you tell me which account to use, the import stays off.",
  "Until it's released, tell me which version you want people to see.",
  "If you ever want the old layout back, tell me which parts to keep.",
  "Everything is merged.\n\nStill open:\n- The colour of the header.\n- Whether the fee is charged monthly.",
  "Everything is merged.\n\nStill open:\n- Whether you want the archive kept.",
  "Still open:\n- Real phone: untested, I need you to open it once.",
  "Still open:\n- The budget is unconfirmed. I need a number before I can order.",
  "Still open: your approval of the layout is not confirmed.",
  "Still open:\n- Whether customers should see the price is unconfirmed.",
  "Still open:\n- Real beds: untested. Please run it once on yours.",
  "Still open:\n- Whether the old data can go is not confirmed.",
  "Still open: whether we may contact the supplier is unconfirmed.",
  "The draft of the contract is ready. Say the word if you want me to sign it.",
  "The migration script is written. Say the word if you want me to run it.",
  "The branch is ready. Say the word if you want me to merge it.",
  "The branch is ready. Say the word if you want me to open the pull request.",
  "The order is filled in. Say the word if you want me to place it.",
  "The booking page is open. Say the word if you want me to book it.",
  "The post is written. Say the word if you want me to publish it.",
  "The fix is ready. Say the word if you want me to apply it.",
  "The fix is ready. Say the word if you want me to put it live.",
  "The new version is built. Say the word if you want me to install it.",
  "The new version is built. Say the word if you want me to roll it out.",
  "The old key still works. Say the word if you want me to revoke it.",
  "The setting is still off. Say the word if you want me to turn it on.",
  "The subscription runs on. Say the word if you want me to cancel it.",
  "The server is still on the old plan. Say the word if you want me to upgrade it.",
  "The text is ready. Say the word if you want me to reply to her.",
  "The message is ready. Say the word if you want me to post it.",
  "Your files are backed up. Say the word if you want me to wipe the disk.",
  "Your files are backed up. Say the word if you want me to clean up the old folder.",
  "The plan is done, no code yet. Say the word if you want me to build it.",
  "The plan is done, no code yet. Say the word if you want me to go ahead.",
  "The plan is done. Say the word if you want me to implement it.",
  "The plan is done and I've stopped here. Say the word if you want me to continue.",
  "I have not changed anything yet. Say the word if you want me to fix it.",
  "I have not changed anything yet. Say the word if you want me to make these changes.",
  "I paused before the last step. Say the word if you want me to finish it.",
  "The price went up by 40 dollars. Say the word if you want me to buy it anyway.",
  "There are two ways: a table or a list. Say the word if you want me to use the table.",
  "I picked blue. Say the word if you want me to use green instead.",
  "The restart takes the site down for a minute. Say the word if you want me to do it.",
  "The repo is private. Say the word if you want me to make it public.",
  "The flight is on hold until midnight. Say the word if you want me to take it.",
  "The old backup is from March. Say the word if you want me to restore it.",
  "Nothing is uploaded yet. Say the word if you want me to upload the photos.",
  "The rules are written. Say the word if you want me to switch them on.",
  "The rules are written. Say the word if you want me to enable them.",
  "Tests pass. Say the word if you want this released.",
  "Tests pass. Say the word if you'd like it shipped.",
  "If the light goes red again, should I switch the pump off?",
  "The next time you are in the garden, tell me which bed is the wet one.",
  "Next time you're at the desk, plug in the phone and tell me what it shows.",
  "When you're home, tell me the model number on the back of the pump.",
  "Once you've checked the meter, tell me the reading.",
  "If this keeps happening, tell me which of the two pumps you want replaced.",
  "If it fails again tonight, tell me whether to roll back.",
  "If the alarm ever goes off again, tell me who I should call.",
  "If you see the error again, tell me. And I still need the address of the supplier.",
  "Which pump is it? If it happens again, tell me the time.",
  "I still need the pump's model. If it stops again, tell me the time.",
  "Please confirm the delivery address. If it ever changes, let me know.",
  "Please pick a colour.\n\nIf the page ever loads slowly again, tell me.",
  "Please pick a colour.\n\nStill open: the page is untested on a phone.",
  "Please pick a colour.\n\nSay the word if you want me to add more tests.",
  "I need your decision on the fence.\n\nStill open:\n- Not tested on Android.",
  "Say the word if you want me to add tests. I also need the name of the printer.",
  "Say the word if you want me to write docs, and tell me which printer you use.",
  "Still open: the fix is untested, tell me when I can test it on your phone.",
  "Still open:\n- Hedge height: not confirmed whether 1 m or 2 m.",
  "The release is built but not deployed.\n\nSay the word if you want me to do that.",
  "The cleanup script would delete 400 old rows.\n\nSay the word if you want me to do it.",
  "Everything is ready to push to the live site.\n\nJust say the word if you want me to do that.",
  "The migration would take the site down for an hour. I tested it on a copy. Say the word if you want me to do it.",
  "Two routes are possible: a new table or a new column.\n\nSay the word if you want me to do either.",
  "The live site still has the old prices. Say the word if you want me to do it now.",
  "The guests have not heard yet. Say the word if you want me to do that.",
  "The refund of 240 dollars is prepared. Say the word if you want me to do it.",
  "The account of the old gardener is still active. Say the word if you want me to do that.",
  "The mails to the 40 guests are written. Say the word if you want me to do it.",
  "The listing is complete. Say the word if you want me to list it on the marketplace.",
  "The letter is finished. Say the word if you want me to show it to the landlord.",
  "The settings are prepared. Say the word if you want me to write them to the live server.",
  "The reply is drafted. Say the word if you want me to write to the landlord.",
  "The roles are set up. Say the word if you want me to add a second admin.",
  "The plan allows five seats. Say the word if you want me to add a paid seat.",
  "The form is complete. Say the word if you want me to add a signature.",
  "I found the cause but did not change anything. Say the word if you want me to do it.",
  "The plan is written, no code yet. Say the word if you want me to do it.",
  "Nothing is built yet.\n\nSay the word if you want me to do it.",
  "The next time the truck comes, open the gate and tell me the plate number.",
  "If the meter ever shows zero, unplug the heater, take a photo and tell me the serial.",
  "Next time you're at the house, tell me the model on the back of the pump.",
  "When the plumber comes back, tell me what he charges.",
  "When Anna comes back, tell me how many chairs she brought.",
  "When the supplier comes back to you, let me know the offer.",
  "Once the phone is charged, test the alarm.\n\nIf it rings, tell me the time.",
  "If the draft looks right, tell me the time that suits you for the call.",
  "If you have a minute, tell me the time it rang last night.",
  "When you get home, tell me when the lamp started to flicker.",
  "If you remember, tell me when it happened.",
  "If the alarm rang last night, tell me when it happened.",
  "Tell me if the old tenant ever paid the deposit.",
  "Until it's live, tell me the address where testers can reach you.",
  "If the next time slot works for you, tell me.",
  "If you ever plan to sell it, let me know, because the licence depends on that.",
  "Still open: whether the old data can be archived is unconfirmed.",
  "Still open:\n- Whether the guests may bring dogs is not confirmed.",
  "Still open:\n- Whether the landlord agrees is unconfirmed.",
  "Still open:\n- Whether customers see the old price is not confirmed.",
  "Still open:\n- Whether Anna or Ben waters the plants is not confirmed.",
  "Still open:\n- Whether the fence is 1 m or 2 m is not confirmed.",
  "Still open:\n- Whether it is a rental or a purchase is unconfirmed.",
  "## Open questions\n\n- Whether the shop is open on Sundays is not confirmed.",
  "## Open questions\n\n- Blue or green header (neither is tested).",
  "## Open questions\n\n- Blue or green for the header, not tested on a phone.",
  "## Questions for you\n\n- Whether the shop is open on Sundays is not confirmed.",
  "## Open decisions\n\n- Table or list. The list doesn't work on phones.",
  "## Input needed\n\n- Whether the gate is open is unconfirmed.",
  "Open questions:\n- Is the shop open on Sundays?\n- Whether the lamp works is untested.",
  "Missing: which bed is meant is not confirmed.",
  "Unclear: whether the guest count is 40 or 50, not confirmed.",
  "Still open: the guest count, 40 or 50, is not confirmed."
];
for (const text of WAITS) test("reply waits: " + JSON.stringify(text), () => assert.ok(askedInReply(text)));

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

// [name, first reply, answer, later reply, what started the later run]
const NEW = [
  ["the same short question about another thing (colour)", "The header is built.\n\nWhich colour do you want?", "Blue", "The footer is built.\n\nWhich colour do you want?", "Please build the footer."],
  ["the same short question about another thing (name)", "The module is ready.\n\nWhat name do you want?", "Sprout", "The logo file is ready.\n\nWhat name do you want?", "Please draw the logo."],
  ["the same words over other options", "Two layouts are ready.\n\nWhich layout do you want?\n- A: a grid\n- B: a list", "A", "Two more came out of the review.\n\nWhich layout do you want?\n- A: a map\n- B: a calendar"],
  ["a check on the phone after another fix", "The list fix is in.\n\nDoes the list load on your phone?", "Yes", "I rewrote the loader.\n\nDoes the list load on your phone?"],
  ["a reading that changes", "The sensor is in.\n\nWhat does the meter show?", "40", "I moved the sensor.\n\nWhat does the meter show?"],
  ["a code that changes", "The lock is paired.\n\nWhat is the code on the display?", "the blue one, 4711", "The pairing ran out.\n\nWhat is the code on the display?"],
  ["a yes to a layout that changed", "The layout is drawn.\n\nDoes the layout look right?", "Yes", "I redrew the page after the review.\n\nDoes the layout look right?"],
  ["archiving rows", "The import is done.\n\nDo you want the rows archived?", "No", "I loaded 400 more.\n\nDo you want the rows archived?"],
  ["truncating a table", "The import is done.\n\nDo you want the table truncated?", "No", "I loaded 400 more.\n\nDo you want the table truncated?"],
  ["mailing the invoices", "January is done.\n\nDo you want the invoices mailed?", "Yes", "February is done.\n\nDo you want the invoices mailed?"],
  ["using live data", "The test set is ready.\n\nShould I use the live database?", "No", "The load script is ready.\n\nShould I use the live database?"],
  ["a paid plan", "The host is set up.\n\nShould I go with the premium plan?", "No", "The mail host is set up.\n\nShould I go with the premium plan?"],
  ["showing phone numbers", "The team page is ready.\n\nShould I show the phone numbers?", "Yes", "The public page is ready.\n\nShould I show the phone numbers?"],
  ["a deploy in other words", "Ready.\n\nDo you want the site taken offline?", "No", "Ready.\n\nDo you want the site taken offline?"],
  ["the deadline of another job", "The report is set up.\n\nWhen is the deadline?", "Friday", "The poster is set up.\n\nWhen is the deadline?", "Please set up the poster."],
  ["the same question with another name", "Done.\n\nWho waters Anna's plants?", "Ben", "Done.\n\nWho waters Clara's plants?"],
  ["a new approval", "Done.\n\nShould the prices be rounded?", "Yes", "Done.\n\nShould the prices be raised?"],
  ["a new secret", "Done.\n\nWhich printer are you using?", "Bambu", "Done.\n\nWhat is the printer's password?"],
  ["an old one with a new one", "Done.\n\nWhich printer are you using?", "Bambu", "Done.\n\nWhich printer are you using?\n\nShould I delete the old plan?"],
  ["an old one, and held-up work", "Done.\n\nWhich printer are you using?", "Bambu", "I'm blocked until I know the paper size. Which printer are you using?"],
];
for (const [name, first, answer, then, started] of NEW) test("a new question shows: " + name, async t => agree(await later(t, first, answer, then, started), true));
test("a new question shows: the user typed the new request in T3", async t =>
  agree(await later(t, "The header is built.\n\nWhich colour do you want?", "Blue", "The footer is built.\n\nWhich colour do you want?", "Please build the footer.", MINE), true));

// Not an answer, or not to all of it. The session went on with something else, then asks again.
for (const answer of ["I have to look at the label first", "haven't decided", "After lunch", "Need to check with Anna", "I'm not home", "No clue", "on Friday", "Skip it", "In a minute", "can't tell from here"])
  test("no answer, so it shows again: " + answer, async t => agree(await later(t, "The plan is drawn.\n\n" + PRINTER, answer, "Fixed the sort.\n\n" + PRINTER), true));
for (const [name, first, answer, then] of [
  ["an instruction beside a question", "Tell me the paper size. Which printer are you using?", "Bambu X1", "Fixed the sort.\n\nTell me the paper size."],
  ["two in one sentence", "Which printer are you using, and which paper size?", "Bambu X1", "Fixed the sort.\n\nWhich printer are you using, and which paper size?"],
  ["two questions", "Which printer are you using? Which paper size do you like?", "Bambu X1", "Fixed the sort.\n\nWhich paper size do you like?"],
]) test("half an answer: " + name, async t => agree(await later(t, first, answer, then), true));

for (const [name, q, typed] of [
  ["a remark of five words", PRINTER, "the header is too big"],
  ["a bug report", PRINTER, "typo in the title"],
  ["ok, and another request", "Do you want the prices rounded?", "ok now fix the footer"],
  ["no, and a remark on something else", "Do you want the prices rounded?", "no the footer is still broken"],
]) test("typed in T3, not an answer: " + name, async t => {
  const w = fixture(t);
  await w.sync();
  await w.end("The plan is drawn.\n\n" + q);
  w.begin(typed, MINE);
  await w.end("Fixed.");
  w.begin(REVIEW);
  await w.end("Nothing to change.\n\n" + q);
  agree(w, true);
});

test("the answer was not enough, asked in other words, then again in the old ones", async t => {
  const w = fixture(t);
  await w.sync();
  await w.end("The plan is drawn.\n\n" + PRINTER);
  await w.answer("The grey box");
  await w.end("I know no model called that.\n\nWhat brand is on the front?");
  agree(w, true);
  w.begin(REVIEW);
  await w.end("Fixed the sort.\n\n" + PRINTER);
  agree(w, true);
});
test("Zeus was away while the session asked again and then ran a review", async t => {
  const w = fixture(t);
  await w.sync();
  await w.end("The plan is drawn.\n\n" + PRINTER);
  await w.answer("The grey box");
  w.restart();
  w.add({ type: "assistant_message", role: "assistant", text: "I know no model called that.\n\n" + PRINTER });
  w.runs[0].status = "completed";
  w.begin(REVIEW);
  await w.end("Fixed the sort.");
  w.begin(REVIEW);
  await w.end("Nothing to change.\n\n" + PRINTER);
  agree(w, true);
});
test("T3 confirms the answer only after the session has asked again", async t => {
  const w = fixture(t);
  await w.sync();
  await w.end("The plan is drawn.\n\n" + PRINTER);
  const send = w.client.sendMessage;
  let release;
  w.client.sendMessage = async (...a) => { const r = await send(...a); await new Promise(ok => { release = ok; }); return r; };
  const answering = w.service.resolveCard({ cardId: w.pending()[0].id, decision: "respond", answers: { reply: "The grey box" } });
  while (!release) await new Promise(r => setTimeout(r, 5));
  await w.sync();
  await w.end("I know no model called that.\n\n" + PRINTER);
  release();
  await answering;
  await w.sync();
  assert.equal(w.pending().length, 1, "the second one is still open");
  w.begin(REVIEW);
  await w.end("Fixed the sort.");
  w.begin(REVIEW);
  await w.end("Nothing to change.\n\n" + PRINTER);
  agree(w, true);
});
test("question alerts were off while it asked again", async t => {
  const w = fixture(t), settings = w.service.store.getState().settings;
  await w.sync();
  await w.end("The plan is drawn.\n\n" + PRINTER);
  await w.answer("The grey box");
  settings.notifyOnNeedsInput = false;
  await w.end("I know no model called that.\n\n" + PRINTER);
  settings.notifyOnNeedsInput = true;
  w.begin(REVIEW);
  await w.end("Fixed the sort.\n\n" + PRINTER);
  agree(w, true);
});
for (const status of ["failed", "cancelled", "interrupted"]) test(`the run with the answer was ${status}, and it is asked again`, async t => {
  const w = fixture(t);
  await w.sync();
  await w.end("The plan is drawn.\n\n" + PRINTER);
  await w.answer("Bambu X1");
  await w.end("Stopped.", status);
  w.begin(REVIEW);
  await w.end("Fixed the sort.\n\n" + PRINTER);
  agree(w, true);
});
test("restarted between the answer and the end of its run, a repeat right away still shows", async t => {
  const w = fixture(t);
  await w.sync();
  await w.end("The plan is drawn.\n\n" + PRINTER);
  await w.answer("The grey box");
  w.restart();
  await w.end("I know no model called that.\n\n" + PRINTER);
  agree(w, true);
});
test("an answer on one session says nothing about another", async t => {
  const w = await later(t, "The plan is drawn.\n\n" + PRINTER, "Bambu X1", "Fixed the sort.");
  w.thread.threadId = "other"; w.thread.createdAt = new Date(Date.now() + 2000).toISOString();
  w.begin(REVIEW);
  await w.end("Done.\n\n" + PRINTER);
  assert.equal(w.pending().length, 1);
});
test("call notices agree with the card, for a repeat and for a new question", async t => {
  const w = await later(t, "The plan is drawn.\n\n" + PRINTER, "Bambu X1", "Fixed the sort.");
  for (const [end, waits] of [["Fixed.\n\n" + PRINTER, true], ["Fixed.\n\nWhich paper do you like?", true]]) {
    w.service.callWork.add("work");
    w.begin(REVIEW);
    await w.end(end);
    agree(w, waits, true);
  }
});
test("the same session id on another computer has its own record", async t => {
  const w = await later(t, "The plan is drawn.\n\n" + PRINTER, "Bambu X1", "Fixed the sort.");
  const { onComputer } = await import("../server/src/t3/computerIds.ts");
  const far = { ...w.thread, threadId: onComputer("laptop-env", "work"), title: "Far planner", computer: "Laptop", createdAt: new Date(Date.now() + 5000).toISOString() };
  const see = async more => w.service.watchOutcomes([{ ...far, ...more }], new Set(), "laptop-env");
  const now = (text, started = REVIEW) => { w.begin(started); w.add({ type: "assistant_message", role: "assistant", text }); return { latestRunId: w.runs[0].runId, itemCount: w.items.length }; };
  await see({ status: "running" });
  await see({ ...now("Done.\n\n" + PRINTER), status: "completed" });
  assert.equal(w.pending().length, 1, "an answer here does not speak for the other computer");
  const answered = w.service.store.getState().watch.answered;
  w.service.noteAnswered(w.pending()[0], "Bambu X1");
  assert.deepEqual(Object.keys(answered).sort(), [far.threadId, "work"].sort());
});
