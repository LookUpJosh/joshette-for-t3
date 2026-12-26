// What a phone or a model writes is taken as it was meant, or refused in words: never cut, doubled or left broken in the app.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import express from "express";
import { AuthManager } from "../server/src/security.ts";
import { createApiRouter } from "../server/src/routes/api.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService, extractNextStreamableVoiceChunk } from "../server/src/duet/service.ts";
import { pointInside } from "../server/src/duet/sentences.ts";
import { prepareTextForSpeech } from "../server/src/voice.ts";
import { DocMarkdown } from "../web/src/components/DocMarkdown.tsx";

function zeus(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-written-")), store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { dir, store, service, says: (text) => service.processStructuredOutputs("everything", text) };
}
const block = (kind, body) => "```duet-" + kind + "\n" + (typeof body === "string" ? body : JSON.stringify(body)) + "\n```";

async function api(t) {
  const z = zeus(t), auth = new AuthManager(z.dir), app = express();
  app.use(express.json({ limit: "5mb" }));
  app.use("/api", createApiRouter(z.service, auth));
  app.use((err, _req, res, _next) => res.status(400).json({ error: err.message }));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  t.after(() => server.close());
  const site = `http://127.0.0.1:${server.address().port}/api`, headers = { "content-type": "application/json", authorization: `Bearer ${auth.getActiveToken()}` };
  return { ...z, site, headers, post: async (at, body) => {
    const res = await fetch(site + at, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  } };
}

test("a form that goes out twice after a lost answer is carried out once, and a refused one can be tried again", async (t) => {
  const z = await api(t), made = [];
  z.service.client = { scheduleTask: async (p) => { made.push(p); if (made.length === 1) throw new Error("T3 is busy"); return { id: "s1" }; } };
  z.service.refreshAfterChange = async () => {};
  const twice = async (at, body) => [await z.post(at, body), await z.post(at, body)];
  const docs = z.store.getState().artifacts.length, notes = z.store.getState().memories.length, rules = z.store.getState().rules.length;
  for (const [at, body] of [["/artifacts", { title: "Seeds", content: "Beans" }], ["/memories", { category: "fact", content: "Likes beans" }], ["/loops", { title: "Water the beans" }], ["/rules", { name: "Garden", mode: "always_ask" }]]) {
    assert.deepEqual((await twice(at, { ...body, formId: "form-" + at.slice(1) + "-1" })).map((r) => [r.status, r.error]), [[200, undefined], [200, undefined]], at);
  }
  const s = z.store.getState();
  assert.deepEqual([s.artifacts.length - docs, s.memories.length - notes, s.loops.length, s.rules.length - rules], [1, 1, 1, 1]);
  const plan = { title: "Watering", prompt: "Water", schedule: { type: "interval", everyMs: 3_600_000 }, formId: "form-schedule-1" };
  assert.notEqual((await z.post("/t3/scheduled-tasks", plan)).status, 200);
  assert.deepEqual((await twice("/t3/scheduled-tasks", plan)).map((r) => r.status), [200, 200]);
  assert.deepEqual(made.map((p) => [p.clientRequestId, p.formId]), [["zeus-form-form-schedule-1", undefined], ["zeus-form-form-schedule-1", undefined]]);
});

test("words too long to keep are refused, not cut", async (t) => {
  const z = await api(t), long = (n) => "a".repeat(n);
  for (const [at, body] of [["/memories", { content: long(2001) }], ["/loops", { title: "x", notes: long(801) }], ["/rules", { name: long(121) }], ["/artifacts", { title: long(201) }], ["/channels", { name: "beds", systemInstructions: long(4001) }]]) {
    const r = await z.post(at, body);
    assert.notEqual(r.status, 200, at);
    assert.match(r.error, /can have up to [\d,]+ characters/, at);
  }
});

test("what a model writes oddly in its blocks cannot break the app, and is used as far as it can be", async (t) => {
  const z = zeus(t);
  await z.says(block("artifact", JSON.stringify({ title: 7, type: "Plan", summary: ["Beds", "Paths"] }) + "\n---\nDig."));
  const doc = z.store.getState().artifacts[0];
  assert.deepEqual([doc.title, doc.type, doc.summary, doc.content], ["Untitled Artifact", "plan", "Beds\nPaths", "Dig."]);
  const before = z.store.getState().memories.length;
  const out = await z.says("Noted.\n\n" + block("memory", [{ category: "taste", content: "Likes beans" }, { category: "fact", text: "Has two sheds" }, { category: "fact", content: { a: 1 } }]));
  const fresh = z.store.getState().memories;
  assert.equal(fresh.length - before, 2);
  assert.ok(fresh.every((m) => typeof m.content === "string"));
  assert.ok(fresh.some((m) => m.content === "Likes beans" && m.category === "fact"));
  assert.match(out.cleanText, /without readable words/);
});

test("a note an older Zeus stored in a wrong shape is words again after a start", (t) => {
  const z = zeus(t);
  z.store.addMemory({ category: "fact", content: { shed: "blue" } });
  z.store.flush();
  const again = new DuetStore(z.dir);
  assert.ok(again.getState().memories.every((m) => typeof m.content === "string"));
  again.flush();
});

test("several cards in one block all come, a time that is over is refused, and the time is said once", async (t) => {
  const z = zeus(t), at = (schedule, summary) => ({ actionType: "schedule_task", summary, payload: { title: summary, prompt: "Water", schedule } });
  const out = await z.says(block("approval", [at({ type: "interval", everyMs: 5_400_000 }, "Every 90 minutes"), at({ type: "once", runAt: "2020-05-01T09:00:00Z" }, "Long ago"), at({ type: "once", runAt: `${new Date().getFullYear() + 1}-05-01T09:00:00Z` }, "Next spring")]));
  assert.deepEqual(out.cards.map((c) => c.action?.summary ?? c.body.split("\n")[0]), ["Every 90 minutes", "Next spring"]);
  assert.equal(out.cards[0].body.match(/Every 90 minutes/g).length, 1);
  assert.ok(out.cards[1].body.includes(String(new Date().getFullYear() + 1)));
  assert.match(out.cleanText, /already over/);
});

test("speech does not stop at a short form, an initial or a date, and says what signs mean", () => {
  const inside = (text) => pointInside(text, text.lastIndexOf("."));
  for (const text of ["It was Sept.", "See p.", "Acme Inc.", "Written by J.", "It is No."]) assert.equal(inside(text), true, text);
  for (const text of ["Take plan B.", "So do I.", "Water the beans."]) assert.equal(inside(text), false, text);
  const first = extractNextStreamableVoiceChunk("The garden party for everybody is on December 24, 2026 and then we all go home again", 0, true);
  assert.doesNotMatch(first?.chunk ?? "", /December 24,?$/);
  assert.equal(prepareTextForSpeech("Keep it < 20 and > 5").trim(), "Keep it less than 20 and more than 5");
  assert.match(prepareTextForSpeech("Beds -> paths"), /Beds to paths/);
  assert.match(prepareTextForSpeech("That is 3 * 4 beds"), /3 times 4/);
  assert.doesNotMatch(prepareTextForSpeech("Look:\n~~~js\nrun()\n~~~\nDone."), /run\(\)|~/);
});

test("a picture in a document that Zeus has no copy of is named, not fetched from elsewhere", () => {
  const html = renderToStaticMarkup(React.createElement(DocMarkdown, { text: "![Beds](https://example.com/beds.png)" }));
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /Beds/);
});

test("a picture address in a document that Zeus cannot copy stays as it is written", async (t) => {
  const z = zeus(t), text = "![build](https://example.com/b.png) and ![logo](docs/logo.png)";
  await z.says(block("artifact", JSON.stringify({ title: "Readme" }) + "\n---\n" + text));
  assert.equal(z.store.getState().artifacts[0].content, text);
});

test("a document an older Zeus stored in a wrong shape opens, and an old long title does not block its text", async (t) => {
  const z = await api(t), doc = z.store.createArtifact({ title: "x", type: "doc", content: "One", summary: "", pinnedToSidebar: false });
  Object.assign(doc, { title: ["Beds", "Paths"], summary: { a: 1 }, type: "Plan" });
  z.store.flush();
  const again = new DuetStore(z.dir), read = again.getState().artifacts.find((a) => a.id === doc.id);
  assert.deepEqual([read.title, read.summary, read.type], ["Beds\nPaths", '{"a":1}', "doc"]);
  again.flush();
  doc.title = "a".repeat(250);
  const res = await fetch(`${z.site}/artifacts/${doc.id}`, { method: "PATCH", headers: z.headers, body: JSON.stringify({ title: doc.title, content: "Two" }) });
  assert.equal(res.status, 200, await res.text());
});

test("a document of the kind \"dashboard\" keeps its kind: written by Zeus, made in the app, changed, and after a restart", async (t) => {
  const z = await api(t);
  await z.says(block("artifact", JSON.stringify({ title: "Garden", type: "dashboard" }) + "\n---\n# Beds"));
  const byZeus = z.store.getState().artifacts[0];
  assert.equal(byZeus.type, "dashboard");
  await z.says(block("artifact", JSON.stringify({ id: byZeus.id, type: "dashboard", title: "Garden" }) + "\n---\n# Beds and paths"));
  const { artifact } = await z.post("/artifacts", { title: "Shed", type: "dashboard", content: "Tools" });
  z.store.flush();
  const again = new DuetStore(z.dir), kind = (id) => again.getState().artifacts.find((a) => a.id === id);
  assert.deepEqual([kind(byZeus.id).type, kind(byZeus.id).content, kind(artifact.id).type], ["dashboard", "# Beds and paths", "dashboard"]);
  // Every kind the prompt offers is one that is kept.
  const prompt = fs.readFileSync(new URL("../server/src/duet/contextBuilder.ts", import.meta.url), "utf8"), offered = /"type":"([a-z|]+)","summary"/.exec(prompt)[1].split("|");
  for (const type of offered) {
    await z.says(block("artifact", JSON.stringify({ title: "One " + type, type }) + "\n---\nText"));
    assert.equal(z.store.getState().artifacts.find((a) => a.title === "One " + type).type, type);
  }
  again.flush();
});

test("an approval block that does not say what for makes no card", async (t) => {
  const z = zeus(t), out = await z.says("Here.\n\n" + block("approval", [{}, { title: { a: 1 }, summary: "Order seeds" }]));
  assert.deepEqual(out.cards.map((c) => c.title), ["Order seeds"]);
  assert.match(out.cleanText, /did not say what for/);
});
