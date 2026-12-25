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
});
