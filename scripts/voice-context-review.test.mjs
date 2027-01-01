// A second session's cases against the first version of the call recap, kept after its findings were fixed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CoordinatorContextManager, voiceRecap } from "../server/src/duet/contextBuilder.ts";

let n = 0;
const msg = (role, content, extra = {}) => ({ id: `r${++n}`, channelId: "everything", role, content, source: "chat", createdAt: new Date().toISOString(), ...extra });
const input = (channelMessages, extra = {}) => ({
  mode: "voice", coordId: "c", channel: { id: "everything", name: "everything" }, userMessage: "Q",
  projects: [], threads: [], memories: [], rules: [], channelMessages, ...extra,
});
const turn = (m, list, extra) => m.buildEnvelope(input(list, extra));

test("an event mirrored into two chats is told once across a channel switch", () => {
  const m = new CoordinatorContextManager();
  turn(m, [msg("assistant", "Build failed", { source: "proactive", sameAs: "e1" })]);
  const text = turn(m, [msg("assistant", "Build failed", { source: "proactive", sameAs: "e1", channelId: "b" })], { channel: { id: "b", name: "b" } }).message;
  assert.doesNotMatch(text, /Build failed/);
});

test("cutting long text never splits an emoji", () => {
  for (let pad = 0; pad < 4; pad++) {
    const text = voiceRecap([msg("assistant", "a".repeat(pad) + "😀".repeat(2000))]).join("\n");
    assert.ok(text.isWellFormed(), `lone surrogate at pad ${pad}`);
  }
});

// --- expected to hold ---
test("size stays bounded with every part huge", () => {
  const huge = () => msg("assistant", "w ".repeat(200000), {
    detail: "d ".repeat(200000), cards: Array(50).fill({ title: "t".repeat(5000) }),
    attachments: Array(50).fill({ name: "f".repeat(500) }), quotes: Array(6).fill({ by: "user", text: "q".repeat(3000) }),
  });
  const list = Array.from({ length: 30 }, huge);
  const lines = voiceRecap(list);
  assert.ok(lines.join("\n").length <= 3100);
});

test("streaming for several turns, then done, then silent", () => {
  const m = new CoordinatorContextManager(), r = msg("assistant", "part", { streaming: true }), list = [r];
  assert.match(turn(m, list).message, /not finished/);
  for (let i = 0; i < 2; i++) assert.equal(turn(m, list).message, "Q"); // unchanged, so not told again
  list[0] = { ...r, streaming: false, content: "final" };
  assert.match(turn(m, list).message, /final/);
  assert.equal(turn(m, list).message, "Q");
});

test("rollover re-tells recent chat, then no repeats over many turns", () => {
  const m = new CoordinatorContextManager(), list = [msg("user", "KEEPME")];
  let rolls = 0;
  for (let i = 0; i < 80; i++) {
    const b = turn(m, list);
    if (b.rolledOver) { rolls++; assert.match(b.message, /KEEPME/); }
    else if (i) assert.equal(b.message, "Q", `turn ${i}`);
  }
  assert.ok(rolls >= 2);
});

test("switch A, B, A: no repeats; removed and edited messages do not break it", () => {
  const m = new CoordinatorContextManager(), a = [msg("user", "AAA"), msg("user", "A2")], b = [msg("user", "BBB")];
  const B = { channel: { id: "b", name: "b" } };
  turn(m, a);
  assert.match(turn(m, b, B).message, /BBB/);
  assert.doesNotMatch(turn(m, a).message, /AAA|A2/);
  a.pop(); a[0] = { ...a[0], content: "edited" };
  const after = turn(m, a).message;
  assert.match(after, /edited/); // a changed message is news
  assert.doesNotMatch(after, /AAA/);
  assert.equal(turn(m, [], {}).message, "Q");
});
