import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { once } from "node:events";
import { AuthManager } from "../server/src/security.ts";
import { createApiRouter } from "../server/src/routes/api.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { formAnswer, normalizeEmoji, readQuestion } from "../server/src/duet/reactions.ts";
import { MORE, QUICK, ReactionSaver, badges, emojiName, pickerPlace } from "../web/src/reactions.ts";
import { ReactButton, ReactionBadges, ReactionStatus } from "../web/src/components/Reactions.tsx";

const HEART = "❤️", UP = "👍", DOWN = "👎";
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (check, ms = 5000) => {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) assert.fail("timed out waiting for " + check);
    await wait(10);
  }
};

function world(t, { delay = 30, reply = "Okay." } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-react-"));
  const w = { dir, sent: [], responded: [], alerts: 0, pending: [], openCard: null, status: "completed", refuse: null, reply };
  let position = 0, items = [];
  const client = {
    listPendingRequests: async () => w.pending,
    readThread: async threadId => ({ thread: { threadId, status: w.status, latestRunId: "r1", itemCount: 1 }, items: [], runs: [], raw: {} }),
    readThreadFromPosition: async threadId => ({
      thread: { threadId, status: w.status }, latestPosition: position,
      runs: threadId === "work" ? [] : [{ runId: "z" + position, status: "completed" }],
      items: threadId === "work" ? (w.openCard ? [{ itemId: "c", position: 1, status: "waiting", ...w.openCard }] : []) : items,
    }),
    sendMessage: async (threadId, message) => {
      if (w.refuse) throw w.refuse;
      w.sent.push({ threadId, message });
      position++;
      items = [{ itemId: "a" + position, position, runId: "z" + position, type: "assistant_message", role: "assistant", status: "completed", text: w.reply }];
      return { runId: "z" + position };
    },
    readFullItemText: async () => w.reply,
    respondPendingRequest: async (threadId, requestId, answers) => { w.responded.push({ threadId, requestId, answers }); w.pending = []; },
  };
  w.open = () => {
    const store = new DuetStore(dir), service = new DuetService(store);
    Object.assign(service, { client, answerDelayMs: delay, ensureCoordinatorThread: async () => "chat",
      ensureVoiceCoordinatorThread: async () => "voice", syncFromT3: async () => {} });
    // The alert that a chat reply is there is not what these tests are about.
    service.push.enqueue = (notice) => { if (notice.kind !== "reply") w.alerts++; };
    service.speak = async () => ({ buffer: Buffer.alloc(1), mimeType: "audio/mpeg" });
    return Object.assign(w, { store, service });
  };
  w.open();
  w.say = (content, extra = {}) => w.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content, ...extra });
  w.ask = (content, source = "chat") => w.service.sendChatMessage({ channelId: "everything", content, source });
  w.card = (card, content = "**Work** needs you") => w.say(content, { source: "proactive", cards: [{ id: "card" + Math.random(), title: "Question",
    kind: "t3_question", status: "pending", threadId: "work", requestId: "q1", createdAt: "x", ...card }] });
  w.asked = question => w.card({ wait: "reply", questions: [{ id: "reply", question, allowCustomAnswer: true, required: true }], requestId: "reply:r1", metadata: { run: "r1", question } });
  w.structured = questions => {
    w.pending = [{ requestId: "q1", threadId: "work", questions }];
    return w.card({ questions });
  };
  t.after(() => { w.store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return w;
}

test("old saved reactions load as Zeus's and no message is lost", t => {
  const w = world(t);
  const kept = w.say("One");
  w.say("Two");
  w.store.flush();
  const file = path.join(w.dir, "state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  const saved = state.messagesByChannel.everything.slice(-2);
  Object.assign(saved[0], { reactions: ["👍", "🔥", "👍"] });
  Object.assign(saved[1], { reactions: [null, { emoji: 5 }] });
  fs.writeFileSync(file, JSON.stringify(state));
  w.open();
  assert.equal(w.store.getState().messagesByChannel.everything.length, state.messagesByChannel.everything.length);
  const [one, two] = w.store.getState().messagesByChannel.everything.slice(-2);
  assert.deepEqual(one.reactions, [UP, "🔥"].map(emoji => ({ emoji, by: "zeus", at: kept.createdAt })));
  assert.deepEqual([one.content, two.content, two.reactions], ["One", "Two", undefined]);
  w.service.react(one.id, UP, true);
  w.open();
  assert.deepEqual(w.store.findMessage(one.id).message.reactions.map(r => r.by + r.emoji), ["zeus👍", "zeus🔥", "user👍"]);
});

test("each person uses an emoji once per message, and can take it back", t => {
  const w = world(t);
  const msg = w.say("Done");
  for (let i = 0; i < 2; i++) w.service.react(msg.id, HEART, true);
  w.service.react(msg.id, "❤", true);
  w.store.setReaction(msg, "zeus", HEART, true);
  assert.deepEqual(msg.reactions.map(r => r.by), ["user", "zeus"]);
  assert.ok(msg.reactions.every(r => r.at && r.emoji === HEART));
  assert.equal(badges(msg.reactions)[0].count, 2);
  for (let i = 0; i < 2; i++) w.service.react(msg.id, HEART, false);
  assert.deepEqual(msg.reactions.map(r => r.by), ["zeus"]);
  w.service.react(msg.id, UP, true);
  w.service.react(msg.id, DOWN, true);
  assert.deepEqual(msg.reactions.map(r => r.emoji), [HEART, DOWN]);
  assert.equal(w.alerts, 0);
});

test("the server only takes one real emoji on a message it has", async t => {
  for (const ok of [...QUICK, ...MORE, "👍🏽", "👩‍💻", "🇳🇴"]) assert.equal(normalizeEmoji(ok), ok);
  for (const bad of ["", "a", "1", "👍👍", "👍 hi", "<b>", null, {}, "x".repeat(500)]) assert.equal(normalizeEmoji(bad), null, String(bad));
  assert.ok([...QUICK, ...MORE].every(e => emojiName(e) !== e));
  assert.equal(new Set([...QUICK, ...MORE]).size, QUICK.length + MORE.length);

  const w = world(t);
  const msg = w.say("Hi");
  const auth = new AuthManager(w.dir);
  const app = express();
  app.use(express.json());
  app.use("/api", createApiRouter(w.service, auth));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, "listening");
  const post = (id, body) => fetch(`http://127.0.0.1:${server.address().port}/api/messages/${id}/reactions`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post(msg.id, { emoji: HEART, on: true })).status, 401);
  assert.equal(msg.reactions, undefined);
  auth.isAuthenticated = () => true;
  assert.equal((await post(msg.id, { emoji: HEART, on: true })).status, 200);
  for (const [id, body] of [["nope", { emoji: HEART, on: true }], [msg.id, { emoji: "hello", on: true }], [msg.id, { emoji: UP }], ["__proto__", { emoji: UP, on: true }]]) {
    assert.equal((await post(id, body)).status, 400);
  }
  assert.equal(msg.reactions.length, 1);
});

test("a reaction that cannot be written is refused and not kept", t => {
  const w = world(t);
  const msg = w.say("Ready to start?");
  const flush = w.store.flush;
  w.store.flush = () => { throw Error("disk full at C:/private"); };
  assert.throws(() => w.service.react(msg.id, UP, true), /^Error: Could not save the reaction\.$/);
  w.store.flush = flush;
  assert.equal(msg.reactions, undefined);
  assert.equal(msg.reactionAnswer, undefined);
});

test("Zeus hears of each reaction once, with its message, in chat or on a call", async t => {
  const w = world(t);
  const liked = w.say("The build passed and `ghp_abcdefghijklmnop1234` works.");
  const dropped = w.say("Second thing.");
  w.service.react(liked.id, HEART, true);
  w.service.react(dropped.id, "🔥", true);
  w.service.react(dropped.id, "🔥", false);
  assert.equal(w.sent.length, 0);
  await w.ask("hello");
  assert.match(w.sent[0].message, /most need no reply[^\n]*\n- ❤️ on your message: "The build passed and \[hidden\] works\."/);
  assert.doesNotMatch(w.sent[0].message, /🔥/);
  await w.ask("and now", "voice");
  assert.doesNotMatch(w.sent[1].message, /❤️/);

  const own = w.store.findLatestUserMessage("everything");
  w.service.react(own.id, "😂", true);
  w.refuse = Error("offline");
  await w.ask("try");
  w.refuse = null;
  await w.ask("again", "voice");
  assert.match(w.sent[2].message, /- 😂 on their own message: "and now"/);
  await w.ask("later");
  assert.doesNotMatch(w.sent[3].message, /😂/);
  assert.equal(w.alerts, 0);
});

test("chat and a call at the same moment do not both get a reaction", async t => {
  const w = world(t);
  w.service.react(w.say("Fine.").id, HEART, true);
  await Promise.all([w.ask("one"), w.ask("two", "voice")]);
  assert.equal(w.sent.filter(s => s.message.includes(HEART)).length, 1);
});

test("Zeus reacts to the user's message, but never instead of an answer", async t => {
  const w = world(t, { reply: '```duet-react\n{"emoji":"🎉"}\n```' });
  const feed = () => w.store.getState().messagesByChannel.everything, before = feed().length;
  await w.ask("I shipped it");
  assert.equal(feed().length, before + 1, JSON.stringify(feed().at(-1)));
  assert.deepEqual(feed().at(-1).reactions.map(r => [r.by, r.emoji]), [["zeus", "🎉"]]);
  const m = await w.ask("Did it pass?");
  assert.equal(m.failed, true);
  assert.match(m.content, /ended without a reply/);
});

test("a thumb answers Zeus's open yes-or-no question after a pause, once", async t => {
  for (const [emoji, word] of [[UP, "Yes"], ["👎🏿", "No"]]) {
    const w = world(t);
    const msg = w.say("The tests pass. Want me to start on the next part?");
    const { message } = w.service.react(msg.id, emoji, true);
    assert.equal(message.reactionAnswer.state, "waiting");
    assert.equal(w.sent.length, 0);
    await until(() => msg.reactionAnswer.state === "sent" && w.sent.length);
    assert.match(w.sent[0].message, new RegExp(`answered by reacting ${emoji} to your question: "Want me to start on the next part\\?"[\\s\\S]*\\n${word}$`));
    assert.ok(!w.sent[0].message.includes(`- ${emoji} on`));
    assert.equal(msg.reactionAnswer.state, "sent");
    await until(() => !w.service.coordinatorBusy);
    // Taking it off later does not pretend to take the answer back, and tapping again sends nothing.
    w.service.react(msg.id, emoji, false);
    assert.equal(msg.reactionAnswer.state, "sent");
    w.service.react(msg.id, emoji, true);
    w.service.react(msg.id, word === "Yes" ? DOWN : UP, true);
    await wait(80);
    assert.equal(w.sent.length, 1);
    assert.equal(w.alerts, 0);
  }
});

test("Undo, a change of mind and a typed answer all stop the thumb in time", async t => {
  const w = world(t, { delay: 60 });
  const msg = w.say("Should I start now?");
  w.service.react(msg.id, UP, true);
  w.service.react(msg.id, UP, false);
  assert.equal(msg.reactionAnswer, undefined);
  await wait(100);
  assert.equal(w.sent.length, 0);

  w.service.react(msg.id, UP, true);
  w.service.react(msg.id, DOWN, true);
  await until(() => w.sent.length);
  await wait(100);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].message, /\nNo$/);
  await until(() => !w.service.coordinatorBusy);

  const next = w.say("Should I carry on?");
  w.service.react(next.id, UP, true);
  w.store.addMessage({ channelId: "everything", role: "user", source: "chat", content: "no, stop" });
  await until(() => next.reactionAnswer.state === "failed");
  assert.match(next.reactionAnswer.note, /no longer open/);
  assert.equal(w.sent.length, 1);
});

test("an answer cut off by a restart or a busy Zeus is not sent later", async t => {
  const w = world(t, { delay: 60_000 });
  const msg = w.say("Should I start now?");
  w.service.react(msg.id, UP, true);
  w.open();
  let answer = w.store.findMessage(msg.id).message.reactionAnswer;
  assert.equal(answer.state, "failed");
  assert.match(answer.note, /no answer was sent/);
  answer.state = "sending";
  w.store.flush();
  w.open();
  assert.equal(w.store.findMessage(msg.id).message.reactionAnswer.state, "unsure");
  // One that may have arrived is never offered again.
  w.service.react(msg.id, UP, false);
  w.service.react(msg.id, UP, true);
  assert.equal(w.store.findMessage(msg.id).message.reactionAnswer.state, "unsure");

  w.service.answerDelayMs = 10;
  const busy = w.say("Should I carry on?");
  w.service.coordinatorBusy = true;
  w.service.react(busy.id, UP, true);
  await until(() => busy.reactionAnswer.state === "failed");
  assert.match(busy.reactionAnswer.note, /finishing a turn/);
  // Nothing went out, so the thumb can be tried again.
  w.service.coordinatorBusy = false;
  w.service.react(busy.id, UP, false);
  w.service.react(busy.id, UP, true);
  await until(() => w.sent.length === 1);
});

test("a thumb answers a session's question in that session, once", async t => {
  const w = world(t);
  const msg = w.asked("Should I add tests for the parser too?");
  w.service.react(msg.id, UP, true);
  await until(() => msg.reactionAnswer.state === "sent");
  assert.deepEqual(w.sent, [{ threadId: "work", message: "Yes" }]);
  assert.equal(msg.cards[0].status, "resolved");
  await w.ask("hi");
  assert.match(w.sent[1].message, /👍 on your message[^\n]*their answer "Yes", already delivered; do not send it again/);

  const form = w.structured([{ id: "go", question: "Start the long run?", options: [{ label: "Yes, start", value: "y" }, { label: "No", value: "n" }], allowCustomAnswer: false }]);
  w.service.react(form.id, DOWN, true);
  await until(() => form.reactionAnswer.state === "sent");
  assert.deepEqual(structuredClone(w.responded), [{ threadId: "work", requestId: "q1", answers: { go: "n" } }]);
});

test("nothing is sent into a session with an open secret or approval card", async t => {
  for (const type of ["secret_request", "approval_request"]) {
    const w = world(t);
    for (const make of [() => w.asked("Should I keep going?"), () => w.structured([{ id: "go", question: "Should I keep going?", options: [] }])]) {
      const msg = make();
      Object.assign(w, { status: "running", openCard: { type, title: "x" } });
      w.service.react(msg.id, UP, true);
      await until(() => msg.reactionAnswer.state === "failed");
      assert.match(msg.reactionAnswer.note, /^Not sent/);
      msg.cards[0].status = "resolved";
    }
    assert.deepEqual([w.sent, w.responded], [[], []]);
  }
});

test("a thumb never presses an approval, delete, push or secret card", async t => {
  const w = world(t);
  const action = { type: "send_message", summary: "Push", payload: { threadId: "work", message: "push it" } };
  const cards = [
    { kind: "approval", title: "Push to main?", action, wait: undefined },
    { wait: "approval" }, { wait: "secret" },
    { wait: "reply", questions: [{ id: "reply", question: "Should I delete the old branch?" }] },
    { wait: "reply", questions: [{ id: "reply", question: "Ready to push?" }] },
    { questions: [{ id: "a", question: "Continue?", options: [{ label: "Yes, delete it" }, { label: "No" }] }] },
  ];
  for (const card of cards) {
    const msg = w.card(card, "Should I go on?");
    const { message, note } = w.service.react(msg.id, UP, true);
    assert.equal(message.reactionAnswer, undefined);
    assert.match(note, /^Saved as a reaction/);
    assert.equal(msg.cards[0].status, "pending");
    msg.cards[0].status = "resolved";
  }
  await wait(60);
  assert.deepEqual([w.sent, w.responded], [[], []]);
});

test("only the newest open question can be answered with a thumb", async t => {
  const w = world(t);
  const first = w.say("Should I start?");
  const second = w.say("Should I also check the logs?");
  assert.match(w.service.react(first.id, UP, true).note, /not an answer/);
  assert.equal(first.reactionAnswer, undefined);
  w.store.addMessage({ channelId: "everything", role: "user", source: "chat", content: "Sure" });
  w.service.react(second.id, UP, true);
  assert.equal(second.reactionAnswer, undefined);
  w.service.react(w.say("All done.").id, UP, true);
  await wait(60);
  assert.equal(w.sent.length, 0);
});

test("clear yes-or-no questions are told apart from everything else", () => {
  for (const q of ["Should I start now?", "It is ready. Want me to run it?", "**Did you make it private?** If not, check the settings.",
    "Do you want the shorter version?", "If the tests pass, should I commit it?", "Is it okay to restart the app?", "Ready to go?", "One thing: can I rename it?"]) {
    assert.equal(readQuestion(q)?.clear, true, q);
  }
  for (const q of ["Should I use A or B?", "Which one do you want?", "Should I start? And do you want tests?", "Do you want tests and should I commit?",
    "Do you mind if I wait?", "Shouldn't I wait?", "Should I not wait?", "Do you know which one it is?", "Should I go on?\n\n1. Keep it\n2. Replace it",
    "What next?", "Should I push it?", "Want me to delete the folder?", "Can I have the token?", "Anything else?"]) {
    assert.equal(readQuestion(q)?.clear, false, q);
  }
  for (const q of ["All done.", "See https://x.test/?a=1 for more.", "It asked \"should I go?\" and stopped.", "```\nready?\n```"]) assert.equal(readQuestion(q), null, q);

  const yesNo = { id: "a", question: "Start?", options: [{ label: "Yes" }, { label: "No", value: "n" }] };
  assert.deepEqual([formAnswer([yesNo], "Yes"), formAnswer([yesNo], "No")], ["Yes", "n"]);
  for (const qs of [undefined, [], [yesNo, yesNo], [{ ...yesNo, multiSelect: true }],
    [{ ...yesNo, options: [...yesNo.options, { label: "Later" }] }], [{ ...yesNo, options: [{ label: "Fast" }, { label: "Slow" }] }],
    [{ id: "a", question: "Should I start?", options: [], allowCustomAnswer: false }]]) assert.equal(formAnswer(qs, "Yes"), null);
});

test("a reaction shows at once and comes back off when saving fails", async () => {
  const said = [], msg = { id: "m", reactions: [{ emoji: HEART, by: "zeus", at: "x" }] };
  const saves = [];
  const saver = new ReactionSaver((...a) => new Promise((ok, fail) => saves.push({ a, ok, fail })), () => {}, (id, text) => said.push(text));
  const mine = () => saver.view(msg).filter(r => r.by === "user").map(r => r.emoji);
  const first = saver.set("m", UP, true);
  assert.deepEqual(mine(), [UP]);
  await wait(0);
  saves[0].fail(Error("offline"));
  await first;
  assert.deepEqual(mine(), []);
  assert.match(said[0], /taken off/);
  assert.equal(saver.view(msg).length, 1);

  // On, off and on again while the first is still saving: in order, and only the last one matters.
  saver.set("m", UP, true);
  await wait(0);
  saver.set("m", UP, false);
  const last = saver.set("m", UP, true);
  assert.deepEqual(mine(), [UP]);
  saves[1].fail(Error("offline"));
  await wait(0);
  assert.deepEqual(mine(), [UP]);
  saves[2].ok({ note: "Saved as a reaction" });
  await last;
  assert.deepEqual(saves.map(s => s.a[2]), [true, true, true]);
  assert.deepEqual(said.slice(1), ["Saved as a reaction"]);

  // A failed removal puts it back.
  msg.reactions.push({ emoji: UP, by: "user", at: "x" });
  const off = saver.set("m", UP, false);
  assert.deepEqual(mine(), []);
  await wait(0);
  saves[3].fail(Error("offline"));
  await off;
  assert.deepEqual(mine(), [UP]);
});

test("a reaction whose answer got lost is asked for again, and is never called taken off when nobody knows", async () => {
  const said = [], tries = [], lost = () => new TypeError("Zeus isn't reachable.");
  let fail = 1;
  const saver = new ReactionSaver(async (...a) => { tries.push(a); if (fail-- > 0) throw lost(); return {}; }, () => {}, (id, text) => said.push(text), [1, 1]);
  await saver.set("m", UP, true);
  assert.deepEqual([tries.length, said], [2, []]);
  fail = 9;
  await saver.set("m", UP, true);
  assert.equal(tries.length, 5);
  assert.match(said[0], /may not have been saved/);
});

test("the picker stays between the controls, wherever the message is", () => {
  const size = { width: 336, height: 110 }, room = { top: 130, bottom: 640, width: 375 };
  for (const mine of [true, false]) for (const top of [-900, 0, 140, 300, 700, 2000]) for (const left of [16, 200]) {
    const p = pickerPlace({ top, left, right: left + 90 }, size, room, mine);
    assert.ok(p.top >= room.top && p.top + size.height <= room.bottom, JSON.stringify(p));
    assert.ok(p.left >= 8 && p.left + size.width <= room.width - 8, JSON.stringify(p));
  }
  assert.equal(pickerPlace({ top: 400, left: 16, right: 200 }, size, room, false).top, 282);
  // With the keyboard up there may be less room than the whole emoji list needs.
  const tight = pickerPlace({ top: 300, left: 16, right: 200 }, { width: 336, height: 330 }, { ...room, bottom: 380 }, false);
  assert.ok(tight.top >= 8 && tight.top + 330 <= 380);
});

test("screen readers hear who reacted with what, and the React button has a name", () => {
  const html = el => renderToStaticMarkup(el);
  const at = "x", h = React.createElement;
  const row = html(h(ReactionBadges, { mine: false, onToggle() {}, reactions: [{ emoji: HEART, by: "user", at }, { emoji: HEART, by: "zeus", at }, { emoji: UP, by: "zeus", at }] }));
  assert.match(row, /aria-label="You and Zeus reacted with a heart\. Remove yours"/);
  assert.match(row, /aria-label="Zeus reacted with a thumbs up\. Add yours"/);
  assert.match(row, />2</);
  assert.equal(html(h(ReactionBadges, { mine: false, onToggle() {}, reactions: [] })), "");
  assert.match(html(h(ReactButton, { onOpen() {} })), /aria-label="React to this message"/);
  const status = state => html(h(ReactionStatus, { mine: false, onUndo() {}, answer: { id: "a", answer: "Yes", emoji: UP, to: "zeus", state } }));
  assert.match(status("waiting"), /role="status".*Answering Yes.*aria-label="Undo, do not answer Yes".*Undo/s);
  assert.match(status("sent"), /You answered Yes/);
  assert.doesNotMatch(status("sent"), /Undo/);
});
