// The shadow test of a faster reply (docs/voice-shadow.md) in a call on the pretend iPhone: off, the call asks nothing
// extra; on, it asks at each pause and notes one line, and what is sent, spoken and shown is the same as with it off.
import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";

const skip = !browser && "no Edge or Chrome";

/** One spoken turn with a pause in the middle, and Zeus's reply. `SWITCH_ON` says whether the switch is on. */
const turn = `
  const asks = () => z.asked.filter(([at]) => at === "/api/voice/shadow").map(([, b]) => b.said);
  const noted = () => z.asked.filter(([at, b]) => at === "/api/voice/event" && b.event === "shadow").map(([, b]) => b.detail);
  z.answer = (at, body) => at !== "/api/voice/shadow" ? null : new Response(JSON.stringify({ ms: 40, replies: [
    { model: "claude-m", verdict: /go$/.test(body.said) ? "done" : "wait", sentence: "Yes.", handoff: false, verdictMs: 20, sentenceMs: 30 }] }), { status: 200, headers: { "content-type": "application/json" } });
  if (SWITCH_ON) z.show({ settings: { ...z.snap.settings, voiceShadow: true } });
  await wait(150);
  await z.call();
  // Half a thought, 0.7 s of quiet, the rest. Then the call sends it after its own pause, as it always does.
  await z.words("so I was thinking", false);
  await wait(700);
  const went = performance.now();
  await z.words("so I was thinking we should go", false);
  await z.need("the turn is sent", () => z.chats.length === 1, 9000);
  const pause = Math.round((performance.now() - went) / 100) / 10;
  z.say("m1", 0, "Good idea.", true);
  await z.need("the reply is spoken", () => z.spoken.length === 1);
  await z.need("the mic is back", () => window.mic?.open, 15000);
  await wait(400);
  return { chats: z.chats, spoken: z.spoken, pause, stage: z.stage(), alert: z.alert(), asks: asks(), noted: noted(),
    others: [...new Set(z.asked.map(([at]) => at))].filter((at) => at !== "/api/voice/shadow").sort() };`;

test("a call with the shadow test off and on", { skip, timeout: 300_000 }, async (t) => {
  const run = await callPage(t);
  const off = await run(turn.replace("SWITCH_ON", "false"));
  const on = await run(turn.replace("SWITCH_ON", "true"));

  await t.test("off: nothing is asked and nothing is noted", () => {
    assert.deepEqual([off.asks, off.noted], [[], []]);
    assert.deepEqual(off.chats, ["so I was thinking we should go"]);
  });

  await t.test("on: each pause is asked about, and the turn gets one line of numbers", () => {
    assert.deepEqual(on.asks, ["so I was thinking", "so I was thinking we should go"]);
    assert.equal(on.noted.length, 1);
    // Finished, so it would have spoken once 1.2 s had passed and the voice was ready (the pretend phone's voice takes
    // about 1.4 s), sooner than the live reply; the pause in the middle was too short to talk into.
    const [, would, live] = /^m (\d\.\d)s done text 0\.[2-6]s cut 0 \/ live (\d+\.\d)s \/ asked 2$/.exec(on.noted[0]) ?? [];
    assert.ok(Number(would) >= 1.2 && Number(would) < Number(live), on.noted[0]);
    assert.doesNotMatch(on.noted[0], /thinking|Good idea|Yes/, "no words in the voice log");
  });

  await t.test("on: the call itself is as it was", () => {
    for (const what of ["chats", "spoken", "stage", "alert", "others"]) assert.deepEqual(on[what], off[what], what);
    assert.ok(Math.abs(on.pause - off.pause) <= 0.3, `the turn was sent after ${on.pause} s with it on and ${off.pause} s with it off`);
  });

  await t.test("the switch is in the call settings, and saves the one setting", async () => {
    const r = await run(`
      // The sheet also holds the listening test, which asks for its own state.
      z.answer = (at) => at !== "/api/voice/compare" ? null : new Response(JSON.stringify({ lines: [], labels: [], pick: null, revealed: null }), { status: 200, headers: { "content-type": "application/json" } });
      await z.call();
      z.tap("Voice settings");
      await z.need("the settings open", () => document.querySelector('button[role="switch"][aria-label="Test a faster reply"]'));
      const sw = document.querySelector('button[role="switch"][aria-label="Test a faster reply"]');
      const before = [sw.getAttribute("aria-checked"), sw.textContent];
      sw.click();
      await z.need("saved", () => z.asked.some(([at, b]) => at === "/api/settings" && b));
      return { before, saved: z.asked.filter(([at, b]) => at === "/api/settings" && b).map(([, b]) => b) };`);
    assert.deepEqual(r, { before: ["false", "Off"], saved: [{ voiceShadow: true }] });
  });
});
