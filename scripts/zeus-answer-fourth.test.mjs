// A fourth reader's cases for "Zeus, answer", before 21.28. All names and texts are invented. See docs/zeus-answer.md.
// Written from reading the earlier revision. The last ones came with the fixes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { usersCall, usersCallInAnswer, userSaid } from "../server/src/duet/handOver.ts";

const DELETING = "deleting something", PUSHING = "pushing or publishing", SPENDING = "spending money";
const DELETE = "The import is done. Should I delete the old exports?";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const card = (question, more = {}) => ({ id: "card" + Math.random().toString(36).slice(2), kind: "t3_question", status: "pending", title: "Finished, with a question for you", subtitle: "Garden · Seed list", threadId: "work", requestId: "reply:r1", wait: "reply",
  createdAt: ago(60_000), questions: [{ id: "reply", question, allowCustomAnswer: true, required: true }], metadata: { run: "r1", question }, ...more });
/** Zeus had it, and came back to the user ten seconds ago. */
const back = (question, more = {}) => card(question, { handed: { id: "hand-tap-00001", at: ago(20_000), state: "back", backAt: ago(10_000) }, ...more });

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-answer-fourth-"));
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

test("8: naming the thing is not yet a yes to it", () => {
  for (const s of ["Deleting them is a bad idea.", "I refuse to delete them.", "I am against deleting them.", "Show me the list before you delete anything.", "I want to look at them before you delete them.", "Please explain what deleting them does."]) assert.notEqual(userSaid(s, DELETING)?.yes, true, s);
  assert.notEqual(userSaid("Show me the diff before you push.", PUSHING)?.yes, true);
  assert.notEqual(userSaid("20 € is too much.", SPENDING)?.yes, true);
});

test("8: a yes with a condition first is no plain yes", () => {
  for (const s of ["Yes, but show me the list first.", "Ok, show me which ones first.", "Yes, but only after I've checked them."]) assert.notEqual(userSaid(s, DELETING)?.yes, true, s);
});

test("8: a refusal that names the price lets no purchase out", async (t) => {
  const w = world(t), c = w.add(back("The bigger plan is 20 € a month. Should I take it?"));
  w.say("user", "20 € is too much.", { deliveryStatus: "seen" });
  assert.ok(await w.give(c, "Yes, take the bigger plan."));
  assert.deepEqual(w.sent, []);
});

test("8: wanting to see the list first takes a yes back while Zeus is still writing", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("user", "Yes", { deliveryStatus: "seen" });
  w.say("assistant", "", { streaming: true });
  w.say("user", "Show me the list before you delete them.", { deliveryStatus: "waiting" });
  assert.ok(await w.give(c, "Yes, delete them."));
  assert.deepEqual(w.sent, []);
});

// A project's chat gets only the finished card of a session that asks. Its question card is in Everything.
for (const [name, metadata] of [["asks, as a project's chat shows it", { run: "r9", asks: "reply:r9" }], ["has an open question in its reply", { run: "r9", open: ["Should I sort them by name?"], about: [] }]]) {
  test(`8: a bare yes under a finished card that ${name} is not about this one`, async (t) => {
    const w = world(t), c = w.add(back(DELETE));
    w.say("assistant", "**Recipes** finished and asks: Should I sort them by name?", { source: "proactive", cards: [{ id: "done-9", kind: "session_event", status: "completed", title: "Finished: Recipes", threadId: "other", createdAt: ago(5_000), metadata }] });
    w.say("user", "Yes", { deliveryStatus: "seen" });
    assert.ok(await w.give(c, "Yes, delete them."));
    assert.deepEqual(w.sent, []);
  });
}

// ---- Added with the fixes ----

const PUSH = "The tests pass. Should I merge it, push to GitHub and release it?", BUY = "The bigger plan is 20 € a month. Should I take it?", STOP = "The run is stuck. Should I cancel the run?";

test("8: what people say for yes is a yes", () => {
  for (const s of ["Yes", "Ok", "yes please", "Yes, go ahead.", "Yes, delete them", "Delete them all please", "You can delete them", "Delete the old exports", "Yes, all 40", "Yes, but only the old ones", "👍🏽", "Yes that's fine", "Yes, delete them, but don't push."]) assert.equal(userSaid(s, DELETING, DELETE)?.yes, true, s);
  for (const s of ["Push it", "Yes. Merge and release it", "Merge it and push to GitHub"]) assert.equal(userSaid(s, PUSHING, PUSH)?.yes, true, s);
  for (const s of ["Yes, take the bigger plan", "Buy it", "Take it", "Sounds good"]) assert.equal(userSaid(s, SPENDING, BUY)?.yes, true, s);
  for (const s of ["Stop the run", "Yes, stop it", "Stop it", "Cancel it", "Kill it"]) assert.equal(userSaid(s, "stopping running work", STOP)?.yes, true, s);
});

test("8: an order against it, for something else, for later or with a step before it is no yes", () => {
  for (const s of ["Stop deleting them", "Cancel deleting them", "Stop, delete nothing", "Delete nothing", "Delete none of them", "Undo that", "Revert that", "Discard that", "Drop that idea", "Delete them tomorrow", "Delete them as soon as the backup is done",
    "Send me the list, then delete them", "Delete the old drafts in the recipe project", "Only the old ones"]) assert.equal(userSaid(s, DELETING, DELETE)?.yes, false, s);
  for (const s of ["Stop the push", "Cancel the push", "Please stop the push", "Stop the deploy", "Push nothing", "Send me the diff, then push", "Get it reviewed, then push"]) assert.equal(userSaid(s, PUSHING, PUSH)?.yes, false, s);
  for (const s of ["Cancel the order, 20 € is too much", "Cancel the payment", "Buy nothing", "Get the free plan, 20 € is too much"]) assert.equal(userSaid(s, SPENDING, BUY)?.yes, false, s);
  assert.equal(userSaid("Cancel that", "stopping running work", "Should I stop the run?")?.yes, false);
});

for (const [question, back2, answer] of [["The tests pass. Should I push to GitHub?", "Stop the push", "Yes, push it."], [DELETE, "Undo that", "Yes, delete them."], [DELETE, "Stop deleting them", "Yes, delete them."], [DELETE, "Only the old ones", "Yes, delete them."],
  [DELETE, "Delete only the old ones", "Yes, delete them."], [DELETE, "Yes, but only the old ones", "Yes, delete them."], ["Should I restart the server?", "Stop", "Yes, restart it."], ["Should I cancel the run?", "Stop", "Yes, cancel the run."], ["Should I cancel the run?", "Cancel that", "Yes, cancel the run."],
  ["Should I merge it and push it now or wait for you?", "Just merge it", "Yes, merge it and push it."]]) {
  test(`8: "${back2}" takes the yes back while Zeus is still writing`, async (t) => {
    const w = world(t), c = w.add(back(question));
    w.say("user", "Yes", { deliveryStatus: "seen" });
    w.say("assistant", "", { streaming: true });
    w.say("user", back2, { deliveryStatus: "waiting" });
    assert.ok(await w.give(c, answer));
    assert.deepEqual(w.sent, []);
  });
}

test("8: under a question about a restart, stop is a no", () => {
  for (const s of ["Stop", "Stop it", "Stop that", "Please stop", "Ok stop", "Stop the restart", "End it", "Kill that"]) assert.equal(userSaid(s, "stopping running work", "Should I restart the server?")?.yes, false, s);
  for (const s of ["Restart it", "Yes, restart the server", "Yes"]) assert.equal(userSaid(s, "stopping running work", "Should I restart the server?")?.yes, true, s);
});

// Zeus can be free again before a slow reply comes in, and a call runs beside the chat: then it is "seen" and was never read.
for (const [how, more] of [["sent while the first reply is late", {}], ["said in a call", { source: "voice" }]]) for (const s of ["Delete only the old ones", "Yes, but only the old ones", "Stop"]) {
  test(`8: "${s}", ${how}, takes the yes back`, async (t) => {
    const w = world(t), c = w.add(back(DELETE));
    w.say("user", "Yes", { deliveryStatus: "seen" });
    w.say("assistant", "Still working on it.", { late: true });
    w.say("user", s, { deliveryStatus: "seen", ...more });
    assert.ok(await w.give(c, "Yes, delete them."));
    assert.deepEqual(w.sent, []);
  });
}

test("8: a second plain yes while the first reply is late changes nothing, and a stop sign takes it back", async (t) => {
  for (const [s, sent] of [["Yes", 1], ["🛑", 0]]) {
    const w = world(t), c = w.add(back(DELETE));
    w.say("user", "Yes", { deliveryStatus: "seen" });
    w.say("assistant", "Still working on it.", { late: true });
    w.say("user", s, { deliveryStatus: "seen" });
    await w.give(c, "Yes, delete them.");
    assert.equal(w.sent.length, sent, s);
  }
});

test("8: an order to stop counts under a question that says cancelled", () => {
  for (const s of ["Yes, stop it", "Stop the run"]) assert.equal(userSaid(s, "stopping running work", "Should the run be cancelled?")?.yes, true, s);
});

test("8: half a yes is none", () => {
  for (const s of ["Yes, but", "Ok and then", "Yeah right", "All clear", "Yes, all but the old ones"]) assert.equal(userSaid(s, DELETING, DELETE)?.yes, false, s);
});

test("8: a second plain yes or a thank-you that waits changes nothing, and it is sent once", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("user", "Yes", { deliveryStatus: "seen" });
  for (const s of ["Yes please", "Thanks"]) w.say("user", s, { deliveryStatus: "waiting" });
  assert.equal(await w.give(c, "Yes, delete them."), null);
  await w.give(c, "Yes, delete them.");
  assert.equal(w.sent.length, 1);
});

test("8: anything else is not, and takes a yes back unless it says nothing", () => {
  for (const s of ["Stop", "Hang on", "One moment", "Actually, show me the list first", "Yes and no", "Drop it", "Forget it", "Good question", "Ok but what about the notes?"]) assert.equal(userSaid(s, DELETING)?.yes, false, s);
  assert.equal(userSaid("Get a cheaper one", SPENDING)?.yes, false);
  assert.equal(userSaid("Thanks", DELETING), null);
});

test("8: after \"Hang on\", the next plain yes gets it through, once", async (t) => {
  const w = world(t), c = w.add(back(DELETE));
  w.say("user", "Yes", { deliveryStatus: "seen" });
  w.say("user", "Hang on", { deliveryStatus: "waiting" });
  await wait(5);
  assert.match(await w.give(c, "Yes, delete them."), /your own yes/);
  await wait(5);
  w.say("user", "Yes", { deliveryStatus: "seen" });
  assert.equal(await w.give(c, "Yes, delete them."), null);
  await w.give(c, "Yes, delete them.");
  assert.equal(w.sent.length, 1);
});

test("the word rules are quick on a very long text", () => {
  const t0 = performance.now();
  for (const part of ["\n", " ", "delete ", "order ", "merge the ", "don't ", "put "]) { const text = part.repeat(Math.ceil(20_000 / part.length)); usersCall(text); usersCallInAnswer(text); userSaid(text, DELETING); }
  assert.ok(performance.now() - t0 < 2000);
});
