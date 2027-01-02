// Opening the chat at a message from long ago: only what is around it is loaded, and the reader can go both ways from there.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { PAGE } from "../server/src/store/history.ts";
import { stretchRows } from "../web/src/olderMessages.ts";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
const msg = (i, more = {}) => ({ id: `m${i}`, channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `message ${i}`, createdAt: at(i), ...more });

test("the messages around one, and the ones after it, come without gaps up to the live ones", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-stretch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const store = new DuetStore(dir), service = new DuetService(store);
  store.getState().messagesByChannel.everything.length = 0;
  for (let i = 0; i < 700; i++) store.addMessage(msg(i));
  const ids = (p) => p.messages.map((m) => Number(m.id.slice(1))), run = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);
  const first = service.messagesNear("everything", "m200");
  assert.deepEqual([ids(first), first.more, first.newer], [run(200 - PAGE, 201 + PAGE), true, true]);
  let got = ids(first), page = first;
  while (page.newer) { page = service.messagesNear("everything", page.messages.at(-1).id, true); got = [...got, ...ids(page)]; }
  assert.deepEqual(got, run(200 - PAGE, 450), "the live list begins at 450");
  store.flush();
  assert.equal(service.messagesNear("everything", "m3").more, false);
  for (const id of ["m600", "nothing"]) assert.deepEqual(service.messagesNear("everything", id), { messages: [], more: false, newer: false });
});

test("a message kept with the live ones shows in the old stretch it belongs to", () => {
  const stretch = { messages: [msg(10), msg(12)], more: true, newer: true };
  assert.deepEqual(stretchRows(stretch, [msg(3), msg(11), msg(500)]).map((m) => m.id), ["m10", "m11", "m12"]);
});

test("an old card that still waits can be opened in its place, though it is kept with the live messages", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-stretch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const store = new DuetStore(dir), service = new DuetService(store);
  store.getState().messagesByChannel.everything.length = 0;
  for (let i = 0; i < 700; i++) store.addMessage(msg(i, i === 201 ? { cards: [{ id: "c", kind: "approval", title: "Allow?", status: "pending", createdAt: at(i) }] } : {}));
  const { messagesByChannel: { everything: live } } = store.getState();
  assert.ok(live.find((m) => m.id === "m201").apart);
  const page = service.messagesNear("everything", "m201"), ids = page.messages.map((m) => Number(m.id.slice(1)));
  assert.deepEqual(ids, Array.from({ length: 2 * PAGE + 1 }, (_, i) => 201 - PAGE + i));
  // Without it, the same place has no gap either: it comes from the live list.
  const near = service.messagesNear("everything", "m210"), rows = stretchRows(near, live).map((m) => Number(m.id.slice(1)));
  assert.ok(!near.messages.some((m) => m.id === "m201") && rows.every((n, i) => !i || n === rows[i - 1] + 1));
  store.flush();
});

test("on a phone, with 12,000 messages", { timeout: 300_000, skip: !browser }, async (t) => {
  const N = 12_000, quoted = "msg_deep_9000", old = "msg_deep_40";
  const z = await zeus(t, (store) => {
    let sample;
    for (let i = 0; i < 260; i++) sample = store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `Recent ${i}. Some words said that day, and a few more.` });
    store.addMessage({ channelId: "everything", role: "user", source: "chat", content: "About this one.", quotes: [{ messageId: quoted, text: "the quoted words", by: "assistant", at: at(9000) }] });
    store.flush();
    const dir = path.join(store.dataDir, "history"); fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "everything.jsonl"), Array.from({ length: N }, (_, i) => JSON.stringify({ ...sample, quotes: undefined, id: `msg_deep_${i}`, role: i % 2 ? "assistant" : "user", createdAt: at(i),
      content: i === 40 ? "The spare key is under the blue pot." : i === 11_990 ? "The walrus is near the end." : `Line ${i}. ${"Something said that day. ".repeat(4 + (i % 5))}` }) + "\n").join(""));
    store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  });
  await t.test("in the browser", async (t) => {
    const p = await phone(z), list = `document.querySelector("[data-msg]").parentElement.parentElement`;
    const press = (find) => p.js(`(() => { const el = ${find}; el?.click(); return Boolean(el); })()`);
    const button = (name) => `[...document.querySelectorAll("button")].find((b) => b.getClientRects().length && (b.textContent.trim() === ${JSON.stringify(name)} || b.getAttribute("aria-label") === ${JSON.stringify(name)}))`;
    const inView = (id) => `(() => { const el = document.querySelector('[data-msg="${id}"]'); if (!el) return false; const b = el.getBoundingClientRect(); return b.top > 40 && b.bottom < innerHeight - 100; })()`;
    const rows = () => p.js(`document.querySelectorAll("[data-msg]").length`);
    const atEnd = `(() => { const l = ${list}, all = [...l.querySelectorAll("[data-msg]")]; return l.scrollHeight - l.scrollTop - l.clientHeight < 40 && !all.at(-1).dataset.msg.startsWith("msg_deep"); })()`;
    const pages = () => p.asked().filter((u) => u.includes("/older")).length;
    /** The old messages on the page, as numbers. */
    const deep = async () => JSON.parse(await p.js(`JSON.stringify([...document.querySelectorAll('[data-msg^="msg_deep_"]')].map((e) => Number(e.dataset.msg.slice(9))))`));
    const unbroken = (all) => all.every((n, i) => !i || n === all[i - 1] + 1);
    const search = async (words) => {
      await p.js(`document.querySelector('[aria-label="Toggle navigation"]')?.click()`);
      assert.ok(await p.until(`!!${button("Search")}`));
      await press(button("Search"));
      assert.ok(await p.until(`document.activeElement?.type === "search"`), "ready to type");
      await p.cdp("Input.insertText", { text: words });
      assert.ok(await p.until(`!!document.querySelector("[data-hit]")`, 20_000));
      p.forget();
      await press(`document.querySelector("[data-hit]")`);
    };
    await p.go(null);
    assert.ok(await p.until(`!!document.querySelector("[data-msg]")`));

    await t.test("a tap on a very old result opens the chat there at once, in a few requests", async () => {
      const from = Date.now();
      await search("spare key");
      assert.ok(await p.until(inView(old), 5000));
      assert.ok(Date.now() - from < 8000);
      await wait(2700);
      assert.ok(await p.js(inView(old)), "and stays there");
      assert.ok(pages() <= 4, `${pages()} pages`);
      assert.ok(await rows() < 250);
      assert.ok(unbroken(await deep()));
      assert.equal(await p.js(`fetch("/api/snapshot").then((r) => r.status)`), 200);
    });

    await t.test("scrolling goes on both ways, without a gap and without losing the place", async () => {
      for (let i = 0; i < 6; i++) { await p.js(`(() => { const l = ${list}; l.scrollTop = l.scrollHeight; return true; })()`); await wait(400); }
      const down = await deep();
      assert.ok(down.at(-1) > 200 && unbroken(down), `down to ${down.at(-1)}`);
      assert.ok(await p.js(`!!${button("Scroll to latest")} && !${button("Scroll to latest")}.disabled`), "the way back is offered, also at the end of what is loaded");
      await p.js(`(() => { ${list}.scrollTop = 0; return true; })()`);
      assert.ok(await p.until(`document.body.innerText.includes("This is the oldest message Zeus has kept.")`));
      assert.equal((await deep())[0], 0);
      const line = `(() => { const l = ${list}, top = l.getBoundingClientRect().top, el = [...l.querySelectorAll("[data-msg]")].find((e) => e.getBoundingClientRect().bottom > top); return el.dataset.msg + "@" + Math.round(el.getBoundingClientRect().top); })()`;
      const was = await p.js(line); await wait(500);
      assert.equal(await p.js(line), was);
    });

    await t.test("the button goes back to the newest, and the chat stays there", async () => {
      await press(button("Scroll to latest"));
      assert.ok(await p.until(atEnd));
      assert.equal((await deep()).length, 0);
      await wait(1800);
      assert.ok(await p.js(atEnd));
    });

    await t.test("a tapped quote opens its message the same way", async () => {
      p.forget();
      assert.ok(await press(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("the quoted words"))`));
      assert.ok(await p.until(inView(quoted), 5000));
      await wait(500);
      assert.ok(pages() <= 4, `${pages()} pages`);
    });

    await t.test("a jump that loses the connection says so, keeps the place and can be tried again", async () => {
      const says = (words) => `document.body.innerText.includes(${JSON.stringify(words)})`, lost = says("The connection was lost.");
      p.setHold((url) => url.includes("/older?around") && "fail");
      await search("spare key");
      assert.ok(await p.until(lost));
      assert.equal(await p.js(says("could not be found")), false);
      assert.ok(await p.js(inView(quoted)), "the reader is still where they were");
      // Still away: it says so again. A connection that hangs counts as lost too.
      p.setHold((url) => url.includes("/older?around"));
      assert.ok(await press(button("Try again")));
      assert.ok(await p.until(`!${lost}`));
      assert.ok(await p.until(lost, 20_000), "not looking for ever");
      p.setHold((url) => url.includes("/older?around") && { status: 500, body: { error: "Broken" } });
      await press(button("Try again"));
      assert.ok(await p.until(says("That message could not be opened.")));
      p.setHold(null);
      assert.ok(await press(button("Try again")));
      assert.ok(await p.until(inView(old), 5000));
      assert.equal(await p.js(says("Try again")), false);
    });

    await t.test("an old stretch near the end grows into the live chat", async () => {
      await search("walrus");
      assert.ok(await p.until(inView("msg_deep_11990"), 5000));
      for (let i = 0; i < 8; i++) { await p.js(`(() => { const l = ${list}; l.scrollTop = l.scrollHeight; return true; })()`); await wait(300); }
      assert.ok(await p.until(atEnd));
      const all = await deep();
      assert.ok(!all.length || (all.at(-1) === N - 1 && unbroken(all)));
    });

    await t.test("without a connection below, it says so and tries again", async () => {
      await p.js(`document.activeElement?.blur()`);
      await search("spare key");
      assert.ok(await p.until(inView(old), 5000));
      p.setHold((url) => url.includes("/older?after") && "fail");
      await wait(300);
      for (let i = 0; i < 4; i++) { await p.js(`(() => { const l = ${list}; l.scrollTop = l.scrollHeight; return true; })()`); await wait(250); }
      assert.ok(await p.until(`!!${button("Couldn't load newer messages. Try again")}`));
      p.setHold(null);
      const last = (await deep()).at(-1);
      await press(button("Couldn't load newer messages. Try again"));
      assert.ok(await p.until(`!!document.querySelector('[data-msg="msg_deep_${last + 5}"]')`));
    });
  });
});
