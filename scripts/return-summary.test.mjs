import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { returnSummary, spanWords, summarySentence, timeLine } from "../web/src/returnSummary.ts";
import { ReturnSummary } from "../web/src/components/ReturnSummary.tsx";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const NOW = Date.parse("2026-12-20T18:00:00Z");
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
let n = 0;
const msg = (minutes, card, more = {}) => ({ id: `m${++n}`, channelId: "everything", role: "assistant", source: "proactive", content: "x", createdAt: ago(minutes),
  ...(card ? { cards: [{ id: `c${n}`, createdAt: ago(minutes), ...card }] } : {}), ...more });
const finished = (minutes, name, threadId = name) => msg(minutes, { kind: "session_event", status: "completed", title: `Finished: ${name}`, threadId, body: "It works.\nNext: Review the result in T3 Code." });
const stopped = (minutes, name) => msg(minutes, { kind: "session_event", status: "failed", title: `Attention: ${name} stopped (failed)`, threadId: name, body: "The test server did not start.\nNext: Inspect the stopped run before retrying." });
const question = (minutes, text, status = "pending") => msg(minutes, { kind: "t3_question", status, title: "Choice", threadId: "q" + n, projectTitle: "Recipe site",
  questions: [{ id: "q1", question: text, options: [{ label: "Yes" }, { label: "No" }] }] });
const talk = (minutes, role = "assistant") => ({ id: `m${++n}`, channelId: "everything", role, source: "chat", content: "Hello there.", createdAt: ago(minutes) });
const words = (s) => summarySentence(s).map((p) => p.text).join("");
const sum = (messages, lineId, upTo = ago(0)) => returnSummary(messages, lineId, upTo, NOW);

test("the sentence counts what is in the chat: finished, stopped, waiting, and how long ago the first of it came", () => {
  const read = talk(400);
  const chat = [read, finished(360, "A"), finished(300, "B"), stopped(240, "Upload test"), question(200, "Which search?"), finished(100, "C"), question(90, "Convert the runs?"),
    finished(60, "D"), finished(30, "E")];
  const s = sum(chat, chat[1].id);
  assert.equal(words(s), "In the last 6 hours, 5 sessions finished, 1 stopped, and 2 are waiting on you.");
  assert.deepEqual([s.finished.length, s.stopped.length, s.waiting.length], [5, 1, 2]);
  assert.deepEqual(summarySentence(s).filter((p) => p.strong).map((p) => p.text), ["6 hours", "2 are waiting on you"]);
});

test("it says only what the cards show", () => {
  const read = talk(500);
  // The same session finishing twice is one session.
  const twice = [read, finished(120, "A", "t1"), finished(60, "A", "t1")];
  assert.equal(words(sum(twice, twice[1].id)), "In the last 2 hours, 1 session finished. Nothing is waiting on you.");
  // With something stopped it does not say that nothing waits.
  const mixed = [read, finished(120, "A"), stopped(60, "B")];
  assert.equal(words(sum(mixed, mixed[1].id)), "In the last 2 hours, 1 session finished and 1 stopped.");
  const onlyStopped = [read, stopped(45, "B"), stopped(40, "C")];
  assert.equal(words(sum(onlyStopped, onlyStopped[1].id)), "In the last 45 minutes, 2 sessions stopped.");
  const one = [read, question(90, "Which search?")];
  assert.equal(words(sum(one, one[1].id)), "In the last 2 hours, 1 question is waiting on you.");
  // An approval is not a question, and an answered question no longer waits.
  const approval = [read, finished(90, "A"), msg(80, { kind: "approval", status: "pending", title: "Allow push?" }), question(70, "Old?", "resolved")];
  assert.equal(words(sum(approval, approval[1].id)), "In the last 2 hours, 1 session finished and 1 thing is waiting on you.");
  const checks = [read, msg(90, { kind: "session_event", status: "failed", title: "PR #12 checks failed", threadId: "t" }), finished(80, "A")];
  assert.equal(words(sum(checks, checks[1].id)), "In the last 2 hours, 1 session finished and 1 pull request check failed.");
  // A session that ended saying it could not do the work is not counted as finished, and nothing is called clear.
  const notDone = [read, finished(120, "A"), msg(90, { kind: "session_event", status: "completed", title: "Finished: Deploy", threadId: "d", body: "I could not deploy: the build fails.\nNext: Review the result in T3 Code." })];
  assert.equal(words(sum(notDone, notDone[1].id)), "In the last 2 hours, 1 session finished and 1 says the work was not done.");
  assert.deepEqual(sum(notDone, notDone[1].id).finished.map((m) => m.cards[0].title), ["Finished: A"]);
  // A question from before the line still waits, and is counted.
  const older = [question(900, "Still open?"), read, finished(90, "A")];
  assert.equal(words(sum(older, older[2].id)), "In the last 2 hours, 1 session finished and 1 is waiting on you.");
  // No word about the work being good, about where the reader was, or a name.
  for (const chat of [twice, mixed, approval]) assert.doesNotMatch(words(sum(chat, chat[1].id)), /away|welcome|success|well|good|great/i);
});

test("no summary without a line, for a short absence, or when nothing finished, stopped or waits", () => {
  const read = talk(500);
  assert.equal(sum([read, finished(120, "A")], null), null);
  const recent = [read, finished(20, "A"), finished(10, "B"), finished(5, "C")];
  assert.equal(sum(recent, recent[1].id), null);
  const chatter = [read, talk(120), talk(100)];
  assert.equal(sum(chatter, chatter[1].id), null);
  // What arrives after the chat was opened does not change the count under the reader.
  const later = [read, finished(120, "A"), finished(1, "B")];
  assert.equal(sum(later, later[1].id, ago(60)).finished.length, 1);
});

test("spans and the lines of time between messages", () => {
  assert.deepEqual([30, 59, 60, 95, 6 * 60, 35 * 60, 49 * 60].map((m) => spanWords(m * 60_000)), ["30 minutes", "59 minutes", "hour", "2 hours", "6 hours", "35 hours", "2 days"]);
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString(), now = new Date(2026, 11, 20, 18, 0);
  assert.match(timeLine(undefined, at(20, 9, 5), now), /^Today 9:05/);
  assert.match(timeLine(at(19, 23, 50), at(20, 0, 10), now), /^Today 12:10/);
  assert.match(timeLine(at(18, 9), at(19, 9), now), /^Yesterday 9:00/);
  assert.match(timeLine(at(1, 9), at(3, 9), now), /^Dec 3 9:00|^3 Dec/);
  assert.equal(timeLine(at(20, 9), at(20, 9, 40), now), null);
  assert.match(timeLine(at(20, 9), at(20, 11), now), /^11:00/);
  assert.equal(timeLine(at(20, 9), "not a date", now), null);
});

test("on the screen: the sentence, then each waiting card, then what stopped, then one folded card", () => {
  const read = talk(400);
  const chat = [read, finished(360, "Alpha"), finished(300, "Beta"), stopped(240, "Upload test"), question(200, "Which search?"), finished(100, "Gamma"), finished(60, "Delta")];
  const html = renderToStaticMarkup(React.createElement(ReturnSummary, { summary: sum(chat, chat[1].id), onOpenSession: () => {}, computerOf: () => undefined,
    renderCard: (c) => React.createElement("div", { "data-card": c.id }, c.questions[0].question) }));
  const order = ["In the last", "Which search?", "Stopped: Upload test", "The test server did not start.", ">4 sessions finished<", "Show all", ">Beta<", ">Gamma<", ">Delta<"].map((w) => html.indexOf(w));
  assert.ok(order.every((i) => i >= 0), JSON.stringify(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(!html.includes(">Alpha<"), "the oldest waits behind Show all");
  assert.ok(!html.includes("data-msg"), "the summary is not a message: it does not move what has been read");
});

test("on a phone: coming back after hours, the summary is under the New line and the question in it can be answered", { timeout: 240_000, skip: !browser }, async (t) => {
  const z = await zeus(t, (store) => {
    const old = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
    const add = (m, minutes) => { const made = store.addMessage({ channelId: "everything", role: "assistant", source: "proactive", content: "x", ...m }); made.createdAt = old(minutes); for (const c of made.cards ?? []) c.createdAt = old(minutes); return made; };
    for (let i = 0; i < 12; i++) add({ source: "chat", content: `Line ${i}. ${"Some words here. ".repeat(10)}` }, 600 - i);
    const seen = add({ source: "chat", content: "The last thing you read." }, 500);
    for (let i = 0; i < 4; i++) add({ content: `**Job ${i}** finished.`, cards: [{ id: `f${i}`, kind: "session_event", status: "completed", title: `Finished: Job ${i}`, threadId: `t${i}`, body: "It works.\nNext: Review the result in T3 Code." }] }, 300 - i * 10);
    add({ content: "**Upload** stopped.", cards: [{ id: "s1", kind: "session_event", status: "failed", title: "Attention: Upload test stopped (failed)", threadId: "ts", body: "The test server did not start.\nNext: Inspect the stopped run before retrying." }] }, 200);
    add({ content: "**Search** needs you", cards: [{ id: "q1", kind: "t3_question", status: "pending", title: "Choice", threadId: "tq", requestId: "r1", projectTitle: "Recipe site",
      questions: [{ id: "q1", question: "Which search should the site use?", options: [{ label: "Inside the site" }, { label: "Hosted" }] }] }] }, 150);
    for (let i = 0; i < 3; i++) add({ source: "chat", content: `Later line ${i}. ${"More words here. ".repeat(12)}` }, 100 - i);
    store.setLastRead("everything", seen.id);
  });
  await t.test("in the browser", async () => {
    const p = await phone(z);
    await p.go(null);
    assert.ok(await p.until(`!!document.querySelector("[data-return-summary]")`), "the summary is there");
    await wait(1200);
    const seen = JSON.parse(await p.js(`JSON.stringify((() => { const line = document.querySelector("[data-new-line]"), s = document.querySelector("[data-return-summary]"), top = line.closest(".overflow-y-auto").getBoundingClientRect().top;
      return { follows: line.nextElementSibling === s, lineTop: Math.round(line.getBoundingClientRect().top - top), says: s.querySelector(".zr-says").textContent,
        sayTop: Math.round(s.querySelector(".zr-says").getBoundingClientRect().top - top), question: s.querySelector(".zq-headline")?.textContent, options: s.querySelectorAll(".zq-option").length,
        stopped: s.querySelector(".zr-stop")?.textContent, folded: s.querySelector(".zr-head")?.textContent,
        rows: [...document.querySelectorAll("[data-msg] .zq")].map((e) => e.textContent), times: document.querySelectorAll("[data-time-line]").length }; })())`));
    assert.equal(seen.follows, true, "right under the New line");
    assert.ok(seen.lineTop > 40 && seen.lineTop < 200, `the line is near the top (${seen.lineTop})`);
    assert.ok(seen.sayTop < 320, `the sentence is on the first screen (${seen.sayTop})`);
    assert.match(seen.says, /^In the last 5 hours, 4 sessions finished, 1 stopped, and 1 is waiting on you\.$/);
    assert.equal(seen.question, "Which search should the site use?");
    assert.equal(seen.options, 2);
    assert.match(seen.stopped, /Stopped: Upload test/);
    assert.match(seen.folded, /4 sessions finished/);
    // In the history below, the question is one line that leads back up, not a second card to answer.
    assert.equal(seen.rows.length, 1);
    assert.match(seen.rows[0], /Which search should the site use\?.*Answer/);
    assert.ok(seen.times >= 2, "the history has lines of time");
    // Tapping an option here holds the answer with an Undo, as everywhere.
    await p.js(`document.querySelector("[data-return-summary] .zq-option").click()`);
    assert.ok(await p.until(`/Sending in a moment/.test(document.querySelector("[data-return-summary]").textContent)`));
    await p.js(`[...document.querySelectorAll("[data-return-summary] button")].find((b) => b.textContent.trim() === "Undo").click()`);
    assert.ok(await p.until(`document.querySelectorAll("[data-return-summary] .zq-option").length === 2`), "undone, the question is back");
  });
});
