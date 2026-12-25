import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backup, MUST_KEEP } from "./backup.mjs";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";

const REPLY = "Done. The parser reads all three formats.\n\n## What changed\n- A new reader for the 2026 format.\n\nThe old tests still pass.";

function world(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-backup-")), data = path.join(base, "data");
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const store = new DuetStore(data), service = new DuetService(store);
  Object.assign(service, { syncFromT3: async () => {} });
  service.push.enqueue = () => {};
  return { base, data, store, service };
}

test("a backup holds the full replies of finished sessions, and a Zeus started on the copy opens them", (t) => {
  const w = world(t);
  w.service.postThreadOutcomeEvent({ threadId: "t1", title: "Budget import parser tests", status: "completed", projectTitle: "Household budget", latestRunId: "r1" }, false, "Done. The parser reads all three formats.", null, "r1", REPLY);
  const card = w.store.getState().messagesByChannel.everything.flatMap((m) => m.cards ?? []).find((c) => c.kind === "session_event");
  assert.equal(card.metadata.reply, card.id);
  w.store.flush();
  // What Zeus is in the middle of writing, and its logs, are not content.
  fs.writeFileSync(path.join(w.data, "state.json.tmp"), "half");
  fs.writeFileSync(path.join(w.data, "voice-events.log"), "line");
  fs.mkdirSync(path.join(w.data, "history"), { recursive: true });
  fs.writeFileSync(path.join(w.data, "history", "everything.jsonl"), "{}\n");

  const made = backup(w.data, path.join(w.base, "copies"), new Date("2026-12-25T10:00:00Z"));
  assert.equal(path.basename(made.target), "zeus-data-2026-12-25T10-00-00");
  assert.ok(MUST_KEEP.includes("replies"));
  for (const part of ["state.json", "history", "replies"]) assert.ok(made.parts.includes(part), part);
  assert.equal(made.replies, 1);
  assert.equal(fs.readFileSync(path.join(made.target, "replies", card.id + ".md"), "utf8"), REPLY);
  assert.equal(fs.readFileSync(path.join(made.target, "history", "everything.jsonl"), "utf8"), "{}\n");
  assert.ok(!made.parts.includes("state.json.tmp") && !made.parts.includes("voice-events.log"));

  // The copy is whole: Zeus on it has the card and the reply behind it.
  const again = new DuetService(new DuetStore(made.target));
  assert.equal(again.cardReply(card.id), REPLY);
  assert.ok(again.store.findCard(card.id));
});

test("a backup never goes into the data folder, never over another copy, and says so when there is nothing to copy", (t) => {
  const w = world(t);
  w.store.flush();
  assert.throws(() => backup(w.data, path.join(w.data, "copies")), /inside the data folder/);
  assert.throws(() => backup(w.data, w.data), /inside the data folder/);
  assert.throws(() => backup(path.join(w.base, "nothing"), path.join(w.base, "copies")), /No Zeus data/);
  const at = new Date("2026-12-25T10:00:00Z");
  backup(w.data, path.join(w.base, "copies"), at);
  assert.throws(() => backup(w.data, path.join(w.base, "copies"), at), /already there/);
});
