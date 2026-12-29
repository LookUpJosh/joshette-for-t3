// The approval card and its part in Settings, as the page draws them. See docs/in-zeus-approvals.md.
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DuetCardView } from "../web/src/components/DuetCardView.tsx";
import { ApprovalAnswer } from "../web/src/components/ApprovalAnswer.tsx";
import { ApprovalsPanel } from "../web/src/components/ApprovalsPanel.tsx";
import { afterFailure, ApprovalsContext } from "../web/src/approvals.ts";

const card = {
  id: "card-1", kind: "t3_question", wait: "approval", status: "pending", title: "Approval needed", threadId: "work", requestId: "approval-1",
  threadLink: "https://app.t3.codes/threads/example/work", projectTitle: "Bench", createdAt: "2026-01-01T00:00:00Z", metadata: { says: "This session wants to run a command.", command: "npm test" },
};
const draw = (c, status) => renderToStaticMarkup(React.createElement(ApprovalsContext.Provider, { value: status ? { openSettings() {}, status } : null },
  React.createElement(DuetCardView, { card: c, onOpenSession() {}, onOpenArtifact() {}, onResolveCard: async () => {} }))).replace(/&#x27;/g, "'");
const review = { title: "Approval requested", kind: "command", warnings: [], canAllow: true, canDeny: true, seen: "0".repeat(64) };
const drawReview = (r, state = "ready") => renderToStaticMarkup(React.createElement(ApprovalsContext.Provider, { value: { openSettings() {}, status: { state, note: "x" } } },
  React.createElement(ApprovalAnswer, { card, command: null, onOpen() {}, first: { ...review, ...r } })));

test("the card: as before without the feature, a hint while it is off, Review command once it is on", () => {
  const plain = draw(card);
  assert.match(plain, /zq-main"[^>]*>Go answer in T3/);
  assert.doesNotMatch(plain, /Review command|data-approvals-hint/);
  const off = draw(card, { state: "off", note: "Turn on approvals in Settings to answer this here." });
  assert.match(off, /zq-main"[^>]*>Go answer in T3/);
  assert.match(off, /Turn on approvals in Settings to answer this here\..*Open Settings/s);
  assert.doesNotMatch(off, /Review command|Try here again/);
  const on = draw(card, { state: "ready", note: "" });
  assert.match(on, /zq-main"[^>]*>Review command/);
  assert.match(on, /Go answer in T3/, "T3 stays one tap away");
  assert.doesNotMatch(on, />Allow once<|>Deny</, "no answer before the command has been seen");
});

test("the card in trouble or for another computer: the way to T3 first, and one sentence why", () => {
  const trouble = draw(card, { state: "trouble", note: "Zeus can't reach T3 to answer approvals right now." });
  assert.match(trouble, /zq-main"[^>]*>Go answer in T3/);
  assert.match(trouble, /Zeus can't reach T3 to answer approvals right now\./);
  assert.match(trouble, /Try here again/);
  assert.doesNotMatch(trouble, /Review command|Allow once/);
  for (const state of ["off", "ready", "trouble"]) {
    const away = draw({ ...card, threadId: "pc~env-2~work" }, { state, note: "x" });
    assert.match(away, /zq-main"[^>]*>Go answer in T3/);
    assert.match(away, /runs on another computer, so it can only be answered in T3/);
    assert.doesNotMatch(away, /Review command|Open Settings|Try here again/);
  }
});

test("a secret card is the same whatever the state", () => {
  const secret = { ...card, wait: "secret", title: "Secret needed: API key" };
  for (const state of ["off", "ready", "trouble"]) assert.equal(draw(secret, { state, note: "x" }), draw(secret));
  assert.match(draw(secret), /Go answer in T3/);
  assert.doesNotMatch(draw(secret), /Review command|Allow once|Deny/);
});

test("a closed card says how it was answered", () => {
  assert.match(draw({ ...card, status: "approved", body: "Allowed in Zeus." }, { state: "ready", note: "" }), /Allowed in Zeus\./);
  const denied = draw({ ...card, status: "denied", body: "Denied in Zeus." }, { state: "ready", note: "" });
  assert.match(denied, /Denied in Zeus\./);
  assert.doesNotMatch(denied, /Review command/);
});

test("the review: the whole command, then the answers, which wait a moment before they take a tap", () => {
  const command = Array.from({ length: 50 }, (_, i) => `echo ${i} <b>`).join("\n"), part = { label: "Command", text: command, hidden: 0, lines: 50 };
  const html = drawReview({ parts: [part], says: "Why T3 asks" });
  assert.ok(html.includes(command.replace(/</g, "&lt;").replace(/>/g, "&gt;")));
  assert.match(html, /50 lines/);
  assert.match(html, /Why T3 asks/);
  assert.ok(html.indexOf("echo 49") < html.indexOf("Allow once"), "the answers come after the last line");
  assert.match(html, /<button[^>]*disabled=""[^>]*>Allow once/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Deny/);
  assert.doesNotMatch(html, /[Aa]lways/);
  const denyOnly = drawReview({ parts: [], canAllow: false, missing: "It can only be allowed in T3." });
  assert.doesNotMatch(denyOnly, /Allow once/);
  assert.match(denyOnly, /It can only be allowed in T3\./);
  assert.match(denyOnly, /zq-main"[^>]*>Go answer in T3/);
  assert.match(drawReview({ parts: [{ ...part, hidden: 2 }] }), /2 hidden or unusual characters/);
  for (const state of ["off", "trouble"]) assert.doesNotMatch(drawReview({ parts: [part] }, state), /Allow once|>Deny</, "no answers once it is off");
  const css = fs.readFileSync("web/src/components/cards.css", "utf8");
  assert.doesNotMatch(/\.zq-review > pre \{[^}]*\}/.exec(css)[0], /max-height|overflow:/, "nothing is hidden below a fold");
});

test("a tap Zeus never answered claims nothing; a refusal says what it was", () => {
  assert.match(afterFailure(new TypeError("Zeus isn't reachable."), true).note, /isn't known yet/);
  assert.match(afterFailure(Object.assign(new Error("x"), { status: 502 }), true).note, /isn't known yet/);
  assert.equal(afterFailure(new TypeError("Zeus isn't reachable."), false).note, "Zeus isn't reachable.", "looking is no answer");
  const changed = afterFailure(Object.assign(new Error("Changed."), { status: 409, code: "changed" }), true);
  assert.deepEqual(changed, { note: "Changed.", keep: false }, "it has to be looked at again");
  assert.equal(afterFailure(Object.assign(new Error("On its way."), { status: 409, code: "busy" }), true).keep, true);
});

test("Settings: off, on and in trouble", () => {
  const panel = (status) => renderToStaticMarkup(React.createElement(ApprovalsPanel, { status }));
  assert.match(panel({ state: "off", note: "" }), />Turn on</);
  assert.doesNotMatch(panel({ state: "off", note: "" }), />Turn off<|<input/);
  const on = panel({ state: "ready", note: "", expiresAt: "2026-06-01T00:00:00Z" });
  assert.match(on, />Turn off</);
  assert.match(on, />Check</);
  assert.match(panel({ state: "trouble", note: "T3 has changed." }), /T3 has changed\..*Turn on again/s);
});
