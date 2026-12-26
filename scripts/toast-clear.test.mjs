// A new question's toast came up over the question's own choices, and over Undo for as long as Undo was there.
import test from "node:test";
import assert from "node:assert/strict";
import { coversAny, liftClear } from "../web/src/keepClear.ts";
import { browser, phone, wait } from "./lib/realZeus.mjs";
import { lab } from "./lib/lab.mjs";

const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });

test("a box over an answer moves up to the nearest clear place", () => {
  const toast = box(39, 500, 320, 105);
  assert.equal(liftClear(toast, [box(33, 300, 100, 44)], 0), 0, "clear where it is");
  assert.equal(liftClear(toast, [box(33, 482, 99, 44)], 0), 131, "just above Undo");
  // Going above one button must not end on the next.
  const two = [box(33, 482, 99, 44), box(33, 400, 309, 52)], up = liftClear(toast, two, 0);
  assert.equal(coversAny({ ...toast, top: toast.top - up, bottom: toast.bottom - up }, two), false);
  assert.equal(up, 213);
  assert.equal(liftClear(toast, [box(33, 60, 309, 600)], 0), null, "no clear place");
});

const question = (id, title) => ({ id, kind: "t3_question", title, body: "", status: "pending", threadId: `t-${id}`, requestId: `r-${id}`, t3Title: title, createdAt: new Date().toISOString(),
  questions: [{ id: "a", question: "Which colour for the shed?", options: [{ label: "Moss green" }, { label: "Barn red" }] }] });

test("a toast never lies over a question's answers or its Undo", { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
  const z = await lab(t), other = z.store.createChannel({ name: "garden" }).id;
  for (let i = 0; i < 12; i++) z.store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: "The plan covers the shed. ".repeat(8) });
  const p = await phone(z);
  await p.go(() => null);
  assert.ok(await p.until(`!!document.querySelector("textarea.duet-composer-input")`), "the chat is open");
  await wait(800);
  const toast = (more) => z.service.emit({ type: "toast", payload: { title: "Another session finished", body: "Two files changed, and all is well.", session: true, tone: "info", ...more } });
  // As the real service does it: the card, then its toast, then the page's new state.
  const ask = (id) => {
    z.store.addMessage({ channelId: "everything", role: "assistant", source: "proactive", content: "**Paint the shed** paused.", cards: [question(id, "Paint the shed")] }, true);
    toast({ title: "A session has a question", body: "Open Zeus to answer a pending question.", questionId: id, tone: "warning" });
    z.service.emitSnapshot(true);
  };
  const toasts = `[...document.querySelectorAll(".pointer-events-none.fixed.right-4.z-50 > *")].map((e) => e.innerText)`;
  /** The card's buttons on screen that a finger on their middle would miss. */
  const missed = (id) => p.js(`[...document.querySelectorAll('[data-question="${id}"] button')].filter((b) => { const r = b.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
    return document.elementFromPoint(x, y)?.closest("button") !== b; }).map((b) => b.innerText)`);
  const tap = async (find) => {
    const at = await p.js(`(() => { const b = ${find}, r = b.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; })()`);
    await p.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await p.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const named = (id, words) => `[...document.querySelectorAll('[data-question="${id}"] button')].find((b) => b.innerText.includes("${words}"))`;

  ask("q1");
  assert.ok(await p.until(`!!${named("q1", "Moss green")}`), "the question is there");
  await wait(600);
  assert.deepEqual(await missed("q1"), [], "every choice can be tapped as soon as the question comes");
  assert.deepEqual(await p.js(toasts), [], "the toast about the question on screen has gone");

  // Something else is told in the same moment. It is shown, but not over the card.
  toast();
  await wait(300);
  assert.equal((await p.js(toasts)).length, 1, "the other toast is shown");
  assert.deepEqual(await missed("q1"), []);
  await tap(named("q1", "Moss green"));
  assert.ok(await p.until(`!!${named("q1", "Undo")}`), "the answer is held");
  toast();
  await wait(300);
  assert.equal((await p.js(toasts)).length, 2);
  assert.deepEqual(await missed("q1"), [], "Undo is under no toast");
  assert.ok(await p.js(`(() => { const r = document.querySelector(".pointer-events-none.fixed.right-4.z-50").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`), "the toasts are on screen");
  await tap(named("q1", "Undo"));
  assert.ok(await p.until(`!!${named("q1", "Barn red")}`, 3000), "one tap took it back");
  assert.equal(z.store.getAllPendingCards().find((c) => c.id === "q1").status, "pending");

  // Away from the card its toast is news, and stays.
  await p.go(() => null, `/?channel=${other}`);
  assert.ok(await p.until(`!!document.querySelector("textarea.duet-composer-input") && !document.querySelector("[data-question]")`), "another chat is open");
  await wait(800);
  ask("q2");
  await wait(700);
  assert.match((await p.js(toasts)).join(), /A session has a question/);
});
