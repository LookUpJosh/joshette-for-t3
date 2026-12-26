import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { outcomeOf, sessionCardWords, sortReply } from "../server/src/duet/outcome.ts";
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
  // Skipped tests beside the passes are no problem. A failure is.
  assert.equal(sortReply("The suite ran: 0 failed, 3 skipped.").sort, "clean");
  assert.equal(sortReply("Done. It failed twice.").sort, "problem");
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

// ---- Round two: bad news is never under a green tick ----

const drawCard = (card, more = {}) => renderToStaticMarkup(React.createElement(DuetCardView, { card, onResolveCard: async () => {}, onOpenSession: () => {}, onOpenArtifact: () => {}, onAskAboutSession: () => {}, ...more }));

test("every kind of negative takes good news back, with either apostrophe, wherever it stands in the reply", () => {
  for (const [reply, caveat] of [
    ["I refactored the auth module and all its callers. The migration didn't run, so production is unchanged.", "The migration didn't run, so production is unchanged."],
    ["I refactored the auth module and all its callers. The migration didn’t run, so production is unchanged.", "The migration didn’t run, so production is unchanged."],
    ["The new importer is in place and reads all three formats. I couldn't test it against the bank's files.", "I couldn't test it against the bank's files."],
    ["The new importer is in place and reads all three formats. The sandbox wasn’t reachable.", "The sandbox wasn’t reachable."],
    ["The settings page has the new layout on every screen. The export button no longer works.", "The export button no longer works."],
    ["The settings page has the new layout on every screen. Saving won't keep the theme yet.", "Saving won't keep the theme yet."],
    ["The settings page has the new layout on every screen. The old tests haven’t been updated.", "The old tests haven’t been updated."],
  ]) assert.equal(outcomeOf(reply).caveat, caveat, reply);
  for (const said of ["It didn't run.", "It didn’t run.", "I couldn't finish.", "That wasn't done.", "It doesn’t build.", "The export no longer works.", "It is not finished."]) assert.equal(sortReply("Done. " + said).sort, "problem", said);
  // "No longer" is good news only when what has stopped was itself a fault.
  for (const said of ["The calendar no longer drifts by a day.", "The page no longer crashes on load.", "The job is no longer stuck."]) assert.equal(sortReply(said).sort, "clean", said);

  // The card's summary is only the start of a long reply. A bad sentence far down it is found in the whole reply.
  const long = `Done. The report builder is rewritten and all its pages use it.\n\n${"- Another page was moved over to the new builder and looks the same as before.\n".repeat(30)}\nThe nightly export didn't run after the change.`;
  assert.doesNotMatch(outcomeOf(long.slice(0, 480)).caveat ?? "", /nightly/, "not in the start of it");
  assert.equal(outcomeOf(long.slice(0, 480), long).caveat, "The nightly export didn't run after the change.");
  // A "but" deep in a reply is no problem, and no clean ending either: the card is a plain one that shows the sentence.
  const mixed = outcomeOf("The report builder is rewritten.", `The report builder is rewritten.\n\n${"- A page was moved.\n".repeat(30)}\nIt is slower to start but faster to draw.`);
  assert.deepEqual([mixed.sort, mixed.caveat], ["unclear", "It is slower to start but faster to draw."]);
});

test("a session whose words may take the work back is amber, on a card of its own, and says why", (t) => {
  const w = world(t);
  const reply = "I refactored the auth module and all its callers. The migration didn’t run, so production is unchanged.";
  w.service.postThreadOutcomeEvent(thread(), false, plainSummary(reply), null, "r1", reply);
  w.service.postThreadOutcomeEvent(thread({ threadId: "t2" }), false, "The migration didn't run.", null, "r1", "The migration didn't run.");
  w.service.postThreadOutcomeEvent(thread({ threadId: "t3" }), false, "The calendar no longer drifts by a day.", null, "r1", "The calendar no longer drifts by a day.");
  const [bad, itself, good] = w.cards();
  assert.equal(bad.metadata.caveat, "The migration didn’t run, so production is unchanged.");
  assert.deepEqual([bad, itself, good].map((c) => sessionCardWords(c).doubt), [true, true, false]);
  const html = drawCard(bad);
  assert.match(html, /data-session-card="doubt"/);
  assert.match(html, /zs-mark-doubt/);
  assert.match(html, /class="zs-caveat">The migration didn’t run, so production is unchanged\.</);
  // With no later sentence, the outcome is itself the amber one.
  assert.match(drawCard(itself), /class="zs-outcome zs-outcome-doubt">The migration didn&#x27;t run\.</);
  assert.match(drawCard(good), /data-session-card="finished"/);
  assert.doesNotMatch(drawCard(good), /doubt/);
  // A card saved before this was caught is read again from what it kept.
  const old = { id: "o1", kind: "session_event", status: "completed", title: "Finished: Auth refactor", createdAt: new Date().toISOString(),
    body: "I refactored the auth module and all its callers. The migration didn't run, so production is unchanged.\nNext: Review the result in T3 Code.",
    metadata: { outcome: "I refactored the auth module and all its callers.", standing: "Household budget" } };
  assert.equal(sessionCardWords(old).caveat, "The migration didn't run, so production is unchanged.");
  assert.match(drawCard(old), /data-session-card="doubt"/);
  // A stopped session is red, not amber.
  assert.equal(sessionCardWords({ ...old, status: "failed", title: "Attention: Auth refactor stopped (failed)" }).doubt, false);
});

test("a finished or stopped session on another computer says which, also on a card saved before", (t) => {
  const w = world(t);
  w.service.postThreadOutcomeEvent(thread({ computer: "Laptop" }), false, "It works.", null, "r1", "It works.");
  w.service.postThreadOutcomeEvent(thread({ threadId: "t2", computer: "Laptop" }), true, "The test server did not start.", null, "r1", null);
  for (const c of w.cards()) {
    assert.equal(c.metadata.computer, "Laptop");
    assert.ok(drawCard(c).includes("Household budget · Laptop"), c.title);
  }
  const saved = { id: "s1", kind: "session_event", status: "failed", title: "Attention: Twin session stopped (failed)", subtitle: "Laptop · Recipe site · claude-opus-5-6", projectTitle: "Recipe site",
    body: "It stopped.\nNext: Inspect the stopped run before retrying.", createdAt: new Date().toISOString() };
  assert.equal(sessionCardWords(saved).standing, "Recipe site · Laptop");
  assert.equal(sessionCardWords({ ...saved, subtitle: "Recipe site · claude-opus-5-6" }).standing, "Recipe site");
});

test("a session that ended with a question is marked as asking, in the project's channel too, until the question is closed", (t) => {
  const w = world(t);
  w.store.getState().channels.push({ id: "proj", name: "Household budget", linkedProjectId: "p1", createdAt: new Date().toISOString() });
  w.store.getState().messagesByChannel.proj = [];
  const asked = { text: "Which format do you want for the thumbnails?", found: ["Which format do you want for the thumbnails?"] };
  w.service.postThreadOutcomeEvent(thread(), false, "The thumbnails are made. Which format do you want for the thumbnails?", asked, "r1", "The thumbnails are made.\n\nWhich format do you want for the thumbnails?");
  const inProject = w.store.getState().messagesByChannel.proj.flatMap((m) => m.cards ?? []);
  assert.equal(inProject.length, 1);
  assert.equal(inProject[0].metadata.asks, "reply:r1");
  const question = w.store.getAllPendingCards().find((c) => c.wait === "reply");
  assert.equal(question.requestId, inProject[0].metadata.asks, "the finished card names the question it ended with");
  const html = drawCard(inProject[0], { asking: true });
  assert.match(html, /data-session-card="asking"/);
  assert.match(html, /Ended with a question for you/);
  assert.doesNotMatch(html, /lucide-circle-check|lucide-check-circle/);
});
