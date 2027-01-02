import test from "node:test";
import assert from "node:assert/strict";
import { foldRuns, overtaken, saysNotDone } from "../web/src/sessionRuns.ts";
import { browser, phone, zeus } from "./lib/realZeus.mjs";

const at = (i) => new Date(Date.UTC(2026, 11, 20, 10, i)).toISOString();
const notice = (i, status = "completed", more = {}) => ({ id: `n${i}`, channelId: "everything", role: "assistant", source: "proactive", content: "**x** finished in T3 Code.", createdAt: at(i),
  cards: [{ id: `c${i}`, kind: "session_event", title: `Finished: Job ${i}`, status, body: "Done. The tests pass.", createdAt: at(i), threadId: `t${i}` }], ...more });
const talk = (i) => ({ id: `m${i}`, channelId: "everything", role: "user", source: "chat", content: "Hello", createdAt: at(i) });
const shape = (items) => items.map((x) => ("run" in x ? x.run.map((m) => m.id).join("+") : x.msg.id));

test("three or more finished notices in a row become one, two stay as they are", () => {
  assert.deepEqual(shape(foldRuns([notice(1), notice(2), talk(3), notice(4), notice(5), notice(6), talk(7)], at(59), null)), ["n1", "n2", "m3", "n4+n5+n6", "m7"]);
  assert.deepEqual(foldRuns([talk(1), notice(2)], at(59), null).map((x) => x.index), [0, 1]);
});

test("a stopped session, a question, a reaction and the New line stay in sight", () => {
  assert.deepEqual(shape(foldRuns([notice(1), notice(2), notice(3), notice(4, "failed"), notice(5), notice(6), notice(7)], at(59), null)), ["n1+n2+n3", "n4", "n5+n6+n7"]);
  assert.deepEqual(shape(foldRuns([notice(1), notice(2, "completed", { reactions: [{ emoji: "👍" }] }), notice(3), notice(4)], at(59), null)), ["n1", "n2", "n3", "n4"]);
  assert.deepEqual(shape(foldRuns([1, 2, 3, 4, 5, 6].map((i) => notice(i)), at(59), "n4")), ["n1+n2+n3", "n4+n5+n6"]);
});

test("only finished sessions fold: a pull request notice and a session that says it could not do the work stay in sight", () => {
  const titled = (i, title, body = "") => notice(i, "completed", { cards: [{ ...notice(i).cards[0], title, body }] });
  assert.deepEqual(shape(foldRuns([titled(1, "PR #12 checks passing"), titled(2, "PR #12 merged"), notice(3), titled(4, "PR #7 merged"), notice(5)], at(59), null)), ["n1", "n2", "n3", "n4", "n5"]);
  assert.deepEqual(shape(foldRuns([titled(1, "Finished: Deploy", "I could not deploy: the build fails.\nNext: fix the build"), notice(2), notice(3), notice(4)], at(59), null)), ["n1", "n2+n3+n4"]);
  for (const said of ["I couldn’t reach the server.", "Unable to log in.", "I looked at it. We were unable to finish.", "Blocked by a missing key.", "I'm not able to push here.", "The page loads. I did not finish the tests."]) assert.ok(saysNotDone(said), said);
  for (const said of ["Done.", "Fixed the bug where the login failed to load.", "Users who cannot log in now see why.", "All done.\nNext: Unable to say more.", "The spinner is no longer blocked.", undefined]) assert.ok(!saysNotDone(said), said);
});

test("what arrives while the chat is open joins a folded card beside it, and never folds cards that are shown in full", () => {
  assert.deepEqual(shape(foldRuns([1, 2, 3, 4, 5].map((i) => notice(i)), at(3), null)), ["n1+n2+n3+n4+n5"]);
  // After the New line too.
  assert.deepEqual(shape(foldRuns([1, 2, 3, 4, 5, 6, 7].map((i) => notice(i)), at(6), "n4")), ["n1+n2+n3", "n4+n5+n6+n7"]);
  // Two in full and a third arriving: the reader keeps what they were reading.
  assert.deepEqual(shape(foldRuns([1, 2, 3, 4].map((i) => notice(i)), at(2), null)), ["n1", "n2", "n3", "n4"]);
  assert.deepEqual(shape(foldRuns([notice(1), notice(2), notice(3), talk(4), notice(5)], at(4), null)), ["n1+n2+n3", "m4", "n5"]);
});

test("on a phone: folded, opened, closed, and found by the search", { timeout: 240_000, skip: !browser }, async (t) => {
  const z = await zeus(t, (store) => {
    for (let i = 0; i < 30; i++) store.addMessage({ ...talk(i), id: undefined, content: `Line ${i}. ${"Some words here. ".repeat(8)}` });
    for (let i = 0; i < 9; i++) store.addMessage({ ...notice(i + 30), content: `**Job ${i}** finished in T3 Code.${i === 1 ? "\n\nThe walrus report is ready." : ""}` });
    store.addMessage({ ...talk(45), content: "Thanks!" });
    store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  });
  await t.test("in the browser", async (t) => {
    const p = await phone(z), press = (words) => p.js(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.getClientRects().length && b.textContent.includes(${JSON.stringify(words)})); b?.click(); return Boolean(b); })()`);
    const cards = `document.querySelectorAll("[data-msg] [data-session-card]").length`;
    await p.go(null);
    assert.ok(await p.until(`!!document.querySelector("[data-run]")`));
    assert.match(await p.js(`document.querySelector("[data-run]").textContent`), /^9 sessions finishedShow allJob 36.*Job 37.*Job 38/);
    assert.equal(await p.js(cards), 0);
    assert.equal(await p.js(`document.querySelectorAll("[data-msg='n30'], [data-msg='n38']").length`), 2, "every message keeps its place");
    assert.ok(await press("Show all"));
    assert.ok(await p.until(`${cards} === 9`));
    assert.ok(await press("Show less"));
    assert.ok(await p.until(`${cards} === 0`));
    await p.js(`document.querySelector('[aria-label="Toggle navigation"]').click()`);
    await openSearch(p);
    assert.ok(await p.until(`document.activeElement?.type === "search"`), "ready to type");
    await p.cdp("Input.insertText", { text: "walrus" });
    assert.ok(await p.until(`!!document.querySelector("[data-hit]")`));
    await p.js(`document.querySelector("[data-hit]").click()`);
    assert.ok(await p.until(`(() => { const b = document.querySelector("[data-msg='n31']").getBoundingClientRect(); return ${cards} === 9 && b.height > 60 && b.top > 40 && b.bottom < innerHeight - 100; })()`), "the found notice is open and in view");
  });
});

// ---- Round two: who sits under the green tick, and nothing twice ----
import { askingCard, isFinishedNotice } from "../web/src/sessionRuns.ts";

test("a session that may not have done the work, or that ended with an open question, is never folded under the tick", () => {
  const said = (i, body, more = {}) => notice(i, "completed", { cards: [{ ...notice(i).cards[0], body, ...more }] });
  const bad = said(2, "I refactored the auth module and all its callers. The migration didn't run, so production is unchanged.\nNext: Review the result in T3 Code.");
  assert.deepEqual(shape(foldRuns([notice(1), bad, notice(3), notice(4), notice(5)], at(59), null)), ["n1", "n2", "n3+n4+n5"]);
  for (const body of ["The migration didn’t run.", "All set. It is not finished for the admin pages.", "Done. The export no longer works.", "Works now. I couldn't run the browser tests."]) {
    assert.equal(isFinishedNotice(said(1, body)), false, body);
  }
  for (const body of ["It works.", "The calendar no longer drifts by a day near midnight.", "The tests pass (212 passed, 0 failed)."]) assert.equal(isFinishedNotice(said(1, body)), true, body);

  // An asking session: its question card waits, here or in another channel.
  const asking = said(2, "The thumbnails are made.", { metadata: { asks: "reply:r2" } });
  const open = { id: "q", kind: "t3_question", wait: "reply", status: "pending", threadId: "t2", requestId: "reply:r2", createdAt: at(2) };
  assert.equal(askingCard(asking.cards[0], [open]), open);
  assert.deepEqual(shape(foldRuns([notice(1), asking, notice(3), notice(4), notice(5)], at(59), null, [open])), ["n1", "n2", "n3+n4+n5"]);
  // Answered or dismissed, it is a finished session like the others. Another run's question is not its own.
  assert.deepEqual(shape(foldRuns([notice(1), asking, notice(3), notice(4), notice(5)], at(59), null, [])), ["n1+n2+n3+n4+n5"]);
  assert.equal(askingCard(asking.cards[0], [{ ...open, requestId: "reply:r9" }]), undefined);
  assert.equal(askingCard(asking.cards[0], [{ ...open, threadId: "t7" }]), undefined);
  // A card saved before the question's id was kept goes by the session and the time.
  const before = said(2, "The thumbnails are made.");
  assert.equal(askingCard(before.cards[0], [open]), open);
  assert.equal(askingCard(before.cards[0], [{ ...open, createdAt: at(30) }]), undefined);
});

test("what the summary shows is left out of the history, and the New line keeps its place", () => {
  const chat = [talk(1), notice(2), notice(3), talk(4), notice(5), notice(6), notice(7), notice(8)];
  const items = foldRuns(chat, at(59), "n2", [], new Set(["n2", "n3", "n5", "n6", "n7"]));
  assert.deepEqual(items.map((x) => ("line" in x ? `line:${x.line}` : "run" in x ? x.run.map((m) => m.id).join("+") : x.msg.id)), ["m1", "line:n2", "m4", "n8"]);
  // Without a summary nothing is left out.
  assert.deepEqual(shape(foldRuns(chat, at(59), "n2")), ["m1", "n2", "n3", "m4", "n5+n6+n7+n8"]);
});

test("live bursts in Everything group immediately, never across an interruption", () => {
  assert.deepEqual(shape(foldRuns([1, 2, 3, 30].map(i => notice(i)), at(4), null, [], new Set(), true)), ["n1+n2+n3+n30"]);
  const live = (xs) => shape(foldRuns(xs, at(0), null, [], new Set(), true));
  assert.deepEqual(live([1, 2, 3].map(i => notice(i))), ["n1+n2+n3"]);
  assert.deepEqual(live([1, 8, 9, 10].map(i => notice(i))), ["n1", "n8+n9+n10"]);
  for (const kind of ["t3_question", "approval", "secret", "sign_in"]) {
    const middle = notice(2, "pending", { cards: [{ kind, status: "pending" }] });
    assert.deepEqual(live([notice(1), middle, notice(3), notice(4)]), ["n1", "n2", "n3", "n4"]);
  }
});

test("a clean result of the same work takes the place of the earlier clean one, anything else leaves both", () => {
  const card = (i, more, meta) => notice(i, "completed", { cards: [{ ...notice(i).cards[0], threadId: "garden", ...more, metadata: { sort: "clean", ...meta } }] });
  const first = (more, meta) => card(1, more, { resultRun: "r1", ...meta }), second = (more, meta) => card(3, more, { resultRun: "r2", follows: "r1", ...meta });
  const see = (xs, line = null, pending = [], keep) => foldRuns(xs, at(0), line, pending, new Set(), true, keep).map(x => x.line ? "line" : x.msg.id);
  assert.deepEqual(see([first(), talk(2), second()]), ["m2", "n3"]);
  // The New line stays where it was, and a message the reader went to stays in sight.
  assert.deepEqual(see([first(), talk(2), second()], "n1"), ["line", "m2", "n3"]);
  assert.deepEqual(see([first(), talk(2), second()], null, [], new Set(["n1"])), ["n1", "m2", "n3"]);
  // A reaction to the later card changes nothing. One on the earlier card keeps it.
  assert.deepEqual(see([first(), { ...second(), reactions: [{ emoji: "👍" }] }]), ["n3"]);
  assert.deepEqual(see([{ ...first(), reactions: [{ emoji: "👍" }] }, second()]), ["n1", "n3"]);
  const both = [
    [first(), second({}, { check: "pending", sort: "unclear" })], [first(), second({}, { sort: "unclear" })], [first(), second({}, { sort: "problem" })],
    [first(), second({ status: "failed" })], [first(), second({ threadId: "other" })], [first(), second({}, { follows: "r0" })],
    [first({}, { sort: "problem" }), second()], [first({ status: "failed" }), second()], [first({}, { asks: "reply:r1" }), second()],
    [first({}, { open: ["Which colour?"] }), second()], [first({ handed: { state: "answered" } }), second()], [first({}, { next: "Sign in to GitHub." }), second()], [first({ body: "I could not deploy." }), second()],
  ];
  both.forEach((xs, i) => assert.deepEqual(see(xs), ["n1", "n3"], `case ${i}`));
  // A card that comes before never takes the place of a later one, and a chain leaves the newest.
  assert.deepEqual([...overtaken([second(), first()])], []);
  assert.deepEqual(see([first(), second(), card(4, {}, { resultRun: "r3", follows: "r2" })]), ["n4"]);
  assert.deepEqual(see([first(), second({}, { sort: "problem" }), card(4, {}, { resultRun: "r3", follows: "r2" })]), ["n1", "n3", "n4"]);
  // Something that waits is never this kind of card.
  for (const kind of ["t3_question", "approval", "secret", "sign_in"]) assert.deepEqual(see([first({ kind, status: "pending" }), second()]), ["n1", "n3"]);
});

test("on a phone: one card stands for the work, under its own day, and a jump still opens the earlier one", { timeout: 240_000, skip: !browser }, async (t) => {
  const z = await zeus(t, (store) => {
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1); yesterday.setHours(9, 0, 0, 0);
    const add = (id, minutes, m) => { const made = store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "x", ...m }); made.id = id; made.createdAt = new Date(yesterday.getTime() + minutes * 60_000).toISOString(); for (const c of made.cards ?? []) c.createdAt = made.createdAt; return made; };
    const done = (id, meta, body) => ({ source: "proactive", content: `**Garden** finished.\n\n${body}`, cards: [{ id: "c" + id, kind: "session_event", status: "completed", title: "Finished: Garden", threadId: "garden", body, metadata: { sort: "clean", outcome: body, ...meta } }] });
    add("talk", -24 * 60, { content: "The last thing you read." });
    add("early", 0, done("1", { resultRun: "r1" }, "Done. The periwinkle tests pass."));
    const late = add("late", 10, done("2", { resultRun: "r2", follows: "r1" }, "Done. All 212 tests pass."));
    store.setLastRead("everything", late.id);
  });
  const p = await phone(z);
  await p.go(null);
  assert.ok(await p.until(`!!document.querySelector('[data-msg="late"]')`));
  assert.equal(await p.js(`!!document.querySelector('[data-msg="early"]')`), false);
  assert.ok(await p.js(`[...document.querySelectorAll("[data-time-line]")].some((e) => /^Yesterday/.test(e.textContent))`), "the day is still named");
  // A search finds the earlier one, and it is there to read.
  await p.js(`document.querySelector('[aria-label="Toggle navigation"]')?.click()`);
  await openSearch(p);
  assert.ok(await p.until(`document.activeElement?.type === "search" || !!document.querySelector('[aria-label="Search your chats"]')`));
  await p.js(`(() => { const i = document.querySelector('[aria-label="Search your chats"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "periwinkle"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  assert.ok(await p.until(`!!document.querySelector('[data-hit="early"]')`), "found");
  await p.js(`document.querySelector('[data-hit="early"]').click()`);
  assert.ok(await p.until(`!!document.querySelector('[data-msg="early"]')`), "shown again");
});

async function openSearch(p) {
  assert.ok(await p.until(`!!document.querySelector('[aria-label="Close navigation drawer"]')`), "drawer opened");
  const search = `[...document.querySelectorAll("button")].find((b) => b.getClientRects().length && /^Search/.test(b.textContent.trim()))`;
  assert.ok(await p.until(`!!${search}`), "Search is visible in the drawer");
  await p.js(`${search}.click()`);
}
