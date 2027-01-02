// A third reader's cases for "Zeus, answer", before 21.28. All names and texts are invented. See docs/zeus-answer.md.
// Each of them failed on the earlier revision or was written to. The last ones came with the fixes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { aboutBehind, callsOf, toldByTap, userSaid, usersCall, usersCallInAnswer } from "../server/src/duet/handOver.ts";
import { splitQuestions } from "../server/src/duet/questionParts.ts";
import { askedInReply } from "../server/src/duet/waits.ts";

const DELETING = "deleting something", PUSHING = "pushing or publishing";
const DELETE = "The import is done. Should I delete the old exports?";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const card = (question, more = {}) => ({ id: "card" + Math.random().toString(36).slice(2), kind: "t3_question", status: "pending", title: "Finished, with a question for you", subtitle: "Garden · Seed list", threadId: "work", requestId: "reply:r1", wait: "reply",
  createdAt: ago(60_000), questions: [{ id: "reply", question, allowCustomAnswer: true, required: true }], metadata: { run: "r1", question }, ...more });
/** Zeus had it, and came back to the user ten seconds ago. */
const back = (question, more = {}) => card(question, { handed: { id: "hand-tap-00001", at: ago(20_000), state: "back", backAt: ago(10_000) }, ...more });

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-answer-recheck-"));
  const w = { sent: [], responded: [], requests: [] };
  const store = new DuetStore(dir), service = new DuetService(store);
  store.updateSettings({ coordinatorThreadId: "chief-1", morningBriefEnabled: false });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  client.callTool = async (name, args) => {
    if (name === "t3_thread_send") { w.sent.push(args.message); return { threadId: args.threadId, runId: "r2" }; }
    if (name === "t3_pending_request") {
      if (args.action === "list") return { requests: w.requests.map((r) => r.requestId) };
      if (args.action === "read") return { kind: "question", ...w.requests.find((r) => r.requestId === args.requestId) };
      w.responded.push(args); w.requests = []; return { sequence: 1 };
    }
    if (name !== "t3_thread_read") return {};
    return { thread: { threadId: args.threadId, status: "completed", latestRunId: "r1" }, recentRuns: [], items: [], nextPosition: 1, hasMore: false };
  };
  Object.assign(service, { client, syncFromT3: async () => {} });
  service.push.enqueue = () => {};
  const say = (role, content, more = {}) => store.addMessage({ channelId: "everything", role, source: "chat", content, ...more });
  /** The card, the user's tap, and Zeus's words when it came back. */
  w.add = (c) => {
    const made = store.addMessage({ channelId: "everything", role: "assistant", source: "proactive", content: "**Seed list** finished and asks", cards: [c] });
    const tap = say("user", "Answer this question from “Seed list”.", { clientId: "hand-tap-00001", deliveryStatus: "seen" });
    const reply = say("assistant", "May I?", { answersTo: [tap.id] });
    made.createdAt = ago(60_000); tap.createdAt = ago(20_000); reply.createdAt = ago(19_000);
    return made.cards[0];
  };
  Object.assign(w, { store, service, say, give: (c, answer) => service.giveZeusAnswer("everything", typeof answer === "string" ? { card: c.id, answer } : { card: c.id, answers: answer }) });
  t.after(async () => { service.stop(); await wait(1300); fs.rmSync(dir, { recursive: true, force: true }); });
  return w;
}

// ---- What the server takes for an everyday question ----

test("8: deleting is deleting, whatever is deleted", () => {
  for (const q of ["Should I delete the old sessions?", "Should I delete the 500 duplicate rows?", "May I delete node_modules?", "Should I delete old.csv?", "Should I run git reset --hard?", "Should I run rm -rf dist?"]) assert.ok(usersCall(q), q);
  assert.ok(usersCallInAnswer("Yes, delete the old sessions."));
});

test("8: a pull request, a merge and a release in their most common words", () => {
  for (const q of ["Should I create a PR?", "Should I merge?", "Should I merge garden/seed-list into main?", "Should I ship it?", "Should I put it on GitHub?"]) assert.ok(usersCall(q), q);
});

test("8: spending and stopping in other everyday words", () => {
  for (const q of ["Should I order two more sensors?", "Should I book the hotel?", "Should I stop the server?"]) assert.ok(usersCall(q), q);
});

// ---- What a short question leans on ----

test("8: what stands before a request without a question mark counts too", () => {
  const reply = "The import is done. Next I would delete the 40 old exports.\n\nLet me know if I should go ahead.";
  const asked = askedInReply(reply);
  assert.ok(asked, "it is a question");
  const split = splitQuestions(reply, asked.found), about = aboutBehind(reply, asked.found, split.cut);
  assert.ok(callsOf(card(asked.text, { metadata: { run: "r1", asked: split, about } })).includes(DELETING));
});

test("8, older data: a card 21.27 made does not know what its question leans on, so a bare go-ahead is held", async (t) => {
  const w = world(t), q = "May I go on?";
  const c = w.add(card(q, { metadata: { run: "r1", question: q, found: [q], asked: { words: q, parts: [{ question: q }] } }, handed: { id: "hand-tap-00001", at: ago(20_000), state: "with" } }));
  assert.ok(await w.give(c, "Yes, go on."));
  assert.deepEqual(w.sent, []);
});

test("2 and 8: what a form says above its question is told to Zeus and counts", async (t) => {
  const w = world(t), questions = [{ id: "q1", question: "Continue?", options: [{ label: "Yes" }, { label: "No" }] }];
  w.requests = [{ requestId: "q7", threadId: "work", questions }];
  const c = w.add(card("", { wait: undefined, requestId: "q7", body: "The next step deletes the old exports for good.", metadata: {}, questions: (await w.service.client.listPendingRequests("work"))[0].questions, handed: { id: "hand-tap-00001", at: ago(20_000), state: "with" } }));
  assert.match(toldByTap(c, { title: "Seed list", id: "work" }), /old exports/);
  await w.give(c, { q1: "Yes" });
  assert.deepEqual(w.responded, []);
});

// ---- The user's yes and no ----

test("8: a no in everyday words is never read as a yes", () => {
  for (const no of ["I don't want you to delete them.", "Let's not delete them yet.", "I'd rather not delete them.", "I don't think you should delete them.", "I never said to delete them.", "Ok, but don't delete them yet.", "Okay wait, don't delete anything."]) assert.notEqual(userSaid(no, DELETING)?.yes, true, no);
  assert.notEqual(userSaid("Yes, delete them, but don't push.", PUSHING)?.yes, true, "a yes to one thing with a no to the other");
});

test("8: putting it off, or a yes to keeping, is no yes", () => {
  for (const s of ["Ok, let me think about it.", "Fine, I'll look at it later.", "Yes, keep them.", "Sure, leave them alone."]) assert.notEqual(userSaid(s, DELETING)?.yes, true, s);
});

test("8: with a refusal in the chat, an answer that deletes is not sent", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("user", "Let's not delete them yet.", { deliveryStatus: "seen" });
  assert.ok(await w.give(c, "Yes, delete them."));
  assert.deepEqual(w.sent, []);
});

test("8: a yes the user takes back while Zeus is still writing does not count any more", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("user", "Yes, delete them.", { deliveryStatus: "seen" });
  w.say("assistant", "", { streaming: true });
  w.say("user", "No, don't delete them!", { deliveryStatus: "waiting" });
  assert.ok(await w.give(c, "Yes, delete them."));
  assert.deepEqual(w.sent, []);
});

test("8: a plain no after Zeus asked once more takes the yes back", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("user", "Yes", { deliveryStatus: "seen" });
  w.say("assistant", "All 40, also the ones from 2026?");
  w.say("user", "No", { deliveryStatus: "seen" });
  assert.ok(await w.give(c, "Yes, delete all of them."));
  assert.deepEqual(w.sent, []);
});

test("8: a yes to deleting something else is no yes to this", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("assistant", "The recipe project has 12 old drafts.");
  w.say("user", "Delete the old drafts in the recipe project.", { deliveryStatus: "seen" });
  assert.ok(await w.give(c, "Yes, delete them."));
  assert.deepEqual(w.sent, []);
});

test("8: a bare yes under another session's newer question is not about this one", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("assistant", "**Recipes** finished and asks: Should I sort them by name?", { source: "proactive", cards: [card("Should I sort them by name?", { threadId: "other" })] });
  w.say("user", "Yes", { deliveryStatus: "seen" });
  assert.ok(await w.give(c, "Yes, delete them."));
  assert.deepEqual(w.sent, []);
});

test("8: the words a button wrote are not the user's yes", async (t) => {
  const w = world(t), c = w.add(back("The bigger plan is 20 € a month. Should I take it?"));
  w.say("user", "Start on this reminder: Pay the electricity bill", { deliveryStatus: "seen", told: "Start on this reminder. Do the next step as a draft only." });
  assert.ok(await w.give(c, "Yes, take the bigger plan."));
  assert.deepEqual(w.sent, []);
});

// ---- Added with the fixes ----

test("8: more everyday words for the same things, and the plain questions that only sound like them", () => {
  for (const q of ["Should I trash the old folder?", "Should I empty the trash?", "Should I uninstall the old app?", "Should I drop the column?", "Should I restart Zeus?", "Should I send it live?", "Order a new battery?", "Should I release 21.28?"]) assert.ok(usersCall(q), q);
  for (const q of ["Should the delete button be red?", "Should I merge the two lists?", "Should I list them in the order a user added them?", "Should deleted rows be greyed out?", "Should I put the live counter on top?",
    "Should the script stop at the first error?", "Should I get the public key name from the file?", "Should the service run hourly?"]) assert.equal(usersCall(q), null, q);
});

test("8: a plain yes still counts, and a yes to another way does not", () => {
  for (const s of ["Yes", "yes please", "Ok go ahead", "Delete them", "Yes, delete them, but don't push.", "Yes, no problem"]) assert.equal(userSaid(s, DELETING)?.yes, true, s);
  for (const s of ["Yes, archive them", "Ok, but ask me before you delete anything", "Deleting them would be a mistake", "Nah"]) assert.notEqual(userSaid(s, DELETING)?.yes, true, s);
  assert.equal(userSaid("Yes, stop it", "stopping running work", "Should I stop the run?")?.yes, true);
});

test("8: after Zeus was held in another chat, a yes there is enough, and it is sent once", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.store.getState().channels.push({ id: "garden", name: "garden", createdAt: ago(90_000) });
  const say = (role, content) => w.store.addMessage({ channelId: "garden", role, source: "chat", content, ...(role === "user" ? { deliveryStatus: "seen" } : {}) });
  const give = () => w.service.giveZeusAnswer("garden", { card: c.id, answer: "Yes, delete them." });
  say("user", "Yes, delete the exports of the seed list."); say("assistant", "One moment."); await wait(5);
  assert.match(await give(), /your own yes/);
  await wait(5);
  say("user", "Yes");
  assert.equal(await give(), null);
  await give();
  assert.equal(w.sent.length, 1);
});

test("8: a send that did not get through does not use up the user's yes", async (t) => {
  const w = world(t), c = w.add(back(DELETE)), call = w.service.client.callTool;
  w.say("user", "Yes", { deliveryStatus: "seen" });
  w.service.client.callTool = async () => { throw new Error("fetch failed"); };
  assert.ok(await w.give(c, "Yes, delete them."));
  w.service.client.callTool = call;
  assert.equal(await w.give(c, "Yes, delete them."), null);
  assert.equal(w.sent.length, 1);
});
