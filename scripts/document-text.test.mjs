// The state lists documents without their text. The text comes when one is opened.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

test("a year of documents weighs next to nothing in an update, and nothing new is not sent at all", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-doc-")), store = new DuetStore(dir), service = new DuetService(store), sent = [];
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  service.events.on("event", (e) => { if (e.type === "snapshot") sent.push(e.payload); });
  service.setActiveSseClients(1);
  for (let i = 0; i < 730; i++) store.createArtifact({ title: `Brief ${i}`, type: "brief", content: `Words of day ${i}. `.repeat(200), pinnedToSidebar: false });
  service.emitSnapshot(); service.emitSnapshot(); service.emitSnapshot();
  assert.equal(sent.length, 1);
  const size = JSON.stringify(sent[0]).length;
  assert.equal(sent[0].artifacts.length >= 730, true); assert.ok(size < 300_000, `${size}`); assert.doesNotMatch(JSON.stringify(sent[0]), /Words of day/);
  store.updateArtifact(store.getState().artifacts[0].id, { content: "New" });
  store.updateArtifact(store.getState().artifacts[0].id, { title: "New" });
  service.emitSnapshot(); assert.equal(sent.length, 2, "a change is");
});

test("a document's text comes when it is opened, and stays right", { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
  let id;
  const z = await zeus(t, (store) => {
    id = store.createArtifact({ title: "Trip plan", type: "doc", content: "Leave at nine.", pinnedToSidebar: false }).id;
    store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "Here it is.", cards: [{ id: "c1", kind: "artifact_created", title: "Trip plan", status: "info", artifactId: id, createdAt: new Date().toISOString() }] });
  });
  const patch = (body) => fetch(`${z.site}/api/artifacts/${id}`, { method: "PATCH", headers: { cookie: z.cookie, origin: z.site, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const p = await phone(z), { js, until } = p, shows = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
  const see = async (expr, why = expr) => assert.ok(await until(`Boolean(${expr})`, 9000), `${why}\n${await js("document.body.innerText.slice(0, 900)")}`);
  const press = (label) => js(`(() => { const b = [...document.querySelectorAll("button")].filter((b) => b.getClientRects().length && ((b.getAttribute("aria-label") ?? "") === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)})).at(-1); b?.click(); return Boolean(b); })()`);
  const asked = () => p.asked().filter((u) => u === `/api/artifacts/${id}`).length;
  const text = (url) => url === `/api/artifacts/${id}`;

  // The connection fails as it is opened. It says so, offers no editing, and mends itself.
  await p.go((url) => text(url) && "fail"); await see(shows("Here it is."));
  assert.equal(asked(), 0, "nothing is fetched before that");
  await press("Open"); await see(shows("Zeus isn't reachable")); assert.equal(await js(`Boolean(document.querySelector('[aria-label="Edit"]'))`), false);
  p.setHold(null); await see(shows("Leave at nine."), "it comes by itself");

  // Changed by someone else while it is open: the old text stays until the new one is here, never an empty sheet.
  p.setHold(text); await patch({ content: "Leave at ten." });
  // Looking for a T3 that is not there sends the state out.
  await fetch(`${z.site}/api/connection/local`, { method: "POST", headers: { cookie: z.cookie, origin: z.site, "content-type": "application/json" }, body: "{}" }); await wait(700);
  assert.ok(await js(shows("Leave at nine.")));
  p.setHold(null); p.release(); await see(shows("Leave at ten."));

  // Closed and opened again: at once, without asking.
  await press("Close document"); await wait(200); p.setHold(text); p.forget(); await press("Open"); await wait(150);
  assert.ok(await js(shows("Leave at ten."))); assert.equal(asked(), 0);

  // Saved by hand: the new text is there without another request.
  await press("Edit"); await see(`document.querySelector('[aria-label="Document text"]')`);
  await js(`(() => { const el = document.querySelector('[aria-label="Document text"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "Leave at noon."); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  p.setHold((url, r) => text(url) && r.method === "GET");
  await press("Save"); await see(`${shows("Leave at noon.")} && !document.querySelector('[aria-label="Document text"]')`);
  p.setHold(null); await press("Close document");

  await fetch(`${z.site}/api/artifacts/${id}`, { method: "DELETE", headers: { cookie: z.cookie, origin: z.site } });
  const gone = await fetch(`${z.site}/api/artifacts/${id}`, { headers: { cookie: z.cookie } });
  assert.equal(gone.status, 400);
});
