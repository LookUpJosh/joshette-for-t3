import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { outcomeOf, sessionCardWords, takesBack } from "../server/src/duet/outcome.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService, plainSummary } from "../server/src/duet/service.ts";
import { DuetCardView } from "../web/src/components/DuetCardView.tsx";

const REPLY = `Done. All changes are on the branch and the tests pass (212 passed, 0 failed, 3 skipped).

## What changed
- Replaced the hand-written date maths with one tested helper, so the calendar no longer drifts by a day near midnight.
- Added 14 unit tests that cover the month boundaries.

## What I checked
1. Ran the full suite three times to rule out a flaky pass.

The 3 skipped tests need the bank's sandbox, which was down while I worked.`;

test("the outcome is the session's own first sentence, word for word", () => {
  assert.equal(outcomeOf("Frost dates now come from the nearest weather station. 3 files changed.\n\n## What changed\n- More.").outcome,
    "Frost dates now come from the nearest weather station.");
  // "Done." alone says nothing, so the next sentence comes with it.
  assert.equal(outcomeOf(REPLY).outcome, "Done. All changes are on the branch and the tests pass (212 passed, 0 failed, 3 skipped).");
  assert.equal(outcomeOf("# Report\n\n**Summary**\n\nThe report is ready.").outcome, "The report is ready.");
  assert.equal(outcomeOf("   "), null);
  assert.equal(outcomeOf("```\ncode only\n```"), null);
});

test("good news is never shown without the sentence that takes it back", () => {
  assert.equal(outcomeOf(REPLY).caveat, "The 3 skipped tests need the bank's sandbox, which was down while I worked.");
  for (const [reply, caveat] of [
    ["All done. Everything works.\n\n## Notes\n- The deploy failed, so nothing is live yet.", "The deploy failed, so nothing is live yet."],
    ["The upload is fixed and the tests pass.\n\nI could not run the browser tests on this machine.", "I could not run the browser tests on this machine."],
    ["The migration is finished for every customer table. However, two tables were skipped.", "However, two tables were skipped."],
    ["The page is faster now.\n\n1. Images are smaller.\n2. The cache header is still missing on the fonts.", "The cache header is still missing on the fonts."],
    ["The fix is merged and the nightly job is green.\n\nOne warning: the old export is unverified.", "One warning: the old export is unverified."],
  ]) assert.equal(outcomeOf(reply).caveat, caveat, reply);
  // After a bare "Done." the next sentence is part of the outcome itself, so what it takes back is in plain sight.
  assert.equal(outcomeOf("Finished the migration. However, two tables were skipped.").outcome, "Finished the migration. However, two tables were skipped.");
  // A long first sentence that is cut keeps the half that takes it back.
  const long = `The importer now reads all three bank formats ${"and keeps every column it finds ".repeat(8)}but the totals for the savings account are still wrong.`;
  const cut = outcomeOf(long);
  assert.ok(cut.outcome.length <= 221 && cut.outcome.endsWith("…"));
  assert.match(cut.caveat, /but the totals for the savings account are still wrong\.$/);
});

test("words that say all is well raise no caveat", () => {
  for (const reply of [
    "The tests pass (212 passed, 0 failed).\n\nNo errors in the log and no warnings from the build.",
    "The calendar no longer drifts by a day near midnight.\n\nNothing failed and the suite ran without errors.",
    "All 184 photos are under 200 KB.\n\n- Pages load a second faster.\n- Zero regressions in the visual check.",
  ]) assert.equal(outcomeOf(reply).caveat, undefined, reply);
  assert.equal(takesBack("0 failed, 3 skipped"), true);
  assert.equal(takesBack("It failed twice."), true);
});

test("a card saved by an older version reads the new way: no prefix, no model name, no stock next step", () => {
  const old = { title: "Finished: Budget import parser tests", subtitle: "Household budget · claude-opus-5-6 · PR #12 (passing)", projectTitle: "Household budget", prNumber: 12, status: "completed",
    body: "Done. All changes are on the branch and the tests pass. What changed - Replaced the date maths. The 3 skipped tests need the sandbox, which was down.\nNext: Review the result in T3 Code." };
  const w = sessionCardWords(old);
  assert.equal(w.title, "Budget import parser tests");
  assert.equal(w.standing, "Household budget · PR #12");
  assert.equal(w.next, undefined);
  assert.equal(w.outcome, "Done. All changes are on the branch and the tests pass.");
  assert.match(w.caveat, /3 skipped tests need the sandbox/);
  assert.match(w.rest, /What changed/);
  const stopped = sessionCardWords({ title: "Attention: Flaky upload test stopped (failed)", status: "failed", projectTitle: "Recipe site",
    body: "The run stopped: the test server did not start.\nNext: Inspect the stopped run before retrying." });
  assert.deepEqual([stopped.title, stopped.stopped, stopped.outcome, stopped.next], ["Stopped: Flaky upload test", true, "The run stopped: the test server did not start.", undefined]);
  assert.equal(sessionCardWords({ title: "Finished: X", status: "completed", body: "It works.\nNext: plug it in." }).next, "plug it in.");
  assert.equal(sessionCardWords({ title: "Finished: X", status: "completed", body: "No final reply was available.\nNext: Review the result in T3 Code." }).outcome, "It finished without a final reply.");
});

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-done-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  Object.assign(service, { syncFromT3: async () => {} });
  const pushes = [];
  service.push.enqueue = (p) => { pushes.push(p); };
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  const cards = () => store.getState().messagesByChannel.everything.flatMap((m) => m.cards ?? []).filter((c) => c.kind === "session_event");
  return { dir, store, service, pushes, cards };
}
const thread = (more = {}) => ({ threadId: "t1", title: "Budget import parser tests", status: "completed", projectId: "p1", projectTitle: "Household budget", model: "claude-opus-5-6", latestRunId: "r1", ...more });

test("a finished session's card carries the outcome and where it stands; the whole reply is kept beside the chat, not in it", (t) => {
  const w = world(t);
  w.service.postThreadOutcomeEvent(thread({ branch: "fix/date-maths" }), false, plainSummary(REPLY), null, "r1", REPLY);
  const [card] = w.cards();
  assert.equal(card.metadata.outcome, "Done. All changes are on the branch and the tests pass (212 passed, 0 failed, 3 skipped).");
  assert.match(card.metadata.caveat, /3 skipped tests need the bank's sandbox/);
  assert.equal(card.metadata.standing, "Household budget · on a branch");
  // An older version still finds what it showed.
  assert.equal(card.title, "Finished: Budget import parser tests");
  assert.match(card.body, /\nNext: Review the result in T3 Code\.$/);
  assert.equal(w.service.cardReply(card.id), REPLY);
  w.store.flush();
  const saved = fs.readFileSync(path.join(w.dir, "state.json"), "utf8");
  assert.ok(!saved.includes("## What I checked") && !JSON.stringify(w.service.getSnapshot().messagesByChannel).includes("## What I checked"), "the reply is not in the chat's data");
  assert.equal(w.service.cardReply("../state"), null);
  assert.equal(w.service.cardReply("nothing-here"), null);
});

test("where it stands says only what is known: a pull request with its state, a branch, or neither", (t) => {
  const w = world(t);
  w.service.postThreadOutcomeEvent(thread({ pullRequests: [{ number: 12, url: "https://example.test/pr/12", state: "open", checksState: "failing" }], branch: "x" }), false, "It works.", null, "r1", "It works.");
  w.service.postThreadOutcomeEvent(thread({ threadId: "t2", branch: "main", computer: "Laptop" }), false, "It works.", null, "r1", "It works.");
  w.service.postThreadOutcomeEvent(thread({ threadId: "t3" }), true, "The run stopped: the test server did not start.", null, "r1", null);
  assert.deepEqual(w.cards().map((c) => c.metadata.standing), ["Household budget · PR #12, open, checks failing", "Household budget · Laptop", "Household budget"]);
  assert.equal(w.cards()[2].metadata.reply, undefined);
  for (const c of w.cards()) assert.ok(!/not merged|ready to review/.test(JSON.stringify(c.metadata)));
});

test("a credential a session quoted is not kept in the card or the reply file", (t) => {
  const w = world(t);
  const reply = "The upload works. I used the key sk-live-abcdefghijklmnopqrstuvwxyz0123456789 from the settings file.";
  w.service.postThreadOutcomeEvent(thread(), false, plainSummary(reply), null, "r1", reply);
  const [card] = w.cards();
  assert.ok(!JSON.stringify(card.metadata).includes("abcdefghijklmnop"));
  assert.ok(!w.service.cardReply(card.id).includes("abcdefghijklmnop"));
});

test("the card is a few lines: name, time, outcome, caveat, standing, and it opens", () => {
  const card = { id: "c1", kind: "session_event", status: "completed", title: "Finished: Budget import parser tests", subtitle: "Household budget · claude-opus-5-6", threadId: "t1",
    body: "x\nNext: Review the result in T3 Code.", createdAt: new Date().toISOString(),
    metadata: { outcome: "Done. The tests pass.", caveat: "The 3 skipped tests need the sandbox.", standing: "Household budget · on a branch", reply: "c1" } };
  const html = renderToStaticMarkup(React.createElement(DuetCardView, { card, onResolveCard: async () => {}, onOpenSession: () => {}, onOpenArtifact: () => {}, onAskAboutSession: () => {} }));
  for (const shown of ["Budget import parser tests", "Done. The tests pass.", "The 3 skipped tests need the sandbox.", "Household budget · on a branch", 'aria-expanded="false"', "<time"]) assert.ok(html.includes(shown), shown);
  for (const gone of ["Finished:", "claude-opus", "Review the result in T3 Code", "Inspect", "font-mono"]) assert.ok(!html.includes(gone), gone);
  const stopped = renderToStaticMarkup(React.createElement(DuetCardView, { card: { ...card, status: "failed", title: "Attention: Flaky upload test stopped (failed)", metadata: { outcome: "The test server did not start." } },
    onResolveCard: async () => {}, onOpenSession: () => {}, onOpenArtifact: () => {}, onAskAboutSession: () => {} }));
  for (const shown of ["Stopped: Flaky upload test", "The test server did not start.", "Diagnose &amp; Fix", "See session"]) assert.ok(stopped.includes(shown), shown);
});
