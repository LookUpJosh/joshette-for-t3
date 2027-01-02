// Statements that were shown as questions, and the real questions that must stay. See docs/false-question-cards.md.
// The sentences are synthetic examples.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { SessionPush } from "../server/src/duet/push.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { askedInReply, askedOfZeus } from "../server/src/duet/waits.ts";
import { DuetStore } from "../server/src/store/db.ts";

/** Nobody has to do anything. */
export const STATEMENTS = [
  'If you said "Yes" to a reload and then wrote "Stop" while the page was loading, the first yes still counted.',
  'The review found another gap, now closed. If you said "Yes" to a reload and then wrote "Stop" while the page was loading, the first yes still counted. Now only a second yes or thanks keeps it active, and other messages cancel it.',
  "When the run ends, I'll report the result.",
  "When the run ends, I'll report back to you and say whether it is clean.",
];

/** Only Zeus can act on these. */
export const FOR_ZEUS = [
  "When you give me the turn, I'll run the file along with my own. If it fails with the browser hidden, I'll find the cause and report back, keeping all checks.",
  "**When you give me the slot:** I'll run the full suite on `abc1234`.",
  "Zeus: please put me in the queue for a turn on Atlas. I'll need it for a full run of abc2345 to compare with Example. I'll report the Example results when the run finishes.",
  "Example accepted it. The demo still has the old page, and validation passes.\n\nZeus: please put me in the queue for a turn on Atlas.",
  "The code is ready. I need from you: a turn for one full suite.",
  "Everything is written. I'm blocked until I get a turn for the full suite.",
  // More ways to ask for one.
  "I still need your go for browser tests on Atlas.",
  "**Can I have the full-suite slot?** The change is on my branch, and typecheck passes.",
  "May I run the browser tests on Atlas?",
  "Typecheck passes. Please give me a test turn.",
  "Both changes are done, and typecheck passes.\n\n**What I need from you:** tell me when Atlas is free. I'll then run the focused files and take the orchard pictures.",
  "The checker stopped halfway. I've told [Zeus: check the demo on the tablet](t3-thread://v2/x/y) about it.\n\nWhen you tell me I can test again, I'll have the checker pick up from there.",
  "The fix is written. I won't start the full suite until Zeus messages me that it's my turn.",
  "Once you tell me Atlas is free, I'll:\n1. Merge the latest main into my own branch.\n2. Run the focused files, and fix what fails.\n3. Have a separate session review the fixes.",
  "Maple is now reviewing the latest commit. I'll fix any small findings and report what it found. Until you give me a turn, I'll run nothing but typecheck and won't merge main.",
];

/** Something for the user, also beside one of the above. */
export const QUESTIONS = [
  // Nobody has to do anything for these, but every rule that left them out also hid real steps.
  "I won't edit any files until the full suite is done.",
  "The full suite is running. I won't edit any files until it finishes, because that would spoil the run.",
  "When you approved the payment, it went out twice. This is fixed. The second 40 euros are still gone.",
  "The full suite costs 30 dollars. I need a turn for this.",
  "I ran into a login wall, and I'll stop the test copy when you tell me the user is done.",
  "May I push exactly abc3456 to demo/checks? It starts another job.",
  "Two decisions for you: which name it gets, and whether it goes out today.",
  "Let me know which one you prefer.",
  // A request for a turn in the newer words, and something beside it that is the user's.
  ...["I won't release without your go-ahead.", "After that I'll push it.", "Then I'll merge it into main.", "With a clean run I can release it.", "I'll then delete the old folder.", "The key costs 20 dollars.", "Please sign in to Example.", "On the iPhone, open the new build.",
    "Blue or green?", "The old list or the new one is fine.", "Please confirm the remaining limit.", "Still open: the price.", "Nobody has read the last commit, a risk.", "Renew the certificate by Friday.", "It needs a token.", "Should another session read it too?",
    // From the second check.
    "The release goes out after that.", "The release is on hold.", "I have not released it.", "Then it goes live.", "The branch goes to main after the run.", "I won't merge main on my own.", "I'll force-push the branch.", "The old folder is deleted after the run.",
    "I'll wipe the old folder.", "I'll buy the domain.", "It's 12 EUR a month.", "The payment did not go through.", "The setup is at the QR code.", "The tablet was not tried.", "I made two versions of the page, A with a border and B without.",
    "The speaker hangs. Restart it.", "Start it again.", "Run the tests.", "## Known gaps\n\n- The sound was never heard.", 'The page now says "Alarm is on." Your call.', 'The log says "All is well now." Replace the fuse.', "The fix is ready; replace the fuse.",
    "Anna is reviewing the price and pays 20 USD.", "Typecheck passes, the old recordings get wiped next."]
    .flatMap((more) => [`Can I have the full-suite slot? ${more}`, `Tell me when Atlas is free. ${more}`, `I won't start the full suite until Zeus messages me.\n\n${more}`]),
  "When you tell me Atlas is free, I'll run the full suite and release it.",
  "Once you tell me Atlas is free, I'll:\n1. Run the focused files.\n2. Release it.",
  "Once you tell me Atlas is free, I'll:\n1. Merge the newest main.\n2. Run the full suite.\n3. The release.",
  "The router hangs. Restart it. Please put me in the queue for a turn.",
  "I need your go for the tests on the iPhone.",
  "May I run the tests?",
  "Can I have the slot at the dentist?",
  "Tell me when Atlas is free for the workmen.",
  "I won't start the full suite until you have signed in.",
  // Not over yet, or held for a word.
  "Once you've approved it, I'll send the invoice.",
  "If you decided on blue, the sign needs a new logo.",
  "I stopped until you approved the price.",
  "When you said yes to the merge, I held it, because main had moved.",
  "If you approved it on your phone, it never arrived.",
  "If you picked the blue one, I ordered the wrong paint.",
  "If you told Anna already, tell me what she said.",
  "When you confirmed the date, the hotel raised the price. Should I still book it?",
  "After you approved the plan, the price changed. Please confirm the new one.",
  "After you approved the plan, the price changed. You have to sign again.",
  "When you gave me the list, two names were missing: who are they?",
  // Waits for more than a run.
  "I won't publish until you have seen it.",
  "I won't release until the checks are done and you say yes.",
  "You can do the phone test tonight. I won't release until the test is done.",
  "Plug the board in. I won't go on until the test is done.",
  "I can't continue until the key is there.",
  "I won't start until it's done.",
  "I won't pay the bill until the landlord confirms.",
  "I won't delete anything until the run ends unless you tell me to.",
  "The suite is running. I can't merge until it finishes without your approval.",
  // A turn, and something only the user can give.
  "I need a turn for the full suite. Should I use the old data?",
  "I need a turn for the full suite. Please sign in to Example.",
  "I need a turn for the full suite. You need to renew the certificate.",
  "I need a turn for the full suite and your OK for the new wording.",
  "When you give me the turn, I'll run the full suite and release it.",
  "When you give me the turn, I'll run the full suite and delete the old folder.",
  "Tell me whether I should wait for a turn or skip the full suite.",
  "I need a turn for the full suite.\n\nDecision for you: blue or green.",
  "The installer is ready. Your turn at 2FA.",
  "It's your turn: pick a colour for the full suite badge.",
  "I need a slot for the dentist.",
  "When you give me a slot, I'll book the eye test.",
  "I'll delete it when you tell me the user is done.",
  "I'll go on when you tell me the user has decided.",
  "Zeus: please ask the user which plan to take.",
  // From the independent check: a test or a run the user makes, and a step with a consequence that is held.
  ...["the lock screen test is done", "the phone test is done", "the hand tests are finished", "the tests are done on a real iPhone", "the trial run is over", "the full suite is done"].map((end) => `The new build is ready. I won't merge until ${end}.`),
  "The phone tests have started. I won't edit the page until they're done.",
  // A second condition, or a step, behind the run.
  ...["and the texts are approved", "and Anna agrees", "and the price is settled", "or the price is settled", "so please read it now", "because the login is missing"].map((more) => `I won't edit any files until the full suite is done, ${more}.`),
  "I won't edit any files until the run ends; renew the certificate meanwhile.",
  // It happened, and went wrong.
  "When you approved the payment, the bank declined it.",
  "After you confirmed the order, the shop cancelled it.",
  "When you approved the restart, the request expired before it arrived.",
  "After you approved the install, Windows refused it.",
  "After you approved the sign-in, no code arrived.",
  "When you said yes to the merge, I skipped it, because main had moved.",
  "After you approved the release, the checks failed and I rolled it back.",
  "After you approved the plan, the price changed; sign it again.",
  "If you approved that charge, it went through twice.",
  "After you confirmed the end of the contract, the fee still applied. Cancel it at the bank.",
  // Something else in the reply is the user's.
  ...["Renew the certificate by Friday.", "Your Apple certificate expires tomorrow.", "Approve the pull request on Example.", "Add the DNS record at the registrar.", "The login for the test site is missing.", "The budget is still open.",
    "Plug the phone in before that.", "Log in to the test account, the session there expired.", "The phone has to be unlocked for it.", "The pull request is ready for your review.",
    "Options: A keeps the old list, B drops it.", "Still open:\n\n- the price\n- the name of the app", "What is left for the release:\n\n- Sign the contract\n- Renew the certificate"]
    .flatMap((step) => [`I won't edit any files until the full suite is done. ${step}`, `I need a turn for the full suite. ${step}`]),
  "(I won't edit any files until the full suite is done.) You should call the bank.",
  "I need a turn for the full suite. Then I merge and release.",
  "I need a turn for the full suite. After that I'll push it to main.",
  // A turn, and something more in the same sentence.
  "I need the bucket's name before my turn for the full suite.",
  "I need a decision on the price before the next turn for the full suite.",
  "Tell me the colour before my turn for the full suite.",
  ...["a decision on the price", "the new logo", "an OK for the new wording"].map((more) => `I need a turn for the full suite and ${more}.`),
  "I need two things: a turn for the full suite and the signed contract.",
  ...["go live", "close the old account", "turn the server off", "change the price to 30"].map((more) => `When you give me the turn, I'll run the full suite and then ${more}.`),
  "I need an earlier slot at the clinic for the tests.",
  "I need a turn for the full suite. The test page needs a token.",
  // From the second check: a question beside it that is no card by itself, a heading, a step afterwards, and wider words.
  ...["The old list or the new one?", "The old data can go, right?", "And the old folder?", "In which folder does the old data belong?"].flatMap((q) => [
    `The list now loads once.\n\n${q}\n\nThe full suite is running. I won't edit any files until it finishes, because that would spoil the run.\n\nAll is saved on the branch.`,
    `The list now loads once.\n\n${q}\n\nIf you said "Yes" and then wrote "Stop", the first yes still counted.\n\nAll is saved on the branch.`]),
  ...["Then I'll push and release it.", "After that I'll merge it to main.", "Then I'll delete the old data.", "Only the OK for the merge is left.", "The colour is still undecided.", "My question from yesterday still stands.", "The key should be rotated.",
    "I'm unsure whether the old data can go.", "The command for the board:\n\n```\nflash now\n```", "\n\n## Open\n\n- The price\n- The name of the app", "Left for the user: the phone test."]
    .flatMap((more) => [`I won't edit any files until the full suite is done. ${more}`, `I need a turn for the full suite. ${more}`]),
  ...["continue with the release", "go on with the merge", "fix the live site"].map((more) => `I won't edit any files until the full suite is done, and then I'll ${more}.`),
  "I need a slot for a test run on production.",
  // From the third check: steps in and around a plan, and right before a request.
  "I won't touch the draft you still have to approve until the run ends.",
  "I won't edit any files until the run ends, and then I'll find the cause and restart Zeus.",
  "The run on the iPhone is under way. I won't change the page until it's done.",
  "The full suite is not running yet. I won't touch the page until it's done.",
  ...["I don't know if the old data can go.", "The certificate runs out on Friday.", "I want to delete the old folder.", "There are two ways: a new page or a new tab.", "The server is down."].map((step) => `${step} I need a turn for the full suite.`),
  ...["Your approval is required for the merge.", "Example is asking for a code.", "Release 2.4 is ready and wants a yes.", "Whether the old data is safe to delete is unknown.", "Pay Anna, she has asked twice."].map((step) => `${step}\n\nZeus: please put me in the queue for a turn on Atlas.`),
  "When you give me the slot, I'll run the new file on production.",
  "I need a turn for a test run on iPhone.",
  "The build is on the phone. I won't change anything until the test run is over.",
  ...["Renew the certificate by Friday.", "Pay Anna tomorrow.", "The login for the test site is missing.", "Approve the request that was sent."].map((step) => `${step}\n\nZeus: please put me in the queue for a turn on Atlas.`),
];

for (const text of STATEMENTS) test("a statement: " + JSON.stringify(text), () => {
  assert.equal(askedInReply(text), null, askedInReply(text)?.text);
  assert.equal(askedOfZeus(text), null);
});
for (const text of FOR_ZEUS) test("for Zeus: " + JSON.stringify(text), () => {
  assert.equal(askedInReply(text), null, askedInReply(text)?.text);
  assert.match(askedOfZeus(text) ?? "", /turn|slot|Atlas|test again|full suite/);
});
for (const text of QUESTIONS) test("a question: " + JSON.stringify(text), () => {
  assert.ok(askedInReply(text));
  assert.equal(askedOfZeus(text), null, "never in both places");
});

/** Sample report. Both are for Zeus, but leaving them out takes a looser look at the rest of the reply, and that loses real steps. */
const STILL_A_CARD = "The review is done. Nobody has checked the latest change.\n\n- When you see `ASKS ZEUS`, please check the full note for any other request for the user.\n\nWhen you give me the turn, I'll merge the latest demo, run the small checks, then run the full suite using `t3_background_wait`.";
test("known limit: a long report to Zeus that ends with its plan for the turn", { todo: "the card stays" }, () => {
  assert.equal(askedInReply(STILL_A_CARD), null);
  assert.match(askedOfZeus(STILL_A_CARD) ?? "", /turn/);
});

/** A T3 stand-in with one session. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-false-question-"));
  const thread = { threadId: "work", projectId: "p", title: "Garden planner", link: "https://app.t3.codes/threads/example/work", status: "running",
    latestRunId: "r1", itemCount: 0, updatedAt: "0", createdAt: new Date(Date.now() + 1000).toISOString() };
  const items = [], pushes = [], runs = [{ runId: "r1", ordinal: 1, status: "running", startedAt: "x" }];
  const add = (item) => {
    items.push({ itemId: "i" + items.length, position: items.length, runId: thread.latestRunId, status: "completed", kind: item.type, ...item });
    thread.itemCount = items.length; thread.updatedAt = String(Number(thread.updatedAt) + 1);
  };
  const client = {
    listProjects: async () => [{ id: "p", title: "Project" }], listThreads: async () => [{ ...thread }],
    getCapabilities: async () => [{ models: [] }], readEnvironment: async () => null,
    listEnvironmentLinks: async () => [], listScheduledTasks: async () => [], listPendingRequests: async () => [],
    readThread: async () => ({ thread: { ...thread }, items: [], runs, raw: { thread: {} } }),
    readThreadFromPosition: async (_, opts) => ({ thread: { ...thread }, runs, latestPosition: items.length - 1,
      items: items.filter((i) => i.position > (opts.afterPosition ?? -1) && (opts.view === "activity" || /message/.test(i.type))).map((i) => ({ ...i })) }),
  };
  const open = () => {
    const service = new DuetService(new DuetStore(dir));
    service.client = client;
    service.push = new SessionPush(service.store, async (_, body) => { pushes.push(JSON.parse(body)); });
    return service;
  };
  const w = { thread, pushes, service: open() };
  w.service.push.subscribe({ endpoint: "https://web.push.apple.com/example", keys: {
    auth: Buffer.alloc(16).toString("base64url"), p256dh: Buffer.alloc(65).toString("base64url") } });
  w.restart = () => { w.service.store.flush(); w.service = open(); };
  w.end = async (text) => {
    add({ type: "assistant_message", role: "assistant", text });
    thread.status = runs[0].status = "completed";
    await w.service.syncFromT3();
    await w.service.syncFromT3();
  };
  w.withdraw = () => {
    runs.unshift({ runId: "r2", ordinal: 2, status: "cancelled", startedAt: null });
    Object.assign(thread, { latestRunId: "r2", status: "cancelled", updatedAt: "withdrawn" });
  };
  w.goOn = async () => {
    runs.unshift({ runId: "r3", ordinal: 3, status: "running", startedAt: "x" });
    Object.assign(thread, { latestRunId: "r3", status: "running" });
    add({ type: "user_message", role: "user", text: "You have the turn." });
    await w.service.syncFromT3();
  };
  /** What Zeus is told of the session, among many busy ones. */
  w.told = (mode) => {
    const busy = Array.from({ length: 20 }, (_, i) => ({ threadId: "busy" + i, title: "Busy " + i, status: "running" }));
    return new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", threads: [...busy, ...w.service.getSnapshot().t3.threads], projects: [], memories: [], rules: [],
      channel: { id: "everything", name: "Everything" }, userMessage: "hi", channelMessages: [] }).message.split("\n").find((l) => l.startsWith("- [") && l.includes("Garden planner")) ?? "";
  };
  w.posts = () => w.service.getSnapshot().messagesByChannel.everything.filter((m) => m.source === "proactive" && m.cards?.length);
  add({ type: "user_message", role: "user", text: "Plan the garden" });
  t.after(() => { w.service.store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return w;
}

function quiet(w) {
  const snap = w.service.getSnapshot();
  assert.equal(snap.pendingCards.length, 0, "no card");
  assert.equal(Boolean(snap.t3.threads[0].hasPendingRequest), false, "Sessions and Tasks");
  assert.equal(w.posts().length, 1);
  assert.doesNotMatch(w.posts()[0].content, /finished and asks/);
  assert.equal(w.pushes.at(-1)?.title, "Session finished");
}

test("a statement is a finished session everywhere", async (t) => {
  const w = fixture(t);
  await w.service.syncFromT3();
  await w.end(STATEMENTS[0]);
  quiet(w);
  for (const mode of ["chat", "voice"]) assert.doesNotMatch(w.told(mode), /NEEDS INPUT|ASKS ZEUS/);
});

test("a request for Zeus gives the user no card, and Zeus is told until the session goes on, also after a restart", async (t) => {
  const w = fixture(t);
  await w.service.syncFromT3();
  await w.end(FOR_ZEUS[0]);
  quiet(w);
  const told = () => { for (const mode of ["chat", "voice"]) { assert.match(w.told(mode), /ASKS ZEUS \("When you give me the turn/); assert.doesNotMatch(w.told(mode), /NEEDS INPUT/); } };
  told();
  w.restart();
  await w.service.syncFromT3();
  told();
  // A late step of the same run is no answer, nor is a message that was withdrawn before it started.
  w.thread.itemCount += 1; w.thread.updatedAt = "late";
  await w.service.syncFromT3();
  told();
  w.withdraw();
  await w.service.syncFromT3();
  await w.service.syncFromT3();
  told();
  await w.goOn();
  assert.doesNotMatch(w.told("chat"), /ASKS ZEUS/);
});

test("with alerts for questions off, Zeus is still told", async (t) => {
  const w = fixture(t);
  w.service.store.getState().settings.notifyOnNeedsInput = false;
  await w.service.syncFromT3();
  await w.end(FOR_ZEUS[0]);
  quiet(w);
  assert.match(w.told("chat"), /ASKS ZEUS/);
});

test("a real question beside it is still the user's, everywhere", async (t) => {
  const w = fixture(t);
  await w.service.syncFromT3();
  await w.end("I need a turn for the full suite.\n\nMay I push exactly abc3456 to demo/checks? It starts another job.");
  const snap = w.service.getSnapshot();
  assert.equal(snap.pendingCards.length, 1);
  assert.equal(snap.t3.threads[0].hasPendingRequest, true);
  assert.match(w.posts()[0].content, /finished and asks/);
  for (const mode of ["chat", "voice"]) assert.match(w.told(mode), /NEEDS INPUT/);
});

test("a request for Zeus and work in the background stand on the same line, and neither falls off the list", () => {
  const busy = Array.from({ length: 20 }, (_, i) => ({ threadId: "busy" + i, title: "Busy " + i, status: "running" }));
  const own = { projectId: "p", status: "completed" };
  const threads = [...busy, { ...own, threadId: "both", title: "Both", asksZeus: "I need a turn for the full suite.", background: true },
    { ...own, threadId: "ask", title: "Ask", asksZeus: "I need a turn for the full suite." }];
  for (const mode of ["chat", "voice"]) {
    const { message } = new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", threads, projects: [], memories: [], rules: [],
      channel: { id: "everything", name: "Everything" }, userMessage: "hi", channelMessages: [] });
    assert.match(message, /\[completed, BACKGROUND WORK STILL RUNNING\] "Both".*ASKS ZEUS \("I need a turn/);
    assert.match(message, /\[completed\] "Ask".*ASKS ZEUS \("I need a turn/);
  }
  // Without a request it still comes before the sessions at rest.
  const rest = Array.from({ length: 20 }, (_, i) => ({ ...own, threadId: "rest" + i, title: "Rest " + i }));
  const { message } = new CoordinatorContextManager().buildEnvelope({ mode: "chat", coordId: "c", threads: [...rest, { ...own, threadId: "dot", title: "Dot", background: true }], projects: [], memories: [], rules: [],
    channel: { id: "everything", name: "Everything" }, userMessage: "hi", channelMessages: [] });
  assert.match(message, /BACKGROUND WORK STILL RUNNING\] "Dot"/);
});
