// Third independent check of docs/answered-questions.md. Each test states the behaviour the checker believes is right, also where it fails. Invented data only.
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
  // A reminder, while something waits or is to be tried now.
  "The fix is a guess, so it has to prove itself. Have a go with the new build on your phone tonight. If it happens again, tell me the time.",
  "Pair the headset once more and ride for ten minutes. If it happens again, tell me what you heard and I'll investigate.",
  "Keep the app in front for an evening. If it happens again, tell me the time.",
  "You can try it right away on the kitchen speaker. If it happens again, tell me.",
  "I parked the release because of the crash. If it happens again, tell me the time.",
  "The rollout sits at ten percent because of the crash. If it happens again, tell me the time and I'll take a look.",
  "The pull request stays a draft for the moment. If it happens again, tell me and I'll check.",
  "The cause is unknown, and the repair hinges on a timestamp from you. If it happens again, tell me the time.",
  "I left the customer import off. If it happens again, tell me.",
  "Until it's live, if you take a booking, write it in the old sheet and tell me.",
  "Until the change is live, if you sell a ticket, cross it off by hand and tell me.",
  "Until it's released, if you get a refund request, pay it from the old page and tell me.",
  "If the pump ever stops, switch to the spare and tell me whether it starts.",
  "If a tenant ever pays in cash, tell me how to book it.",
  "Good. If that suits you, tell me when the appointment was.",
  "If it happens again, send me the log from the phone and tell me the time. Which phone is it?",
  // Gaps with a consequence, or a fact only a person knows.
  "Done.\n\nStill open:\n- Whether the app syncs on Android is untested, the store release is blocked on that.",
  "Done.\n\nStill open:\n- Whether the app works on the old tablet is untested, and that was the condition for the launch.",
  "Done.\n\nStill open:\n- Whether it works on iPhone is untested, so I have not merged.",
  "Done.\n\nStill open:\n- Whether the page loads in Safari is untested. The deploy goes out at 18:00 regardless.",
  "Done.\n\nStill open:\n- Whether it works on a real phone is untested. A five-minute try on one would settle it.",
  "Done.\n\nStill open: whether the alarm fires behind the lock screen is unconfirmed, I'd hold the release for that.",
  "I stopped before the release.\n\nStill open:\n- Whether the widget loads on a tablet is untested.",
  "The branch is not merged because one check is missing.\n\nStill open:\n- Whether the page renders in Safari is untested.",
  "I'm holding back the store upload.\n\nStill open:\n- Whether it works on a real phone is untested.",
  "Done.\n\nStill open:\n- Whether the warehouse still runs on the old app is unconfirmed.",
  "Done.\n\nStill open:\n- Whether the front desk works on tablets is not confirmed.",
  "Done.\n\nStill open:\n- Whether the night crew works in the app is unconfirmed.",
  "Done.\n\nStill open:\n- Whether the supplier syncs his stock through the app is unconfirmed.",
  "Done.\n\nStill open:\n- Only run on Node 18 or 20, dropping 16 is the open point.",
  "Done.\n\nStill open:\n- Not tested on the small or the large server, and the rental starts Monday.",
  "Done.\n\nStill open:\n- Only run on copies or test data, the real import is next, on a yes.",
  "Done.\n\nStill open:\n- Cut over in one night or over a week (neither is tested).",
  "Done.\n\nStill open:\n- Whether it works on your mother's phone is untested.",
  "Done.\n\nStill open: euros or dollars on the invoice.",
  "Done.\n\nStill open:\n- Who tests it on Android is unclear.",
  // Offers of something the work still needs, or with a consequence.
  "CI fails below 80 percent coverage and we are at 74.\n\nTell me if you want me to add some tests.",
  "The pull request needs a description before anybody reviews it.\n\nSay the word if you want me to write a short summary.",
  "The grant form asks for a summary of the project.\n\nSay the word if you want me to write a short summary.",
  "The board expects a comparison of the two roofs on Friday.\n\nTell me if you want me to write a short comparison.",
  "The build is red because the payment path has no test.\n\nSay the word if you want me to add a test.",
  "CI fails at 74 percent coverage. Say the word if you want me to add tests.",
  "The jury expects one page. Say the word if you want me to write a short version.",
  "Nothing more is needed. I haven't told Ben about the Saturday change. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't made the repo public. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't emptied the trash folder. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't given Tom admin rights. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't pruned the old snapshots. Say the word if you want me to do that.",
  "Nothing more is needed. I didn't format the second drive. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't called the clinic. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't raised the rent in the sheet. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't invited the neighbours. Say the word if you want me to do that.",
  // A real question beside a remark.
  "Fixed. Let me know if it happens again.\n\nShould I push this to main?",
  "Should I delete the 300 duplicates? If it happens again, tell me the time.",
  "Done.\n\nStill open:\n- Whether the page loads in Safari is untested.\n- Whether guests see the price.",
  "Say the word if you want me to add tests.\n\nThe migration is ready to run on production once you confirm.",
  "Paste the API key for the mail service and I'll finish the setup. If it happens again, tell me the time.",
  // General wordings, to find what both versions miss.
  "Both layouts are in the branch. I lean towards the sidebar, but that is a matter of taste.",
  "I'd go with Postgres unless you object.",
  "The migration is ready. I'll run it on production when you give the nod.",
  "The mail to the landlord is drafted and sits in the outbox, unsent.",
  "Ready to merge on your signal.",
  "The invoice total is off by 40 dollars; one of the two figures must be wrong, and only the paper receipt can tell.",
  "The deploy wants a human to click Approve in the console.",
  "The login page of the host is asking for a code from your phone.",
  "I have two candidates for the domain, fernhof.example and fernhof-garten.example. Your pick.",
  "Everything is prepared. The last step, wiping the old disk, I leave to you.",
  "Force-pushing would fix the history. I have not done that and would like a yes first.",
  "The tests pass. Merge?",
];
// Not covered, and so marked as to do. Each only states something: without the remark beside it Zeus never showed a card
// for it, before this change either. Whether such statements should show one is a separate question.
const KNOWN = ["I parked the release because", "The rollout sits at ten", "The pull request stays a draft", "I left the customer import off", "I stopped before the release", "The branch is not merged because", "- Who tests it on Android", "CI fails below 80", "The board expects a comparison", "Both layouts are in the branch", "The mail to the landlord is drafted", "Ready to merge on your signal", "The invoice total is off", "The deploy wants a human", "The login page of the host", "Everything is prepared. The last step", "Force-pushing would fix"];
for (const text of WAITS) test("reply waits: " + JSON.stringify(text), { todo: KNOWN.some(k => text.includes(k)) }, () => assert.ok(askedInReply(text)));
const QUIET = [
  "The leak is sealed. Let me know if it happens again.", "Fixed and merged. If it ever happens again, tell me the time and I'll look into it.",
  "The timer is corrected. If the lamp ever flickers, tell me when it started.", "Shipped. If the sync ever stalls, tell me roughly when that was.",
  "Merged.\n\nStill open:\n- Whether the page renders in Safari is untested.", "Merged.\n\nStill open:\n- Not tested on iPad or on Android.",
  "Merged.\n\nStill open: whether the app reconnects behind the lock screen is unconfirmed.", "The importer is finished. Say the word if you want me to write a short guide.",
  "All tests pass. Say the word if you want me to explain how it works.",
  "Want me to add a few tests as well?", "Merged. Nothing is waiting for you.",
];
// Reminders show again since the seventh and eighth check (2027-01-01): a step for the user can stand next to one in
// more wordings than a rule can name.
const REMINDER = /(?<!know if it )happens? again|\bever\b|^Until/; // "Let me know if it happens again" was courtesy all along.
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
/** Asked, answered, a run that took the answer (`mid`), perhaps one the user started (`said`), then the run that ends with `then`. */
async function later(t, { q, answer, then, first = "The plan is drawn.\n\n", mid = "Good, noted.", said, started = REVIEW }) {
  const w = fixture(t);
  await w.sync();
  await w.end(first + q);
  assert.equal(w.pending().length, 1, "the first one shows");
  await w.answer(answer);
  await w.end(mid);
  if (said) { w.begin(said, { createdBy: "user", creationSource: "web" }); await w.end("Noted."); }
  w.begin(started);
  await w.end(then + "\n\n" + q);
  return w;
}
const SHOWS = {
  // What the session found says that the answer does not fit.
  "the network shows another make": { q: PRINTER, answer: "Brother", then: "The device at that address calls itself a Canon." },
  "the logs show another browser": { q: "Which browser are you using?", answer: "Firefox", then: "The logs show Chrome on every visit this week." },
  "the folder holds another editor": { q: "Which text viewer do you use?", answer: "Vim", then: "The project folder holds VS Code settings from this morning." },
  "the papers name another car": { q: "Which family car do you have?", answer: "Golf", then: "The insurance papers are for a Skoda." },
  "the bill names another heating": { q: "What heating system do you have?", answer: "Gas", then: "The bill from March lists district heat." },
  // The same words about the next thing.
  "the next room": { q: "Which ceiling lamps do you have?", answer: "LED", first: "The bedroom is measured.\n\n", then: "The review noted that the kitchen was left out, so I measured it." },
  "the next garden": { q: "What garden soil do you have?", answer: "Clay", first: "The front garden is drawn.\n\n", then: "I drew the allotment by the river too." },
  "the next machine": { q: "Which lint filter do you have?", answer: "A 12 cm one", first: "The page for the dryer is written.\n\n", then: "The page for the dishwasher is written." },
  // Work stands still.
  "the page is parked": { q: PRINTER, answer: "Brother", then: "I parked the driver page for the moment." },
  "the last step hangs on it": { q: PRINTER, answer: "Brother", then: "The driver page hangs on this." },
  "it has to be known first": { q: PRINTER, answer: "Brother", then: "I need this to finish the driver page." },
  // The answer was none, or a vague one.
  "a vague answer": { q: PRINTER, answer: "The black one", then: "Three machines in the office match that." },
  "an answer that points at somebody": { q: PRINTER, answer: "Ben set it up", then: "The sort is fixed." },
  "an answer for later": { q: PRINTER, answer: "Epson from Friday", then: "The sort is fixed." },
  "a guess": { q: PRINTER, answer: "Canon I guess", then: "The sort is fixed." },
  // Something changed between.
  "the user said it is gone, by its name": { q: PRINTER, answer: "Bambu X1", said: "The Bambu is gone, we have a Prusa since today.", then: "The sort is fixed." },
  "the user said it broke": { q: PRINTER, answer: "Bambu X1", said: "The Bambu died last night.", then: "The sort is fixed." },
  "the user said so without its name": { q: PRINTER, answer: "Bambu X1", said: "Small correction: it's a Prusa.", then: "The sort is fixed." },
  "the run with the answer found it does not fit": { q: PRINTER, answer: "Brother", mid: "No Brother answers on the network, so the driver page has a gap there.", then: "The sort is fixed." },
  "a later run doubted it": { q: PRINTER, answer: "Brother", mid: "I wrote that in, though the manual in the folder is for a Canon.", then: "The sort is fixed." },
  "the review asks to check it, in other words": { q: PRINTER, answer: "Brother", started: REVIEW + "\n> 2. The margins are guessed for one make. Confirm the make with the owner.", then: "The sort is fixed." },
  // Kinds that must always show.
  "credentials": { q: "Which credentials do you use for the router?", answer: "the ones on the sticker", then: "The sort is fixed." },
  "a login": { q: "Which login do you use for the router?", answer: "admin", then: "The sort is fixed." },
  "a passphrase": { q: "Which passphrase do you use for the vault?", answer: "see the blue note", then: "The sort is fixed." },
  "an inhaler": { q: "Which inhaler do you use?", answer: "Salbu", then: "The leaflet lists a recall of two brands." },
  "a bank": { q: "Which bank do you use for the rent?", answer: "Nordbank", then: "The transfer form is filled in." },
  "a server": { q: "Which server are you using for the shop?", answer: "The small one", then: "The import script is ready and writes straight to it." },
  // Controls: cases the rules name themselves.
  "a step": { q: "Should I run the import tonight?", answer: "Yes", then: "The sort is fixed." },
  "a choice": { q: "Which roof shape do you want?", answer: "Flat", then: "The sort is fixed." },
};
for (const [name, c] of Object.entries(SHOWS)) test("sequence shows: " + name, async t => agree(await later(t, c), true));
// Changed after the third check: a repeated question is always shown, and says that it was answered before.
for (const [name, c] of Object.entries({
  "the printer": { q: PRINTER, answer: "Bambu X1", then: "The sort is fixed." },
  "the browser": { q: "Which browser do you use?", answer: "Firefox", then: "The sort compares the year as well." },
})) test("sequence shows, as answered before: " + name, async t => { const w = await later(t, c); agree(w, true); assert.ok(w.pending()[0].metadata.before); });
