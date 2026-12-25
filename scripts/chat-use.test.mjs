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

  await it("the words of a launch come back with the project they were for, on its computer", `${type}
    const far = "pc~laptop~p1", can = name => [{ instanceId: name, provider: "claudeAgent", displayName: name, models: [{ slug: name + "-model", name: name + "-model" }] }], tried = [];
    z.answer = (at, body) => { if (at !== "/api/t3/threads/launch") return null; tried.push(body); return new Response(JSON.stringify({ error: "no answer" }), { status: 500, headers: { "content-type": "application/json" } }); };
    z.show({ t3: { ...z.snap.t3, capabilities: can("home"), projects: [{ id: "p1", title: "House", workspaceRoot: "/house" }, { id: far, title: "Garden", workspaceRoot: "/garden", computer: "Laptop" }],
      linkedEnvironments: [{ environmentId: "laptop", label: "Laptop", access: "full-access", capabilities: can("laptop") }] } }); await wait(200);
    const title = () => document.querySelector('input[placeholder^="e.g. Fix"]'), form = () => title().closest("form"), place = () => [...form().querySelectorAll("select")].find(s => [...s.options].some(o => o.value === far));
    const pick = (el, value) => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("change", { bubbles: true })); };
    const open = async () => { if (!button("Launch new T3 Code session")) z.tap("Open menu"); await z.need("launch", () => button("Launch new T3 Code session")); z.tap("Launch new T3 Code session"); await z.need("form", title); await wait(100); };
    const shut = async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await z.need("closed", () => !title()); };
    const go = async () => { const n = tried.length; form().requestSubmit(); await z.need("tried", () => tried.length > n); await wait(200); };
    await open(); const fresh = place().value; pick(place(), far); type(title(), "Water the beans"); await wait(100); await go();
    await shut(); await open(); const back = [title().value, place().value]; await go();
    pick(place(), "p1"); await wait(100); await go();
    type(title(), ""); await wait(50); await shut(); await open();
    return { fresh, back, empty: place().value, tried: tried.map(b => [b.projectId, b.modelSelection.model]), same: tried[0].clientRequestId === tried[1].clientRequestId, other: tried[2].clientRequestId !== tried[0].clientRequestId };`,
  (r) => assert.deepEqual(r, { fresh: "p1", back: ["Water the beans", "pc~laptop~p1"], empty: "p1", tried: [["pc~laptop~p1", "laptop-model"], ["pc~laptop~p1", "laptop-model"], ["p1", "home-model"]], same: true, other: true }));

  const launches = `${type} const tried = []; let lost = false;
    z.answer = (at, body) => { if (at !== "/api/t3/threads/launch") return null; tried.push(body); if (lost) throw new TypeError("Failed to fetch"); return new Response(JSON.stringify({ snapshot: z.snap }), { status: 200, headers: { "content-type": "application/json" } }); };
    z.show({ t3: { ...z.snap.t3, projects: ["Garden", "Shed", "Roof"].map(title => ({ id: title.toLowerCase(), title, workspaceRoot: "/" + title })) }, channels: z.snap.channels.map(c => c.id === "ch_pr_watch" ? { ...c, linkedProjectId: "roof" } : c) }); await wait(200);
    const title = () => document.querySelector('input[placeholder^="e.g. Fix"]'), form = () => title().closest("form"), place = () => [...form().querySelectorAll("select")].find(s => [...s.options].some(o => o.value === "shed"));
    const open = async () => { if (!button("Launch new T3 Code session")) z.tap("Open menu"); await z.need("launch", () => button("Launch new T3 Code session")); z.tap("Launch new T3 Code session"); await z.need("form", title); await wait(100); return [title().value, place().value]; };
    const go = async () => { const n = tried.length; form().requestSubmit(); await z.need("tried", () => tried.length > n); await wait(300); return tried.at(-1); };`;

  await t.test("the project of a launch that worked does not come back with the next words", async () => {
    const first = await run(`${launches}
      await open(); const menu = place(); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(menu, "shed"); menu.dispatchEvent(new Event("change", { bubbles: true }));
      type(title(), "Paint it"); await wait(100); const made = await go(), left = Object.keys(JSON.parse(localStorage.getItem("zeus-drafts") ?? "{}")).filter(k => k.startsWith("new-session"));
      const next = await open(); type(title(), "Sweep the path"); await wait(100); return { made: made.projectId, left, next };`);
    assert.deepEqual(first, { made: "shed", left: [], next: ["", "garden"] });
    const after = await run(`${launches} const back = await open(); return { back, made: (await go()).projectId };`, { reload: true });
    assert.deepEqual(after, { back: ["Sweep the path", "garden"], made: "garden" });
  });

  await t.test("a launch whose answer got lost is tried again in the same project under the same id, from another chat after a reload", async () => {
    const first = await run(`${launches} lost = true;
      [...document.querySelectorAll("aside button, nav button, button")].find(b => b.innerText.trim().startsWith("pr-watch")).click(); await wait(300);
      const shown = await open(); type(title(), "Mend the gutter"); await wait(100); const { projectId, clientRequestId } = await go(); return { shown, projectId, clientRequestId };`);
    assert.deepEqual([first.shown, first.projectId], [["", "roof"], "roof"]);
    const after = await run(`${launches} const back = await open(), { projectId, clientRequestId } = await go(); return { back, projectId, clientRequestId };`, { reload: true });
    assert.deepEqual(after, { back: ["Mend the gutter", "roof"], projectId: "roof", clientRequestId: first.clientRequestId });
  });

  await t.test("New session in a project wins over the project of the kept words, and the words then belong to it", async () => {
    const r = await run(`${launches} const cancel = () => [...form().querySelectorAll("button")].find(b => b.innerText.trim() === "Cancel").click();
      const main = await open(); type(title(), "Oil the hinges"); await wait(100); cancel(); await wait(100);
      if (!button("Launch new T3 Code session")) z.tap("Open menu"); await z.need("menu", () => button("Launch new T3 Code session"));
      const inShed = () => [...document.querySelectorAll("button")].find(b => b.innerText.trim() === "New session in Shed");
      if (!inShed()) [...document.querySelectorAll("button")].find(b => /^Shed\\b/.test(b.innerText.trim())).click();
      await z.need("New session in Shed", inShed); inShed().click(); await z.need("form", title); await wait(100); const shed = [title().value, place().value];
      cancel(); await wait(100); const again = await open(); return { main, shed, again, made: (await go()).projectId };`);
    assert.deepEqual(r, { main: ["", "garden"], shed: ["Oil the hinges", "shed"], again: ["Oil the hinges", "shed"], made: "shed" });
  });

  await it("no Listen on older rows of another chat during a call, and it is back when the call ends there", `${type}
    const m = i => ({ id: "p" + i, channelId: "ch_pr_watch", role: "assistant", source: "chat", content: "Review " + i + ".", createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString() }), some = (a, n) => Array.from({ length: n }, (_, i) => m(a + i));
    z.answer = at => at.endsWith("/ch_pr_watch/older") ? new Response(JSON.stringify({ messages: some(100, 40), more: false }), { status: 200, headers: { "content-type": "application/json" } }) : null;
    z.show({ messagesByChannel: { ...z.snap.messagesByChannel, ch_pr_watch: some(140, 210) } });
    const go = async name => { [...document.querySelectorAll("aside button, nav button, button")].find(b => b.innerText.trim().startsWith(name)).click(); await wait(400); };
    await z.call(); await go("pr-watch"); const row = () => document.querySelector('[data-msg="p120"]'), list = () => document.querySelector("[data-msg]").parentElement.parentElement;
    await z.need("rows", () => document.querySelectorAll("[data-msg]").length >= 210); Object.assign(list().style, { height: "600px", overflowY: "auto" }); await wait(100);
    list().scrollTop = 5000; await wait(300); list().scrollTop = 900; await z.need("older", row);
    row().querySelector("[data-cite]").click(); await z.need("tapped", () => [...row().querySelectorAll("button")].some(b => b.innerText.trim() === "Copy"));
    const has = () => [...row().querySelectorAll("button")].some(b => b.innerText.trim() === "Listen"), during = has(); z.tap("End call"); await wait(500); return [during, has()];`,
  (r) => assert.deepEqual(r, [false, true]));

  await it("a session on a slow line: one question at a time, and it says that earlier messages are missing", `${type}
    const thread = { threadId: "garden", title: "Garden work", status: "idle", projectId: null }; let now = 0, most = 0, asked = 0;
    z.show({ t3: { ...z.snap.t3, threads: [thread] } });
    z.answer = async at => { if (!at.includes("/threads/garden")) return null; asked++; most = Math.max(most, ++now); await wait(9000); now--;
      return new Response(JSON.stringify({ thread, items: [{ itemId: "i1", position: 900, role: "assistant", type: "assistant_message", text: "The beans are in." }], pendingRequests: [], totalItems: 1, moreBefore: true }), { status: 200, headers: { "content-type": "application/json" } }); };
    document.querySelector('nav[aria-label="Main"] button[aria-label^="Tasks"]').click(); await wait(250); [...document.querySelectorAll("button")].find(b => b.innerText.trim().startsWith("Garden work")).click();
    await z.need("shown", () => document.body.innerText.includes("The beans are in."), 14000);
    return { most, asked, says: document.body.innerText.includes("Earlier messages are not shown here.") };`,
  (r) => assert.deepEqual(r, { most: 1, asked: 1, says: true }));
});

test("an old card that waits is marked as standing apart from the newest messages", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-apart-")), store = new DuetStore(dir);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 300; i++) store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: `m${i}`, ...(i === 5 ? { cards: [{ id: "c", kind: "approval", title: "x", status: "pending", createdAt: "x" }] } : {}) });
  const list = store.getState().messagesByChannel.everything;
  assert.deepEqual(list.filter((m) => m.apart).map((m) => m.content), ["m5"]);
  assert.equal(list.length, 251);
});
