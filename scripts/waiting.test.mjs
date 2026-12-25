import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient, T3McpError } from "../server/src/t3/mcpClient.ts";

import { nextWaiting } from "../server/src/duet/waiting.ts";

const CHIEF = "chief-1";
const until = async (check, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return; await new Promise(r => setTimeout(r, 20)); }
  assert.fail("timed out waiting");
};

/** A T3 whose Chief of Staff answers each message with "Reply N", once told to finish. */
function zeus(t, { dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wait-")), failRead = () => false, sync = async () => {} } = {}) {
  const store = new DuetStore(dir), service = new DuetService(store);
  t.after(async () => { service.stop(); for (const r of runs) r.status = "completed"; await new Promise(r => setTimeout(r, 1500)); fs.rmSync(dir, { recursive: true, force: true }); });
  // No morning brief here: it is due from 08:30, and a test must not depend on what time it is run.
  store.updateSettings({ coordinatorThreadId: CHIEF, morningBriefEnabled: false });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  const runs = [], calls = [];
  let reads = 0;
  client.callTool = async (name, args) => {
    calls.push({ name, args });
    if (name === "t3_thread_send" || name === "t3_thread_send_attachments") {
      const runId = `run-${runs.length + 1}`;
      runs.push({ runId, status: "running", at: runs.length * 10 + 1 });
      return { threadId: args.threadId, runId };
    }
    if (name === "t3_thread_interrupt") return { ok: true };
    if (name === "t3_thread_launch") return { threadId: "launched-1" };
    if (name === "t3_pending_request") return { requests: [] };
    if (name !== "t3_thread_read") return {};
    reads++;
    const err = failRead(args, runs);
    if (err) throw err;
    const items = runs.filter(r => r.status === "completed").map(r => ({ position: r.at, itemId: "i" + r.at, runId: r.runId,
      type: "assistant_message", role: "assistant", status: "completed", text: "Reply " + r.runId.slice(4) }))
      .filter(i => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: CHIEF, status: runs.at(-1)?.status ?? "idle" }, recentRuns: runs.map(r => ({ ...r })),
      items, nextPosition: items.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: false };
  };
  Object.assign(service, { client, ensureCoordinatorThread: async () => CHIEF, ensureVoiceCoordinatorThread: async () => CHIEF,
    syncFromT3: sync });
  const post = (content, channelId = "everything", more = {}) => { const p = service.postChatMessage({ channelId, content, ...more }); p.catch(() => {}); return p; };
  const list = (channelId = "everything") => (store.getState().messagesByChannel[channelId] ?? []).filter(m => !/^Welcome to/.test(m.content));
  const said = () => calls.filter(c => /^t3_thread_send/.test(c.name)).map(c => c.args.message);
  const finish = (n, status = "completed") => { runs[n].status = status; };
  const ask = (content = "Hello?", source = "chat") => service.sendChatMessage({ channelId: "everything", content, source });
  return { dir, post, list, said, finish, store, service, client, runs, calls, ask, count: name => calls.filter(c => c.name === name).length };
}

const shape = list => list.map(m => m.role === "user" ? `${m.content}:${m.deliveryStatus}` : m.streaming ? "..." : m.content);
const idle = z => until(() => !z.service.getSnapshot().coordinator.busy);

test("messages sent during a turn show at once, in order, and get one reply together", async t => {
  const z = zeus(t);
  z.post("One");
  await until(() => z.runs.length === 1);
  z.post("Two", "everything", { clientId: "c2" });
  z.post("Three");
  assert.deepEqual(shape(z.list()), ["One:seen", "...", "Two:waiting", "Three:waiting"]);
  assert.equal(z.service.hasClientMessage("c2"), true, "a repeated request is still recognised");
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(z.runs.length, 1, "nothing goes out during the turn");
  z.finish(0);
  await until(() => z.runs.length === 2);
  const sent = z.said()[1];
  assert.match(sent, /these 2 messages[\s\S]*1\. Two[\s\S]*2\. Three/);
  assert.equal(sent.match(/Two/g).length, 1, "not repeated as context");
  z.finish(1);
  await idle(z);
  assert.deepEqual(shape(z.list()), ["One:seen", "Reply 1", "Two:seen", "Three:seen", "Reply 2"]);
  assert.equal(z.runs.length, 2);
});

test("waiting messages keep their channel and their files", async t => {
  const z = zeus(t);
  const other = z.store.createChannel({ name: "garden", description: "" });
  const file = z.store.saveUpload({ name: "a.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) });
  z.client.uploadAttachmentToT3 = async () => ({ id: "t3-file", type: "image", name: "a.png", mimeType: "image/png", sizeBytes: 3 });
  z.post("One");
  await until(() => z.runs.length === 1);
  z.post("Roses", other.id, { attachments: [file] });
  await new Promise(r => setTimeout(r, 5));
  z.post("Two");
  z.finish(0);
  await until(() => z.runs.length === 2);
  assert.match(z.said()[1], /Roses/);
  assert.doesNotMatch(z.said()[1], /Two/);
  assert.deepEqual(z.calls.find(c => c.name === "t3_thread_send_attachments").args.attachments.map(a => a.id), ["t3-file"]);
  z.finish(1);
  await until(() => z.runs.length === 3);
  z.finish(2);
  await idle(z);
  assert.deepEqual(shape(z.list(other.id)), ["Roses:seen", "Reply 2"]);
  assert.deepEqual(shape(z.list()), ["One:seen", "Reply 1", "Two:seen", "Reply 3"]);
});

test("Stop ends the reply, and what waits goes out next, once", async t => {
  const z = zeus(t);
  z.post("One");
  await until(() => z.runs.length === 1);
  z.post("Two");
  await z.service.interruptCoordinator();
  await until(() => z.runs.length === 2);
  z.finish(0, "interrupted");
  await until(() => /stopped before it finished/.test(z.list()[1].content));
  assert.equal(z.service.getSnapshot().coordinator.busy, true, "the next turn is still running");
  z.finish(1);
  await idle(z);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(z.runs.length, 2);
  assert.deepEqual(shape(z.list()).slice(2), ["Two:seen", "Reply 2"]);
});

test("Stop before a message has reached T3 keeps it from being sent after all", async t => {
  const z = zeus(t);
  let go; z.service.ensureCoordinatorThread = () => new Promise(r => { go = () => r(CHIEF); });
  z.post("One");
  z.post("Two");
  const slow = go;
  z.service.ensureCoordinatorThread = async () => CHIEF;
  await z.service.interruptCoordinator();
  slow();
  await until(() => z.runs.length === 1);
  z.finish(0);
  await idle(z);
  assert.equal(z.runs.length, 1);
  assert.match(z.said()[0], /Two/);
  assert.match(z.list()[1].content, /stopped this before it was sent/);
});

test("Stop as a turn ends by itself does not unlock or stop the next one", async t => {
  const z = zeus(t);
  const interrupt = z.client.interruptThread;
  z.post("One");
  await until(() => z.runs.length === 1);
  z.post("Two");
  z.client.interruptThread = async () => { z.finish(0); await until(() => z.runs.length === 2); };
  await z.service.interruptCoordinator();
  z.client.interruptThread = interrupt;
  assert.equal(z.service.getSnapshot().coordinator.busy, true);
  z.finish(1);
  await idle(z);
  assert.deepEqual(shape(z.list()), ["One:seen", "Reply 1", "Two:seen", "Reply 2"]);
});

test("a failed turn or a new Chief of Staff model does not hold them back or send them twice", async t => {
  const z = zeus(t);
  z.post("One");
  await until(() => z.runs.length === 1);
  z.post("Two");
  // Another model can mean another thread.
  z.service.ensureCoordinatorThread = async () => "chief-2";
  z.finish(0, "failed");
  await until(() => z.runs.length === 2);
  assert.equal(z.calls.filter(c => c.name === "t3_thread_send").at(-1).args.threadId, "chief-2");
  z.finish(1);
  await idle(z);
  assert.equal(z.list()[1].failed, true);
  assert.deepEqual(shape(z.list()).slice(2), ["Two:seen", "Reply 2"]);
  assert.equal(z.runs.length, 2);
});

test("with T3 away they go on waiting, and go out once it is back", async t => {
  let away = false;
  const z = zeus(t, { failRead: () => away && new TypeError("fetch failed"), sync: async () => { if (away) throw new TypeError("fetch failed"); } });
  z.post("One");
  await until(() => z.runs.length === 1);
  z.post("Two");
  z.finish(0);
  z.service.ensureCoordinatorThread = async () => { away = true; return CHIEF; };
  await until(() => away);
  await idle(z);
  assert.deepEqual(shape(z.list()), ["One:seen", "Reply 1", "Two:waiting"]);
  await z.service.tick();
  assert.equal(z.runs.length, 1);
  away = false;
  z.service.connectionError = null;
  z.service.ensureCoordinatorThread = async () => CHIEF;
  await z.service.tick();
  await until(() => z.runs.length === 2);
  await z.service.tick();
  z.finish(1);
  await idle(z);
  assert.deepEqual(shape(z.list()), ["One:seen", "Reply 1", "Two:seen", "Reply 2"]);
  assert.equal(z.runs.length, 2);
});

test("they survive a crash and a restart, and one already handed over is not sent again", async t => {
  const a = zeus(t);
  a.post("One");
  await until(() => a.runs.length === 1);
  a.post("Two");
  // As a crash leaves it: whatever was on disk at this moment.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wait-"));
  fs.cpSync(a.dir, dir, { recursive: true });
  const b = zeus(t, { dir });
  assert.equal(b.list().at(-1).deliveryStatus, "waiting");
  await b.service.tick();
  await until(() => b.runs.length === 1);
  assert.match(b.said()[0], /Two/);
  const later = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wait-"));
  fs.cpSync(dir, later, { recursive: true });
  const c = zeus(t, { dir: later });
  await c.service.tick();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(c.runs.length, 0);
  assert.match(c.list().at(-1).content, /Zeus restarted/);
  assert.equal(c.list().filter(m => m.content === "Two").length, 1);
});

test("one that cannot be saved is refused, so the phone gives the text back", async t => {
  const z = zeus(t);
  z.post("One");
  await until(() => z.runs.length === 1);
  const flush = z.store.flush;
  z.store.flush = () => { throw Error("disk full"); };
  await assert.rejects(z.service.postChatMessage({ channelId: "everything", content: "Two" }), /could not save/);
  z.store.flush = flush;
  assert.equal(z.list().some(m => m.content === "Two"), false);
  z.finish(0);
  await idle(z);
});

test("a long wait is never moved to the history, and one turn is never overfilled", () => {
  const m = (id, files, at) => ({ id, role: "user", deliveryStatus: "waiting", content: id, createdAt: at, attachments: Array(files).fill({ name: "f" }) });
  assert.deepEqual(nextWaiting({ x: [m("b", 0, "2")], y: [m("a", 5, "1"), m("c", 5, "3"), m("d", 0, "4")] }).messages.map(x => x.id), ["a"]);
  assert.equal(nextWaiting({ x: [{ ...m("a", 0, "1"), deliveryStatus: "seen" }] }), null);
});
