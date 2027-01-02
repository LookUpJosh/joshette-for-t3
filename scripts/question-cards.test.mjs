import test from "node:test";
import assert from "node:assert/strict";
import { askedInReply } from "../server/src/duet/waits.ts";
import { bareOption, composeAnswers, splitQuestions } from "../server/src/duet/questionParts.ts";

const split = (reply) => { const asked = askedInReply(reply); assert.ok(asked, "the reply asks something"); return splitQuestions(reply, asked.found); };

test("a numbered list of questions becomes one step each, and none is joined or dropped", () => {
  const reply = `I kept the sample files on this computer only; nothing was uploaded anywhere. Notes are in /work/lab-pipeline/docs/format-v3-notes.md.

Before I go on I need your decision on a few things.

1. Should runs recorded before January 4 be converted to the new format, or stay as they are?
2. Also, the new files carry a temperature column: do you want it in the nightly report?
3. Is it fine to drop support for the 2023 format?`;
  const { parts, words } = split(reply);
  assert.deepEqual(parts.map((p) => p.question), [
    "Should runs recorded before January 4 be converted to the new format, or stay as they are?",
    "Also, the new files carry a temperature column: do you want it in the nightly report?",
    "Is it fine to drop support for the 2023 format?",
  ]);
  assert.match(words, /^1\. Should runs/);
});

test("two questions in one paragraph are not pulled apart: the card gets the session's own words, every question in them", () => {
  const reply = `The import works for the three sample files.

Should runs recorded before January 4 be converted to the new format, or stay as they are?

Also, the new files carry a temperature column: do you want it in the nightly report? And is it fine to drop support for the 2023 format?

Which folder should the converted runs go in?`;
  const { parts, words } = split(reply);
  assert.equal(parts, null);
  for (const q of ["Should runs recorded before January 4", "do you want it in the nightly report?", "is it fine to drop support for the 2023 format?", "Which folder should the converted runs go in?"]) {
    assert.ok(words.includes(q), `kept: ${q}`);
  }
  assert.ok(words.includes("\n"), "line breaks are kept");
});

test("one question stays one step, with what was said just before it", () => {
  const { parts } = split("All done.\n\nThe old format is still read by two scripts. Should I remove it?");
  assert.deepEqual(parts, [{ question: "Should I remove it?", context: "The old format is still read by two scripts." }]);
});

test("words after a question may belong to it, so that reply is not split", () => {
  const { parts, words } = split("Done.\n\nShould I push this to main? I would wait until Monday, since the release is frozen.");
  assert.equal(parts, null);
  assert.match(words, /Should I push this to main\? I would wait until Monday/);
});

test("a list of choices under a question becomes its options, each one an answer", () => {
  const { parts } = split("The layout is ready either way.\n\nWhich of these do you want?\n\n1. Keep the old layout\n2. Use the new layout\n3. Something else");
  assert.deepEqual(parts, [{ question: "Which of these do you want?", options: ["Keep the old layout", "Use the new layout", "Something else"] }]);
  // Under a numbered question, the choices set further in are its own.
  const two = split("I need two decisions.\n\n1. Which search should the site use?\n   - Inside the site\n   - Hosted\n2. Should I remove the old index?");
  assert.deepEqual(two.parts, [{ question: "Which search should the site use?", options: ["Inside the site", "Hosted"] }, { question: "Should I remove the old index?" }]);
});

test("a list whose last line asks something is not guessed at: every word is shown, and no line becomes a second question", () => {
  const reply = "Which of these do you want?\n\n1. Keep the old layout\n2. Use the new layout\n3. Something else?";
  const { parts, words } = split(reply);
  assert.equal(parts, null);
  for (const line of ["Which of these do you want?", "1. Keep the old layout", "2. Use the new layout", "3. Something else?"]) assert.ok(words.includes(line), line);
});

test("no word from the first question on is ever left out of a split", () => {
  const replies = [
    "Should I push this to main?\n\nThe release is frozen until Monday, so waiting costs nothing.",
    "1. Should I convert the old runs?\n2. The 2023 format has two readers left.\n3. Is it fine to drop it?",
    "Which database should I use?\n\n- Postgres\n- SQLite\n\nI lean towards SQLite for a single user.\n\nAnd should I add a backup job?",
    "Should I delete the branch?\n\n- It is merged.",
  ];
  for (const reply of replies) {
    const { parts, words } = split(reply);
    assert.ok(parts, "split: " + reply);
    const shown = parts.flatMap((p) => [p.context, p.question, ...(p.options ?? []), p.after]).filter(Boolean).join(" ").replace(/\s+/g, " ");
    for (const word of reply.replace(/^\s*(?:[-*]|\d+\.)\s+/gm, "").split(/\s+/).filter(Boolean)) assert.ok(shown.includes(word), `"${word}" is shown for: ${reply}`);
  }
  assert.deepEqual(split(replies[2]).parts, [
    { question: "Which database should I use?", options: ["Postgres", "SQLite"], after: "I lean towards SQLite for a single user." },
    { question: "And should I add a backup job?" }]);
});

test("code and quoted lines never become questions, and a long tail is cut with a note", () => {
  const reply = "Before I continue I need your answer.\n\n```\nif (ready?) go()\n```\n\n> Did it work?\n\nWhich branch should I use?";
  assert.deepEqual(split(reply).parts, [{ question: "Which branch should I use?" }]);
  const long = "I need your decision.\n\nShould I go on? " + "More detail follows here. ".repeat(120);
  const cut = split(long);
  assert.equal(cut.parts, null);
  assert.equal(cut.cut, true);
  assert.ok(cut.words.length < 1900);
});

test("answers to several questions go out as one message that names each question", () => {
  const parts = [{ question: "Convert the old runs?" }, { question: "Drop the 2023 format?" }];
  assert.equal(composeAnswers(parts, ["Yes", "No, keep it"]), "1. Convert the old runs?\nAnswer: Yes\n\n2. Drop the 2023 format?\nAnswer: No, keep it");
  assert.equal(composeAnswers([parts[0]], ["  Yes  "]), "Yes");
});

// ---- One tap, held for the time to undo, sent once ----
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpError } from "../server/src/t3/mcpClient.ts";
import { DuetCardView } from "../web/src/components/DuetCardView.tsx";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, ms = 5000) => { for (const end = Date.now() + ms; !check();) { if (Date.now() > end) assert.fail("timed out waiting for " + check); await wait(10); } };
const options = [{ id: "q1", question: "Which search should the site use?", options: [{ label: "Inside the site" }, { label: "Hosted" }] }];

function world(t, delay = 40) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-qcard-"));
  const w = { dir, sent: [], responded: [], pending: [], openCard: null, status: "completed", refuse: null, pushes: 0 };
  const client = {
    listPendingRequests: async () => w.pending,
    readThread: async (threadId) => ({ thread: { threadId, status: w.status, latestRunId: "r1", itemCount: 1 }, items: [], runs: [], raw: {} }),
    readThreadFromPosition: async (threadId) => ({ thread: { threadId, status: w.status }, latestPosition: 0, runs: [],
      items: w.openCard ? [{ itemId: "c", position: 1, status: "waiting", ...w.openCard }] : [] }),
    sendMessage: async (threadId, message, opts) => { if (w.refuse) throw w.refuse; w.sent.push({ threadId, message, key: opts?.clientRequestId }); return { runId: "r2" }; },
    respondPendingRequest: async (threadId, requestId, answers) => { if (w.refuse) throw w.refuse; w.responded.push({ threadId, requestId, answers }); w.pending = []; },
  };
  w.open = () => {
    const store = new DuetStore(dir), service = new DuetService(store);
    Object.assign(service, { client, answerDelayMs: delay, syncFromT3: async () => {} });
    service.push.enqueue = () => { w.pushes++; };
    return Object.assign(w, { store, service });
  };
  w.open();
  const add = (card) => w.store.addMessage({ channelId: "everything", role: "assistant", source: "proactive", content: "**Work** needs you",
    cards: [{ id: "card" + Math.random().toString(36).slice(2), title: "Question", kind: "t3_question", status: "pending", threadId: "work", requestId: "q1", createdAt: "x", ...card }] }).cards[0];
  w.structured = (questions = options) => { w.pending = [{ requestId: "q1", threadId: "work", questions }]; return add({ questions }); };
  w.asked = (question, extra = {}) => add({ wait: "reply", requestId: "reply:r1", questions: [{ id: "reply", question, allowCustomAnswer: true, required: true }], metadata: { run: "r1", question }, ...extra });
  w.card = add;
  w.find = (card) => w.store.findCard(card.id).card;
  t.after(() => { w.store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return w;
}

test("a tapped answer reaches the session only after the time to undo, and only once", async (t) => {
  const w = world(t, 150);
  const card = w.structured();
  w.service.answerCard(card.id, "ans-000001", { q1: "Hosted" }, "Hosted");
  // The same tap again, as a retry over a bad connection sends it.
  w.service.answerCard(card.id, "ans-000001", { q1: "Hosted" }, "Hosted");
  assert.equal(card.answer.state, "waiting");
  await wait(80);
  assert.deepEqual(w.responded, [], "nothing is sent while it can still be undone");
  assert.equal(card.status, "pending");
  await until(() => card.answer.state === "sent");
  assert.deepEqual(structuredClone(w.responded), [{ threadId: "work", requestId: "q1", answers: { q1: "Hosted" } }]);
  assert.equal(card.status, "resolved");
  // Late copies of the tap, and a second phone that still shows the card, change nothing.
  w.service.answerCard(card.id, "ans-000001", { q1: "Hosted" }, "Hosted");
  assert.throws(() => w.service.answerCard(card.id, "ans-000002", { q1: "Inside the site" }, "Inside the site"), /already closed/);
  await wait(200);
  assert.equal(w.responded.length, 1);
});

test("Undo within the time takes the answer back, and the question can be answered afresh", async (t) => {
  const w = world(t, 80);
  const card = w.asked("Should I add tests for the parser too?");
  w.service.answerCard(card.id, "ans-000001", { reply: "Yes" }, "Yes");
  assert.throws(() => w.service.answerCard(card.id, "ans-000002", { reply: "No" }, "No"), /already on its way/);
  assert.deepEqual(w.service.undoCardAnswer(card.id, "ans-000001").undone, true);
  assert.equal(card.answer, undefined);
  await wait(160);
  assert.deepEqual(w.sent, [], "an undone answer is never sent");
  // A copy of the undone tap that arrives late is refused too.
  assert.throws(() => w.service.answerCard(card.id, "ans-000001", { reply: "Yes" }, "Yes"), /undone/);
  w.service.answerCard(card.id, "ans-000003", { reply: "No, leave it" }, "No, leave it");
  // Typed words wait in memory only. The saved card never holds them, before or after.
  assert.doesNotMatch(fs.readFileSync(path.join(w.dir, "state.json"), "utf8"), /leave it/);
  assert.equal(card.answer.label, "Your reply");
  await until(() => card.answer?.state === "sent");
  assert.deepEqual(w.sent.map((s) => s.message), ["No, leave it"]);
  w.store.flush();
  assert.doesNotMatch(fs.readFileSync(path.join(w.dir, "state.json"), "utf8"), /leave it/);
  // Too late now.
  assert.equal(w.service.undoCardAnswer(card.id, "ans-000003").undone, false);
});

test("an Undo that arrives before its own tap still stops it", (t) => {
  const w = world(t, 60_000);
  const card = w.structured();
  w.service.undoCardAnswer(card.id, "ans-000009");
  assert.throws(() => w.service.answerCard(card.id, "ans-000009", { q1: "Hosted" }, "Hosted"), /undone/);
  assert.equal(card.answer, undefined);
});

test("a restart during the wait sends nothing and says so; one cut off while sending is never sent again", async (t) => {
  const w = world(t, 60_000);
  let card = w.structured();
  w.service.answerCard(card.id, "ans-000001", { q1: "Hosted" }, "Hosted");
  w.open();
  card = w.find(card);
  assert.equal(card.answer.state, "failed");
  assert.match(card.answer.note, /nothing went out/);
  assert.equal(card.status, "pending", "the question is still there to answer");
  // It can be answered again.
  w.service.answerDelayMs = 20;
  w.service.answerCard(card.id, "ans-000002", { q1: "Hosted" }, "Hosted");
  await until(() => card.answer.state === "sent");
  assert.equal(w.responded.length, 1);

  let second = w.asked("Should I keep the old files?");
  w.service.answerCard(second.id, "ans-000003", { reply: "Yes" }, "Yes");
  second.answer.state = "sending";
  w.store.flush();
  w.open();
  second = w.find(second);
  assert.equal(second.answer.state, "unsure");
  assert.throws(() => w.service.answerCard(second.id, "ans-000004", { reply: "Yes" }, "Yes"), /may have arrived/);
  // Plain Undo does not clear it; "Answer again", after a look at the session, does.
  assert.equal(w.service.undoCardAnswer(second.id, "ans-000003").undone, false);
  assert.equal(w.service.undoCardAnswer(second.id, "ans-000003", true).undone, true);
  assert.deepEqual(w.sent, []);
});

test("an answer T3 did not confirm is marked unsure, not sent again; one it turned down can be tried again", async (t) => {
  const w = world(t, 10);
  const card = w.asked("Should I keep the old files?");
  w.refuse = new Error("socket hang up");
  w.service.answerCard(card.id, "ans-000001", { reply: "Yes" }, "Yes");
  await until(() => card.answer.state === "unsure");
  assert.equal(card.status, "pending");
  assert.throws(() => w.service.answerCard(card.id, "ans-000002", { reply: "Yes" }, "Yes"), /may have arrived/);

  const other = w.asked("Should I rename the folder?", { requestId: "reply:r1b" });
  w.refuse = Object.assign(new T3McpError("refused"), { refused: true });
  w.service.answerCard(other.id, "ans-000003", { reply: "Yes" }, "Yes");
  await until(() => other.answer.state === "failed");
  assert.match(other.answer.note, /did not accept/);
  w.refuse = null;
  w.service.answerCard(other.id, "ans-000004", { reply: "Yes" }, "Yes");
  await until(() => other.answer.state === "sent");
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].key, "zeus-" + other.id, "T3 gets the same key for the same card, so it can drop a repeat itself");
});

test("one tap never answers an approval or a secret, and nothing goes into a session with one open", async (t) => {
  const w = world(t, 10);
  for (const wait of ["approval", "secret"]) {
    const card = w.card({ wait, requestId: "item-" + wait, title: wait === "secret" ? "Secret needed: API key" : "Approval needed", body: "rm -rf build" });
    assert.throws(() => w.service.answerCard(card.id, "ans-00000" + wait.length, { reply: "Yes" }, "Yes"), /Answer this one in T3/);
    assert.equal(card.answer, undefined);
  }
  const own = w.store.addMessage({ channelId: "everything", role: "assistant", content: "x", cards: [{ id: "appr1", kind: "approval", title: "Launch a session", status: "pending", createdAt: "x",
    action: { type: "launch_session", summary: "Launch", payload: {} } }] }).cards[0];
  assert.throws(() => w.service.answerCard(own.id, "ans-000010", { reply: "Yes" }, "Yes"), /already closed|no longer here/);
  // A secret typed as an answer is refused before anything is kept.
  const asked = w.asked("Which token should I use?");
  assert.throws(() => w.service.answerCard(asked.id, "ans-000011", { reply: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" }, "x"), /secrets in T3/);
  Object.assign(w, { status: "running", openCard: { type: "approval_request", title: "x" } });
  w.service.answerCard(asked.id, "ans-000012", { reply: "The staging one" }, "The staging one");
  await until(() => asked.answer.state === "failed");
  assert.match(asked.answer.note, /^Not sent/);
  assert.deepEqual([w.sent, w.responded], [[], []]);
});

test("putting a question aside keeps it open and waiting", (t) => {
  const w = world(t);
  const card = w.structured();
  w.service.setCardLater(card.id, true);
  assert.equal(card.status, "pending");
  assert.ok(w.service.getSnapshot().pendingCards.some((c) => c.id === card.id && c.metadata.later));
  w.service.setCardLater(card.id, false);
  assert.equal(card.metadata.later, undefined);
});

// ---- The card itself ----
const draw = (card) => renderToStaticMarkup(React.createElement(DuetCardView, { card, onOpenSession() {}, onOpenArtifact() {}, onResolveCard: async () => {} }));
const base = { id: "c1", kind: "t3_question", status: "pending", title: "Finished, with a question for you", subtitle: "Recipe site · Search plan", projectTitle: "Recipe site", threadId: "t1", requestId: "q1", createdAt: "x" };
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the question is the headline, each option is a button that answers, and there is no separate Send", () => {
  const html = draw({ ...base, questions: options });
  assert.match(html, /<h3[^>]*>Which search should the site use\?<\/h3>/);
  assert.equal((html.match(/class="zq-option "/g) ?? []).length, 2);
  assert.doesNotMatch(text(html), /Needs Input|Send answer|Finished, with a question/);
  assert.doesNotMatch(html, /zq-send/);
  for (const word of ["Not now", "Type it", "See session"]) assert.ok(text(html).includes(word), word);
});

test("several questions show one at a time with a count; unsplit ones show the session's words and one reply box", () => {
  const parts = [{ question: "Convert the old runs?" }, { question: "Drop the 2023 format?" }, { question: "Which folder?" }];
  const stepped = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "joined" }], metadata: { asked: { parts, words: "x" } } });
  assert.match(text(stepped), /1 of 3/);
  assert.ok(text(stepped).includes("Convert the old runs?") && !text(stepped).includes("Drop the 2023 format?"));
  assert.doesNotMatch(text(stepped), /joined/);
  // Asked again: it says so, both ways the card is drawn.
  for (const asked of [{ parts, words: "x" }, { parts: null, words: "Which printer are you using?" }])
    assert.match(draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "joined" }], metadata: { asked, before: "2026-12-31T12:00:00" } }), /You answered this before<\/span>, on [^<]*31/);
  assert.doesNotMatch(stepped, /answered this before/);
  const whole = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "joined" }], metadata: { asked: { parts: null, words: "Do you want A? Or B?\nAlso, which folder?" } } });
  assert.ok(text(whole).includes("Do you want A? Or B?") && text(whole).includes("Also, which folder?"));
  assert.match(text(whole), /Reply to the session/);
  assert.equal((whole.match(/<textarea/g) ?? []).length, 1);
  // A card saved before this change has no split: its words as they were kept, one box.
  const old = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "Should I go on? Is that fine?" }], metadata: { run: "r1" } });
  assert.ok(text(old).includes("Should I go on? Is that fine?"));
  assert.equal((old.match(/<textarea/g) ?? []).length, 1);
});

test("an answer on its way shows what was chosen with Undo; approvals and secrets keep their own step", () => {
  const held = draw({ ...base, questions: options, answer: { id: "a", label: "Hosted", state: "waiting", sendAt: new Date(Date.now() + 4000).toISOString() } });
  assert.match(text(held), /Hosted/);
  assert.match(text(held), /Undo/);
  assert.doesNotMatch(held, /zq-option/);
  const unsure = draw({ ...base, questions: options, answer: { id: "a", label: "Hosted", state: "unsure", sendAt: "x", note: "T3 did not confirm your answer." } });
  assert.match(text(unsure), /may not have arrived/);
  assert.doesNotMatch(unsure, /zq-option/);
  const sent = draw({ ...base, status: "resolved", body: "Answered from Zeus.", answer: { id: "a", label: "Hosted", state: "sent", sendAt: "x" } });
  assert.match(text(sent), /Sent: Hosted/);
  // An answer nobody could confirm that turned out to be in the session was sent, and is not called anything else.
  const late = { ...base, status: "resolved", body: "Answered from Zeus.", answer: { id: "a", label: "Hosted", state: "unsure", sendAt: "x" } };
  assert.match(text(draw({ ...late, metadata: { unsure: true, arrived: true } })), /Sent: Hosted/);
  assert.match(text(draw({ ...late, body: "Your earlier answer from Zeus had arrived.", metadata: { unsure: true, arrived: true, other: true }, answer: { ...late.answer, state: "failed" } })), /earlier answer from Zeus had arrived\.[\s\S]*Your answer was not sent: Hosted/);
  for (const wait of ["approval", "secret"]) {
    const html = draw({ ...base, wait, title: "Approval needed", body: "rm -rf build", threadLink: "t3://thread/x" });
    assert.match(text(html), /Go answer in T3/);
    assert.doesNotMatch(html, /zq-option|<textarea/);
  }
  // Zeus's own approval card is untouched: it still has its explicit choices.
  const approval = draw({ id: "a1", kind: "approval", status: "pending", title: "Launch a session", createdAt: "x" });
  assert.match(text(approval), /Allow once/);
});

// ---- Round two: options the session listed, which computer, Dismiss, and what became of a tap ----

test("choices the session listed are buttons on the card, and what it said after them is still there", () => {
  const asked = splitQuestions("Which database should I use?\n\n- Postgres\n- SQLite\n\nI lean towards SQLite for a single user.", ["Which database should I use?"]);
  const html = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "Which database should I use?" }], metadata: { asked } });
  assert.match(html, /<h3[^>]*>Which database should I use\?<\/h3>/);
  assert.deepEqual([...html.matchAll(/class="zq-option "[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]).trim()), ["Postgres", "SQLite"]);
  assert.ok(text(html).includes("I lean towards SQLite for a single user."));
  assert.doesNotMatch(text(html), /1 of/);
});

test("a tapped choice from the session's list keeps its name on the card; typed words still do not", async (t) => {
  const w = world(t, 10);
  const asked = splitQuestions("Which database should I use?\n\n- Postgres\n- SQLite", ["Which database should I use?"]);
  const card = w.asked("Which database should I use?", { metadata: { run: "r1", asked } });
  w.service.answerCard(card.id, "ans-000001", { reply: "SQLite" }, "SQLite");
  assert.equal(card.answer.label, "SQLite");
  await until(() => card.answer.state === "sent");
  assert.deepEqual(w.sent.map((s) => s.message), ["SQLite"]);
  const other = w.asked("Which folder?", { requestId: "reply:r1c" });
  w.service.answerCard(other.id, "ans-000002", { reply: "the secret one" }, "the secret one");
  assert.equal(other.answer.label, "Your reply");
  await until(() => other.answer.state === "sent");
});

test("a question from another computer says which one, on the open card, while sending and once closed", (t) => {
  const twin = (computer) => ({ ...base, subtitle: [computer, "Recipe site", "Twin session"].filter(Boolean).join(" · "), questions: options });
  const eyebrow = (html) => text(/class="zq-eyebrow">(.*?)<\/div>/.exec(html)?.[1] ?? /class="zq-row-sub">(.*?)<\/span>/.exec(html)?.[1] ?? "").trim();
  // A card saved by 21.0 or by d11e7d3 has the computer only at the front of its line.
  assert.equal(eyebrow(draw(twin("Laptop"))), "Laptop · Recipe site · Twin session");
  assert.equal(eyebrow(draw(twin(""))), "Recipe site · Twin session");
  assert.equal(eyebrow(draw({ ...twin("Laptop"), answer: { id: "a", label: "Hosted", state: "waiting", sendAt: new Date(Date.now() + 4000).toISOString() } })), "Laptop · Recipe site · Twin session");
  assert.match(eyebrow(draw({ ...twin("Laptop"), status: "resolved", answer: { id: "a", label: "Hosted", state: "sent", sendAt: "x" } })), /^Laptop · /);
  // A session named like its project on this PC is not taken for a computer.
  assert.equal(eyebrow(draw({ ...base, subtitle: "Recipe site · Recipe site", questions: options })), "Recipe site");
  // New cards say it themselves, for plain-text and structured questions alike.
  const w = world(t);
  w.service.postNeedsAnswer({ threadId: "env1::t9", title: "Twin session", projectTitle: "Recipe site", computer: "Laptop" },
    { wait: "reply", requestId: "reply:r9", title: "Finished, with a question for you", questions: [{ id: "reply", question: "Go on?" }], metadata: { run: "r9" } }, "asks");
  const made = w.store.getAllPendingCards().find((c) => c.requestId === "reply:r9");
  assert.equal(made.metadata.computer, "Laptop");
  assert.equal(made.metadata.run, "r9");
  assert.equal(eyebrow(draw({ ...made, subtitle: "something else" })), "Laptop · Recipe site · something else");
});

test("a question read out of plain text can be dismissed; one T3 asked itself cannot", async (t) => {
  const plain = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "Is that not odd?" }], metadata: { asked: { parts: [{ question: "Is that not odd?" }], words: "Is that not odd?" } } });
  assert.match(text(plain), /Dismiss/);
  assert.match(text(draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "A? B?" }], metadata: { asked: { parts: null, words: "A? B?" } } })), /Dismiss/);
  assert.doesNotMatch(text(draw({ ...base, questions: options })), /Dismiss/);
  // Dismissing closes the card and sends the session nothing.
  const w = world(t);
  const card = w.asked("Is that not odd?");
  await w.service.resolveCard({ cardId: card.id, decision: "deny" });
  assert.equal(w.find(card).status === "pending", false);
  assert.deepEqual(w.sent, []);
});

test("Zeus can be asked what became of a tap, by its id", async (t) => {
  const w = world(t, 60);
  const card = w.asked("Should I add tests for the parser too?");
  assert.equal(w.service.answerState(card.id, "ans-000001").state, "none");
  w.service.answerCard(card.id, "ans-000001", { reply: "Yes" }, "Yes");
  const held = w.service.answerState(card.id, "ans-000001");
  assert.equal(held.state, "waiting");
  assert.ok(held.waitMs > 0 && held.waitMs <= 60);
  assert.equal(w.service.answerState(card.id, "ans-other1").state, "none", "another tap's id says nothing about this one");
  w.service.undoCardAnswer(card.id, "ans-000001");
  assert.equal(w.service.answerState(card.id, "ans-000001").state, "undone");
  // Taking back a tap that never arrived is certain too: it can't arrive any more.
  assert.equal(w.service.undoCardAnswer(card.id, "ans-000007").undone, true);
  assert.throws(() => w.service.answerCard(card.id, "ans-000007", { reply: "Yes" }, "Yes"), /undone/);
  w.service.answerCard(card.id, "ans-000002", { reply: "Yes" }, "Yes");
  await until(() => card.answer?.state === "sent");
  assert.equal(w.service.answerState(card.id, "ans-000002").state, "sent");
  assert.equal(w.service.undoCardAnswer(card.id, "ans-000002").undone, false);

  // An answer nobody could confirm stays "may have arrived" for its own tap, even after the card was cleared to answer again.
  const unsure = w.asked("Should I keep the old files?", { requestId: "reply:r1d" });
  w.refuse = new Error("socket hang up");
  w.service.answerCard(unsure.id, "ans-000003", { reply: "Yes" }, "Yes");
  await until(() => unsure.answer?.state === "unsure");
  assert.equal(w.service.undoCardAnswer(unsure.id, "ans-000003", true).undone, true);
  assert.equal(w.service.answerState(unsure.id, "ans-000003").state, "unsure");
  assert.equal(w.service.undoCardAnswer(unsure.id, "ans-000003").undone, false);
  assert.throws(() => w.service.answerState("no-such-card", "ans-000003"), /no longer here/);
});

// ---- Round three ----

test("\"Pick one:\" after a sentence, over a list: the sentence leads in, \"Pick one:\" asks, the list is the buttons", () => {
  const reply = "I found three ways the old code rounded prices. Pick one:\n\n1. Round half up, as the till does.\n2. Round half to even, as the bank does.\n3. Always round down.";
  const found = askedInReply(reply);
  assert.ok(found, "it is a question");
  const asked = splitQuestions(reply, found.found);
  assert.deepEqual(asked.parts, [{ question: "Pick one:", context: "I found three ways the old code rounded prices.",
    options: ["Round half up, as the till does.", "Round half to even, as the bank does.", "Always round down."] }]);
  const html = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: found.text }], metadata: { asked } });
  assert.match(html, /<p class="zq-context">I found three ways the old code rounded prices\.<\/p><h3[^>]*>Pick one:<\/h3>/);
  assert.equal([...html.matchAll(/class="zq-option "/g)].length, 3);
});

test("Markdown in a choice is drawn, and the session gets the choice without the marks", async (t) => {
  const reply = "Two requests want the same slot. Which rule decides?\n\n- **Oldest request** wins\n- The `priority` field decides\n- Ask *me* each time";
  const asked = splitQuestions(reply, ["Which rule decides?"]);
  assert.deepEqual(asked.parts[0].options, ["**Oldest request** wins", "The `priority` field decides", "Ask *me* each time"]);
  const html = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "Which rule decides?" }], metadata: { asked } });
  assert.match(html, /<strong>Oldest request<\/strong> wins/);
  assert.match(html, /The <code>priority<\/code> field decides/);
  assert.match(html, /Ask <em>me<\/em> each time/);
  assert.doesNotMatch(text(html), /\*\*|`/);
  assert.equal(bareOption("**Oldest request** wins"), "Oldest request wins");
  assert.equal(bareOption("Ask *me* each time"), "Ask me each time");
  assert.equal(bareOption("Use 2 * 3 * 4 as is"), "Use 2 * 3 * 4 as is");
  // The tap sends the bare words, and the card still names the choice instead of "Your reply".
  const w = world(t, 10);
  const card = w.asked("Which rule decides?", { metadata: { run: "r1", asked } });
  w.service.answerCard(card.id, "ans-000101", { reply: bareOption(asked.parts[0].options[0]) }, "Oldest request wins");
  assert.equal(card.answer.label, "Oldest request wins");
  await until(() => card.answer.state === "sent");
  assert.deepEqual(w.sent.map((s) => s.message), ["Oldest request wins"]);
});

test("a very long question shows its start with a way to see all of it; a short one is as it was", () => {
  const long = "Should the nightly export " + "keep every column the old report had, in the same order, with the same headings, ".repeat(4) + "or only the ones the finance team uses?";
  assert.ok(long.length > 300);
  const html = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: long }], metadata: { asked: { parts: [{ question: long, options: ["Every column", "Only what finance uses"] }], words: long } } });
  assert.match(html, /<h3 class="zq-headline zq-headline-long zq-clamp">/);
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*>Show all of the question<\/button>/);
  assert.ok(html.includes(long.replace(/,/g, ",")), "all of it is in the page, for a screen reader and a search");
  assert.equal([...html.matchAll(/class="zq-option "/g)].length, 2);
  const short = draw({ ...base, wait: "reply", questions: [{ id: "reply", question: "Which database should I use?" }], metadata: { asked: { parts: [{ question: "Which database should I use?" }], words: "Which database should I use?" } } });
  assert.doesNotMatch(short, /zq-clamp|Show all of the question/);
});
