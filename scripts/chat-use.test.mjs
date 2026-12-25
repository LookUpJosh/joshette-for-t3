// The chat in long use, in the real app with a made-up Zeus behind it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { browser } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";

test("everyday things in the chat", { skip: !browser && "no Edge or Chrome", timeout: 200_000 }, async (t) => {
  const run = await callPage(t);
  const it = (name, code, check) => t.test(name, async () => check(await run(code)));
  const type = `const type = (el, text) => { const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set; set.call(el, text); el.dispatchEvent(new Event("input", { bubbles: true })); };
    const button = text => [...document.querySelectorAll("button")].find(b => b.innerText.trim() === text || b.ariaLabel === text || b.title === text);`;

  await it("suggestions stay when a session posts news, and go with the next message", `${type}
    z.put({ id: "a1", source: "chat", role: "assistant", content: "Shall I water them?", suggestions: ["Yes, water them"] });
    await z.need("suggestion", () => button("Yes, water them"));
    z.put({ id: "n1", source: "proactive", role: "assistant", content: "**Garden** finished in T3 Code." }); await wait(300); const stays = Boolean(button("Yes, water them"));
    z.put({ id: "u1", source: "chat", role: "user", content: "No" }); await wait(300); return [stays, Boolean(button("Yes, water them"))];`,
  (r) => assert.deepEqual(r, [true, false]));

  await it("a message can be sent while T3 is away", `${type} z.show({ connected: false }); await wait(200); type(document.querySelector("textarea"), "Keep this for later"); await wait(200);
    z.tap("Send"); await z.need("sent", () => z.chats.length); return z.chats;`,
  (r) => assert.deepEqual(r, ["Keep this for later"]));

  await it("copying a reply with a picture gives its description", `${type} let copied; Object.defineProperty(navigator, "clipboard", { value: { writeText: async x => { copied = x; } } });
    z.put({ id: "a1", source: "chat", role: "assistant", content: "Here it is. ![The new gate](/api/uploads/abc/gate.png#w=10&h=10)" }); await z.need("copy", () => button("Copy")); button("Copy").click(); await wait(100); return copied;`,
  (r) => assert.equal(r, "Here it is. [Picture: The new gate]"));

  await it("a channel that is open does not stay marked as unread", `z.show({ channels: z.snap.channels.map(c => c.id === "everything" ? { ...c, unreadCount: 1 } : c) });
    await z.need("read", () => z.asked.some(([at]) => at === "/api/channels/everything/read")); return true;`, (r) => assert.equal(r, true));

  await it("a launch tried again has the same id, another one a new id", `${type} z.answer = at => at === "/api/t3/threads/launch" ? new Response(JSON.stringify({ error: "no answer" }), { status: 500, headers: { "content-type": "application/json" } }) : null;
    if (!button("Launch new T3 Code session")) z.tap("Open menu"); await z.need("launch", () => button("Launch new T3 Code session")); z.tap("Launch new T3 Code session"); await z.need("form", () => document.querySelector('input[placeholder^="e.g. Fix"]'));
    const title = document.querySelector('input[placeholder^="e.g. Fix"]'), form = title.closest("form"), ids = () => z.asked.filter(([at]) => at === "/api/t3/threads/launch").map(([, b]) => b.clientRequestId);
    type(title, "Garden"); await wait(50); form.requestSubmit(); await z.need("one", () => ids().length === 1); await wait(200); form.requestSubmit(); await z.need("two", () => ids().length === 2); await wait(200);
    // Closed and opened again: the words are still there, so the id has to be as well.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await z.need("closed", () => !document.querySelector('input[placeholder^="e.g. Fix"]'));
    z.tap("Launch new T3 Code session"); await z.need("form again", () => document.querySelector('input[placeholder^="e.g. Fix"]')?.value === "Garden"); const again = document.querySelector('input[placeholder^="e.g. Fix"]'); await wait(100);
    again.closest("form").requestSubmit(); await z.need("reopened", () => ids().length === 3); await wait(200); const onDisk = JSON.stringify(localStorage).includes(ids()[2]);
    type(again, "Kitchen"); await wait(50); again.closest("form").requestSubmit(); await z.need("another", () => ids().length === 4); return [...ids(), onDisk];`,
  ([a, b, reopened, c, onDisk]) => { assert.ok(a); assert.equal(a, b); assert.equal(a, reopened); assert.ok(onDisk, "outlives a reload"); assert.notEqual(a, c); });
});

test("an old card that waits is marked as standing apart from the newest messages", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-apart-")), store = new DuetStore(dir);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 300; i++) store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: `m${i}`, ...(i === 5 ? { cards: [{ id: "c", kind: "approval", title: "x", status: "pending", createdAt: "x" }] } : {}) });
  const list = store.getState().messagesByChannel.everything;
  assert.deepEqual(list.filter((m) => m.apart).map((m) => m.content), ["m5"]);
  assert.equal(list.length, 251);
});
