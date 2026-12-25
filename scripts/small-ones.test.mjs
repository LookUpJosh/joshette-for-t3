// The small ones from the recheck of the new design: each is a thing a person saw go wrong on a phone.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { KEEP_CLEAR, coversAny } from "../web/src/keepClear.ts";
import { UNKNOWN_WORDS } from "../web/src/components/QuestionCard.tsx";

const read = (file) => fs.readFileSync(`web/src/components/${file}`, "utf8").replace(/\r\n/g, "\n");
const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });

test("the scroll-down arrow steps aside while it would lie over an answer", () => {
  const arrow = box(319, 560, 40, 40);
  assert.equal(coversAny(arrow, [box(33, 540, 309, 52)]), true, "the last option reaches under the arrow");
  assert.equal(coversAny(arrow, [box(33, 400, 309, 52)]), false, "an option higher up is clear of it");
  assert.equal(coversAny(arrow, [box(33, 600, 309, 52)]), false, "boxes that only touch do not count");
  assert.equal(coversAny(arrow, [box(33, 570, 0, 0)]), false, "an option that is not drawn covers nothing");
  assert.equal(coversAny(arrow, []), false);

  const jump = read("JumpToLatest.tsx");
  assert.match(jump, /coversAny\(el\.getBoundingClientRect\(\), \[\.\.\.document\.querySelectorAll\(KEEP_CLEAR\)\]/);
  assert.match(jump, /visible = visible && !over;/);
  // The thing it keeps clear of is what the question card really draws.
  assert.equal(KEEP_CLEAR, ".zq-option");
  assert.match(read("QuestionCard.tsx"), /className=\{`zq-option /);
});

test("a Cancel on a tap that never confirmed leaves a sign that it was taken", () => {
  assert.equal(UNKNOWN_WORDS.cancelTaken, "Cancel taken");
  const card = read("QuestionCard.tsx");
  assert.match(card, /unknown === "back" && <span className="zq-taken" data-cancel-taken>/);
  // It still never says the answer was not sent: that is not known yet.
  assert.doesNotMatch(Object.values(UNKNOWN_WORDS).join(" "), /not sent|cancelled|canceled/i);
  assert.match(read("cards.css"), /\.zq-taken \{/);
});

test("the Connect, Sync and Disconnect buttons wrap inside their card", () => {
  const settings = read("Modals.tsx");
  const row = settings.match(/<div data-connection-actions className="([^"]+)">/);
  assert.ok(row, "the row of connection buttons is marked");
  assert.match(row[1], /\bflex-wrap\b/);
  assert.match(row[1], /\bmax-w-full\b/);
  const after = settings.slice(row.index, row.index + 2600);
  for (const name of ["Connect to this computer", "Sync", "Disconnect"]) assert.ok(after.includes(name), `${name} is in that row`);
});

test("the Sessions sheet uses the names the rest of Zeus uses", () => {
  const sheet = read("RightPanel.tsx");
  for (const old of ["Radar", "Artifact", "Memory", "Live Sessions", "Active T3 Sessions", "Connected T3 Projects"]) {
    assert.doesNotMatch(sheet, new RegExp(`^\\s*${old}\\b[^=:;]*$`, "m"), `"${old}" is no longer shown`);
  }
  for (const now of ["Sessions", "Document", "What Zeus knows", "Working now", "Waiting for approval", "Sessions working now"]) {
    assert.match(sheet, new RegExp(`^\\s*${now}\\s*$`, "m"), `"${now}" is shown`);
  }
  // Settings calls the same things by the same names.
  assert.match(read("Modals.tsx"), /label: "What Zeus knows"/);
});
