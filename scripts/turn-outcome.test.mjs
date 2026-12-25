import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient, T3McpError } from "../server/src/t3/mcpClient.ts";

// Recorded from a real thread that hit a usage limit; ids and text replaced.
const recorded = JSON.parse(fs.readFileSync(new URL("./fixtures/chief-usage-cap.json", import.meta.url), "utf8"));
const id = recorded.thread.threadId, runId = recorded.recentRuns[0].runId;

function chief(t, { status = "failed", items = [], keepError = status === "failed", source = "chat", onRead } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-turn-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true }); });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  let sent = false;
  client.callTool = async (name, args) => {
    if (name === "t3_thread_send") { sent = true; return { threadId: id, runId, delivery: "started" }; }
    assert.equal(name, "t3_thread_read");
    onRead?.();
    const page = structuredClone(recorded);
    page.thread.status = page.recentRuns[0].status = status;
    page.items = !sent ? [] : [page.items[0], ...items.map((x, i) => ({ position: 316 + i, sourceThreadId: id,
      itemId: "extra" + i, runId, status: "completed", ...x })), ...(keepError ? [{ ...page.items[1], position: 330 }] : [])]
      .filter(i => i.position > (args.afterPosition ?? -1));
    page.nextPosition = page.items.at(-1)?.position ?? 314;
    return page;
  };
  Object.assign(service, { client, ensureCoordinatorThread: async () => id, ensureVoiceCoordinatorThread: async () => id,
    syncFromT3: async () => {}, capabilities: [{ provider: "codex", instanceId: "codex", label: "Codex", models: [] }] });
  const prepared = [];
  service.speak = async p => { prepared.push(p); return { buffer: Buffer.alloc(1), mimeType: "audio/mpeg" }; };
  const spoken = [];
  service.events.on("event", e => { if (e.type === "voice_sentence") spoken.push(e.payload); });
  const ask = () => service.sendChatMessage({ channelId: "everything", content: recorded.items[0].text, source });
  const feed = () => store.getState().messagesByChannel.everything;
  return { dir, service, store, ask, feed, spoken, prepared };
}
const reply = text => ({ type: "assistant_message", text });

test("the first message after a restart reads only the end of a long thread, wherever T3 says that is", async t => {
  for (const [name, total, places] of [["long", 6500, 6500], ["short", 40, 40], ["empty", 0, 0], ["counts more than it has places", 6500, 900]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-tail-")), store = new DuetStore(dir), service = new DuetService(store);
    t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true }); });
    const client = new T3McpClient("http://127.0.0.1:1", "test"), all = Array.from({ length: places }, (_, i) => ({ position: i, itemId: "o" + i, runId: "old", type: "assistant_message", status: "completed", text: "Old words." }));
    let reads = 0, before = null;
    client.callTool = async (tool, args) => {
      if (tool === "t3_thread_send") {
        before = reads;
        all.push({ position: places, itemId: "u", runId: "new", type: "user_message", role: "user", status: "completed", text: args.message }, { position: places + 1, itemId: "a", runId: "new", type: "assistant_message", status: "completed", text: "New words." });
        return { threadId: id, runId: "new", delivery: "started" };
      }
      reads++;
      const items = all.filter((i) => i.position > (args.afterPosition ?? -1)), page = items.slice(0, args.limit ?? 50);
      return { thread: { threadId: id, status: "completed", itemCount: total, latestRunId: before === null ? "old" : "new" }, recentRuns: [{ runId: before === null ? "old" : "new", status: "completed" }], items: page, nextPosition: page.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: items.length > page.length };
    };
    Object.assign(service, { client, ensureCoordinatorThread: async () => id, syncFromT3: async () => {}, collectReplies: async () => {}, capabilities: [] });
    const m = await service.sendChatMessage({ channelId: "everything", content: "Hello", source: "chat" });
    assert.equal(m.content, "New words.", name); assert.ok(before <= (name.startsWith("counts") ? 13 : 4), `${name}: ${before} reads`);
  }
});

test("the recorded capped Chief of Staff turn explains itself", async t => {
  const m = await chief(t).ask();
  assert.equal(m.failed, true);
  assert.match(m.content, /Codex has reached its usage limit/);
  assert.match(m.content, /try again at 3:51 PM\./);
  assert.match(m.content, /Settings, under Zeus's model/);
  assert.doesNotMatch(m.content, /Done|https?:/);
  assert.ok(m.activities.some(a => a.status === "error"));
});

test("voice speaks the cap reason and closes the stream once", async t => {
  const x = chief(t, { source: "voice" });
  await x.ask();
  const said = x.spoken.map(s => s.text).join(" ");
  assert.match(said, /Codex has reached its usage limit/);
  assert.match(said, /3:51 PM/);
  assert.match(said, /voice settings/);
  assert.doesNotMatch(said, /Done|\*/);
  assert.equal(x.spoken.filter(s => s.final).length, 1);
});

test("a cap after partial text keeps the text and adds the reason", async t => {
  const m = await chief(t, { items: [reply("I checked the first file.")] }).ask();
  assert.match(m.content, /^I checked the first file\.\n\n\*\*Codex has reached its usage limit, so I couldn't finish/);
});

test("interrupted, unexplained and empty turns never read as success", async t => {
  for (const [status, pattern] of [["interrupted", /stopped before it finished/], ["cancelled", /stopped before it finished/],
    ["failed", /That turn failed.*T3 gave no reason/], ["completed", /ended without a reply/]]) {
    const m = await chief(t, { status, keepError: false }).ask();
    assert.equal(m.failed, true, status);
    assert.match(m.content, pattern);
    assert.doesNotMatch(m.content, /Done/);
  }
});

test("after five minutes the chat says the reply will still come", async t => {
  const real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  t.after(() => { Date.now = real; });
  const m = await chief(t, { status: "running", keepError: false, onRead: () => { skew += 200_000; } }).ask();
  assert.equal(m.failed, true);
  assert.match(m.content, /still working on this.*longer than 5 minutes.*will appear here when it is done/);
});

test("text, card-only, reaction-only and saved-only replies still succeed", async t => {
  const block = (kind, body) => reply("```duet-" + kind + "\n" + body + "\n```");
  const ok = (item) => chief(t, { status: "completed", keepError: false, items: [item] });
  let m = await ok(reply("All good.")).ask();
  assert.equal(m.content, "All good.");
  assert.equal(m.failed, undefined);
  m = await ok(block("approval", '{"title":"Ship it","actionType":"custom","summary":"Ship"}')).ask();
  assert.equal(m.content, "Prepared the following update:");
  assert.equal(m.cards.length, 1);
  assert.equal(m.failed, undefined);
  const x = ok(block("react", '{"emoji":"👍"}'));
  await x.service.sendChatMessage({ channelId: "everything", content: "Thanks, that is all." });
  assert.equal(x.feed().at(-1).role, "user");
  assert.deepEqual(x.feed().at(-1).reactions.map(r => [r.by, r.emoji]), [["zeus", "👍"]]);
  m = await ok(block("memory", '{"content":"Likes tea"}')).ask();
  assert.equal(m.content, "Saved.");
  assert.equal(m.failed, undefined);
});

test("a failed morning brief is not announced as ready", async t => {
  const x = chief(t);
  const m = await x.service.runMorningBrief();
  assert.equal(m.failed, true);
  assert.equal(m.cards, undefined);
});

test("a retried send is recognised by its client id", async t => {
  const x = chief(t, { status: "completed", keepError: false, items: [reply("Hi.")] });
  assert.equal(x.service.hasClientMessage("abc"), false);
  await x.service.sendChatMessage({ channelId: "everything", content: "hello", clientId: "abc" });
  assert.equal(x.service.hasClientMessage("abc"), true);
});

test("voice speaks a line before a tool call and then the whole answer", async t => {
  const x = chief(t, { source: "voice", status: "completed", keepError: false, items: [
    reply("Let me check that thread."), { type: "dynamic_tool", title: "t3_thread_read" },
    reply("It finished ten minutes ago.\n\nAll tests passed.")] });
  const m = await x.ask();
  assert.deepEqual(x.spoken.map(s => s.text).filter(Boolean),
    ["Let me check that thread.", "It finished ten minutes ago.", "All tests passed."]);
  assert.equal(x.spoken.filter(s => s.final).length, 1);
  assert.doesNotMatch(m.content, /Let me check/);
});

test("a line before a tool call is spoken while the tool is still running, once, and prepared ahead", async t => {
  const items = [reply("Sending that to the build session now."), { type: "dynamic_tool", title: "t3_thread_send", status: "running" }];
  let reads = 0, atTool;
  const x = chief(t, { source: "voice", status: "running", keepError: false, items });
  const call = x.service.client.callTool;
  x.service.client.callTool = async (name, args) => {
    const page = await call(name, args);
    if (name === "t3_thread_read" && ++reads === 6) {
      atTool = x.spoken.map(s => s.text);
      items.push(reply("It has started.\n\nI'll tell you when it's done."));
    }
    if (reads > 9 && page.thread) page.thread.status = page.recentRuns[0].status = "completed";
    return page;
  };
  const m = await x.ask();
  assert.deepEqual(atTool, ["Sending that to the build session now."]);
  assert.deepEqual(x.spoken.map(s => s.text).filter(Boolean),
    ["Sending that to the build session now.", "It has started.", "I'll tell you when it's done."]);
  assert.equal(x.spoken.filter(s => s.final).length, 1);
  assert.deepEqual(x.prepared.map(p => p.race), [true, true, false]);
  assert.equal(m.content, "It has started.\n\nI'll tell you when it's done.");
});

test("written detail and suggested replies reach the chat but are never spoken", async t => {
  const full = 'The full list is in our chat now.\n\n```duet-reply\n{"replies":["Looks good","Add more"]}\n```\n```duet-detail\n**Planting**\n\n- Frost warning. Works offline.\n\n```js\nplant();\n```\n- Last item\n```';
  let reads = 0;
  const items = [{ ...reply(full.slice(0, 1)), status: "streaming" }];
  const x = chief(t, { source: "voice", status: "running", keepError: false, items,
    onRead: () => { items[0].text = full.slice(0, Math.min(full.length, 1 + ++reads * 9)); } });
  x.service.activeSseClients = 1;
  const messages = [];
  x.service.events.on("event", e => { if (e.type === "message") messages.push(e.payload.content); });
  const done = x.ask();
  while (items[0].text.length < full.length) await new Promise(r => setTimeout(r, 20));
  items[0].status = "completed";
  x.service.client.callTool = (orig => async (n, a) => {
    const page = await orig(n, a);
    if (page.thread) page.thread.status = page.recentRuns[0].status = "completed";
    return page;
  })(x.service.client.callTool);
  const m = await done;
  assert.equal(x.spoken.map(s => s.text).join(" ").trim(), "The full list is in our chat now.");
  assert.equal(m.content, "The full list is in our chat now.");
  assert.match(m.detail, /^\*\*Planting\*\*[\s\S]*plant\(\);\n```\n- Last item$/);
  assert.deepEqual(m.suggestions, ["Looks good", "Add more"]);
  assert.ok(messages.length > 0);
  assert.deepEqual(messages.filter(c => /`|duet-|Planting/.test(c)), []);
});

test("grouped sentences are spoken once, in order, with the first alone; off by default", async t => {
  const text = ["All good.", "The build passed.", "It took four minutes.", "I'd try it now.", "Shout if it breaks."].join("\n\n");
  const plain = chief(t, { status: "completed", keepError: false, source: "voice", items: [reply(text)] });
  await plain.ask();
  assert.equal(plain.spoken.filter(s => s.text).length, 5);
  const x = chief(t, { status: "completed", keepError: false, source: "voice", items: [reply(text)] });
  x.store.updateSettings({ voiceGrouping: true });
  await x.ask();
  assert.deepEqual(x.spoken.map(s => s.text).filter(Boolean),
    ["All good.", "The build passed. It took four minutes.", "I'd try it now. Shout if it breaks."]);
  assert.deepEqual(x.prepared.map(p => p.text), x.spoken.map(s => s.text).filter(Boolean));
  assert.equal(x.spoken.filter(s => s.final).length, 1);
});

test("grouping across a tool call loses and repeats nothing", async t => {
  const tool = { type: "tool_call", title: "Reading", status: "running" };
  const x = chief(t, { status: "completed", keepError: false, source: "voice",
    items: [reply("Let me look.\n\nThis takes a second."), tool, reply("Found it.\n\nIt was the cache.")] });
  x.store.updateSettings({ voiceGrouping: true });
  await x.ask();
  assert.equal(x.spoken.map(s => s.text).filter(Boolean).join(" "), "Let me look. This takes a second. Found it. It was the cache.");
});

const REFUSAL = "Unable to send: The current session is still running background agents or commands, and a fresh session would end them.";
/** A thread with a long history, as after a restart, so the first turn asks for a fresh session. */
function afterRestart(t, source, onSend) {
  const x = chief(t, { source, status: "completed", items: [reply("Still here.")] });
  const base = x.service.client.callTool, sends = [];
  x.service.client.callTool = async (name, args) => {
    if (name === "t3_thread_send") { sends.push(args); onSend(args); }
    const page = await base(name, args);
    if (name === "t3_thread_read" && !sends.length) page.nextPosition = 314;
    return page;
  };
  return { ...x, sends };
}
const refuse = () => { const e = new T3McpError(REFUSAL); e.refused = true; throw e; };

test("a refused fresh session carries on in the current one, for chat and voice", async t => {
  for (const source of ["chat", "voice"]) {
    const x = afterRestart(t, source, args => { if (args.freshContext) refuse(); });
    const m = await x.ask();
    assert.equal(m.content, "Still here.", source);
    assert.ok(!m.failed);
    assert.deepEqual(x.sends.map(s => !!s.freshContext), [true, false], source);
    assert.notEqual(x.sends[0].clientRequestId, x.sends[1].clientRequestId);
    assert.equal(x.sends[0].message, x.sends[1].message);
    await x.ask();
    assert.ok(!x.sends[2].freshContext, "the next turn does not ask again");
  }
});

test("a send that may have arrived is never repeated, and calls never read out raw errors", async t => {
  const x = afterRestart(t, "voice", () => { throw new T3McpError("Request timed out for command:mcp:client%3Ac9"); });
  const m = await x.ask();
  assert.equal(x.sends.length, 1);
  assert.match(m.content, /command:mcp:client/);
  const said = x.spoken.map(s => s.text).join(" ");
  assert.match(said, /^Sorry, I couldn't get that through\. The details are in the chat\.$/);
  assert.equal(x.spoken.filter(s => s.final).length, 1);
});

test("a refusal that mentions a session is reported as it is, not retried into a different error", async () => {
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  let calls = 0;
  client.ensureInitialized = async () => {};
  client.postRaw = async body => { calls++; return [{ id: body.id, result: { isError: true, content: [{ type: "text", text: REFUSAL }] } }]; };
  await assert.rejects(client.sendMessage("x", "hi", { freshContext: true }), e => e.refused && e.message === REFUSAL);
  assert.equal(calls, 1);
});

test("a spoken reply with code in it says its last words once, and code alone is only mentioned", async t => {
  const fence = "```js\nconst garden = water(3);\nplant(garden);\n```";
  const x = chief(t, { status: "completed", source: "voice", items: [reply(`I changed the script. ${fence}\n\nIt waters twice a day now. Tell me if that is too much`)] });
  await x.ask();
  assert.equal(x.spoken.map(s => s.text).filter(Boolean).join(" "), "I changed the script. It waters twice a day now. Tell me if that is too much");
  const only = chief(t, { status: "completed", source: "voice", items: [reply(fence)] });
  await only.ask();
  assert.equal(only.spoken.map(s => s.text).filter(Boolean).join(" "), "I put the code in the chat.");
});

test("a phone that lost the line gets the call reply again, marked as such", async t => {
  const x = chief(t, { status: "completed", source: "voice", items: [reply("All is well. The beds are dry.")] });
  await x.ask();
  const again = x.service.sentencesAgain();
  assert.deepEqual(again.map(({ again: a, ...s }) => s), x.spoken);
  assert.ok(again.length && again.every(s => s.again === true));
});

test("what was said in a call is on disk a moment later, and is not sent again after a restart", async t => {
  const x = chief(t, { source: "voice" });
  x.service.ensureVoiceCoordinatorThread = () => new Promise(() => {});
  void x.ask();
  await new Promise(r => setTimeout(r, 200));
  const [user, zeus] = new DuetStore(x.store.dataDir ?? x.dir).getState().messagesByChannel.everything.slice(-2);
  assert.equal(user.content, recorded.items[0].text);
  assert.notEqual(user.deliveryStatus, "waiting");
  assert.match(zeus.content, /restarted before this was sent to T3/);
});

test("a reply in a channel marks it as unread, a spoken one does not", async t => {
  const x = chief(t, { status: "completed", items: [reply("Done.")] });
  // Only what comes after the count began counts, and both can fall into one millisecond.
  x.store.badge(); await new Promise(r => setTimeout(r, 5));
  await x.ask();
  assert.equal(x.store.unseenByChat().everything, 1);
  const y = chief(t, { status: "completed", source: "voice", items: [reply("Done.")] });
  y.store.badge(); await new Promise(r => setTimeout(r, 5));
  await y.ask();
  assert.equal(y.store.unseenByChat().everything, 0);
});
