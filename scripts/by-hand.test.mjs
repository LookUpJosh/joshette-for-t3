// What the user does by hand, on a phone-sized screen against the real server: change or delete a task, edit a
// document, send to a T3 session. Nothing is lost or repeated when a step fails, and the screen says why.
import test from "node:test";
import assert from "node:assert/strict";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const typeInto = (sel, text) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus();
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); return true; })()`;
const tap = (label, within = "document") => `(() => { const b = [...${within}.querySelectorAll("button")].find((b) => b.getClientRects().length && (b.getAttribute("aria-label") === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)})); b?.click(); return Boolean(b); })()`;
const shows = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
/** A task's row opens to its details, where Edit and Delete are. */
/** Tasks without a due date are folded away until this is tapped. */
const openUndated = `(() => { const b = [...document.querySelectorAll("[data-tasks-page] button")].find((b) => b.textContent.includes("To do without a due date")); if (b && b.getAttribute("aria-expanded") !== "true") b.click(); return Boolean(b); })()`;
const openTask = (title) => `(() => { const b = [...document.querySelectorAll(".zt-main")].find((b) => b.textContent.includes(${JSON.stringify(title)})); if (b && b.getAttribute("aria-expanded") !== "true") b.click(); return Boolean(b); })()`;
const alertSays = (text) => `[...document.querySelectorAll('[role="alert"]')].some((a) => a.textContent.includes(${JSON.stringify(text)}))`;

test("done by hand, on the phone", { skip: !browser && "no Edge or Chrome", timeout: 240_000 }, async (t) => {
  const ids = {};
  const z = await zeus(t, (store) => {
    ids.task = store.addLoop({ title: "Send the invoice", notes: "To the printer", priority: "normal", owner: "zeus", dueAt: "Friday", status: "open", channelId: "everything" }).id;
    store.addLoop({ title: "Water the plants", priority: "normal", owner: "user", status: "open", channelId: "everything" });
    ids.doc = store.createArtifact({ title: "Trip plan", type: "doc", content: "Leave at nine.", pinnedToSidebar: false }).id;
    store.getState().messagesByChannel.everything = []; // the welcome is newer than what follows
    for (let i = 0; i < 700; i++) { const m = store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `Older ${i}. ${"Some words here, enough for a line or two on a phone. ".repeat(i % 7)}`, createdAt: new Date(Date.now() - (800 - i) * 60_000).toISOString() }); if (i === 80) ids.old = m.id, ids.at = m.createdAt; }
    store.addMessage({ channelId: "everything", role: "user", source: "chat", content: "About this", quotes: [{ text: "Older 80.", by: "user", messageId: ids.old, at: ids.at }] });
    const last = store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Hello." });
    store.setLastRead("everything", last.id);
  });
  const api = async (url, method = "GET", body) => {
    const r = await fetch(z.site + url, { method, headers: { cookie: z.cookie, origin: z.site, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const task = async (id = ids.task) => (await api("/api/snapshot")).loops.find((l) => l.id === id);
  const doc = async () => (await api(`/api/artifacts/${ids.doc}`)).artifact;
  const p = await phone(z), { js, until } = p;
  const see = async (expr, why, ms) => assert.ok(await until(`Boolean(${expr})`, ms), `${why ?? expr}\n${await js("document.body.innerText.slice(0, 1500)")}`);
  const open = async (hold, at) => { await p.go(hold, at); await see(`document.querySelector("textarea")`, "the app opens", 20_000); };

  await t.test("the server says no instead of cutting text or making two of the same task", async () => {
    const clash = await api(`/api/loops/${ids.task}`, "PATCH", { title: " water the PLANTS " });
    assert.equal(clash.status, 400); assert.match(clash.error, /already on your list/);
    const long = await api(`/api/loops/${ids.task}`, "PATCH", { notes: "n".repeat(801) });
    assert.equal(long.status, 400); assert.match(long.error, /800/);
    const same = await task(); assert.equal(same.title, "Send the invoice"); assert.equal(same.notes, "To the printer");
    assert.equal((await api(`/api/loops/${ids.task}`, "PATCH", { title: "Send the Invoice" })).status, 200, "its own name in other letters is fine");
    assert.equal((await api(`/api/loops/${ids.task}`, "PATCH", { title: "Send the invoice" })).status, 200);
  });

  await t.test("a task: every field, a failed save, clearing the date, and a question before it goes", async () => {
    await open(null);
    assert.ok(await js(tap("Tasks"))); await see(openTask("Send the invoice")); await see(tap("Edit Send the invoice"));
    await see(`document.querySelector('form[aria-label="Edit Send the invoice"]')`);
    const f = `form[aria-label="Edit Send the invoice"]`;
    assert.equal(await js(`Math.min(...[...document.querySelectorAll('${f} input, ${f} textarea, ${f} select')].map((e) => parseFloat(getComputedStyle(e).fontSize)))`), 16, "iPhone zooms in on anything smaller");
    await js(typeInto(`${f} input`, "Send the final invoice")); await js(typeInto(`${f} textarea`, "To the accountant"));
    await js(typeInto(`${f} select`, "high"));
    await js(typeInto(`${f} label:last-of-type select`, (await js(`document.querySelectorAll('${f} select')[0].value`)))); // stays as it is
    await js(`(() => { const s = document.querySelectorAll('${f} select')[1]; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "user"); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    assert.ok(await js(tap("Clear due date")));

    // Away to another screen and back: still being edited, nothing saved.
    assert.ok(await js(tap("Chat"))); await wait(200); await js(tap("Tasks"));
    await see(`document.querySelector('${f} input')?.value === "Send the final invoice"`, "the edit is still there after another screen");
    assert.equal((await task()).title, "Send the invoice");

    p.setHold((url, r) => (r.method === "PATCH" ? { status: 500, body: { error: "The disk is full." } } : null));
    assert.ok(await js(tap("Save"))); await see(alertSays("Not saved. The disk is full."));
    assert.equal(await js(`document.querySelector('${f} input').value`), "Send the final invoice");
    p.setHold(null);
    assert.ok(await js(tap("Save"))); await see(`!document.querySelector('${f}') && ${shows("Send the final invoice")}`, "saved and closed");
    const now = await task();
    assert.deepEqual([now.title, now.notes, now.priority, now.owner, now.dueAt], ["Send the final invoice", "To the accountant", "high", "user", undefined]);

    await see(openTask("Send the final invoice"));
    assert.ok(await js(tap("Delete Send the final invoice"))); await see(shows("Delete this task?"));
    assert.ok(await task(), "not gone at the first tap");
    assert.ok(await js(tap("Keep it"))); await see(`!${shows("Delete this task?")}`); assert.ok(await task());
    await js(tap("Delete Send the final invoice")); await see(tap("Delete", `document.querySelector('[role="alertdialog"]')`));
    await see(`!${shows("Send the final invoice")}`); assert.equal(await task(), undefined);
  });

  await t.test("a document in Make: a look saves nothing, a failed save keeps the text, a change by Zeus is not written over", async () => {
    await open(null);
    assert.ok(await js(tap("Make")));
    await see(`[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Trip plan") && (b.click(), true))`);
    await see(tap("Edit")); const box = 'textarea[aria-label="Document text"]'; await see(`document.querySelector('${box}')`);
    const before = (await doc()).updatedAt;
    await js(`document.querySelector('${box}').focus()`); await js(`document.querySelector('${box}').blur()`); await wait(300);
    assert.equal((await doc()).updatedAt, before, "only looking changes nothing");

    p.setHold((url, r) => (r.method === "PATCH" ? { status: 500, body: { error: "The disk is full." } } : null));
    await js(typeInto(box, "Leave at ten.")); await js(`document.querySelector('${box}').blur()`);
    await see(alertSays("Not saved. Your text is still here. The disk is full."));
    p.setHold(null);
    await open(null); // a reload
    await js(tap("Make"));
    await see(`[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Trip plan") && (b.click(), true))`);
    await see(tap("Edit")); await see(`document.querySelector('${box}')?.value === "Leave at ten."`, "the text is still there after a reload");

    await api(`/api/artifacts/${ids.doc}`, "PATCH", { content: "Leave at noon." }); await api("/api/connection/local", "POST", {});
    await see(alertSays("This changed while you were editing"));
    await js(`document.querySelector('${box}').focus()`); await js(`document.querySelector('${box}').blur()`); await wait(300);
    assert.equal((await doc()).content, "Leave at noon.", "not written over without asking");
    assert.ok(await js(tap("Save mine"))); await see(`!${alertSays("This changed while")}`);
    for (let i = 0; i < 40 && (await doc()).content !== "Leave at ten."; i++) await wait(50);
    assert.equal((await doc()).content, "Leave at ten.");
  });

  await t.test("a session: sent once, long messages whole, a failure gives the words back and says why", async () => {
    const said = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, position: i + 40, role: i % 2 ? "assistant" : "user", type: i % 2 ? "assistant_message" : "user_message", text: `Line ${i}` }));
    let items = said(150), total = 190, send = "ok", down = false, sends = 0;
    items[149].text = "Long. " + "word ".repeat(3000) + "THE END";
    const answer = (url, r) => {
      if (url.startsWith("/api/t3/threads/abc/send")) {
        sends++;
        if (send !== "ok") return { status: 400, body: { error: send } };
        // T3 still gives the newest 150, so the count stays the same.
        const text = JSON.parse(r.postData).message; items = [...items.slice(1), { id: `n${sends}`, position: 190 + sends, role: "user", type: "user_message", text }]; total++;
        return { status: 200, body: { result: {} } };
      }
      if (url.startsWith("/api/t3/threads/abc")) return down ? { status: 400, body: { error: "T3 Code isn't answering right now." } }
        : { status: 200, body: { thread: { threadId: "abc", title: "Printer driver", status: "idle", projectId: "p" }, items, totalItems: total, runs: [], pendingRequests: [] } };
      return null;
    };
    await open(answer, "/?session=abc"); await see(shows("THE END"), "a long message is shown to its end"); await see(shows("40 earlier messages not shown here"));
    const box = "textarea", count = (text) => `document.body.innerText.split(${JSON.stringify(text)}).length - 1`;
    await js(typeInto(box, "Try the other port")); await see(tap("Send") + ` || ` + tap("Send to T3 session") + ` || (document.querySelector("textarea").form?.requestSubmit(), true)`);
    await see(`${count("Try the other port")} >= 1`); await wait(2500);
    assert.equal(await js(count("Try the other port")), 1, "once, also when the list was already full"); assert.equal(sends, 1);

    send = "The session is gone."; await js(typeInto(box, "And then restart"));
    await js(`document.querySelector("textarea").form.requestSubmit()`); await see(shows("Not sent. The session is gone."));
    assert.equal(await js(`document.querySelector("textarea").value`), "And then restart");
    await wait(6500); assert.ok(await js(shows("Not sent. The session is gone.")), "a refresh does not take the reason away");

    // Once it is sent, the old reason is gone.
    send = "ok"; await js(`document.querySelector("textarea").form.requestSubmit()`); await see(`!${shows("Not sent.")}`);
    down = true; await see(shows("T3 Code isn't answering right now."), "says T3 does not answer", 12_000);
    assert.ok(await js(shows("THE END")), "the conversation stays while T3 does not answer");
  });

  await t.test("a session: the second tap on Send does not stop what it started, and nothing too long is cut", async () => {
    let status = "idle", stops = 0, sent = [];
    await open((url, r) => {
      if (url.includes("/send")) { status = "running"; sent.push(JSON.parse(r.postData).message); return { status: 200, body: { result: {} } }; }
      if (url.includes("/interrupt")) { stops++; return { status: 200, body: {} }; }
      if (url.startsWith("/api/t3/threads/abc")) return { status: 200, body: { thread: { threadId: "abc", title: "Printer driver", status, projectId: "p" }, items: [{ id: "a", position: 0, role: "assistant", type: "assistant_message", text: "Ready." }], totalItems: 1, runs: [], pendingRequests: [] } };
      return null;
    }, "/?session=abc");
    await see(shows("Ready.")); await js(typeInto("textarea", "Go on"));
    // The finger does not know that the button under it has changed.
    const place = `(() => { const r = [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Send").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`;
    const [x, y] = await js(place), press = `document.elementFromPoint(${x}, ${y})?.closest("button")?.click()`;
    // By the page's own clock: on a busy PC a tap could else come more than the guarded second later, which is a real Stop.
    const taps = await js(`(async () => { const from = Date.now(); let n = 1; ${press}; for (const gap of [80, 150, 200, 200]) { await new Promise((r) => setTimeout(r, gap)); if (Date.now() - from < 900) { ${press}; n++; } } return n; })()`);
    assert.ok(taps > 1);
    await wait(300); assert.deepEqual([sent, stops], [["Go on"], 0]);

    const long = await api("/api/t3/threads/abc/send", "POST", { message: "x".repeat(64_001) });
    assert.equal(long.status, 400); assert.match(long.error, /64,001 characters/);
  });

  await t.test("a quote stays with its text: other screens, a reload, another chat, a failed send", async () => {
    await open(null); await see(shows("Hello."));
    const mark = `(() => { const el = [...document.querySelectorAll('[data-cite][data-cite-by="assistant"]')].at(-1), r = document.createRange(); r.selectNodeContents(el); getSelection().removeAllRanges(); getSelection().addRange(r); return true; })()`;
    const drafts = `document.querySelectorAll(".duet-quote-draft").length`;
    await js(mark); await see(tap("Cite")); await see(`${drafts} === 1`); await js(typeInto("textarea", "Yes, that"));
    await js(tap("Tasks")); await wait(200); await js(tap("Chat")); await see(`${drafts} === 1`, "still there after another screen");
    await open(null); await see(`${drafts} === 1 && document.querySelector("textarea").value === "Yes, that"`, "and after a reload");
    const other = (name) => `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)})); b?.click(); return Boolean(b); })()`;
    await js(other("pr-watch")); await see(`document.querySelector("textarea").value === ""`); assert.equal(await js(drafts), 0, "not in another chat");
    await js(other("Everything")); await see(`${drafts} === 1`);
  });

  await t.test("a quote of a much older message is found, and the chat stays there", async () => {
    await open(null); await see(`document.querySelector(".duet-sent-quotes button")`);
    await wait(1200);
    // Pages of history take a moment each, and the chat may scroll while they come in.
    p.setHold((url) => { if (url.includes("/older")) setTimeout(p.release, 1700); return url.includes("/older"); });
    await js(`document.querySelector(".duet-sent-quotes button").click()`);
    const there = `(() => { const el = document.querySelector('[data-msg="${ids.old}"]'), r = el?.getBoundingClientRect(); return Boolean(r && r.bottom > 0 && r.top < innerHeight); })()`;
    await see(there, "at the old message", 25_000); await wait(2500); assert.ok(await js(there), "and it stays"); p.setHold(null);
  });

  await t.test("a save from a phone that missed a change is refused; words typed during a save are not lost", async () => {
    const old = (await doc()).updatedAt; await api(`/api/artifacts/${ids.doc}`, "PATCH", { content: "By Zeus." });
    const late = await api(`/api/artifacts/${ids.doc}`, "PATCH", { content: "Mine.", base: old });
    assert.equal(late.status, 400); assert.match(late.error, /has changed/); assert.equal((await doc()).content, "By Zeus.");
    assert.equal((await api(`/api/artifacts/${ids.doc}`, "PATCH", { content: "Mine.", base: (await doc()).updatedAt })).status, 200);

    const long = "https://example.com/" + "a".repeat(170);
    const { loop } = await api("/api/loops", "POST", { title: long }); await api(`/api/loops/${loop.id}`, "PATCH", { notes: "n".repeat(700), dueAt: "d".repeat(80) });
    await open(null); await js(tap("Tasks")); await see(openUndated); await see(openTask(long)); await see(tap(`Edit ${long}`));
    let wide = `Math.max(...[...document.querySelectorAll("main *")].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().right))`;
    p.setHold((url, r) => r.method === "PATCH"); await js(typeInto("form textarea", "Short"));
    await js(tap("Save")); await see(tap("Saving…")); assert.ok(await js(`document.querySelector("form textarea").matches(":disabled")`));
    p.setHold(null); p.release(); await see(`!document.querySelector("form textarea")`);
    assert.ok((await js(wide)) <= 376, `nothing sticks out to the right: ${await js(wide)}`);

    await api(`/api/loops/${loop.id}`, "PATCH", { status: "done" }); await api("/api/loops", "POST", { title: long });
    const again = await api(`/api/loops/${loop.id}`, "PATCH", { status: "open" }); assert.equal(again.status, 400); assert.match(again.error, /already an open task/);
  });

  await t.test("a session on a slow line still shows: a refresh does not throw the one before it away", async () => {
    let asked = 0;
    await open((url) => { if (!url.startsWith("/api/t3/threads/slow")) return null; asked++; return true; }, "/?session=slow");
    await wait(13_500); assert.ok(asked <= 2, `asked ${asked} times without an answer`);
    p.setHold(null); p.release();
  });

  await t.test("a message sent without a connection stays in view, says it waits, and goes out once when it is back", async () => {
    await open(null); await see(shows("Hello."));
    let tries = 0; const words = "Order more seeds", taken = [];
    p.setHold((url, r) => r.method === "POST" && url === "/api/chat" && ++tries && "fail");
    await js(typeInto("textarea", words)); await js(tap("Send"));
    const inView = `(() => { const el = [...document.querySelectorAll(".duet-user-bubble")].filter((e) => e.textContent === ${JSON.stringify(words)}), r = el[0]?.getBoundingClientRect(), bar = document.querySelector("textarea").getBoundingClientRect(); return el.length === 1 && r.top > 0 && r.bottom <= bar.top; })()`;
    await see(`${inView} && ${shows("Waiting for the connection")}`, "in view and waiting", 3000);
    // Another screen and back, and past the point where it used to give up.
    await js(tap("Tasks")); await wait(300); await js(tap("Chat")); await wait(12_000);
    await see(`${inView} && ${shows("Waiting for the connection")}`, "still"); assert.ok(tries >= 5, String(tries));
    // This Zeus has no T3 and would refuse it, so the test answers.
    p.setHold((url, r) => (r.method === "POST" && url === "/api/chat" ? (taken.push(JSON.parse(r.postData).clientId), { status: 200, body: { accepted: true } }) : null));
    await js(`window.dispatchEvent(new Event("online"))`);
    await see(`!${shows("Waiting for the connection")} && document.querySelector("textarea").value === ""`, "taken at once when the connection is back", 2000);
    await wait(1500); assert.equal(taken.length, 1);
    // An ordinary one never shows it.
    await js(`window.saw = 0; new MutationObserver(() => { if (document.body.innerText.includes("Waiting for the connection")) window.saw++; }).observe(document.body, { subtree: true, childList: true })`);
    await js(typeInto("textarea", "And soil")); await js(tap("Send")); await wait(1500); assert.equal(await js("window.saw"), 0);
  });

  await t.test("closed right after a send: words that arrived do not come back in the box, others do", async () => {
    const box = `document.querySelector("textarea").value`, arrived = "Prune the roses";
    let sent;
    await open((url, r) => (r.method === "POST" && url === "/api/chat" ? (sent = JSON.parse(r.postData), true) : null)); await see(shows("Hello."));
    await js(typeInto("textarea", arrived)); await js(tap("Send")); await see(`${box} === ""`); await wait(300);
    assert.equal(sent.content, arrived);
    await open(null); await see(`${box} === ${JSON.stringify(arrived)}`, "not known to have arrived: kept");
    await js(typeInto("textarea", "")); await wait(200);
    p.setHold((url, r) => (r.method === "POST" && url === "/api/chat" ? (sent = JSON.parse(r.postData), true) : null));
    await js(typeInto("textarea", arrived)); await js(tap("Send")); await see(`${box} === ""`); await wait(300);
    const snap = await api("/api/snapshot");
    snap.messagesByChannel.everything.push({ id: "msg_arrived", channelId: "everything", role: "user", source: "chat", content: arrived, clientId: sent.clientId, createdAt: new Date().toISOString() });
    await open((url) => (url.startsWith("/api/snapshot") ? { status: 200, body: snap } : url.startsWith("/api/stream") || url.startsWith("/api/events") ? true : null));
    await see(shows(arrived)); await wait(300);
    assert.equal(await js(box), "", "Zeus has it");
    p.setHold(null);
  });

  await t.test("without a connection messages wait in line: Send works in the same chat and in others, and the order holds", async () => {
    const box = `document.querySelector("textarea").value`, chat = `(() => { const l = document.querySelectorAll(".duet-user-bubble"); return JSON.stringify([...l].slice(-3).map((e) => e.textContent)); })()`;
    const go = (name) => `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)})); b?.click(); return Boolean(b); })()`;
    const say = async (words) => { await js(typeInto("textarea", words)); await see(`[...document.querySelectorAll('button[aria-label="Send"]')].some((b) => !b.disabled)`, `Send is on for ${words}`, 2000); await js(tap("Send")); await see(`${box} === ""`, "taken", 1000); };
    const isChat = (url, r) => r.method === "POST" && url === "/api/chat", ok = { status: 200, body: { accepted: true } };
    let tried = [], taken = [], lost = 0;
    const offline = (url, r) => (isChat(url, r) && tried.push(JSON.parse(r.postData).content) ? "fail" : null);
    const online = (url, r) => { if (!isChat(url, r)) return null; const m = JSON.parse(r.postData);
      // The answer to one of them gets lost: it is asked again, under the same id.
      taken.push(m); return m.content === "Second" && !lost++ ? "fail" : ok; };
    const back = `window.dispatchEvent(new Event("online"))`;
    await open(offline); await see(shows("Hello."));
    await say("First"); await say("Second"); await say("Third");
    await see(`${chat} === '["First","Second","Third"]'`, "all three in view, in order", 3000);
    await js(go("pr-watch")); await see(`${box} === ""`); await say("Elsewhere"); await wait(600);
    assert.deepEqual([...new Set(tried)].sort(), ["Elsewhere", "First"], "what is behind another one is not tried before it");
    p.setHold(online); await js(back); await wait(1500);
    const here = taken.filter((m) => m.channelId === "everything");
    assert.deepEqual(here.map((m) => m.content), ["First", "Second", "Second", "Third"]); assert.equal(here[1].clientId, here[2].clientId);
    assert.equal(taken.filter((m) => m.content === "Elsewhere").length, 1);
    await js(go("Everything")); await see(`!${shows("Waiting for the connection")}`); assert.equal(await js(box), "");

    // The page closes meanwhile: all of it is in the box again, in order. What Zeus has got does not come back.
    await open(offline); await see(shows("Hello.")); await say("One"); await say("Two"); await js(typeInto("textarea", "Typed since")); await wait(200);
    await open(null); await see(`${box} === "One\\nTwo\\nTyped since"`, "after a reload"); await js(typeInto("textarea", "")); await wait(200);

    // The first is refused: those behind it would arrive without it, so all come back, ahead of what was typed since.
    tried = []; p.setHold(offline); await say("One"); await say("Two"); await js(typeInto("textarea", "Typed since")); await wait(200);
    taken = []; p.setHold((url, r) => (isChat(url, r) && taken.push(1) ? { status: 400, body: { error: "The disk is full." } } : null)); await js(back);
    await see(`${box} === "One\\nTwo\\nTyped since"`, "back in order", 3000); assert.equal(taken.length, 1, "the second was not sent alone"); assert.ok(await js(shows("The disk is full.")));
    await see(`!${shows("Waiting for the connection")}`); await wait(200);
    assert.equal(await js(`JSON.parse(localStorage.getItem("zeus-drafts")).everything.sending?.length ?? 0`), 0);
    // And the line is free again.
    taken = []; p.setHold(online); await js(typeInto("textarea", "")); await say("After that"); await wait(300); assert.deepEqual(taken.map((m) => m.content), ["After that"]);
    p.setHold(null);
  });

  await t.test("half-filled forms outlive a reload, and notes Zeus changed meanwhile are not written over unseen", async () => {
    const { loop } = await api("/api/loops", "POST", { title: "Clean the gutters", notes: "Ladder first" });
    const f = `form[aria-label="Edit Clean the gutters"]`;
    // A task opens on a tap; Edit is inside it.
    await open(null); await js(tap("Tasks")); await see(openUndated); await see(tap("Clean the gutters")); await see(tap("Edit Clean the gutters")); await see(`document.querySelector('${f}')`);
    await js(typeInto(`${f} textarea`, "Mine\nin two lines")); await wait(200);
    await open(null); await js(tap("Tasks")); await see(`document.querySelector('${f} textarea')?.value === "Mine\\nin two lines"`, "after a reload");
    await api(`/api/loops/${loop.id}`, "PATCH", { notes: "Zeus was here" });
    await open(null); await js(tap("Tasks")); await see(`document.querySelector('${f}')`);
    await js(tap("Save")); await see(alertSays("changed meanwhile to “Zeus was here”")); assert.equal((await task(loop.id)).notes, "Zeus was here");
    await js(tap("Save")); await see(`!document.querySelector('${f}')`); assert.equal((await task(loop.id)).notes, "Mine\nin two lines");
    await see(tap("Clean the gutters")); await see(shows("Mine\nin two lines"), "the lines stay apart");
  });

  await t.test("a photo in the message box is still there after a reload", async () => {
    await open(null);
    await js(`(() => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0))], "shed.png", { type: "image/png" }));
      const i = [...document.querySelectorAll("input[type=file]")].find((i) => !i.capture); i.files = d.files; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await see(`JSON.parse(localStorage.getItem("zeus-drafts") ?? "{}")["files:everything"]`, "Zeus has it");
    await open(null); await see(`document.querySelector('img[alt="shed.png"]')?.naturalWidth`, "after a reload");
    assert.ok(await js(tap("Remove shed.png")));
  });

  await t.test("Add a routine shows its form", async () => {
    // The form is behind "Manage schedules", under the Scheduled list.
    await open(null); await js(tap("Tasks")); await see(tap("Manage schedules"));
    await see(tap("Add a routine")); await wait(400);
    const box = await js(`(() => { const f = [...document.querySelectorAll("form")].find((f) => /schedule/i.test(f.innerText) || f.querySelector("textarea")), r = f.getBoundingClientRect(); return [r.top, r.bottom]; })()`);
    assert.ok(box[0] >= 0 && box[0] < 500, JSON.stringify(box));
  });

  await t.test("the screen that says Zeus cannot be reached goes away by itself", async () => {
    await p.go((url) => (url.startsWith("/api/") ? "fail" : null)); await see(shows("Zeus Daemon Unreachable"), undefined, 15_000);
    p.setHold(null); await see(`document.querySelector("textarea")`, "back without a tap", 8000);
  });

  await t.test("no field anywhere is small enough for an iPhone to zoom in on", async () => {
    await p.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await open(null); assert.ok(await js(`matchMedia("(pointer: coarse)").matches`), "a touch screen");
    const small = `[...document.querySelectorAll("input:not([type=checkbox]):not([type=file]), textarea, select")].filter((e) => e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => (e.placeholder || e.type) + " " + getComputedStyle(e).fontSize)`;
    const look = async (where) => assert.deepEqual(await js(small), [], where);
    await look("the chat");
    assert.ok(await js(tap("Tasks"))); await see(`document.querySelector('button[aria-label="Add a task"]')`); await js(`document.querySelector('button[aria-label="Add a task"]').click()`); await see(`document.querySelector('form[aria-label="Add a task"] input')`); await look("tasks, with the form for a new one");
    await see(openUndated); await see(`document.querySelector(".zt-main")`);
    assert.ok(await js(`(() => { const row = document.querySelector(".zt-main"); row?.click(); return Boolean(row); })()`), "a task to open"); await see(`document.querySelector('button[aria-label^="Edit "]')`);
    assert.ok(await js(`(() => { const b = document.querySelector('button[aria-label^="Edit "]'); b?.click(); return Boolean(b); })()`)); await see(`document.querySelector("form textarea")`); await look("a task being edited"); await js(tap("Cancel"));
    assert.ok(await js(tap("Open settings")));
    for (const tab of ["Connection", "Calendar", "Zeus's model", "Rules", "Alerts & briefs", "What Zeus knows"]) { await see(tap(tab), tab); await wait(200); await look(tab); }
    await open(null); await js(`document.querySelector('[aria-label="Toggle navigation"]')?.click()`); await see(tap("Search")); await see(`document.querySelector('input[type="search"]')`); await look("search");
    await js(typeInto('input[type="search"]', "Trip plan"));
    await see(`[...document.querySelectorAll('[aria-label="Search"] button')].some((b) => b.textContent.includes("Trip plan") && (b.click(), true))`);
    await see(tap("Edit")); await see(`document.querySelector(".duet-doc-edit")`); await look("a document being edited");
  });

  await t.test("Escape closes the panel on top, and only that one", async () => {
    await open(null);
    const esc = `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), true`;
    assert.ok(await js(tap("Sessions on your computer"))); await wait(300);
    const pressed = `document.querySelector('[aria-label="Sessions on your computer"]')?.getAttribute("aria-expanded")`;
    assert.equal(await js(pressed), "true"); await js(esc); await wait(300);
    assert.equal(await js(pressed), "false", "the panel closed");
  });
});
