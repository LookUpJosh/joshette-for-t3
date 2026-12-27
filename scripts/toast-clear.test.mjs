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

test("a toast never lies over the buttons of an approval card on a phone 375 wide", { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
  const z = await lab(t);
  for (let i = 0; i < 12; i++) z.store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: "The plan covers the shed. ".repeat(8) });
  const p = await phone(z);
  await p.go(() => null);
  assert.ok(await p.until(`!!document.querySelector("textarea.duet-composer-input")`), "the chat is open");
  assert.equal(await p.js("innerWidth"), 375);
  await wait(800);
  const toast = () => z.service.emit({ type: "toast", payload: { title: "Another session finished", body: "Two files changed, and all is well.", session: true, tone: "info" } });
  const ask = (id) => {
    z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "I can tell the session.", cards: [{ id, kind: "approval", title: "Send a message to Paint the shed", body: "Use moss green, and paint the door too.", status: "pending",
      createdAt: new Date().toISOString(), action: { type: "send_message", summary: "tell it", payload: { threadId: "t1", message: "Use moss green." } } }] }, true);
    z.service.emitSnapshot(true);
  };
  const STACK = `document.querySelector(".pointer-events-none.fixed.right-4.z-50")`;
  const shown = () => p.js(`${STACK}?.children.length ?? 0`);
  const names = (id) => p.js(`[...document.querySelectorAll('[data-approval="${id}"] button')].map((b) => b.innerText.trim())`);
  /** The buttons that a toast lies over, by even a line of pixels, or that a finger on their middle or a corner would miss. */
  const covered = (id) => p.js(`(() => { const toasts = [...(${STACK}?.children ?? [])].map((e) => e.getBoundingClientRect());
    return [...document.querySelectorAll('[data-approval="${id}"] button')].filter((b) => { const r = b.getBoundingClientRect();
      const hit = [[.5, .5], [.1, .5], [.9, .5]].every(([x, y]) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)?.closest("button") === b);
      return !hit || toasts.some((t) => t.left < r.right && t.right > r.left && t.top < r.bottom && t.bottom > r.top); }).map((b) => b.innerText.trim()); })()`);
  const lifted = () => p.js(`(() => { const s = ${STACK}; return Math.round(s.offsetTop - s.getBoundingClientRect().top); })()`);
  const onScreen = () => p.js(`(() => { const r = ${STACK}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; })()`);

  // A toast is up, in its own place. The card comes in under it, and then a second toast.
  toast();
  assert.ok(await p.until(`${STACK}?.children.length === 1`), "the toast is shown");
  await wait(400);
  assert.ok(await lifted() < 3, "give or take the rounding");
  ask("a1");
  assert.ok(await p.until(`document.querySelectorAll('[data-approval="a1"] button').length === 3`), "the approval is there");
  assert.deepEqual(await names("a1"), ["Allow once", "Always allow (Add Rule)", "Dismiss"]);
  await wait(600);
  for (const count of [1, 2]) {
    if (count === 2) { toast(); assert.ok(await p.until(`${STACK}?.children.length === 2`), "the second is shown"); await wait(400); }
    assert.deepEqual(await covered("a1"), [], `every button is free with ${count} up`);
    assert.ok(await onScreen(), "and the toasts are whole on screen");
    assert.ok(await lifted() > 20, "they would have lain over the buttons, and moved up");
  }
  const at = await p.js(`(() => { const b = [...document.querySelectorAll('[data-approval="a1"] button')].at(-1), r = b.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; })()`);
  await p.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await p.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.ok(await p.until(`!document.querySelector('[data-approval="a1"]')`, 4000), "one tap on Dismiss, with both toasts up, reaches it");
  assert.equal(z.store.getAllPendingCards().some((c) => c.id === "a1"), false);
  assert.equal(await shown(), 2, "no toast was dropped for it");
});
