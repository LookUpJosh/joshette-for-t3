// What the user typed, picked or attached stays theirs until it has arrived.
import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";

test("messages, files, answers and edits on the phone", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async t => {
  const run = await callPage(t);
  const it = (name, code, check) => t.test(name, async () => check(await run(helpers + code)));
  const helpers = `
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const type = (words, el = document.querySelector("textarea.duet-composer-input")) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, words); el.dispatchEvent(new Event("input", { bubbles: true })); return wait(100); };
    const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(250); };
    const go = async name => { [...document.querySelectorAll("aside button, nav button, button")].find(b => b.innerText.trim().startsWith(name)).click(); await wait(300); };
    const attach = async name => { const d = new DataTransfer(); d.items.add(new File(["abc"], name, { type: "image/png" })); const input = [...document.querySelectorAll("input[type=file]")].find(i => !i.capture); input.files = d.files; input.dispatchEvent(new Event("change", { bubbles: true })); await wait(300); };
    const pictures = name => document.querySelectorAll('img[alt="' + name + '"]').length, has = text => document.body.innerText.includes(text);
    const stored = { id: "u1", type: "image", name: "beans.png", mimeType: "image/png", sizeBytes: 3, url: "data:," };
    const bodies = []; z.chat = body => { bodies.push(body); }; let up = false; z.answer = at => at === "/api/uploads" ? (up ? reply(stored) : reply({ error: "Disk full" }, 400)) : null;
    const thread = (id, title) => ({ threadId: id, title, status: "idle", projectId: null });
  `;

  await it("a photo that did not upload is not left out in silence: nothing goes, and the next Send takes it along", `
    await attach("beans.png"); await type("Look at this"); z.tap("Send"); await wait(500);
    const first = [bodies.length, document.querySelector("textarea.duet-composer-input").value, has("“beans.png” could not be uploaded, so nothing was sent")];
    up = true; z.tap("Send"); await z.need("sent", () => bodies.length);
    return { first, then: [bodies[0].content, bodies[0].attachments?.length] };`,
  (r) => assert.deepEqual(r, { first: [0, "Look at this", true], then: ["Look at this", 1] }));

  await it("a message still waiting in one chat does not hold up another", `let first; z.chat = body => { bodies.push(body); return bodies.length === 1 ? new Promise(r => { first = r; }) : undefined; };
    await type("Waits"); z.tap("Send"); await wait(150); await go("pr-watch"); await type("Goes on"); z.tap("Send"); await wait(300); first(); await wait(100);
    return bodies.map(b => b.content);`,
  (r) => assert.deepEqual(r, ["Waits", "Goes on"]));

  await it("a call takes the waiting photo along, whatever screen is open", `up = true; await attach("beans.png"); await z.call(); await nav("Tasks");
    await z.ask("What do you see here"); return bodies[0].attachments?.map(a => a.id);`,
  (r) => assert.deepEqual(r, ["u1"]));

  await it("a message to a session whose answer got lost is asked again under the same name, and shows no error", `
    z.show({ t3: { ...z.snap.t3, threads: [thread("garden", "Garden work")] } }); const sends = []; const real = z.answer;
    z.answer = (at, body) => { if (at.endsWith("/send")) { sends.push(body); if (sends.length === 1) throw new TypeError("Failed to fetch"); return reply({ result: {} }); } if (at.includes("/threads/garden")) return reply({ thread: thread("garden", "Garden work"), items: [], pendingRequests: [], totalItems: 0 }); return real(at); };
    await nav("Tasks"); await go("Garden work"); const box = document.querySelector("textarea"); await type("Water the beans", box); z.tap("Send"); await z.need("twice", () => sends.length === 2); await wait(300);
    return { same: sends[0].id === sends[1].id && sends[0].id.length > 7, again: sends.map(s => s.again), left: box.value, alert: z.alert() };`,
  (r) => assert.deepEqual(r, { same: true, again: [false, true], left: "", alert: "" }));

  await it("an answer half typed when the question is answered elsewhere is still there to read", `
    const card = { id: "q1", kind: "t3_question", title: "Garden asks", body: "", status: "pending", threadId: "garden", requestId: "r1", createdAt: new Date().toISOString(), questions: [{ id: "a", question: "Which bed first?" }] };
    z.put({ id: "m1", role: "assistant", source: "chat", content: "", cards: [card] }); await wait(200);
    await type("The one by the door", document.querySelector('textarea[aria-label="Which bed first?"]'));
    z.put({ id: "m1", cards: [{ ...card, status: "resolved", body: "Answered in T3." }] }); await wait(200); return has("The one by the door");`,
  (r) => assert.equal(r, true));

  await it("a task deleted while it is being changed: the text stays, and can be added again", `
    const task = { id: "t1", title: "Paint the shed", notes: "", priority: "normal", owner: "user", status: "open", channelId: "everything", createdAt: "x", updatedAt: "x" };
    z.show({ loops: [task] }); await nav("Tasks"); document.querySelector('[data-task="t1"] .zt-main').click(); await wait(150); z.tap("Edit Paint the shed"); await wait(150); await type("Blue, two coats", document.querySelector('form[aria-label="Edit Paint the shed"] textarea'));
    z.show({ loops: [] }); await wait(200); const kept = has("“Paint the shed” was deleted while you were changing it") && has("Blue, two coats");
    let added; const real = z.answer; z.answer = (at, body) => { if (at === "/api/loops") { added = body; return reply({ snapshot: z.snap }); } return real(at); };
    [...document.querySelectorAll("button")].find(b => b.innerText === "Add it again").click(); await wait(300); return { kept, title: added.title, notes: added.notes, gone: !has("Blue, two coats") };`,
  (r) => assert.deepEqual(r, { kept: true, title: "Paint the shed", notes: "Blue, two coats", gone: true }));

  await it("Tasks: a schedule says when it runs, and a long list of sessions can be opened out", `
    z.show({ t3: { ...z.snap.t3, threads: Array.from({ length: 12 }, (_, i) => thread("s" + i, "Session number " + i + ".")), scheduledTasks: [{ id: "x", title: "Watering", prompt: "Water", schedule: { type: "fixed_time", timeOfDay: "09:05", weekdays: [1, 2, 3, 4, 5] } }] } });
    // Routines and sessions each stand behind their own row of the Tasks page.
    const row = word => [...document.querySelectorAll("button.zt-link")].find(b => b.innerText.includes(word)), back = () => document.querySelector("button.zt-back").click();
    await nav("Tasks"); row("routine").click(); await wait(200); const when = has("Every weekday at 09:05"); back(); await wait(200); row("session").click(); await wait(200);
    const main = () => (document.body.innerText.match(/Session number 11\\./g) ?? []).length; const before = main(); [...document.querySelectorAll("button")].find(b => b.innerText === "Show all 12").click(); await wait(200);
    return { when, more: main() > before };`,
  (r) => assert.deepEqual(r, { when: true, more: true }));

  await it("a message to a session that arrived after all leaves the box again, and is never sent under a new name", `
    const items = [], sends = []; z.show({ t3: { ...z.snap.t3, threads: [thread("garden", "Garden work")] } });
    z.answer = (at, body) => { if (at.endsWith("/send")) { sends.push(body); return reply({ error: "T3 did not answer" }, 500); } if (at.includes("/threads/garden")) return reply({ thread: thread("garden", "Garden work"), items, pendingRequests: [], totalItems: items.length }); };
    await nav("Tasks"); await go("Garden work"); await type("Water the beans", document.querySelector("textarea")); z.tap("Send"); await z.need("back", () => has("Not sent."));
    await go("pr-watch"); await nav("Tasks"); await go("Garden work"); z.tap("Send"); await z.need("again", () => sends.length === 2); await wait(300);
    items.push({ position: 1, itemId: "i1", role: "user", type: "user_message", text: "Water the beans", raw: { messageId: "x:zeusdirect_" + sends[0].id } });
    await z.need("gone", () => document.querySelector("textarea").value === "", 9000); return { same: sends[0].id === sends[1].id, again: sends[1].again, said: has("Not sent.") };`,
  (r) => assert.deepEqual(r, { same: true, again: true, said: false }));

  await it("a chat message that Zeus had after all does not come back as unsent", `
    const real = setTimeout; z.chat = body => { bodies.push(body); if (bodies.length === 1) z.put({ id: "u9", role: "user", source: "chat", content: body.content, clientId: body.clientId }); return "fail"; };
    window.setTimeout = globalThis.setTimeout = (f, ms, ...a) => real(f, ms > 300 && ms <= 5000 ? 5 : ms, ...a);
    await type("Water the beans"); z.tap("Send"); await z.until(() => bodies.length >= 16, 8000); await new Promise(r => real(r, 500)); window.setTimeout = globalThis.setTimeout = real;
    return { left: document.querySelector("textarea.duet-composer-input").value, wrong: has("wasn't sent") };`,
  (r) => assert.deepEqual(r, { left: "", wrong: false }));

  await it("more photos than fit, and one that is too large, are named with the reason", `
    z.answer = at => at === "/api/uploads" ? reply({ error: "The file exceeds the 20 MB upload limit" }, 400) : null;
    const d = new DataTransfer(); for (let i = 0; i < 10; i++) d.items.add(new File(["abc"], "p" + i + ".png", { type: "image/png" }));
    const input = [...document.querySelectorAll("input[type=file]")].find(i => !i.capture); input.files = d.files; input.dispatchEvent(new Event("change", { bubbles: true })); await wait(400);
    const most = has("A message can hold 8 files, so 2 were not added."); await type("Look"); z.tap("Send"); await wait(500); return { most, why: has("exceeds the 20 MB upload limit") };`,
  (r) => assert.deepEqual(r, { most: true, why: true }));

  await it("a choice that lost to another phone is named as not sent", `
    const card = { id: "q2", kind: "t3_question", title: "Garden asks", body: "", status: "pending", threadId: "garden", requestId: "r2", createdAt: new Date().toISOString(), questions: [{ id: "a", question: "Which bed first?", options: [{ label: "By the door" }, { label: "By the shed" }] }] };
    z.answer = at => at.endsWith("/answer") ? reply({ error: "This question is already closed." }, 400) : null;
    z.put({ id: "m2", role: "assistant", source: "chat", content: "", cards: [card] }); await wait(200); await go("By the shed");
    z.put({ id: "m2", cards: [{ ...card, status: "resolved", body: "Answered from Zeus.", questions: undefined }] }); await wait(200); return has("Your answer was not sent: By the shed");`,
  (r) => assert.equal(r, true));

  await it("an answer changed after the first one had arrived is named as not sent", `
    const card = { id: "q3", kind: "t3_question", title: "Garden asks", body: "", status: "pending", threadId: "garden", requestId: "r3", createdAt: new Date().toISOString(), questions: [{ id: "a", question: "Which bed first?" }] };
    z.answer = at => at.endsWith("/answer") ? reply({ error: "Your earlier answer had arrived, so this one was not sent." }, 400) : null;
    z.put({ id: "m3", role: "assistant", source: "chat", content: "", cards: [card] }); await wait(200);
    await type("The shed", document.querySelector('textarea[aria-label="Which bed first?"]')); await go("Send");
    z.put({ id: "m3", cards: [{ ...card, status: "resolved", body: "Your earlier answer from Zeus had arrived.", questions: undefined, metadata: { unsure: true, arrived: true, other: true } }] }); await wait(200); return has("Your answer was not sent: The shed");`,
  (r) => assert.equal(r, true));

  await it("Allow once without an answer is not called failed", `
    const card = { id: "ap", kind: "approval", title: "Water", body: "Water the beans", status: "pending", action: { type: "send_message", summary: "Water", payload: {} }, createdAt: new Date().toISOString() };
    z.answer = at => { if (at.endsWith("/resolve")) throw new TypeError("Failed to fetch"); };
    z.put({ id: "m4", role: "assistant", source: "chat", content: "", cards: [card] }); await wait(200); await go("Allow once"); await wait(200); return [has("Action failed"), has("This may have gone through")];`,
  (r) => assert.deepEqual(r, [false, true]));

  await it("fresh context asked for with a message that did not go is still asked for on another screen", `
    const sends = []; z.show({ t3: { ...z.snap.t3, threads: [thread("garden", "Garden work")] } });
    z.answer = (at, body) => { if (at.endsWith("/send")) { sends.push(body); return reply({ error: "T3 did not answer" }, 500); } if (at.includes("/threads/garden")) return reply({ thread: thread("garden", "Garden work"), items: [], pendingRequests: [], totalItems: 0 }); };
    await nav("Tasks"); await go("Garden work"); await type("Water the beans", document.querySelector("textarea")); document.querySelector('button[aria-label*="ttach"], button[title*="ttach"]').click(); await wait(200); await go("Fresh Session Context"); z.tap("Send"); await z.need("back", () => has("Not sent."));
    await go("pr-watch"); await nav("Tasks"); await go("Garden work"); z.tap("Send"); await z.need("again", () => sends.length === 2);
    return [sends.map(s => s.freshSession), sends[0].id === sends[1].id];`,
  (r) => assert.deepEqual(r, [[true, true], true]));
});
