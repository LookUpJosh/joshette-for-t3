// What a call is told of the chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CoordinatorContextManager, voiceRecap } from "../server/src/duet/contextBuilder.ts";

let n = 0;
const msg = (role, content, extra = {}) => ({ id: `m${++n}`, channelId: "everything", role, content, source: "chat", createdAt: new Date().toISOString(), ...extra });
const input = (channelMessages, extra = {}) => ({
  mode: "voice", coordId: "c", channel: { id: "everything", name: "everything" }, userMessage: "what about the second one?",
  projects: [], threads: [], memories: [], rules: [], channelMessages, ...extra,
});
const next = (manager, list, extra) => manager.buildEnvelope(input(list, extra)).message;

test("a long chat reply keeps its start, its end and its written version", () => {
  const manager = new CoordinatorContextManager();
  const text = next(manager, [
    msg("user", "which limit?"),
    msg("assistant", `Two choices. ${"filler ".repeat(300)}I would take the second one.`, { detail: "1. 10 MB\n2. 25 MB", cards: [{ title: "Raise upload limit" }] }),
  ]);
  assert.match(text, /Two choices\./);
  assert.match(text, /take the second one\./);
  assert.match(text, /25 MB/);
  assert.match(text, /Raise upload limit/);
});

test("everything typed since the last call turn comes, more than four of it", () => {
  const manager = new CoordinatorContextManager(), list = [msg("assistant", "hello")];
  next(manager, list);
  for (let i = 1; i <= 9; i++) list.push(msg("user", `point number ${i}`));
  const text = next(manager, list);
  for (let i = 1; i <= 9; i++) assert.match(text, new RegExp(`point number ${i}\\b`));
});

test("the size is limited and the newest is kept", () => {
  const list = Array.from({ length: 60 }, (_, i) => msg("assistant", `note ${i}. ${"long ".repeat(400)}`, { detail: "more ".repeat(500) }));
  const lines = voiceRecap(list);
  assert.ok(lines.join("\n").length <= 3100, String(lines.join("\n").length));
  assert.match(lines.at(-1), /note 59\./);
});

test("nothing is told twice, and the call's own replies are not echoed", () => {
  const manager = new CoordinatorContextManager(), list = [msg("user", "typed once")];
  next(manager, list);
  const own = msg("assistant", "said on the call", { source: "voice" });
  list.push(own);
  manager.markTurnMessagesHandled("c", "everything", [own.id]);
  assert.equal(next(manager, list), "what about the second one?");
});

test("a reply still being written is told again when it is done, even above newer messages", () => {
  const manager = new CoordinatorContextManager(), reply = msg("assistant", "Looking", { streaming: true });
  const list = [msg("user", "check it"), reply, msg("user", "and the other", { deliveryStatus: "waiting" })];
  const first = next(manager, list);
  assert.match(first, /not finished\): Looking/);
  assert.match(first, /not answered yet\): and the other/);
  list[1] = { ...reply, streaming: false, content: "Looking done: it passed." };
  const second = next(manager, list);
  assert.match(second, /it passed/);
  assert.doesNotMatch(second, /and the other/);
});

test("changing channel mid-call brings that channel's chat", () => {
  const manager = new CoordinatorContextManager();
  next(manager, [msg("user", "main talk")]);
  const text = next(manager, [msg("user", "brief talk")], { channel: { id: "ch_b", name: "brief" } });
  assert.match(text, /brief talk/);
});

test("the typed chat is handed what it was before", () => {
  const manager = new CoordinatorContextManager(), list = [msg("assistant", "x".repeat(900))];
  const text = manager.buildEnvelope(input(list, { mode: "chat" })).message;
  assert.match(text, new RegExp(`Zeus: ${"x".repeat(280)}\n`));
});

test("a reply that timed out and finished later still reaches the call", () => {
  const manager = new CoordinatorContextManager(), late = msg("assistant", "Lost touch.", { late: true, streaming: false });
  next(manager, [late]);
  assert.match(next(manager, [{ ...late, late: undefined, content: "It passed after all." }]), /passed after all/);
});

test("a turn that never reached T3 keeps its chat lines for the next one", () => {
  const manager = new CoordinatorContextManager(), list = [msg("user", "start")];
  next(manager, list);
  list.push(msg("user", "the typed thing"));
  next(manager, list);
  manager.notSent("c");
  assert.match(next(manager, list), /the typed thing/);
});

test("posted cards do not push typed chat out, and a file without words is named", () => {
  const manager = new CoordinatorContextManager();
  next(manager, [msg("user", "start")]);
  const list = [msg("user", "typed before the cards"), msg("user", "", { attachments: [{ name: "receipt.jpg" }] }),
    ...Array.from({ length: 40 }, (_, i) => msg("assistant", `card ${i}`, { source: "proactive" }))];
  const text = next(manager, list);
  assert.match(text, /typed before the cards/);
  assert.match(text, /receipt\.jpg/);
});
