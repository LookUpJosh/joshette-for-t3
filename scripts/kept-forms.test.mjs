// Half-filled forms and edits of documents survive leaving the screen, a deletion elsewhere and a lost answer.
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { browser } from "./lib/realZeus.mjs";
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
    const field = hint => [...document.querySelectorAll("input, textarea")].find(e => (e.placeholder || e.ariaLabel || "").startsWith(hint)), has = text => document.body.innerText.includes(text);
    const doc = (id, title, content) => ({ id, title, type: "doc", summary: "", content, pinnedToSidebar: false, createdAt: "2027-01-01T00:00:00Z", updatedAt: "2027-01-01T00:00:00Z", versionCount: 0 });
    const docs = [doc("d1", "Beds", "Beans here."), doc("d2", "Paths", "Gravel.")], made = [], list = () => z.show({ artifacts: docs.map(({ content, ...d }) => d) });
    z.answer = (at, body) => { const d = docs.find(d => at === "/api/artifacts/" + d.id); if (d && !body) return reply({ artifact: d });
      if (at === "/api/artifacts") { made.push(body); const one = { ...doc("n" + made.length, body.title, body.content ?? ""), type: body.type }; docs.unshift(one); list(); return reply({ artifact: one, snapshot: z.snap }); } };
  `;
  const open = `list(); await nav("Make"); [...document.querySelectorAll("button")].find(b => b.innerText.startsWith("Beds")).click(); await wait(400); await press("Edit"); await type("Beans and peas.", field("Document text"));`;

  await it("a task and a schedule half typed are still there after another screen", `
    await nav("Tasks"); await type("Paint the shed", field("Track a commitment")); await type("Friday", field("Due")); await press("Add T3 Schedule"); await type("Water the beans", field("Prompt for the T3"));
    await nav("Chat"); await nav("Tasks"); return [field("Track a commitment").value, field("Due").value, field("Prompt for the T3")?.value];`,
  (r) => assert.deepEqual(r, ["Paint the shed", "Friday", "Water the beans"]));

  await it("a task sent again after a lost answer goes under the same id, and the next one under its own", `
    const sent = []; const real = z.answer; z.answer = (at, body) => { if (at === "/api/loops") { sent.push(body); if (sent.length === 1) throw new TypeError("Failed to fetch"); return reply({ snapshot: z.snap }); } return real(at, body); };
    await nav("Tasks"); for (let i = 0; i < 3; i++) { await type("Paint the shed", field("Track a commitment")); await press("Add"); }
    return { n: sent.length, same: sent[0].formId.length > 7 && sent[0].formId === sent[1].formId, next: sent[2].formId !== sent[1].formId };`,
  (r) => assert.deepEqual(r, { n: 3, same: true, next: true }));

  await it("a document deleted elsewhere while it is edited: no other takes its place, and the text can become a new one", `${open}
    docs.shift(); list(); await wait(300); const gone = { other: has("Gravel."), text: has("Beans and peas."), said: has("“Beds” was deleted") };
    await press("Make it a new document"); await wait(300); return { ...gone, made: made.map(m => [m.title, m.type, m.content]), left: has("was deleted") };`,
  (r) => assert.deepEqual(r, { other: false, text: true, said: true, made: [["Beds", "doc", "Beans and peas."]], left: false }));

  await it("a document that Zeus writes for a while does not pull the user back from another screen", `
    list(); let ready; const real = z.answer; z.answer = (at, body) => at === "/api/artifacts" && body ? new Promise(r => { ready = () => r(real(at, body)); }) : real(at, body);
    await nav("Make"); await press("New"); await type("Harvest", field("Artifact title")); await type("What is ripe", field("Optional: ask")); await press("Generate"); await nav("Tasks"); ready(); await wait(500);
    return { tasks: Boolean(field("Track a commitment")), told: has("Your document is ready") };`,
  (r) => assert.deepEqual(r, { tasks: true, told: true }));

  await it("a filter without sessions says so", `await nav("Tasks"); [...document.querySelectorAll("button")].find(b => b.innerText.toLowerCase() === "running").click(); await wait(200); return has("No running sessions.");`,
  (r) => assert.equal(r, true));
});
