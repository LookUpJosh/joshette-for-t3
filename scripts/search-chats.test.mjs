import test from "node:test";
import assert from "node:assert/strict";
import { searchChat, searchSteps } from "../server/src/store/history.ts";
import { markWords, whenSaid } from "../web/src/searchText.ts";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const said = (id, content, minute, role = "user", channelId = "everything") =>
  ({ id, channelId, role, source: "chat", content, createdAt: `2026-12-20T10:${String(minute).padStart(2, "0")}:00.000Z` });

test("a word matches while it is being typed, and only from its start", () => {
  const list = [said("a", "The dentist moved to Friday", 1), said("b", "An accidental thing", 2)];
  assert.deepEqual(searchChat(list, "dent").map((h) => h.id), ["a"]);
  assert.deepEqual(searchChat(list, "DENTIST fri").map((h) => h.id), ["a"]);
  assert.deepEqual(searchChat(list, "dentist monday"), []);
  assert.deepEqual(searchChat(list, "  "), []);
  assert.deepEqual(searchChat(list, "c++ (["), []);
});

test("the exact words come first, then the newest", () => {
  const list = [said("exact", "book the flight home", 1), said("old", "flight: book it", 2), said("new", "a book about a flight", 3)];
  assert.deepEqual(searchChat(list, "book the flight").map((h) => h.id), ["exact", "new", "old"]);
  assert.equal(searchChat(Array.from({ length: 90 }, (_, i) => said(`m${i}`, "same words", i % 60)), "same").length, 40);
});

test("a search in steps finds the same as one in a single go, whatever words it looks for", () => {
  const words = "garden soil fence tulips recipe deploy branch".split(" ");
  const list = Array.from({ length: 3000 }, (_, i) => said(`m${i}`, i % 97 ? `${words[i % 7]} **${words[(i * 3) % 7]}** ${words[(i * 5) % 7]}` : "soil [gar](https://x.example/a)den fence", i % 60));
  // As it was before it was made quicker: every message in full.
  const slowly = (q) => list.map((m) => searchChat([m], q)[0]).filter(Boolean).map((h) => ({ ...h, exact: list.find((m) => m.id === h.id).content.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*]+/g, " ").replace(/\s+/g, " ").includes(q) }))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.createdAt.localeCompare(a.createdAt)).slice(0, 40).map((h) => h.id);
  for (const q of ["garden", "soil garden", "garden soil fence", "gard", "deploy branch", "zebra"]) assert.deepEqual(searchChat(list, q).map((h) => h.id), slowly(q), q);
});

test("a long search leaves room for everything else", () => {
  const filler = "garden soil fence tulips recipe deploy branch session review notes ".repeat(12), list = Array.from({ length: 12_000 }, (_, i) => said(`m${i}`, `${filler}${i}`, i % 60));
  const search = searchSteps(list, "tulips garden notes soil");
  let steps = 0;
  while (!search.next().done) steps++;
  assert.ok(steps > 3, `${steps} pauses`);
});

test("the line shown starts near the words and has no Markdown in it", () => {
  const [hit] = searchChat([said("a", `${"Before it all. ".repeat(30)}**The \`router\` is at [this page](https://x.example/y)** ${"after ".repeat(80)}`, 1)], "router");
  assert.match(hit.excerpt, /^….*The router is at this page/);
  assert.ok(hit.excerpt.length < 185);
  assert.doesNotMatch(hit.excerpt, /[*`]|https/);
  assert.deepEqual(markWords("The dentist, Dent & accident", "dent"), [
    { text: "The ", hit: false }, { text: "dent", hit: true }, { text: "ist, ", hit: false }, { text: "Dent", hit: true }, { text: " & accident", hit: false }]);
});

test("times read as a person says them", () => {
  const now = new Date(2026, 11, 24, 15, 0), at = (...d) => whenSaid(new Date(...d).toISOString(), now);
  assert.match(at(2026, 11, 24, 9, 5), /9:05/);
  assert.equal(at(2026, 11, 23, 23, 59), "Yesterday");
  assert.equal(at(2026, 11, 20, 8), new Date(2026, 11, 20).toLocaleDateString(undefined, { weekday: "long" }));
  assert.match(at(2025, 11, 20, 8), /2025/);
});

test("on a phone: search from the menu, and a tap opens the chat at that message, however old", { timeout: 240_000, skip: !browser }, async (t) => {
  let old, garden, project;
  const z = await zeus(t, (store) => {
    project = store.createChannel({ name: "Garden", description: "", kind: "topic", icon: "book" }).id;
    for (let i = 0; i < 40; i++) {
      const m = store.addMessage({ channelId: project, role: i % 2 ? "assistant" : "user", source: "chat", content: i === 6 ? "The **tulips** go by the fence." : `Garden note ${i}. ${"Some words about soil. ".repeat(6)}` });
      if (i === 6) garden = m.id;
      // The reader was here long ago, so this channel also has a New line.
      if (i === 20) store.setLastRead(project, m.id);
    }
    for (let i = 0; i < 520; i++) {
      const m = store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: i % 5 ? "chat" : "voice", content: i === 40 ? "The spare key is under the blue pot." : `Line ${i}. ${"Something said that day. ".repeat(4)}` });
      if (i === 40) old = m.id;
    }
    store.addArtifact?.({ title: "Blue pot plan", type: "document", content: "# Plan" });
    store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
  });
  assert.equal((await fetch(`${z.site}/api/search?q=key`)).status, 401, "only for someone signed in");
  await t.test("in the browser", async (t) => {
    const p = await phone(z);
    const type = (text) => p.cdp("Input.insertText", { text });
    const press = (find) => p.js(`(() => { const el = ${find}; el.click(); return true; })()`);
    const button = (name) => `[...document.querySelectorAll("button")].find((b) => b.getClientRects().length && (b.textContent.trim() === ${JSON.stringify(name)} || b.getAttribute("aria-label") === ${JSON.stringify(name)}))`;
    const open = async () => {
      await p.js(`document.querySelector('[aria-label="Toggle navigation"]')?.click()`);
      assert.ok(await p.until(`!!${button("Search")}`), "the menu has Search");
      await press(button("Search"));
      assert.ok(await p.until(`document.activeElement?.type === "search"`), "ready to type");
    };
    /** Whether the message is in the clear part of the screen. */
    const inView = (id) => `(() => { const el = document.querySelector('[data-msg="${id}"]'); if (!el) return false; const b = el.getBoundingClientRect(); return b.top > 40 && b.bottom < innerHeight - 100; })()`;
    await p.go(null);
    assert.ok(await p.until(`!!document.querySelector("[data-msg]")`));

    await t.test("a message far older than the ones on the phone", async () => {
      assert.equal(await p.js(`!!document.querySelector('[data-msg="${old}"]')`), false);
      await open();
      await type("spare ke");
      assert.ok(await p.until(`document.querySelectorAll("[data-hit]").length === 1`), "one result");
      assert.equal(await p.js(`[...document.querySelectorAll("[data-hit] mark")].map((m) => m.textContent).join()`), "spare,ke");
      await press(`document.querySelector("[data-hit]")`);
      assert.ok(await p.until(inView(old), 15_000), "the chat is at that message");
      await wait(2700);
      assert.ok(await p.js(inView(old)), "and stays there");
      assert.equal(await p.js(`!!document.querySelector('[role="dialog"][aria-label="Search"]')`), false);
    });

    await t.test("going to the newest right after a jump is not pulled back", async () => {
      await open();
      await type("spare key");
      assert.ok(await p.until(`!!document.querySelector("[data-hit]")`));
      await press(`document.querySelector("[data-hit]")`);
      assert.ok(await p.until(inView(old), 15_000));
      const list = `document.querySelector("[data-msg]").parentElement.parentElement`;
      // The same step that sending takes.
      assert.ok(await p.until(`${button("Scroll to latest")} && !${button("Scroll to latest")}.disabled`));
      await press(button("Scroll to latest"));
      await wait(1200);
      await p.js(`(() => { const d = document.createElement("div"); d.style.height = "300px"; ${list}.firstElementChild.append(d); return true; })()`);
      await wait(400);
      assert.ok(await p.js(`(() => { const l = ${list}; return l.scrollHeight - l.scrollTop - l.clientHeight < 400 && !l.querySelector('[data-msg="${old}"]'); })()`), "still at the end");
    });

    await t.test("a message in another channel, above that channel's New line", async () => {
      await open();
      await type("tulips");
      assert.ok(await p.until(`!!document.querySelector('[data-hit="${garden}"]') && document.querySelector("[data-hit]").textContent.includes("#garden")`));
      await press(`document.querySelector("[data-hit]")`);
      assert.ok(await p.until(inView(garden)));
      await wait(2700);
      assert.ok(await p.js(inView(garden)));
    });

    await t.test("channels by name, nothing found, and no connection", async () => {
      await open();
      await type("gard");
      assert.ok(await p.until(`[...document.querySelectorAll('[aria-label="Search"] button')].some((b) => b.textContent === "gardenChannel")`));
      await press(button("Clear"));
      await type("zebra");
      assert.ok(await p.until(`document.querySelector('[aria-label="Search"] [role="status"]').textContent.includes("Nothing found")`));
      p.setHold((url) => url.startsWith("/api/search") && "fail");
      await type("s");
      assert.ok(await p.until(`document.querySelector('[aria-label="Search"] [role="status"]').textContent.includes("can't be reached")`));
      p.setHold(null);
      await press(button("Try again"));
      assert.ok(await p.until(`document.querySelector('[aria-label="Search"] [role="status"]').textContent.includes("Nothing found")`));
      await press(button("Cancel"));
      assert.ok(await p.until(`!document.querySelector('[role="dialog"][aria-label="Search"]')`));
    });
  });
});
