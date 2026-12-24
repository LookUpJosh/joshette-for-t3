import test from "node:test";
import assert from "node:assert/strict";
import { CallChime, CHIME_LEVEL, CHIME_SECONDS } from "../web/src/callChime.ts";

function audio(state = "running") {
  const log = { started: [], stopped: [], ramps: [], targets: [] };
  return { log, state, currentTime: 5, destination: "out", resume: async () => {},
    createGain: () => ({ connect: (to) => { log.out = to; }, disconnect() {}, gain: {
      setValueAtTime: (v, t) => log.ramps.push([v, t]), linearRampToValueAtTime: (v, t) => log.ramps.push([v, t]),
      cancelScheduledValues() {}, setTargetAtTime: (v, t) => log.targets.push([v, t]) } }),
    createBufferSource: () => ({ connect() {}, start: (t) => log.started.push(t), stop: (t) => log.stopped.push(t) }) };
}
async function chime(sound = {}) {
  const clock = { ms: 1000 };
  const c = new CallChime(async () => sound, () => clock.ms);
  await c.load();
  return { c, clock };
}

test("the chime plays once per call, when the mic opens, quiet and short", async () => {
  const { c } = await chime();
  const ctx = audio();
  assert.equal(await c.ready(ctx), false, "no call, no chime");
  assert.equal(c.arm(), true);
  assert.deepEqual(ctx.log.started, [], "opening alone is silent");
  assert.equal(await c.ready(ctx), true);
  assert.equal(await c.ready(ctx), false, "the mic reopens every turn, the chime does not");
  assert.deepEqual(ctx.log.started, [5]);
  assert.deepEqual(ctx.log.stopped, [5 + CHIME_SECONDS]);
  assert.equal(Math.max(...ctx.log.ramps.map(([v]) => v)), CHIME_LEVEL);
  assert.deepEqual(ctx.log.ramps.at(-1), [0, 5 + CHIME_SECONDS], "fades instead of being cut");
  assert.equal(ctx.log.out, "out", "without a loudspeaker to borrow, straight to the output");
  c.arm();
  assert.equal(await c.ready(ctx), true, "the next call gets its own");
});

test("no file, no network or sleeping audio never holds up a call", async () => {
  const none = await chime(null);
  assert.equal(none.c.arm(), false, "the caller keeps its own tone");
  assert.equal(await none.c.ready(audio()), false);
  const failed = new CallChime(async () => { throw new Error("offline"); });
  await failed.load();
  assert.equal(failed.arm(), false);
  const { c } = await chime();
  c.arm();
  assert.equal(await c.ready(audio("suspended")), false);
  assert.equal(await c.ready(audio()), false, "never late, over the user's words");
  const waking = audio("interrupted");
  waking.resume = async () => { waking.state = "running"; };
  c.arm();
  assert.equal(await c.ready(waking), true, "opening the mic can pause sound for a moment");
  const slow = audio("interrupted");
  slow.resume = async () => { c.stop(); slow.state = "running"; };
  c.arm();
  assert.equal(await c.ready(slow), false, "the user spoke while it was waking");
});

test("it gets out of the way when the user talks or the call ends", async () => {
  const { c } = await chime();
  const ctx = audio();
  c.arm();
  await c.ready(ctx);
  c.stop();
  assert.equal(ctx.log.targets[0][0], 0);
  assert.ok(ctx.log.stopped.at(-1) < 5.2);
  c.arm();
  c.stop();
  assert.equal(await c.ready(ctx), false, "a call that closed before the mic opened stays silent");
});

test("the chime is not taken for speech, and real words always are", async () => {
  const { c, clock } = await chime();
  assert.equal(c.heardAsWords("ding"), false, "nothing played");
  c.arm();
  await c.ready(audio());
  for (const heard of ["Ding", "ding dong", "[Music]", "Bong.", "♪"]) assert.equal(c.heardAsWords(heard), true, heard);
  for (const said of ["ping the server", "ding what's running", "hey", "no", "stop the music app"]) assert.equal(c.heardAsWords(said), false, said);
  clock.ms += 3000;
  assert.equal(c.heardAsWords("bell"), false, "later on it is the user");
});

test("on the iPhone the chime plays on the reply loudspeaker, and not again when the mic opens", async () => {
  const { c } = await chime();
  const ctx = audio();
  c.arm();
  assert.equal(await c.ready(ctx, "loud"), true);
  assert.equal(ctx.log.out, "loud");
  assert.equal(await c.ready(ctx), false);
  assert.equal(ctx.log.started.length, 1);
});
