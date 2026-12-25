import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DuetCardView } from "../web/src/components/DuetCardView.tsx";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import express from "express";
import { once } from "node:events";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { SessionPush } from "../server/src/duet/push.ts";
import { AuthManager } from "../server/src/security.ts";
import { createApiRouter } from "../server/src/routes/api.ts";

const questions = [
  { id: "mode", header: "Mode", question: "Pick a mode", options: [{ label: "Fast", value: "fast", description: "Quick" }], allowCustomAnswer: false },
  { id: "targets", header: "Targets", question: "Where?", options: [{ label: "Mobile" }, { label: "Web" }], multiSelect: true },
  { id: "note", header: "Notes", question: "What else?", options: [] },
];
const answers = { mode: "fast", targets: ["Web", "Mobile"], note: "fixture-answer-never-store" };
const requestId = "same/request:1";
const threadId = "thread:other/42";

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-question-"));
  const store = new DuetStore(dir);
  const auth = new AuthManager(dir);
  const service = new DuetService(store);
  const api = express();
  api.use(express.json());
  api.use("/api", createApiRouter(service, auth));
  const pending = new Set([threadId]);
  const writes = [], alerts = [], pushes = [];
  const flags = { fail: false, reject: false };
  const threads = Array.from({ length: 14 }, (_, i) => ({
    threadId: "running-" + i, projectId: "project", title: "Work " + i, status: "running",
  }));
  const other = { threadId, projectId: "project", title: "Private thread", status: "waiting_for_user_input" };
  api.post("/mcp", (req, res) => {
    const { id, method, params } = req.body;
    const reply = result => res.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({ protocolVersion: params.protocolVersion });
    if (method === "notifications/initialized") return res.sendStatus(202);
    const { name, arguments: args } = params;
    const ok = structuredContent => reply({ structuredContent });
    const fail = () => reply({ isError: true, content: [{ type: "text", text: "private-error-never-forward" }] });
    if (name === "t3_thread_list") {
      if (!args.includeSubagents) return ok({ threads });
      return ok(args.cursor ? { threads: [other] } : { threads, nextCursor: 14 });
    }
    if (name !== "t3_pending_request") return ok({});
    if (flags.fail && args.threadId === threadId) return fail();
    if (args.action === "list") return ok({ requestIds: pending.has(args.threadId) ? [requestId, requestId] : [] });
    if (args.requestId !== requestId || !pending.has(args.threadId)) return fail();
    if (args.action === "read") return ok({ requestId, questions, rawExtra: "private-extra-never-forward" });
    if (args.action !== "respond") return fail();
    writes.push(args);
    if (flags.reject) return fail();
    pending.delete(args.threadId);
    return ok({ sequence: 45 });
  });
  const listener = api.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const base = "http://127.0.0.1:" + listener.address().port;
  t.after(() => { listener.close(); store.flush(); fs.rmSync(dir, { recursive: true }); });
  const setup = svc => {
    svc.client = new T3McpClient(base, "fixture");
    svc.projects = [{ id: "project", title: "Project Alpha" }];
    svc.lastProjectsSyncAtMs = svc.lastScheduledTasksSyncAtMs = Date.now();
    svc.capabilities = [{ models: [] }];
    svc.events.on("event", e => { if (e.type === "toast") alerts.push(e.payload); });
    svc.push = new SessionPush(svc.store, async (_, payload) => { pushes.push(JSON.parse(payload)); });
  };
  setup(service);
  service.push.subscribe({ endpoint: "https://web.push.apple.com/example", keys: {
    auth: Buffer.alloc(16).toString("base64url"), p256dh: Buffer.alloc(65).toString("base64url") } });
  const post = (url, body) => fetch(base + "/api" + url, { method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", authorization: "Bearer " + auth.getActiveToken() } });
  return { store, service, setup, flags, pending, writes, alerts, pushes, post, dir };
}

test("authenticated Everything to MCP round trip across pages, persisted dedup and duplicate submit", async t => {
  const { service, store, alerts, pushes, post, writes, dir, setup } = await fixture(t);
  await service.syncFromT3();
  await service.syncFromT3();
  const snap = service.getSnapshot();
  const card = snap.messagesByChannel.everything.at(-1).cards[0];
  assert.equal(card.kind, "t3_question");
  assert.match(card.subtitle, /Project Alpha.*Private thread/);
  assert.equal(card.questions.length, 3);
  const markup = renderToStaticMarkup(React.createElement(DuetCardView, { card }));
  // One question at a time: the first is the headline with its options, and the count says how many follow.
  for (const label of ["Project Alpha", "Private thread", "Pick a mode", "Fast", "Quick", "1 of 3"]) {
    assert.ok(markup.includes(label), label);
  }
  for (const later of ["Where?", "What else?", "Send answer to T3"]) assert.ok(!markup.includes(later), later);
  assert.doesNotMatch(markup, /Always allow|Allow once/);
  assert.equal(card.questions[0].options[0].value, "fast");
  assert.equal(alerts.length, 1);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].questionId, card.id);
  assert.doesNotMatch(JSON.stringify(pushes), /Private thread|Pick a mode|same.request/);
  assert.doesNotMatch(JSON.stringify(snap), /private-extra-never-forward/);
  store.flush();
  const restarted = new DuetService(new DuetStore(dir));
  setup(restarted);
  await restarted.syncFromT3();
  restarted.store.flush();
  assert.equal(alerts.length, 1);
  assert.equal(pushes.length, 1);
  const route = "/cards/" + card.id + "/resolve";
  assert.equal((await post(route, { decision: "allow_once" })).status, 400);
  assert.equal((await post(route, { decision: "respond", answers: { mode: "fast" } })).status, 400);
  assert.equal((await post(route, { decision: "respond", answers: { ...answers, mode: "wrong" } })).status, 400);
  const direct = "/t3/threads/" + encodeURIComponent(threadId) + "/requests/" + encodeURIComponent(requestId) + "/respond";
  const results = await Promise.all([post(route, { decision: "respond", answers }), post(direct, { answers })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
  assert.deepEqual(writes, [{ action: "respond", threadId, requestId, answers }]);
  assert.equal((await post(route, { decision: "respond", answers })).status, 400);
  assert.equal(writes.length, 1);
  assert.equal(service.getSnapshot().pendingCards.length, 0);
  assert.equal(service.getSnapshot().t3.pendingRequests.length, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "state.json"), "utf8"), /fixture-answer-never-store/);
});

test("same request id in two threads, failed poll, external answer, stale retry and safe errors", async t => {
  const { service, pending, flags, pushes, post, writes } = await fixture(t);
  pending.add("running-0");
  await service.syncFromT3();
  assert.equal(pushes.length, 2);
  const cards = service.getSnapshot().pendingCards;
  const card = cards.find(c => c.threadId === threadId);
  flags.fail = true;
  pending.clear();
  await service.syncFromT3();
  assert.equal(service.getSnapshot().pendingCards.length, 1);
  assert.equal(card.status, "pending");
  flags.fail = false;
  pending.add(threadId);
  flags.reject = true;
  const answer = () => post("/cards/" + card.id + "/resolve", { decision: "respond", answers });
  const error = await answer();
  assert.equal(error.status, 400);
  assert.doesNotMatch(await error.text(), /private-error-never-forward/);
  assert.equal(card.status, "pending");
  pending.clear();
  assert.equal((await answer()).status, 400);
  assert.equal(card.status, "resolved");
  assert.equal(writes.length, 1);
  assert.equal(pushes.length, 2);
});

test("input preference, approval isolation and worker question link", async t => {
  const { service, store, pushes, alerts } = await fixture(t);
  store.getState().settings.notifyOnNeedsInput = false;
  await service.syncFromT3();
  assert.equal(alerts.length + pushes.length, 0);
  store.getState().settings.notifyOnNeedsInput = true;
  await service.syncFromT3();
  assert.equal(pushes.length, 1);
  const handlers = {};
  let url;
  const self = { addEventListener: (k, f) => handlers[k] = f, location: { origin: "https://example.test" },
    clients: { openWindow: href => url = href } };
  vm.runInNewContext(fs.readFileSync("web/public/push-worker.js", "utf8"), { self, URL });
  handlers.notificationclick({ notification: { close() {}, data: pushes[0] }, waitUntil() {} });
  assert.equal(url, "https://example.test/?question=" + pushes[0].questionId);
  const client = new T3McpClient("http://127.0.0.1", "fixture");
  client.callTool = async (_, args) => args.action === "list"
    ? { requests: [{ id: "approval", kind: "approval" }, { id: "secret" }] }
    : { questions: [{ id: "private", isSecret: true, question: "hidden" }] };
  assert.deepEqual(await client.listPendingRequests(threadId), []);
});
