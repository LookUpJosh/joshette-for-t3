// The same, through the service that sends a call's turn. T3 is a fake here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";

const VOICE = "voice-1";
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-recap-")), store = new DuetStore(dir), service = new DuetService(store);
  const client = new T3McpClient("http://127.0.0.1:1", "test"), items = [], runs = [], sent = [];
  let failing = false;
  const add = (runId, item) => items.push({ position: items.length, itemId: `i${items.length}`, runId, status: "completed", updatedAt: new Date().toISOString(), ...item });
  client.callTool = async (name, args) => {
    if (/^t3_thread_send/.test(name)) {
      if (failing) throw new Error("T3 did not take it");
      const run = { runId: `run-${runs.length + 1}`, ordinal: runs.length + 1, status: "completed", completedAt: new Date().toISOString() };
      runs.push(run);
      sent.push(args.message);
      add(run.runId, { type: "user_message", role: "user", text: args.message, messageId: `message:mcp:client:thread-send:${args.clientRequestId}`, createdBy: "agent", creationSource: "mcp" });
      add(run.runId, { type: "assistant_message", role: "assistant", text: "Right.", createdBy: "agent", creationSource: "provider" });
      return { threadId: VOICE, runId: run.runId };
    }
    if (name !== "t3_thread_read") return {};
    const after = items.filter(i => i.position > (args.afterPosition ?? -1)), page = after.slice(0, args.limit ?? 100);
    return { thread: { threadId: VOICE, status: "idle", latestRunId: runs.at(-1)?.runId, itemCount: items.length },
      recentRuns: runs.slice(-(args.runLimit ?? 10)), items: page, nextPosition: page.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: page.length < after.length };
  };
  store.updateSettings({ voiceCoordinatorThreadId: VOICE });
  Object.defineProperty(service.push, "enqueue", { value: () => {} });
  Object.assign(service, { client, ensureVoiceCoordinatorThread: async () => VOICE, syncFromT3: async () => {} });
  t.after(async () => { service.stop(); await sleep(1300); fs.rmSync(dir, { recursive: true, force: true }); });
  return {
    sent,
    fail: on => { failing = on; },
    typed: (content, more = {}) => store.addMessage({ channelId: "everything", role: "user", source: "chat", content, ...more }),
    say: content => service.sendChatMessage({ channelId: "everything", content, source: "voice" }),
  };
}

test("a call turn hears of a message still waiting for Zeus", async t => {
  const z = await call(t);
  z.typed("the parked question", { deliveryStatus: "waiting" });
  await z.say("Did you see what I typed?");
  assert.match(z.sent.at(-1), /not answered yet\): the parked question/);
});

test("a call turn that T3 did not take keeps its chat lines for the next one", async t => {
  const z = await call(t);
  await z.say("Hello.");
  z.typed("the thing I typed meanwhile");
  z.fail(true);
  await z.say("Did you get that?").catch(() => {});
  z.fail(false);
  await z.say("And now?");
  assert.equal(z.sent.length, 2);
  assert.match(z.sent.at(-1), /the thing I typed meanwhile/);
});
