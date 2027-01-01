// Half-filled forms and edits of documents survive leaving the screen, a deletion elsewhere and a lost answer.
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { browser, phone, zeus } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";

test("when drawing fails there are words and a way back, not an empty page", async () => {
  const { Broken } = await import("../web/src/components/Broken.tsx");
  const it = new Broken({ children: null });
  it.state = Broken.getDerivedStateFromError();
  assert.match(renderToStaticMarkup(it.render()), /Open Zeus again/);
  assert.equal(new Broken({ children: "all well" }).render(), "all well");
});

test("forms and documents on the phone", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async (t) => {
  const run = await callPage(t);
  const it = (name, code, check) => t.test(name, async () => check(await run(helpers + code)));
  const helpers = `
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const type = (words, el) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, words); el.dispatchEvent(new Event("input", { bubbles: true })); return wait(120); };
    const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(300); };
    const press = async name => { const b = [...document.querySelectorAll("button")].filter(b => b.innerText.trim() === name && b.getClientRects().length).at(-1); if (!b) throw Error("no " + name + " in " + document.body.innerText.slice(0, 600)); b.click(); await wait(300); };
    const add = async () => { if (!field("Due")) z.tap("Task options"); await wait(200); };
    const field = hint => [...document.querySelectorAll("input, textarea")].find(e => (e.placeholder || e.ariaLabel || "").startsWith(hint)), has = text => document.body.innerText.includes(text);
    const doc = (id, title, content) => ({ id, title, type: "doc", summary: "", content, pinnedToSidebar: false, createdAt: "2027-01-01T00:00:00Z", updatedAt: "2027-01-01T00:00:00Z", versionCount: 0 });
    const docs = [doc("d1", "Beds", "Beans here."), doc("d2", "Paths", "Gravel.")], made = [], list = () => z.show({ artifacts: docs.map(({ content, ...d }) => d) });
    z.answer = (at, body) => { const d = docs.find(d => at === "/api/artifacts/" + d.id); if (d && !body) return reply({ artifact: d });
      if (at === "/api/artifacts") { made.push(body); const one = { ...doc("n" + made.length, body.title, body.content ?? ""), type: body.type }; docs.unshift(one); list(); return reply({ artifact: one, snapshot: z.snap }); } };
  `;
  const open = `list(); await nav("Make"); [...document.querySelectorAll("button")].find(b => b.innerText.startsWith("Beds")).click(); await wait(400); await press("Edit"); await type("Beans and peas.", field("Document text"));`;

  await it("Make shows today's thumbnails and opens them from the phone", `
    docs[0].updatedAt = new Date(2000, 0, 1).toISOString();
    docs[1].updatedAt = new Date().toISOString();
    list(); await nav("Make");
    const cards = document.querySelector('[aria-labelledby="make-today"]');
    const recent = document.querySelector('[aria-labelledby="make-recent"]');
    const order = [...recent.querySelectorAll("button:not([aria-label])")].map(b => b.innerText.split(String.fromCharCode(10))[0]);
    const titles = [...cards.querySelectorAll("button")].map(b => b.innerText.includes("Paths"));
    cards.querySelector("button").click(); await wait(400);
    const opened = has("Gravel.");
    document.querySelector('[aria-label="Back to Make"]').click(); await wait(300);
    return { order, titles, opened, back: has("Changed today") };
  `, (r) => assert.deepEqual(r, { order: ["Paths", "Beds"], titles: [true], opened: true, back: true }));

  await it("Make previews the saved brief on the phone", `
    docs[0].type = "brief";
    docs[1].updatedAt = new Date(2000, 0, 1).toISOString();
    docs[0].updatedAt = new Date().toISOString();
    docs[0].content = "# Beds" + String.fromCharCode(10) + "## Today's priority" + String.fromCharCode(10) + "Water the seedlings before noon.";
    list(); await nav("Make"); await wait(500);
    const card = document.querySelector('[aria-labelledby="make-today"] button');
    card.scrollIntoView(); await wait(500);
    const previewed = card.innerText.includes("Water the seedlings before noon.");
    const listPreview = document.querySelector('#make-recent').closest("section").querySelector(".make-brief-preview-compact");
    listPreview.scrollIntoView(); await wait(500);
    const previewedInList = listPreview.innerText.includes("Water the seedlings before noon.");
    const titleOnce = card.innerText.split("Beds").length === 2;
    const style = document.createElement("style");
    style.textContent = ${JSON.stringify(readFileSync("web/src/components/make.css", "utf8"))};
    document.head.append(style);
    const form = document.querySelector(".make-composer-form");
    const compact = form.getBoundingClientRect().height < 90 && form.scrollWidth <= form.clientWidth;
    card.click(); await wait(400);
    return { previewed, previewedInList, titleOnce, compact, opened: has("Today's priority") };
  `, (r) => assert.deepEqual(r, { previewed: true, previewedInList: true, titleOnce: true, compact: true, opened: true }));

  await it("Make filters the library and sends a typed creation prompt", `
    list(); await nav("Make");
    const search = document.querySelector('[aria-label="Search artifacts"]');
    await type("Paths", search);
    const library = document.querySelector('[aria-labelledby="make-recent"]');
    const filtered = library.innerText.includes("Paths") && !library.innerText.includes("Beds");
    await type("A garden map", document.querySelector('[aria-label="What should Zeus make?"]'));
    await press("Make it"); await wait(400);
    return { filtered, made: made.map(m => ["title" in m, m.type, m.generatePrompt]) };
  `, (r) => assert.deepEqual(r, { filtered: true, made: [[false, "html", "A garden map"]] }));

  await it("a task and a schedule half typed are still there after another screen", `
    await nav("Tasks"); await add(); await type("Paint the shed", field("Add a task")); await type("Friday", field("Due")); await press("Manage schedules"); await press("Add a routine"); await type("Water the beans", field("Prompt for the T3"));
    await nav("Chat"); await nav("Tasks"); const task = [field("Add a task").value, field("Due").value]; await press("Manage schedules"); return [...task, field("Prompt for the T3")?.value];`,
  (r) => assert.deepEqual(r, ["Paint the shed", "Friday", "Water the beans"]));

  await it("a task sent again after a lost answer goes under the same id, and the next one under its own", `
    const sent = []; const real = z.answer; z.answer = (at, body) => { if (at === "/api/loops") { sent.push(body); if (sent.length === 1) throw new TypeError("Failed to fetch"); return reply({ snapshot: z.snap }); } return real(at, body); };
    await nav("Tasks"); for (let i = 0; i < 3; i++) { await type("Paint the shed", field("Add a task")); z.tap("Add a task"); await wait(300); }
    return { n: sent.length, same: sent[0].formId.length > 7 && sent[0].formId === sent[1].formId, next: sent[2].formId !== sent[1].formId };`,
  (r) => assert.deepEqual(r, { n: 3, same: true, next: true }));

  await it("a document deleted elsewhere while it is edited: no other takes its place, and the text can become a new one", `${open}
    docs.shift(); list(); await wait(300); const gone = { other: has("Gravel."), text: has("Beans and peas."), said: has("“Beds” was deleted") };
    await press("Make it a new document"); await wait(300); return { ...gone, made: made.map(m => [m.title, m.type, m.content]), left: has("was deleted") };`,
  (r) => assert.deepEqual(r, { other: false, text: true, said: true, made: [["Beds", "doc", "Beans and peas."]], left: false }));

  await it("a document that Zeus writes for a while does not pull the user back from another screen", `
    list(); let ready; const real = z.answer; z.answer = (at, body) => at === "/api/artifacts" && body ? new Promise(r => { ready = () => r(real(at, body)); }) : real(at, body);
    await nav("Make"); await press("New"); await type("Harvest", field("Artifact title")); await type("What is ripe", field("Optional: ask")); await press("Generate"); await nav("Tasks"); ready(); await wait(500);
    return { tasks: Boolean(document.querySelector("[data-tasks-page]")), told: has("Your document is ready") };`,
  (r) => assert.deepEqual(r, { tasks: true, told: true }));

  await it("Tapping the task circle opens details without completing it", `
    const loop = { id: "task_check", title: "Confirm speaker audio", notes: "Test from the phone", status: "open", priority: "normal", owner: "user" };
    const edits = [];
    z.show({ loops: [loop] });
    z.answer = (at, body) => {
      if (at === "/api/loops/task_check" && body) {
        edits.push(body.status);
        const updated = { ...loop, status: body.status };
        z.show({ loops: [updated] });
        return reply({ loop: updated, snapshot: z.snap });
      }
    };
    await nav("Tasks"); await press("To do without a due date " + String.fromCharCode(183) + " 1");
    document.querySelector("[data-task=task_check] .zt-tick").click(); await wait(150);
    const opened = has("Test from the phone") && edits.length === 0;
    await press("Mark done");
    const resolved = !document.querySelector("[data-task=task_check]");
    await press("Resolved " + String.fromCharCode(183) + " 1");
    await press("Confirm speaker audio");
    await press("Reopen task");
    return { opened, resolved, edits };
  `, (r) => assert.deepEqual(r, { opened: true, resolved: true, edits: ["done", "open"] }));

  await it("Tasks leaves session browsing to the separate Sessions tab", `
    await nav("Tasks");
    const page = document.querySelector("[data-tasks-page]");
    return !page.querySelector("button.zt-session") && ![...page.querySelectorAll("button")].some(b => /sessions?$/i.test(b.innerText.trim())) &&
      Boolean(document.querySelector('nav button[aria-label="Sessions on your computer"]'));
  `, (r) => assert.equal(r, true));

  await it("words typed while a form is still being saved stay, and the screen does not jump", `
    list(); let ready; const real = z.answer; z.answer = (at, body) => body && (at === "/api/artifacts" || at === "/api/loops") ? new Promise(r => { ready = () => r(at === "/api/loops" ? reply({ snapshot: z.snap }) : real(at, body)); }) : real(at, body);
    await nav("Make"); await press("New"); await type("Harvest", field("Artifact title")); await type("What is ripe", field("Optional: ask")); await press("Generate"); await nav("Tasks"); await nav("Make"); await press("New"); await type("Seeds", field("Artifact title")); ready(); await wait(400);
    const make = [field("Artifact title")?.value, field("Optional: ask")?.value]; await nav("Tasks"); await type("Paint", field("Add a task")); z.tap("Add a task"); await wait(300); await type("Mow", field("Add a task")); ready(); await wait(300);
    return [...make, field("Add a task").value];`,
  (r) => assert.deepEqual(r, ["Seeds", "", "Mow"]));

  await it("a rule half filled comes back whole after a reload, with its choices", `
    const stored = () => Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem("zeus-drafts") ?? "{}")).map(([k, v]) => [k, v.text])); z.tap("Open settings"); await wait(400); await press("Rules");
    const pick = async (v) => { const s = [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.value === v)); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, v); s.dispatchEvent(new Event("change", { bubbles: true })); await wait(100); };
    await pick("send_message"); await pick("always_ask"); return stored();`,
  (r) => { assert.equal(r["field:/api/rules:mode"], "=always_ask"); assert.equal(r["field:/api/rules:action"], "=send_message"); });

  await it("the same task added again on purpose, after the first one got lost on the way back, is a new one", `
    const sent = []; const real = z.answer; z.answer = (at, body) => { if (at === "/api/loops") { sent.push(body.formId); if (sent.length === 1) throw new TypeError("Failed to fetch"); return reply({ snapshot: z.snap }); } return real(at, body); };
    await nav("Tasks"); await type("Buy milk", field("Add a task")); z.tap("Add a task"); await wait(300); await type("", field("Add a task")); await type("Buy milk", field("Add a task")); z.tap("Add a task"); await wait(300); return sent.length === 2 && sent[0] !== sent[1];`,
  (r) => assert.equal(r, true));

  await it("a session whose start got no answer is started again under the same id, also when the form was closed", `
    const sent = [], real = z.answer; z.answer = (at, body) => { if (at === "/api/t3/threads/launch") { sent.push(body); if (sent.length === 1) throw new TypeError("Failed to fetch"); return reply({ launched: {}, snapshot: z.snap }); } return real(at, body); };
    await nav("Tasks"); await nav("Sessions"); await press("New session"); await type("Fix the fence", field("e.g. Fix flaky")); await press("Launch Session"); z.tap("Close"); await wait(200);
    await nav("Sessions"); await press("New session"); const kept = field("e.g. Fix flaky").value; await press("Launch Session"); return { kept, same: sent.length === 2 && sent[0].clientRequestId === sent[1].clientRequestId };`,
  (r) => assert.deepEqual(r, { kept: "Fix the fence", same: true }));

  await it("Cancel empties the schedule form", `
    await nav("Tasks"); await press("Manage schedules"); await press("Add a routine"); await type("Water the beans", field("Prompt for the T3")); await press("Cancel"); await press("Add a routine"); return field("Prompt for the T3").value;`,
  (r) => assert.equal(r, ""));

  await it("an edit whose document was deleted while the user was elsewhere is shown in Make", `
    ${open} const real = z.answer; z.answer = (at, body) => at === "/api/artifacts/d1" && body ? reply({ error: "busy" }, 500) : real(at, body); await nav("Chat"); docs.shift(); list(); await wait(200); await nav("Make"); await wait(200);
    return [has("“Beds” was deleted"), has("Beans and peas.")];`,
  (r) => assert.deepEqual(r, [true, true]));
});

test("long words in cards wrap, and after signing out a message that was still being tried does not put its words back", { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
  const long = "https://example.com/" + "beans".repeat(40);
  const z = await zeus(t, (store) => store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "", cards: [
    { id: "q3", kind: "t3_question", title: "Garden asks", body: "", status: "pending", threadId: "garden", requestId: "r3", createdAt: new Date().toISOString(), questions: [{ id: "a", question: `Use ${long} ?`, options: [{ label: "y".repeat(120) }] }] },
    { id: "a3", kind: "approval", title: "Send " + "y".repeat(120), body: long, status: "pending", action: { type: "send_message", summary: long, payload: {} }, createdAt: new Date().toISOString() }] })), p = await phone(z);
  await p.go((url) => (url.startsWith("/api/chat") ? "fail" : null));
  const box = 'document.querySelector("textarea.duet-composer-input")';
  assert.ok(await p.until(`Boolean(${box})`));
  assert.deepEqual(await p.js(`[...document.querySelectorAll(".zq-headline, .zq-option, p, .font-semibold")].filter((e) => /beansbeans|yyyy/.test(e.textContent)).map((e) => Math.round(e.getBoundingClientRect().right) <= innerWidth - 16 && e.scrollWidth <= e.clientWidth + 1)`), [true, true, true, true], "long words in cards wrap");
  await p.js(`(() => { const el = ${box}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "My secret beans"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  assert.ok(await p.until('Boolean(document.querySelector("button[aria-label=Send], button[title=Send]"))'));
  await p.js('document.querySelector("button[aria-label=Send], button[title=Send]").click(); window.before = true');
  await p.js('document.querySelector("[aria-label=\'Open settings\']").click()');
  assert.ok(await p.until('[...document.querySelectorAll("button")].some((b) => /Lock Workspace/.test(b.innerText))'));
  await p.js('[...document.querySelectorAll("button")].find((b) => /Lock Workspace/.test(b.innerText)).click()');
  assert.ok(await p.until("!window.before && /Unlock Zeus/.test(document.body?.innerText)"), "a fresh page, where nothing is tried any more" + await p.js("document.body.innerText.slice(0, 1500)"));
  assert.ok(!/secret/.test(await p.js('localStorage.getItem("zeus-drafts") ?? ""')));
});
