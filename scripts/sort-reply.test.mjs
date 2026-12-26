import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { score, sortOf } from "./outcome-score.mjs";
import { sessionCardWords } from "../server/src/duet/outcome.ts";
import { foldRuns, isFinishedNotice } from "../web/src/sessionRuns.ts";
import { returnSummary, summarySentence } from "../web/src/returnSummary.ts";
import { DuetCardView } from "../web/src/components/DuetCardView.tsx";

const set = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/endings-${name}.json`, import.meta.url), "utf8"));
const draw = (card) => renderToStaticMarkup(React.createElement(DuetCardView, { card, onOpenSession() {}, onOpenArtifact() {}, onResolveCard: async () => {} }));
const at = (i) => new Date(Date.UTC(2026, 0, 5, 9, i)).toISOString();
const notice = (i, body, metadata) => ({ id: `n${i}`, channelId: "everything", role: "assistant", source: "proactive", content: "", createdAt: at(i),
  cards: [{ id: `c${i}`, kind: "session_event", title: `Finished: Job ${i}`, status: "completed", body, createdAt: at(i), threadId: `t${i}`, ...(metadata ? { metadata } : {}) }] });

for (const name of ["checker", "first"]) {
  test(`${name} set: no ending with a problem, a caveat or a request is green or folded, and no clean ending is amber`, () => {
    const r = score(set(name));
    for (const group of ["problem", "ask", "other language, problem", "skipped for a bad reason"]) if (r[group]) assert.deepEqual(r[group].clean, [], `${group}: sorted clean`);
    assert.deepEqual(r.clean.problem, [], "clean endings sorted as a problem");
    if (r["other language, clean"]) assert.deepEqual(r["other language, clean"].problem, []);
    // The plain card is the safe place, not the usual one: most clean endings fold, and most problems are amber.
    assert.ok(r.clean.clean.length >= r.clean.n * 0.85, `only ${r.clean.clean.length} of ${r.clean.n} clean endings fold`);
    assert.ok(r.problem.problem.length >= r.problem.n * 0.75, `only ${r.problem.problem.length} of ${r.problem.n} problems are amber`);
    if (name === "checker") assert.equal(r.problem.problem.length, r.problem.n, "every one the check named is amber");
  });
}

test("skipped tests alone are no problem wherever they stand; a skip whose reason is a problem is", () => {
  for (const reply of ["All 96 tests pass, 3 skipped.", "3 skipped, 96 passed. The feature is in.", "The feature is in.\n\n- 96 passed\n- 3 skipped"]) assert.equal(sortOf(reply), "clean", reply);
  assert.equal(sortOf("96 tests pass. 3 were skipped because the database container would not start."), "problem");
  assert.equal(sortOf("96 tests pass. I skipped the browser tests."), "unclear");
});

test("a question Zeus does not know as one is never folded", () => {
  for (const reply of set("checker").ask) {
    assert.equal(sortOf(reply), "unclear", reply);
    assert.equal(isFinishedNotice(notice(1, reply)), false, reply);
  }
  const chat = [notice(1, "Done. The tests pass."), notice(2, set("checker").ask[0]), notice(3, "Done. The tests pass."), notice(4, "Done. The tests pass."), notice(5, "Done. The tests pass.")];
  assert.deepEqual(foldRuns(chat, at(59), null).map((i) => (i.run ? i.run.map((m) => m.id).join("+") : i.msg.id)), ["n1", "n2", "n3+n4+n5"]);
});

test("an unclear ending is a plain card of its own: no tick, no amber, the session's words in sight", () => {
  const reply = "The export is written to the shared folder. I kept the old file beside it until you have looked.";
  const card = notice(1, reply, { outcome: "The export is written to the shared folder.", caveat: "I kept the old file beside it until you have looked.", sort: "unclear" }).cards[0];
  const w = sessionCardWords(card), html = draw(card);
  assert.deepEqual([w.sort, w.doubt], ["unclear", false]);
  assert.match(html, /data-session-card="unclear"/);
  assert.match(html, /zs-mark-plain/);
  assert.doesNotMatch(html, /zs-mark-doubt|zs-caveat|zs-outcome-doubt|lucide-circle-check|lucide-circle-alert/);
  assert.match(html, /The export is written to the shared folder\./);
  assert.match(html, /class="zs-also">I kept the old file beside it until you have looked\.</);
  // A clean one keeps its tick, and a problem its amber.
  assert.match(draw(notice(2, "Done. The tests pass.").cards[0]), /data-session-card="finished"/);
  assert.match(draw(notice(3, "The build fails with 14 type errors.").cards[0]), /data-session-card="doubt"/);
  assert.match(draw(notice(3, "The build fails with 14 type errors.").cards[0]), /zs-outcome-doubt/);
});

test("the summary counts the three apart, and only clean sessions are under the tick", () => {
  const read = { id: "m0", channelId: "everything", role: "assistant", source: "chat", content: "Hello.", createdAt: new Date(Date.UTC(2026, 0, 5, 3, 0)).toISOString() };
  const chat = [read, notice(1, "Done. The tests pass."), notice(2, "Tests: 41 passed, 2 failed."), notice(3, "The export is written. I kept the old file until you have looked."), notice(4, "All 212 tests pass and the build is green.")];
  const s = returnSummary(chat, "n1", at(59), Date.parse(at(59)), []);
  assert.deepEqual([s.finished.map((m) => m.id), s.doubtful.map((m) => m.id), s.unclear.map((m) => m.id)], [["n1", "n4"], ["n2"], ["n3"]]);
  assert.equal(summarySentence(s).map((p) => p.text).join(""), "In the last 58 minutes, 2 sessions finished, 1 finished with a problem, and 1 finished with a note to read.");
});

test("a card saved before the three outcomes is sorted from what it kept, and a long one is not vouched for", () => {
  const old = (body, metadata) => notice(1, body + "\nNext: Review the result in T3 Code.", metadata).cards[0];
  assert.equal(sessionCardWords(old("It works.")).sort, "clean");
  assert.equal(sessionCardWords(old("Done. The sign-up flow works end to end. The email sending is mocked for now.", { outcome: "Done. The sign-up flow works end to end." })).sort, "problem");
  assert.equal(sessionCardWords(old("Done. " + "Another page was moved over and looks the same. ".repeat(12))).sort, "unclear");
  assert.equal(sessionCardWords(old("")).sort, "unclear");
  // What the server sorted from the whole reply stands, whatever the kept part says.
  assert.equal(sessionCardWords(old("Done. " + "Another page was moved over and looks the same. ".repeat(12), { sort: "clean", outcome: "Done." })).sort, "clean");
});
