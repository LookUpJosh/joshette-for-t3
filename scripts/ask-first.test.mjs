// What cannot be taken back is asked about first, on the phone.
import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";

test("deleting and rotating ask first", { skip: !browser && "no Edge or Chrome", timeout: 200_000 }, async (t) => {
  const run = await callPage(t);
  const it = (name, code, check) => t.test(name, async () => check(await run(helpers + code)));
  const helpers = `
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const calls = (path) => z.asked.filter(([at]) => at === path).length, asks = () => document.querySelector("[role=alertdialog]")?.innerText ?? "";
    const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(300); };
    const press = async (name, inside = document) => { const b = [...inside.querySelectorAll("button")].find(b => b.innerText.trim() === name); if (!b) throw Error("no " + name + " in " + document.body.innerText.slice(0, 600)); b.click(); await wait(250); };
    const icon = async name => { z.tap(name); await wait(200); };
    /** Asks, is refused, asks again and is told yes. What is sent after each. */
    const both = async (button, path, keep = "Keep it", yes = "Delete") => { const out = {}; await icon(button); out.asked = asks(); out.before = calls(path);
      await press(keep, document.querySelector("[role=alertdialog]")); out.closed = !asks(); out.kept = calls(path); await icon(button); await press(yes, document.querySelector("[role=alertdialog]")); out.after = calls(path); out.gone = !asks(); return out; };
    z.answer = (at) => at === "/api/artifacts/d1" ? reply({ artifact: doc }) : at === "/api/auth/rotate" ? reply({ token: "made-up" }) : reply(z.snap);
    const doc = { id: "d1", title: "Beds", type: "doc", summary: "", content: "Beans here.", pinnedToSidebar: false, createdAt: "2027-01-01T00:00:00Z", updatedAt: "2027-01-01T00:00:00Z", versionCount: 0 };
  `;
  const right = (r) => { assert.deepEqual([r.before, r.closed, r.kept, r.after, r.gone], [0, true, 0, 1, true]); return r.asked; };

  await it("a routine", `
    z.show({ t3: { ...z.snap.t3, scheduledTasks: [{ id: "s1", title: "Watering", prompt: "Water", schedule: { type: "fixed_time", timeOfDay: "09:05" } }] } });
    await nav("Tasks"); [...document.querySelectorAll("button.zt-link")].find(b => b.innerText.includes("routine")).click(); await wait(250); return both("Delete Watering", "/api/t3/scheduled-tasks/s1");`,
  (r) => assert.match(right(r), /Delete this routine\?/));

  await it("a document", `
    z.show({ artifacts: [{ ...doc, content: undefined }] }); await nav("Documents"); [...document.querySelectorAll("button")].find(b => b.innerText.startsWith("Beds")).click(); await wait(400);
    const opened = calls("/api/artifacts/d1"); const out = await both("Delete artifact", "/api/artifacts/d1");
    return { ...out, before: out.before - opened, kept: out.kept - opened, after: out.after - opened };`,
  (r) => assert.match(right(r), /Delete this document and its earlier versions\?/));

  await it("a rule, and the switch that did nothing is not there", `
    z.show({ rules: [{ id: "r1", name: "Send", description: "", actionType: "send_message", mode: "auto_allow", enabled: true, createdAt: "x" }] });
    await icon("Open settings"); await press("Rules"); const old = /read-only/i.test(document.body.innerText); return { ...await both("Delete rule: Send", "/api/rules/r1"), old };`,
  (r) => { assert.match(right(r), /Delete this rule\?/); assert.equal(r.old, false); });

  await it("a memory, in Settings and in its channel", `
    const m = (id, channelId) => ({ id, category: "fact", content: "Beans need water", pinned: false, createdAt: "x", ...(channelId ? { channelId } : {}) });
    z.show({ memories: [m("m1")] }); await icon("Open settings"); await press("What Zeus knows"); const settings = await both("Delete memory: Beans need water", "/api/memories/m1"); z.tap("Close"); await wait(300);
    z.show({ memories: [m("m2", "ch_pr_watch")] }); [...document.querySelectorAll("button")].find(b => b.innerText.trim().startsWith("pr-watch")).click(); await wait(300); await press("0 tasks, 1 note");
    return [settings, await both("Delete note: Beans need water", "/api/memories/m2")];`,
  ([settings, channel]) => { assert.match(right(settings), /Delete this memory\?/); assert.match(right(channel), /Delete this note\?/); });

  await it("a rule that could not be deleted says why, and the question stays", `
    z.show({ rules: [{ id: "r1", name: "Send", description: "", actionType: "send_message", mode: "auto_allow", enabled: true, createdAt: "x" }] }); const real = z.answer; z.answer = at => at === "/api/rules/r1" ? reply({ error: "The disk is full" }, 500) : real(at);
    await icon("Open settings"); await press("Rules"); await icon("Delete rule: Send"); await press("Delete", document.querySelector("[role=alertdialog]")); return asks();`,
  (r) => assert.match(r, /Delete this rule\?[\s\S]*The disk is full/));

  await it("the access token, with what it does to phone alerts", `
    await icon("Open settings"); await press("Connection"); const at = "/api/auth/rotate", b = [...document.querySelectorAll("button")].find(b => /Rotate Access Token/.test(b.innerText)); b.title = "rotate";
    const out = await both("rotate", at, "Leave it", "Rotate"); return { ...out, token: document.body.innerText.includes("made-up") };`,
  (r) => { assert.match(right(r), /turns off phone alerts/); assert.equal(r.token, true); });
});
