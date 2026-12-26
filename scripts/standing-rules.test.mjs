// An action runs without the user only when a rule for that very kind of action says so.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DuetService } from "../server/src/duet/service.ts";
import { DuetCardView } from "../web/src/components/DuetCardView.tsx";

function desk(t, rules) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-rules-"));
  const store = new DuetStore(dir), service = new DuetService(store), ran = [];
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  const did = (name) => async (...args) => { ran.push([name, ...args]); return { threadId: "new" }; };
  Object.assign(service, { client: { launchThread: did("launch"), sendMessage: did("send"), interruptThread: did("interrupt"), scheduleTask: did("schedule"),
      listScheduledTasks: async () => [], readThread: async () => ({ thread: {}, items: [] }), readThreadFromPosition: async () => ({ items: [] }) },
    refreshAfterChange: async () => {}, assertNoOpenCard: async () => {} });
  if (rules) store.getState().rules = rules.map((r, i) => ({ id: "r" + i, name: "Rule " + i, description: "", enabled: true, createdAt: "x", ...r }));
  return {
    dir, store, service, ran,
    /** What becomes of a card Zeus writes: "pending" waits for the user. */
    card: async (actionType, summary, payload = { threadId: "garden", message: "Go on", title: "Garden", prompt: "Water", schedule: { type: "interval", everyMs: 3_600_000 } }) => {
      const before = ran.length;
      const { cards: [card] } = await service.processStructuredOutputs("everything", "Here.\n\n```duet-approval\n" + JSON.stringify({ actionType, title: "Garden", summary, payload }) + "\n```");
      if (card.status === "pending") assert.equal(ran.length, before, "a waiting card has run");
      store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Here.", cards: [card] });
      return card;
    },
  };
}
const TYPES = ["launch_session", "send_message", "interrupt_session", "schedule_task", "respond_t3_question", "custom", "any", "delete_project"];
const WORDS = ["Start a thread about the garden", "Already agreed: carry on", "Ready to go", "Spread the work over two sessions", "Read the notes", "Only read, read-only"];

const DEAD = { id: "rule_read_only", name: "Auto-allow read-only inspections", description: "x", actionType: "any", matchPattern: "read", mode: "auto_allow", enabled: true, createdAt: "x" };
const saved = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));

test("a rule for any action lets nothing run by itself", async (t) => {
  for (const rules of [undefined, [DEAD], [{ ...DEAD, matchPattern: undefined }]]) {
    const z = desk(t, rules);
    for (const type of TYPES) for (const words of WORDS) assert.equal((await z.card(type, words)).status, "pending", `${type}: ${words}`);
    assert.deepEqual(z.ran, []);
  }
});

test("the built-in read-only rule goes when saved data is loaded, and every rule of the user stays as it is", (t) => {
  const mine = [
    { ...DEAD, id: "rule_mine", name: "Mine" }, { ...DEAD, id: "rule_same_words" }, { ...DEAD, name: "Changed by hand" }, { ...DEAD, mode: "always_ask" }, { ...DEAD, matchPattern: "garden" },
    { ...DEAD, id: "rule_send", name: "Send", actionType: "send_message", matchPattern: "read" },
  ];
  const z = desk(t);
  for (const enabled of [true, false]) {
    z.store.getState().rules = [mine[0], { ...DEAD, enabled }, ...mine.slice(1)];
    z.store.flush();
    fs.writeFileSync(path.join(z.dir, "state.json"), JSON.stringify({ ...saved(z.dir), settings: { ...saved(z.dir).settings, autoApproveReadOnly: false } }));
    const next = new DuetStore(z.dir);
    assert.deepEqual(next.getState().rules, mine);
    next.flush();
    assert.deepEqual(saved(z.dir).rules, mine);
  }
  assert.deepEqual(desk(t).store.getState().rules.map((r) => r.id), ["rule_launch_ask", "rule_interrupt_ask"], "a new start has none either");
});

test("a rule for one kind of action still works, and only for that kind", async (t) => {
  for (const [type, call] of [["launch_session", "launch"], ["send_message", "send"], ["interrupt_session", "interrupt"], ["schedule_task", "schedule"]]) {
    const z = desk(t, [{ actionType: type, mode: "auto_allow" }]);
    assert.equal((await z.card(type, "Anything at all")).status, "approved", type);
    assert.deepEqual(z.ran.map(([name]) => name), [call]);
    for (const other of TYPES) if (other !== type) assert.equal((await z.card(other, "Anything at all")).status, "pending", `${type} rule, ${other} card`);
  }
  const off = desk(t, [{ actionType: "send_message", mode: "auto_allow", enabled: false }]);
  assert.equal((await off.card("send_message", "Go on")).status, "pending");
});

test("words in a rule are whole words", async (t) => {
  const z = desk(t, [{ actionType: "send_message", mode: "auto_allow", matchPattern: "green house" }, { actionType: "schedule_task", mode: "auto_allow", matchPattern: "c++ (old)" }]);
  assert.equal((await z.card("send_message", "Tell the Green  House session to go on")).status, "approved");
  for (const no of ["Tell the evergreen house session", "Tell the green houses", "Tell the greenhouse"]) assert.equal((await z.card("send_message", no)).status, "pending", no);
  assert.equal((await z.card("schedule_task", "Build c++ (old) nightly")).status, "approved");
});

test("a rule that asks also counts part of a word", async (t) => {
  const z = desk(t, [{ actionType: "send_message", mode: "auto_allow" }, { actionType: "send_message", mode: "always_ask", matchPattern: "prod" }]);
  assert.equal((await z.card("send_message", "Roll it out to Production")).status, "pending");
  assert.equal((await z.card("send_message", "Roll it out to staging")).status, "approved");
  const deploy = desk(t, [{ actionType: "send_message", mode: "auto_allow" }, { actionType: "send_message", mode: "always_ask", matchPattern: "deploy" }]);
  for (const words of ["Go ahead and deploy the site", "Tell the session it deploys now", "Tell the session to start deploying", "Start the deployment to production", "Redeploy the shop"])
    assert.equal((await deploy.card("send_message", words)).status, "pending", words);
  assert.equal((await deploy.card("send_message", "Water the garden")).status, "approved");
});

test("asking wins over allowing, whichever was saved first", async (t) => {
  const allow = { actionType: "send_message", mode: "auto_allow" };
  for (const ask of [{ actionType: "send_message", mode: "always_ask", matchPattern: "north field" }, { actionType: "any", mode: "always_ask", matchPattern: "north field" }]) {
    for (const rules of [[allow, ask], [ask, allow]]) {
      const z = desk(t, rules);
      assert.equal((await z.card("send_message", "Tell the North Field session to go on")).status, "pending");
      assert.equal((await z.card("send_message", "Tell the south field session to go on")).status, "approved");
    }
  }
  assert.equal((await desk(t, [allow, { actionType: "any", mode: "always_ask" }]).card("send_message", "Go on")).status, "pending");
});

test("Always allow saves a rule for that kind of action, once, and says when another rule still asks", async (t) => {
  const z = desk(t), saved = () => z.store.getState().rules.filter((r) => r.name.startsWith("Always allow"));
  const always = async (card) => z.service.resolveCard({ cardId: card.id, decision: "always_allow" });
  const one = await z.card("send_message", "Go on"), two = await z.card("send_message", "Go on again");
  await always(one); await always(two);
  assert.deepEqual(saved().map((r) => [r.actionType, r.mode, r.matchPattern]), [["send_message", "auto_allow", undefined]]);
  assert.equal((await z.card("send_message", "And once more")).status, "approved");
  assert.equal((await z.card("schedule_task", "Water every day")).status, "pending");

  await always(await z.card("launch_session", "Start on the garden"));
  assert.equal((await z.card("launch_session", "Start on the garden")).status, "approved");
  // The default rule about stopping sessions is on, and asking wins.
  const stop = await always(await z.card("interrupt_session", "Stop the garden session"));
  assert.match(stop.body, /“Ask before stopping running sessions” still asks first/);
  assert.equal((await z.card("interrupt_session", "Stop the garden session")).status, "pending");

  // Nobody can say what these cover, so one yes is one yes.
  const count = saved().length;
  for (const type of ["custom", "delete_project", "any"]) {
    assert.equal((await always(await z.card(type, "Tidy up"))).status, "approved");
    assert.equal((await z.card(type, "Tidy up")).status, "pending", type);
  }
  assert.equal(saved().length, count);
});

test("Always allow saves no rule when the action fails, and never beats a rule that asks", async (t) => {
  const z = desk(t), send = z.service.client.sendMessage, always = (card) => z.service.resolveCard({ cardId: card.id, decision: "always_allow" });
  const allowed = () => z.store.getState().rules.filter((r) => r.name.startsWith("Always allow")).length;
  z.service.client.sendMessage = async () => { throw Error("T3 is away"); };
  const card = await z.card("send_message", "Go on");
  await assert.rejects(always(card), /T3 is away/);
  assert.equal(allowed(), 0);
  z.service.client.sendMessage = send;
  assert.equal((await z.card("send_message", "Go on")).status, "pending");
  await always(card);
  assert.equal(allowed(), 1);
  // Saved after the rule that asks, so it comes first in the list.
  for (const matchPattern of [undefined, "north"]) {
    const y = desk(t, [{ actionType: "send_message", mode: "always_ask", matchPattern }]);
    await y.service.resolveCard({ cardId: (await y.card("send_message", "To the north field")).id, decision: "always_allow" });
    assert.equal((await y.card("send_message", "To the north field")).status, "pending");
  }
});

test("Always allow is offered only where it can save a rule", () => {
  const card = (type) => renderToStaticMarkup(React.createElement(DuetCardView, { card: { id: "c", kind: "approval", title: "Garden", status: "pending", createdAt: new Date().toISOString(), action: { type, summary: "x", payload: {} } } }));
  assert.match(card("send_message"), /Always allow/);
  for (const type of ["custom", "delete_project"]) { assert.doesNotMatch(card(type), /Always allow/); assert.match(card(type), /Allow once/); }
});
