import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { returnSummary, spanWords, summarySentence, timeLine } from "../web/src/returnSummary.ts";
import { ReturnSummary } from "../web/src/components/ReturnSummary.tsx";
import { sessionCardWords } from "../server/src/duet/outcome.ts";
import { foldRuns } from "../web/src/sessionRuns.ts";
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
    renderCard: (c) => React.createElement("div", { "data-card": c.id }, c.questions?.[0].question ?? sessionCardWords(c).title + " " + sessionCardWords(c).outcome) }));
  const order = ["In the last", "Which search?", "Stopped: Upload test", "The test server did not start.", ">4 sessions finished<", "Show all", ">Beta<", ">Gamma<", ">Delta<"].map((w) => html.indexOf(w));
  assert.ok(order.every((i) => i >= 0), JSON.stringify(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(!html.includes(">Alpha<"), "the oldest waits behind Show all");
  // Every session it shows has an element of its own, so reading the summary counts as reading them.
  assert.deepEqual([...html.matchAll(/data-msg="([^"]+)"/g)].map((m) => m[1]).sort(), [chat[1], chat[2], chat[3], chat[5], chat[6]].map((m) => m.id).sort());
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
        stopped: s.querySelector('[data-session-card="stopped"]')?.textContent, folded: s.querySelector(".zr-head")?.textContent,
        below: [...document.querySelectorAll("[data-session-card], [data-run]")].filter((e) => !s.contains(e)).length,
        once: ["Job 3", "Upload test"].map((name) => line.closest(".overflow-y-auto").textContent.split(name).length - 1),
        rows: [...document.querySelectorAll("[data-msg] .zq")].map((e) => e.textContent), times: document.querySelectorAll("[data-time-line]").length }; })())`));
    assert.equal(seen.follows, true, "right under the New line");
    assert.ok(seen.lineTop > 40 && seen.lineTop < 200, `the line is near the top (${seen.lineTop})`);
    assert.ok(seen.sayTop < 320, `the sentence is on the first screen (${seen.sayTop})`);
    assert.match(seen.says, /^In the last 5 hours, 4 sessions finished, 1 stopped, and 1 is waiting on you\.$/);
    assert.equal(seen.question, "Which search should the site use?");
    assert.equal(seen.options, 2);
    assert.match(seen.stopped, /Stopped: Upload test/);
    assert.match(seen.folded, /4 sessions finished/);
    // Nothing the summary shows is shown again in the history under it.
    assert.equal(seen.below, 0, "no second card for a finished or stopped session");
    assert.deepEqual(seen.once, [1, 1]);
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

// ---- Round two ----

const said = (minutes, name, body, more = {}) => msg(minutes, { kind: "session_event", status: "completed", title: `Finished: ${name}`, threadId: name, body: body + "\nNext: Review the result in T3 Code.", ...more });

test("a session whose words take the work back is not counted or named as finished", () => {
  const read = talk(400);
  const chat = [read, finished(300, "A"), said(200, "Auth refactor", "I refactored the auth module and all its callers. The migration didn’t run, so production is unchanged."),
    said(150, "Export", "The export no longer works."), finished(100, "B")];
  const s = sum(chat, chat[1].id);
  assert.equal(words(s), "In the last 5 hours, 2 sessions finished and 2 finished with a problem.");
  assert.deepEqual(s.finished.map((m) => m.cards[0].title), ["Finished: A", "Finished: B"]);
  assert.deepEqual(s.doubtful.map((m) => m.cards[0].title), ["Finished: Auth refactor", "Finished: Export"]);
  assert.doesNotMatch(words(s), /Nothing is waiting/);
  const html = renderToStaticMarkup(React.createElement(ReturnSummary, { summary: s, onOpenSession: () => {}, computerOf: () => undefined,
    renderCard: (c) => React.createElement("div", { "data-card": c.id }, sessionCardWords(c).title + ": " + (sessionCardWords(c).caveat ?? sessionCardWords(c).outcome)) }));
  const tick = html.indexOf(">2 sessions finished<");
  assert.ok(tick > 0);
  assert.ok(html.indexOf("Auth refactor") < tick && html.indexOf("The migration didn’t run") < tick, "above the tick, with the sentence");
  assert.ok(!html.slice(tick).includes("Auth refactor") && !html.slice(tick).includes("Export"), "not under it");
  // Standing first, each part names what it counts.
  const only = [read, said(200, "Auth refactor", "The migration didn't run.")];
  assert.equal(words(sum(only, only[1].id)), "In the last 3 hours, 1 session finished with a problem.");
  const notDone = [read, said(90, "Deploy", "I could not deploy: the build fails.")];
  assert.equal(words(sum(notDone, notDone[1].id)), "In the last 2 hours, 1 session says the work was not done.");
});

test("a session that ended with an open question waits on the reader, in a project's channel too", () => {
  const read = talk(400);
  const asking = said(120, "Thumbnail format", "The thumbnails are made. Which format do you want for the thumbnails?", { metadata: { asks: "reply:r1" } });
  const chat = [read, finished(300, "A"), asking];
  // The question card itself is in the main chat, not in this channel.
  const open = { id: "q9", kind: "t3_question", wait: "reply", status: "pending", threadId: "Thumbnail format", requestId: "reply:r1", createdAt: asking.createdAt,
    questions: [{ id: "reply", question: "Which format do you want for the thumbnails?" }] };
  const s = returnSummary(chat, chat[1].id, ago(0), NOW, [open]);
  assert.equal(words(s), "In the last 5 hours, 1 session finished and 1 is waiting on you.");
  assert.deepEqual(s.waiting, [open]);
  assert.deepEqual(s.finished.map((m) => m.cards[0].title), ["Finished: A"]);
  // Once it is answered or dismissed it waits on no one. Its reply still ends in a question, so it keeps a plain card and is not under the tick.
  assert.equal(words(sum(chat, chat[1].id)), "In the last 5 hours, 1 session finished and 1 finished with a note to read. Nothing is waiting on you.");
  // In the main chat the question card is among the messages: it is counted once.
  const main = [read, finished(300, "A"), asking, msg(120, open)];
  assert.equal(returnSummary(main, main[1].id, ago(0), NOW, [main[3].cards[0]]).waiting.length, 1);
});

test("each finished or stopped session is shown once: in the summary while it stands, in the history when it is gone", () => {
  const read = talk(400);
  const chat = [read, finished(360, "A"), finished(300, "B"), stopped(240, "Upload test"), talk(230), finished(100, "C"), said(90, "Export", "The export no longer works."), finished(1, "Late")];
  const s = sum(chat, chat[1].id, ago(30));
  const ids = (items) => items.flatMap((x) => ("line" in x ? [] : "run" in x ? x.run.map((m) => m.id) : [x.msg.id]));
  const below = ids(foldRuns(chat, ago(30), chat[1].id, [], s.shown));
  for (const m of chat) {
    const above = s.shown.has(m.id), under = below.includes(m.id);
    assert.equal(Number(above) + Number(under), 1, `${m.cards?.[0]?.title ?? m.content} is shown once`);
  }
  // What came after the summary was made is in the history, not lost.
  assert.ok(below.includes(chat.at(-1).id));
  assert.deepEqual(foldRuns(chat, ago(30), chat[1].id, [], s.shown).filter((x) => "line" in x), [{ line: chat[1].id }]);
  // With the summary gone, everything is in the history.
  assert.deepEqual(ids(foldRuns(chat, ago(30), null)).sort(), chat.map((m) => m.id).sort());
});

test("a session that went on by itself and finished clean again is named once, by its later card", () => {
  const read = talk(500), of = (minutes, meta) => { const m = finished(minutes, "A", "t1"); m.cards[0].metadata = { sort: "clean", ...meta }; return m; };
  const early = of(120, { resultRun: "r1" }), late = of(60, { resultRun: "r2", follows: "r1" });
  const s = sum([read, early, late], early.id);
  assert.deepEqual([s.finished.map((m) => m.id), s.finishedSessions], [[late.id], 1]);
  // Until the later one is judged clean, both are shown.
  late.cards[0].metadata.sort = "problem";
  const both = sum([read, early, late], early.id);
  assert.deepEqual([both.finished.map((m) => m.id), both.doubtful.map((m) => m.id)], [[early.id], [late.id]]);
});
