// A reminder and the task it is about: Done closes both, and a task due today always has its card.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { addDays, computerTimeZone, dayInZone } from "../server/src/duet/dates.ts";

const today = () => dayInZone(Date.now(), computerTimeZone());

function desk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-remind-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  service.postChatMessage = async () => {};
  return {
    dir, store, service,
    /** The cards of one morning brief, as they stand in the chat. */
    brief: () => {
      const { loops, memories } = store.getState(), plan = service.reminders.plan({ loops, memories }), { cards } = plan.settle("");
      plan.commit();
      store.addMessage({ channelId: "everything", role: "assistant", source: "proactive", content: "Good morning", cards });
      return cards;
    },
    tap: (card, action) => service.resolveCard({ cardId: card.id, decision: "respond", answers: { action } }),
    task: (id) => store.getState().loops.find((l) => l.id === id),
  };
}

test("Done on a reminder closes its task and every other card of that task, and is on disk at once", async (t) => {
  const z = desk(t), paint = z.store.addLoop({ title: "Paint the shed", dueAt: today() }), mow = z.store.addLoop({ title: "Mow the lawn", dueAt: today() });
  const cards = z.brief(), of = (l) => cards.find((c) => c.title === l.title);
  // The same task, reminded of at an earlier date of it.
  const older = { ...of(paint), id: "card_older", metadata: { ...of(paint).metadata, reminderKey: `loop:${paint.id}:${addDays(today(), -2)}` } };
  z.store.addMessage({ channelId: "everything", role: "assistant", source: "proactive", content: "", cards: [older] });
  const card = await z.tap(of(paint), "done");
  assert.equal(card.status, "completed");
  assert.match(card.metadata.outcome, /the task is done in Tasks too/);
  assert.equal(z.task(paint.id).status, "done");
  assert.ok(z.task(paint.id).completedAt);
  assert.equal(z.store.findCard("card_older").card.status, "resolved");
  assert.equal(z.task(mow.id).status, "open", "no other task");
  assert.equal(z.store.findCard(of(mow).id).card.status, "pending");
  assert.equal(JSON.parse(fs.readFileSync(path.join(z.dir, "state.json"), "utf8")).loops.find((l) => l.id === paint.id).status, "done");
});

test("Remind me later and Start this leave the task open", async (t) => {
  const z = desk(t), paint = z.store.addLoop({ title: "Paint the shed", dueAt: today() }), mow = z.store.addLoop({ title: "Mow the lawn", dueAt: today() });
  const cards = z.brief();
  await z.tap(cards.find((c) => c.title === paint.title), "later");
  await z.tap(cards.find((c) => c.title === mow.title), "start");
  assert.deepEqual([z.task(paint.id).status, z.task(mow.id).status], ["open", "open"]);
});

test("Done on a reminder without a task, or whose task is gone or done, changes no task", async (t) => {
  const z = desk(t), other = z.store.addLoop({ title: "Mow the lawn", dueAt: "2099-01-01" });
  z.store.addMemory({ category: "fact", content: `The car insurance ends on ${addDays(today(), 1)}`, pinned: false });
  const gone = z.store.addLoop({ title: "Paint the shed", dueAt: today() }), done = z.store.addLoop({ title: "Water the beans", dueAt: today() });
  const cards = z.brief();
  assert.equal(cards.length, 3);
  z.store.deleteLoop(gone.id);
  z.store.updateLoop(done.id, { status: "done" });
  const at = z.task(done.id).completedAt;
  for (const card of cards) assert.equal((await z.tap(card, "done")).metadata.outcome, "Marked done. I won't bring it up again.");
  assert.equal(z.task(other.id).status, "open");
  assert.equal(z.task(done.id).completedAt, at);
});

test("every task due today has a card; what is overdue or still to come shares three places", (t) => {
  const z = desk(t), due = (title, days) => z.store.addLoop({ title, dueAt: addDays(today(), days) });
  for (let i = 0; i < 6; i++) due(`Today number ${i}`, 0);
  for (let i = 0; i < 3; i++) due(`Overdue number ${i}`, -1);
  for (let i = 0; i < 2; i++) due(`Tomorrow number ${i}`, 1);
  const titles = z.brief().map((c) => c.title);
  assert.equal(titles.filter((x) => x.startsWith("Today")).length, 6);
  assert.equal(titles.filter((x) => !x.startsWith("Today")).length, 3);
});

test("a task already mentioned the day before has its card again on the day, and only once", (t) => {
  const z = desk(t);
  z.store.addLoop({ title: "Paint the shed", dueAt: addDays(today(), 1) });
  assert.equal(z.brief().length, 1);
  const { reminders } = z.service, real = reminders.now;
  reminders.now = () => real() + 86_400_000;
  const [again, ...rest] = z.brief();
  assert.equal(again?.title, "Paint the shed");
  assert.equal(rest.length, 0);
  assert.equal(z.brief().length, 0, "not again the same day");
});
