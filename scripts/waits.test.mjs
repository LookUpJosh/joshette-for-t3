import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetCardView } from "../web/src/components/DuetCardView.tsx";
import { CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { SessionPush } from "../server/src/duet/push.ts";
import { DuetService, plainSummary } from "../server/src/duet/service.ts";
import { askedInReply, openWaits, redactSecrets, runThatWorked } from "../server/src/duet/waits.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { BUILDER } from "./fixtures/replies-builder.mjs";
import { CHECKER, TARGETED } from "./fixtures/replies-checker.mjs";
import { LATER_1, LATER_2, LATER_3, LATER_4, LATER_5 } from "./fixtures/replies-later.mjs";
import { OWN as OWN_SET } from "./fixtures/replies-own.mjs";

const LINK = "https://app.t3.codes/threads/example/work";
const ASK = "The push didn't go through. The repo looks private now, and that kind of token only works on public ones.\n\n" +
  "It was public when I checked earlier. **Did you make it private?** If not, check the repo's settings.\n\nNothing is lost.\n\n" +
  "1. Make it public again.\n2. Keep it private and create a new token.\n\nTell me which one you've done, and I'll open one new card.";

/** A T3 stand-in that keeps a real timeline, so the paging and the status changes are exercised. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-waits-"));
  const thread = { threadId: "work", projectId: "p", title: "Push the notes", link: LINK, status: "running",
    latestRunId: "r1", itemCount: 0, updatedAt: "0", createdAt: new Date(Date.now() + 1000).toISOString() };
  const items = [], sent = [], reads = [], pushes = [];
  const world = { thread, items, sent, reads, pushes, dir, down: false, archived: false, hidden: false,
    runs: [{ runId: "r1", ordinal: 1, status: "running", startedAt: "x" }] };
  const touch = () => { thread.itemCount = items.length; thread.updatedAt = String(Number(thread.updatedAt) + 1); };
  world.add = item => {
    items.push({ itemId: "i" + items.length, position: items.length, runId: thread.latestRunId, status: "completed", kind: item.type, ...item });
    touch();
    return items.at(-1);
  };
  world.set = (item, status) => { item.status = status; touch(); };
  world.finish = (text, status = "completed") => {
    if (text) world.add({ type: "assistant_message", role: "assistant", text });
    thread.status = world.runs.at(-1).status = status;
    touch();
  };
  world.add({ type: "user_message", role: "user", text: "Push the notes" });
  const client = {
    listProjects: async () => [{ id: "p", title: "Project" }],
    listThreads: async () => world.hidden ? [] : [{ ...thread }],
    getCapabilities: async () => [{ models: [] }], readEnvironment: async () => null,
    listEnvironmentLinks: async () => [], listScheduledTasks: async () => [],
    listPendingRequests: async () => [],
    readThread: async () => {
      if (world.down) throw Error("down");
      return { thread: { ...thread }, items: [], runs: world.runs, raw: { thread: { archived: world.archived } } };
    },
    readThreadFromPosition: async (_, opts) => {
      if (world.down) throw Error("down");
      reads.push(opts.afterPosition ?? -1);
      const list = items.filter(i => i.position > (opts.afterPosition ?? -1) &&
        (opts.view === "activity" || /message/.test(i.type))).map(i => ({ ...i }));
      return { thread: { ...thread }, items: list, runs: world.runs, latestPosition: items.length - 1 };
    },
    sendMessage: async (threadId, message) => {
      sent.push({ threadId, message });
      return { runId: "next" };
    },
  };
  const open = () => {
    const store = new DuetStore(dir);
    const service = new DuetService(store);
    service.client = client;
    service.push = new SessionPush(store, async (_, body) => { pushes.push(JSON.parse(body)); });
    return service;
  };
  const service = open();
  service.push.subscribe({ endpoint: "https://web.push.apple.com/example", keys: {
    auth: Buffer.alloc(16).toString("base64url"), p256dh: Buffer.alloc(65).toString("base64url") } });
  t.after(() => { service.store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  const posts = (s = service) => s.getSnapshot().messagesByChannel.everything.filter(m => m.source === "proactive" && m.cards?.length);
  return { ...world, world, client, service, open, posts, pending: (s = service) => s.getSnapshot().pendingCards };
}

const markup = card => renderToStaticMarkup(React.createElement(DuetCardView, { card, onOpenSession() {}, onOpenArtifact() {}, onResolveCard: async () => {} }));
const secretItem = { type: "secret_request", status: "waiting", title: "GitHub token to push the notes", text: "Asked the user for GitHub token to push the notes: pending." };

test("an open secret card is posted once, links to T3, and closes when T3 closes it", async t => {
  const f = fixture(t);
  await f.service.syncFromT3();
  assert.equal(f.posts().length, 0);
  const card = f.world.add(secretItem);
  await f.service.syncFromT3();
  await f.service.syncFromT3();
  assert.equal(f.posts().length, 1);
  assert.match(f.posts()[0].content, /Push the notes.*waiting for a secret: GitHub token.*Never enter it here/s);
  assert.ok(f.posts()[0].content.includes(LINK));
  const html = markup(f.pending()[0]);
  assert.match(html, /Go answer in T3/);
  assert.ok(html.includes(`href="${LINK}"`));
  assert.doesNotMatch(html, /<textarea|<input|Send answer/);
  assert.equal(f.pushes.length, 1);
  assert.doesNotMatch(JSON.stringify(f.pushes), /GitHub|Push the notes|work/);
  assert.equal(f.service.getSnapshot().t3.threads[0].hasPendingRequest, true);

  // A restart keeps the card and stays quiet, even with 200 later items in the way.
  for (let i = 0; i < 200; i++) f.world.add({ type: "command_execution", text: "step" });
  f.service.store.flush();
  const again = f.open();
  await again.syncFromT3();
  assert.equal(f.posts(again).length, 1);
  assert.equal(f.pending(again).length, 1);
  again.store.flush();
  await assert.rejects(f.service.resolveCard({ cardId: f.pending()[0].id, decision: "respond", answers: { reply: "x" } }), /in T3/);

  f.world.set(card, "completed");
  await f.service.syncFromT3();
  assert.equal(f.pending().length, 0);
  assert.equal(f.posts()[0].cards[0].body, "Answered in T3.");
  assert.equal(f.service.getSnapshot().t3.threads[0].hasPendingRequest, false);

  // A second card in the same session is a new request.
  const second = f.world.add(secretItem);
  await f.service.syncFromT3();
  assert.equal(f.posts().length, 2);
  f.world.set(second, "cancelled");
  await f.service.syncFromT3();
  assert.equal(f.posts()[1].cards[0].body, "Closed in T3 without an answer.");
  assert.equal(f.pushes.length, 2);
});

test("nothing reaches a session while its secret or approval card is open", async t => {
  const f = fixture(t);
  for (const item of [secretItem, { type: "approval_request", status: "waiting", text: "npm publish" }]) {
    // Opened after the last poll, so only a check at send time can catch it.
    await f.service.syncFromT3();
    const card = f.world.add(item);
    await assert.rejects(f.service.sendToSession("work", "one more thing"), /Not sent.*(secret card|approval)/);
    await assert.rejects(f.service.executeApprovalAction({ type: "send_message", summary: "", payload: { threadId: "work", message: "hi" } }), /Not sent/);
    assert.equal(f.sent.length, 0);
    f.world.set(card, "completed");
    await f.service.sendToSession("work", "one more thing");
    assert.equal(f.sent.splice(0).length, 1);
  }
  f.world.down = true;
  await assert.rejects(f.service.sendToSession("work", "x"), /nothing was sent/);
  assert.equal(f.sent.length, 0);
});

test("an approval shows its command without credentials and can only be answered in T3", async t => {
  const f = fixture(t);
  const card = f.world.add({ type: "approval_request", status: "waiting",
    text: "curl -H 'Authorization: Bearer abcdef123456' https://example.test\nThis command requires approval" });
  await f.service.syncFromT3();
  // The chat line names the session, never the command: that is on the card, folded (approval-card.test.mjs).
  assert.match(f.posts()[0].content, /waiting for your approval\. Go allow or deny it in T3/);
  assert.doesNotMatch(f.posts()[0].content, /curl/);
  assert.match(markup(f.pending()[0]), /Show command<\/summary><pre[^>]*>curl -H &#x27;Authorization: Bearer \[hidden\]&#x27; https:\/\/example\.test<\/pre>/);
  assert.doesNotMatch(JSON.stringify(f.service.getSnapshot()), /abcdef123456/);
  assert.match(markup(f.pending()[0]), /Go answer in T3/);
  assert.doesNotMatch(markup(f.pending()[0]), /Allow once|Always allow/);
  await assert.rejects(f.service.resolveCard({ cardId: f.pending()[0].id, decision: "allow_once" }), /in T3/);
  // A failed read must not close it.
  f.world.down = true;
  await f.service.syncFromT3();
  assert.equal(f.pending().length, 1);
  f.world.down = false;
  f.world.set(card, "completed");
  await f.service.syncFromT3();
  assert.equal(f.pending().length, 0);
});

test("a message folded into the current run: that run is reported, with its question, not a failure", async t => {
  const f = fixture(t);
  await f.service.syncFromT3();
  // Run 2 is queued while run 1 works, then cancelled without ever starting.
  f.world.runs.unshift({ runId: "r2", ordinal: 2, status: "cancelled", startedAt: null });
  f.world.add({ type: "user_message", role: "user", text: "i already did", runId: "r1" });
  f.thread.latestRunId = "r2";
  f.thread.status = "cancelled";
  await f.service.syncFromT3();
  await f.service.syncFromT3();
  assert.equal(f.posts().length, 0, "run 1 is still working");
  f.world.runs[1].status = "completed";
  f.world.add({ type: "assistant_message", role: "assistant", text: ASK, runId: "r1" });
  await f.service.syncFromT3();
  await f.service.syncFromT3();
  assert.equal(f.posts().length, 1);
  assert.match(f.posts()[0].content, /finished and asks: Did you make it private\? Tell me which one/);
  assert.doesNotMatch(JSON.stringify(f.posts()), /ran into an issue|No final reply/);
  assert.equal(f.pushes.length, 1, "one alert, not a finished alert and a question alert");
  assert.doesNotMatch(JSON.stringify(f.pushes), /private|Push the notes/);
  // Another withdrawn message changes nothing that was already reported.
  f.world.runs.unshift({ runId: "r3", ordinal: 3, status: "cancelled", startedAt: null });
  f.thread.latestRunId = "r3";
  f.thread.updatedAt = "later";
  await f.service.syncFromT3();
  assert.equal(f.posts().length, 1);
});

test("a run that really was cancelled is still reported", async t => {
  const f = fixture(t);
  await f.service.syncFromT3();
  f.world.finish("", "cancelled");
  for (let i = 0; i < 4; i++) await f.service.syncFromT3();
  assert.equal(f.posts().length, 1);
  assert.match(f.posts()[0].content, /ran into an issue \(cancelled\)/);
  assert.equal(runThatWorked({ latestRunId: "a", status: "cancelled" }, [{ runId: "a", ordinal: 1, status: "cancelled", startedAt: null }]), null);
});

test("a question in the final reply is answered from Zeus, in the right session, once", async t => {
  const f = fixture(t);
  await f.service.syncFromT3();
  f.world.finish(ASK);
  await f.service.syncFromT3();
  const [card] = f.pending();
  assert.equal(card.threadId, "work");
  const html = markup(card);
  assert.match(html, /Did you make it private\?/);
  assert.match(html, /<textarea/);
  assert.match(html, /Not now/);
  const answer = text => f.service.resolveCard({ cardId: card.id, decision: "respond", answers: { reply: text } });
  await assert.rejects(answer("  "), /Type an answer/);
  await assert.rejects(answer("ghp_abcdefghijklmnop1234"), /never here/);
  const results = await Promise.allSettled([answer("Yes, keep it private."), answer("Yes, keep it private.")]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.deepEqual(f.sent, [{ threadId: "work", message: "Yes, keep it private." }]);
  assert.equal(f.pending().length, 0);
  assert.match(f.service.store.findCard(card.id).card.body, /Did you make it private\?[\s\S]*Answered from Zeus/, "what was asked stays readable");
  f.service.store.flush();
  assert.doesNotMatch(fs.readFileSync(path.join(f.dir, "state.json"), "utf8"), /keep it private\.|ghp_/);
});

test("a project's own channel says that the session asks something", async t => {
  const f = fixture(t);
  const own = f.service.store.createChannel({ name: "project", linkedProjectId: "p" });
  await f.service.syncFromT3();
  f.world.finish(ASK);
  await f.service.syncFromT3();
  const [post] = f.service.store.getState().messagesByChannel[own.id].filter(m => m.cards?.length);
  assert.match(post.content, /asks: .*Did you make it private/);
  assert.match(post.cards[0].title, /with a question/);
});

test("a plain question closes when answered in T3, archived, or dismissed", async t => {
  for (const how of ["answered", "archived", "dismissed"]) {
    const f = fixture(t);
    await f.service.syncFromT3();
    f.world.finish(ASK);
    await f.service.syncFromT3();
    const [card] = f.pending();
    if (how === "answered") {
      f.thread.latestRunId = "r2";
      f.thread.status = "running";
      f.world.runs.unshift({ runId: "r2", ordinal: 2, status: "running", startedAt: "x" });
    } else if (how === "archived") {
      f.world.hidden = f.world.archived = true;
    } else await f.service.resolveCard({ cardId: card.id, decision: "deny" });
    await f.service.syncFromT3();
    await f.service.syncFromT3();
    assert.equal(f.pending().length, 0, how);
    assert.equal(f.sent.length, 0);
    await assert.rejects(f.service.resolveCard({ cardId: card.id, decision: "respond", answers: { reply: "late" } }), /already closed/);
  }
});

test("a late answer is refused if the session has moved on", async t => {
  const f = fixture(t);
  await f.service.syncFromT3();
  f.world.finish(ASK);
  await f.service.syncFromT3();
  const [card] = f.pending();
  f.thread.latestRunId = "r2";
  await assert.rejects(f.service.resolveCard({ cardId: card.id, decision: "respond", answers: { reply: "yes" } }), /moved on/);
  assert.equal(f.sent.length, 0);
});

test("internal sessions and muted input stay quiet", async t => {
  for (const mute of [false, true]) {
    const f = fixture(t);
    if (mute) f.service.store.getState().settings.notifyOnNeedsInput = false;
    else f.thread.title = "[zeus-internal] probe";
    await f.service.syncFromT3();
    const card = f.world.add(secretItem);
    await f.service.syncFromT3();
    assert.equal(f.posts().length + f.pushes.length, 0);
    // Quiet is not careless: the message is still held.
    await assert.rejects(f.service.sendToSession("work", "hi"), /Not sent/);
    f.world.set(card, "completed");
    f.world.finish(ASK);
    await f.service.syncFromT3();
    assert.equal(f.pending().length, 0);
    assert.equal(f.posts().length, mute ? 1 : 0, "a muted question is still a finished session");
  }
});

test("the coordinator is told what is waiting, in chat and on calls", async t => {
  const f = fixture(t);
  f.world.add(secretItem);
  await f.service.syncFromT3();
  const threads = [...Array.from({ length: 12 }, (_, i) => ({ threadId: "busy" + i, title: "Busy " + i, status: "running" })),
    ...f.service.getSnapshot().t3.threads];
  for (const mode of ["chat", "voice"]) {
    const { message } = new CoordinatorContextManager().buildEnvelope({ mode, coordId: "c", threads, projects: [], memories: [], rules: [],
      channel: { id: "everything", name: "Everything" }, userMessage: "hi", channelMessages: [] });
    assert.match(message, /Push the notes.*NEEDS INPUT \(SECRET CARD OPEN in T3 \("GitHub token/);
    assert.match(message, /never message or interrupt that session/);
  }
});

test("real questions are told apart from rhetoric, offers and advice", () => {
  const asks = {
    "All done.\n\nShould I push it to GitHub?": /push it/,
    "I found two setups.\n\nWhich printer are you using?": /Which printer/,
    "Plan is ready. I haven't started.\n\nWant me to go ahead and delete the old folder?": /go ahead/,
    "**One question:** do you want me to keep the old data?\n\nEverything else is done.": /keep the old data/,
    "I'm waiting on you before I deploy. Would you like me to use the paid plan?": /paid plan/,
    "Tell me:\n- The layer time\n- The lens you use": /layer time.*lens/,
    "Unplug it now.\n\nTell me once that's done, and I'll continue.": /once that's done/,
    [ASK]: /private\?.*which one/,
  };
  for (const [text, want] of Object.entries(asks)) assert.match(askedInReply(text)?.text ?? "", want, text);
  const quiet = [
    "Done. Want me to add tests too?",
    "Everything passes. Let me know if you'd like anything changed.",
    "Fixed.\n\nWould you like me to write this up?",
    "Why did it fail? The cache was stale, so I cleared it.",
    "So what does this mean for you? Nothing changes.",
    "**Can you get a clear upgrade?**\n\nYes, with the newer camera.",
    "## Should you buy it?\n\nNo. It costs too much.",
    "Fixed the prompt that said \"Are you sure?\" and shipped it.",
    "Ready.\n\n```\nDo you want to continue?\n```",
    "> Did you try it?\n\nI did, and it works.",
    "Confirm the price on the maker's site before buying.",
    "Choose one master clock and connect each sensor to it.",
    "Printed.\n\nLet me know how the fit turns out!",
    "Read https://example.test/?q=you first.",
    "",
  ];
  for (const text of quiet) assert.equal(askedInReply(text), null, text);
  assert.equal(askedInReply("Nearly there.\n\nPlease send me the API key?")?.secret, true);
  assert.equal(askedInReply("Done.\n\nShould I revoke the token?")?.secret, false);
});

const PADDING = "The birds came back earlier than last spring, and the counts at the lake were higher at dawn than at dusk. ".repeat(4);
const middle = (q) => [PADDING, PADDING, PADDING, q, PADDING, PADDING, "Saved."].join("\n\n"), end = (q) => [PADDING, PADDING, PADDING, PADDING, q].join("\n\n");
const OWN = ["can one route predict the number of nests?", "which feeder draws the most finches?", "does rain delay the first song?", "is the count at dusk too low?", "how do we tell a nest from a roost?"];
const study = (q, i) => `## Study ${i + 1}\n\n${PADDING}\n\n- **Question:** ${q}\n- **Method:** weekly counts from the shore\n\n${PADDING}`;
const REPORT = ["# Bird report", ...OWN.map(study)].join("\n\n");
const HOSTS = ["which host runs it?", "what budget is allowed?", "when does it launch?"];
/** The same label in a section of its own each time. */
const apart = (label, questions, below = "") => questions.map((q, i) => `## Part ${i + 1}\n\n${PADDING}${PADDING}\n\n${label.endsWith("**") ? label : label + ":"} ${q}\n${below}`).join("\n\n") + `\n\n${PADDING}\n\nSaved.`;
/** The shape that once gave a false card: a bold title, the question, the result, and blocks that say what is blocked. */
const BOLD = ["### Lakes", ...OWN.map((q, i) => `**Study ${i + 1}: the ${i % 2 ? "north" : "south"} lake**\n- **Question:** ${q}\n- ${i === 3 ? "**Status:** the plates are not printed yet" : "**Strongest result:** " + PADDING}\n- **Blocked:** two helpers' counts and four questions for the warden.\n- **Next step:** count again.`), "## Not read", "- **Not confirmed:** whether the count was sent."].join("\n\n");
/** Each with words the card has to show. */
const LABELLED = {
  "The page is ready, two things are left.\n\n**Question 1:** Red or blue for the header?\nBlue is easier to read.\n\n**Question 2:** Ship it today or on Monday?\nMonday is safer.": /Red or blue.*today or on Monday/,
  "I stopped here.\n\nQuestion 1: Which account do you use for the shop?\nI found two.\n\nQuestion 2: Is your domain already registered?\nThe setup needs it.": /Which account.*domain already/,
  "Decision 1: keep the old name or change it?\nChanging it breaks old links.\n\nDecision 2: publish now or later?\nNothing depends on it.": /old name.*now or later/,
  "Need: which port?\n\nIt is not in the settings.\n\nNeed: which host?": /which port.*which host/,
  [middle("Question: is it fine to delete the old branch?")]: /old branch/,
  [middle("Question: deploy now or wait until Friday?")]: /until Friday/,
  [middle("**Question:** which account should pay for this?")]: /which account/,
  [middle("Open question: keep the old export or drop it?")]: /old export/,
  [middle("Need from you: which port?")]: /which port/,
  [middle("Question: OK to restart the server?")]: /restart the server/,
  [end("Decision: red or blue?")]: /red or blue/,
  [end("Needs a decision: rename the table or keep it?")]: /rename the table/,
  // Twice is not a report yet, nor are numbered ones however many there are.
  [[PADDING, "Question: which lake first?", PADDING, PADDING, "Question: what month?", PADDING].join("\n\n")]: /which lake.*what month/,
  [[1, 2, 3, 4].map((n) => `${PADDING}\n\nQuestion ${n}: which colour for tag ${n}?`).join("\n\n")]: /tag 1.*tag 4/,
  // In a report, but plainly for the user.
  [REPORT + "\n\nQuestion: should I start with the north lake?"]: /^should I start with the north lake\?$/,
  [REPORT + "\n\nQuestion: north lake or south lake first?"]: /^north lake or south lake first\?$/,
  ["Question for you: which lake first?\n\n" + REPORT]: /^which lake first\?$/,
  [REPORT + "\n\nDecision needed: north or south?"]: /^north or south\?$/,
  // The same label again and again, and work that waits for the answers.
  [end("I'm blocked until these are answered.\n\nQuestion: which host runs it?\n\nQuestion: what budget is allowed?\n\nQuestion: when does it launch?")]: /which host.*what budget.*when does/,
  [apart("Question", HOSTS)]: /which host.*what budget.*when does/,
  [apart("- **Question:**", HOSTS)]: /which host.*what budget.*when does/,
  [apart("Open question", HOSTS)]: /which host.*what budget.*when does/,
  [apart("Need", HOSTS)]: /which host.*what budget.*when does/,
  [apart("Decision", ["Keep the old export?", "Rename the table?", "Drop the second index?"])]: /old export.*the table.*second index/,
  [apart("Decision", HOSTS, "- **Method:** by hand")]: /which host.*what budget.*when does/,
  [apart("Need", HOSTS, "- **Finding:** not in the settings")]: /which host.*what budget.*when does/,
  // With something under each question that helps to answer it, or that says nothing.
  [apart("**Question:**", HOSTS, "**Recommendation:** the small one")]: /which host.*what budget.*when does/,
  [apart("**Question:**", HOSTS, "**Finding:** two would do\n**Options:** the small one, the big one")]: /which host.*what budget.*when does/,
  [apart("**Question:**", HOSTS, "**Context:** the settings name two")]: /which host.*what budget.*when does/,
  [apart("**Question:**", ["Keep the old export?", "should the table be renamed?", "Drop the second index?"], "**Finding:** nobody reads it")]: /old export.*be renamed.*second index/,
  // What was found, then what to do about it.
  [["which host?", "what budget?", "when?"].map((q, i) => `## Part ${i}\n\n${PADDING}${PADDING}\n\n- **Finding:** two would do\n- **Question:** ${q}`).join("\n\n")]: /which host.*what budget.*when/,
  // Built like a report, but the work stands still.
  ...Object.fromEntries(["I'm blocked until these are answered.", "Everything is on hold.", "Waiting on you for all five.", "I can\u2019t go on without answers.", "Status: I am waiting for your answers.", "Work is paused until you decide.", "Once these are answered I'll start."]
    .flatMap((held) => [[`${REPORT}\n\n${held}`, /finches.*roost/], [`${held}\n\n${REPORT}`, /finches.*roost/]])),
  // A real report, with bare questions of the same name after it.
  [REPORT + "\n\n" + HOSTS.map((q) => `Question: ${q}`).join("\n\n")]: /which host.*what budget.*when does/,
};
/** Built like a report, but the closing (or opening) words hand the questions to the user. Found in the 20.1 release check. */
const FINDINGS = HOSTS.map((q, i) => `## Part ${i + 1}\n\n${PADDING}\n\n- **Question:** ${q}\n- **Finding:** it is not in the settings\n\n${PADDING}`).join("\n\n");
const HANDED_BACK = ["The rest depends on the answers above.", "I stopped here. The rest depends on the answers above.", "Over to you.", "Please answer the three questions above.", "I stopped here.", "I need answers before going on.",
  "Nothing is deployed yet; I need these three first.", "Let me know and I'll finish it.", "Reply with your picks and I'll go on.", "I have not started the migration because these are open.", "These three are for you.",
  "Answers needed before Friday.", "The launch can't happen without a decision on each.", "Tell me the three answers.", "Can you answer these?", "What do you say?", "Could you decide on these?", "I need a yes or no on each.", "Your turn.", "What should I do?", "Nothing moves until these are settled.", "The ball is in your court."];
/** Words close to those, in a report that asks nothing. */
const NOT_HANDED_BACK = ["The result depends on the answers given by the forty growers.", "No answers needed.", "The study does answer the question of cost.", "These three are for the archive.", "Let me know if you want the raw counts.",
  "The author stopped here and went on in spring.", "Both questions are open in the literature.", "The growers need answers too, but that is another study.", "Here is what the three answers have in common: rain."];
const REPORTS = [REPORT, REPORT + "\n\nThe full text is in the notes folder.", REPORT.replaceAll("**Question:**", "**Open question:**"), REPORT.replaceAll("- **Question:** ", "Question: "), BOLD, BOLD.replaceAll("\n", "\r\n")];

test("a report's own questions are not questions for the user; every other labelled one is", () => {
  for (const text of REPORTS) assert.equal(askedInReply(text), null, text.replaceAll(PADDING, "~"));
  for (const [text, want] of Object.entries(LABELLED)) assert.match(askedInReply(text)?.text ?? "", want, text.replaceAll(PADDING, "~"));
});

test("a long reply that hands its questions back shows them all, not only its last sentence", () => {
  for (const words of HANDED_BACK) for (const text of [`${FINDINGS}\n\n${words}`, `${words}\n\n${FINDINGS}`]) {
    const asked = askedInReply(text)?.text ?? "";
    for (const q of HOSTS) assert.ok(asked.includes(q), `${words} | ${text.startsWith(words) ? "first" : "last"}: ${asked || "no card"}`);
  }
  for (const words of NOT_HANDED_BACK) assert.equal(askedInReply(`${REPORT}\n\n${words}`), null, words);
});

test("labelled questions reach the user as a card, and a report does not", async t => {
  for (const [text, want] of [...Object.entries(LABELLED), ...REPORTS.map((r) => [r, null])]) {
    const f = fixture(t);
    await f.service.syncFromT3();
    f.world.finish(text);
    await f.service.syncFromT3();
    const cards = f.pending(), name = text.replaceAll(PADDING, "~");
    assert.equal(cards.length, want ? 1 : 0, name);
    if (want) { assert.equal(cards[0].title, "Finished, with a question for you"); assert.match(cards[0].questions[0].question, want, name); }
  }
});

test("a card's preview starts with what was found, not with a title, a file path or a note", () => {
  const words = "Finches came nine days earlier.";
  for (const reply of [`# Bird report\n\n${words}`, `**Bird report**\n\n/work/birds/report.md\n\n${words}`, `# Bird report\n\nPrivate: keep this in the family.\n\n[report](/work/birds/report.md)\n\n## Summary\n\n${words}\n\n## Method\n\nCounting.`,
    `Saved to \`C:\\birds\\report.md\`\n\n**In short:** ${words}`, words]) assert.ok(plainSummary(reply).startsWith(words), plainSummary(reply));
  assert.equal(plainSummary("# Only a title"), "Only a title");
  assert.match(plainSummary("# Done\n\nIt works.\n\n**Next:** plug it in."), /Next: plug it in/);
  assert.match(plainSummary("In summary judgement was fine."), /^In summary judgement/);
});

test("a plain request for a secret gets a link to T3, never a text box", async t => {
  const f = fixture(t);
  await f.service.syncFromT3();
  f.world.finish("I'm stuck at the login.\n\nCan you paste your API key here?");
  await f.service.syncFromT3();
  const [card] = f.pending();
  assert.doesNotMatch(markup(card), /<textarea/);
  assert.match(markup(card), /Go answer in T3/);
  await assert.rejects(f.service.resolveCard({ cardId: card.id, decision: "respond", answers: { reply: "hunter2" } }), /never here/);
  assert.equal(f.sent.length, 0);
});

test("only waiting cards count, and credentials are masked", () => {
  assert.deepEqual(openWaits(["completed", "cancelled", "expired", "waiting"].map((status, i) =>
    ({ type: "secret_request", status, itemId: "s" + i, position: i, title: "T" }))).map(w => w.id), ["s3"]);
  assert.equal(redactSecrets("deploy --token=abc123456 now"), "deploy --token=[hidden] now");
  assert.equal(redactSecrets("cli --api-key abc123456"), "cli --api-key [hidden]");
  assert.equal(redactSecrets("I'll open one card for the token afterwards"), "I'll open one card for the token afterwards");
  assert.equal(redactSecrets("psql postgres://me:hunter22@db/x"), "psql postgres://me:[hidden]@db/x");
  assert.doesNotMatch(redactSecrets("git push https://ghp_abcdefghijkl1234@github.com"), /ghp_/);
});

test("a question is found however it is worded, and one written for someone else is not", () => {
  const asks = [
    "The plan is ready.\n\nSay yes and I'll begin.", "I'm holding the release. It ships once you approve.",
    "Both drafts are saved. Choose one, or tell me what's missing.", "The invoice is ready but not sent. Would you like me to send it to Anna?",
    "You need to sign in to GitHub before I can push.", "Please choose a colour: red, blue or green.",
    "Here are my questions:\n1. Which year?\n2. Which bank?", "Here are the questions for you:\n- Which year?\n- Which bank?",
    "Here is the reply for the customer:\n\nHi Anna,\n\nCould you tell us your order number?\n\nBest,\nThe team\n\nShall I send it?",
    "I wrote the draft. Does it read well enough, or should I shorten it?",
    "Everything is prepared.\n\nShould I delete the old site now?\n\nThe new one is live and works.\n\nNothing else changed.\n\nFiles: a, b.",
    "Which one should I use? Yes to A means a new account.",
  ];
  const quiet = [
    "Done. Want me to write a short summary?", "Fixed the bug. Do you want me to fix the other two warnings too?",
    "I updated the form. It now asks: What is your name?", "To install it, run the setup and type yes when it asks. That's all.",
    "All done. Nothing is waiting for you.", "Should I have used a cache? No, the data changes every minute.",
    "Here are the survey questions you asked for:\n\n- How old are you?\n- Do you want updates?",
    "Dear Sam,\n\nCould you send your address?\n\nKind regards,\nJo", "The app is live. Customers can choose one of three plans.",
    "I answered the ticket. Users have to confirm their email before they can post.", "Published. Please enjoy the holidays!",
  ];
  for (const text of asks) assert.ok(askedInReply(text), "missed: " + text);
  for (const text of quiet) assert.equal(askedInReply(text), null, "false card: " + text);
});

test("none of the replies aimed at the rules loses its card to a greeting, a list or a remark", async t => {
  for (const text of TARGETED) assert.ok(askedInReply(text), "missed: " + text);
  // The whole way, for the ones an independent check saw end as a plain "finished".
  for (const text of [TARGETED[2], TARGETED[0], TARGETED[12], TARGETED[13]]) {
    const f = fixture(t);
    await f.service.syncFromT3();
    f.world.finish(text);
    await f.service.syncFromT3();
    assert.equal(f.pending().length, 1, text);
    assert.equal(f.pending()[0].title, "Finished, with a question for you");
  }
});

test("in every set of replies the questions are found and shown whole, and few others get a card", () => {
  const sets = { checker: CHECKER, builder: BUILDER.map(([asks, id, text]) => [id, asks, text]), own: OWN_SET, later1: LATER_1, later2: LATER_2, later3: LATER_3, later4: LATER_4, later5: LATER_5 };
  for (const [name, cases] of Object.entries(sets)) {
    const wrong = [];
    for (const [id, asks, text, words = []] of cases) {
      const got = askedInReply(text)?.text;
      if (!asks) { if (got) wrong.push(id); continue; }
      assert.ok(got, `${name}, missed ${id}: ${text}`);
      for (const word of words) assert.ok(got.toLowerCase().includes(word.toLowerCase()), `${name}, ${id} lacks "${word}": ${got}`);
    }
    assert.ok(wrong.length <= 2, `${name}, false cards: ${wrong}`);
  }
});

test("a label, or work that is blocked, reaches the user whatever stands around it", () => {
  const lines = ["Question: which lake first?", "Decision needed: north or south.", "Need from you: the key to the shed.", "I'm blocked: the gate is locked.", "I'm waiting for your answer about the boat."];
  const around = [l => l, l => `Hi Sam,\n\n${l}\n\nBest,\nClaude`, l => `Hello,\n\nThe count is done. ${l}\n\nThanks`, l => `${l} I kept a backup.`, l => `${l} I used the small boat.`,
    l => `Here are the notes for the page:\n\n- The count is done.\n- ${l}`, l => `The survey is ready. It asks:\n\n1. How old are you?\n2. ${l}`, l => `Here is the mail for the warden:\n\nDear Ms Weber,\n\n${l}\n\nBest regards`];
  for (const line of lines) for (const [i, wrap] of around.entries()) assert.ok(askedInReply(wrap(line)), `${i}: ${wrap(line)}`);
});

test("a request for a password or a code goes to T3 also without a question mark", () => {
  for (const text of ["I need your API key for the weather service to continue.", "Need from you: the database password.", "The bank sent a six-digit code to your phone. I need it to finish.", "I can't open the file.\n\nWhat's the password?"]) assert.equal(askedInReply(text)?.secret, true, text);
  for (const text of ["I need your decision on the token lifetime.", "Should the password be longer than 8 characters?"]) assert.equal(askedInReply(text)?.secret, false, text);
});

test("a very long reply is read quickly", () => {
  const began = performance.now();
  for (const piece of ["Hi\n", "- item\n", "I can't ", "if you have to need ", "here is the mail:\n", "a ? "]) askedInReply(piece.repeat(Math.ceil(20_000 / piece.length)));
  assert.ok(performance.now() - began < 1500);
});
