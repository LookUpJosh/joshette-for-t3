import test from "node:test";
import assert from "node:assert/strict";
import { foldRuns, saysNotDone } from "../web/src/sessionRuns.ts";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const at = (i) => new Date(Date.UTC(2026, 11, 20, 10, i)).toISOString();
const notice = (i, status = "completed", more = {}) => ({ id: `n${i}`, channelId: "everything", role: "assistant", source: "proactive", content: "**x** finished in T3 Code.", createdAt: at(i),
  cards: [{ id: `c${i}`, kind: "session_event", title: `Finished: Job ${i}`, status, body: "", createdAt: at(i), threadId: `t${i}` }], ...more });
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
    await wait(300);
    await press("Search");
    await p.until(`document.activeElement?.type === "search"`);
    await p.cdp("Input.insertText", { text: "walrus" });
    assert.ok(await p.until(`!!document.querySelector("[data-hit]")`));
    await p.js(`document.querySelector("[data-hit]").click()`);
    assert.ok(await p.until(`(() => { const b = document.querySelector("[data-msg='n31']").getBoundingClientRect(); return ${cards} === 9 && b.height > 60 && b.top > 40 && b.bottom < innerHeight - 100; })()`), "the found notice is open and in view");
  });
});
