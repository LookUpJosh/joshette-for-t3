import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { deliver, findOut } from "../web/src/answerFlow.ts";

// What the phone says about a tap whose request got no reply. "Not sent" is a claim: it is only made once Zeus has said
// so itself, by the tap's id.

const lost = () => new TypeError("Failed to fetch");
const refused = (message) => Object.assign(new Error(message), { status: 409 });

/** A stand-in for Zeus and the connection to it. `down` drops requests before they arrive, `deaf` drops the replies. */
function zeus() {
  const z = { down: false, deaf: false, state: "none", posts: 0, sealed: false, phases: [], clock: 0, asked: 0 };
  const reach = async (work) => {
    if (z.down) throw lost();
    const out = work();
    if (z.deaf) throw lost();
    return out;
  };
  z.calls = {
    post: () => reach(() => {
      if (z.sealed) throw refused("This answer was undone, so it was not sent.");
      z.posts++;
      if (z.state === "none") z.state = "waiting";
      return { waitMs: 5000 };
    }),
    status: () => reach(() => { z.asked++; return { state: z.state, waitMs: z.state === "waiting" ? 1200 : 0 }; }),
    seal: () => reach(() => {
      if (z.state === "sending" || z.state === "sent" || z.state === "unsure") return { undone: false };
      z.sealed = true;
      z.state = "undone";
      return { undone: true };
    }),
  };
  z.options = (onSleep = () => {}) => ({
    onPhase: (p) => z.phases.push(p), stopped: () => false, now: () => z.clock,
    sleep: async (ms) => { z.clock += ms; await onSleep(); }, retryMs: 2000, giveUpMs: 45_000, checkMs: 3000,
  });
  return z;
}

test("a tap that arrives is held, with the time Zeus gives it", async () => {
  const z = zeus();
  assert.deepEqual(await deliver(z.calls, z.options()), { kind: "held", waitMs: 5000 });
  assert.deepEqual(z.phases, []);
});

test("a tap whose reply is lost is never called not sent: the phone says it does not know, asks by the tap's id, and shows what happened", async () => {
  const z = zeus();
  z.deaf = true;
  // Zeus has the tap and sends it on while the phone hears nothing. Then the phone is back.
  const out = await deliver(z.calls, z.options(() => {
    if (z.clock >= 6000 && z.state === "waiting") z.state = "sent";
    if (z.clock >= 60_000) z.deaf = false;
  }));
  assert.deepEqual(out, { kind: "arrived", state: "sent" }, "the session got it, so the phone says so");
  assert.equal(z.phases[0], "retrying");
  assert.equal(z.phases.at(-1), "unknown", "after the tries it says that it isn't known yet");
  assert.ok(z.asked >= 1, "Zeus was asked about this tap");
  assert.equal(z.sealed, false);
});

test("a tap that never arrived is said to be not sent only after Zeus confirms it, and can then never arrive late", async () => {
  const z = zeus();
  z.down = true;
  let done = false;
  const going = deliver(z.calls, z.options(() => { if (z.clock >= 120_000) z.down = false; })).then((out) => { done = true; return out; });
  const out = await going;
  assert.ok(done && z.clock >= 120_000, "nothing was claimed while Zeus could not be reached, however long it took");
  assert.equal(out.kind, "notSent");
  assert.equal(z.sealed, true);
  await assert.rejects(z.calls.post(), /undone/, "a late copy of the tap is refused");
  assert.equal(z.posts, 0);
});

test("a short gap is ridden out with the same tap", async () => {
  const z = zeus();
  z.down = true;
  const out = await deliver(z.calls, z.options(() => { if (z.clock >= 6000) z.down = false; }));
  assert.deepEqual(out, { kind: "held", waitMs: 5000 });
  assert.deepEqual([...new Set(z.phases)], ["retrying"]);
});

test("an answer Zeus turns down is not sent, in Zeus's own words, at once", async () => {
  const z = zeus();
  z.calls.post = async () => { throw refused("This question is already closed."); };
  assert.deepEqual(await deliver(z.calls, z.options()), { kind: "notSent", refused: "This question is already closed." });
});

test("Cancel while the phone can't tell: taken back if it still can be, and the truth if it had already gone", async () => {
  const held = zeus();
  held.state = "waiting";
  held.down = true;
  assert.deepEqual(await findOut(held.calls, held.options(() => { held.down = false; }), true), { kind: "notSent" });
  const gone = zeus();
  gone.state = "sent";
  assert.deepEqual(await findOut(gone.calls, gone.options(), true), { kind: "arrived", state: "sent" });
});

test("a tap that was taken over or whose card went away says nothing", async () => {
  const z = zeus();
  z.down = true;
  let stop = false;
  const out = await deliver(z.calls, { ...z.options(() => { stop = true; }), stopped: () => stop });
  assert.deepEqual(out, { kind: "stopped" });
});

test("the card has no way left to say \"Not sent\" on its own", () => {
  const card = fs.readFileSync(new URL("../web/src/components/QuestionCard.tsx", import.meta.url), "utf8");
  // The two places that say it: what Zeus said became of the tap, and a failure Zeus recorded on the card.
  const said = card.split("\n").filter((l) => /Not sent/.test(l) && !/^\s*(?:\/\/|\/?\*)/.test(l));
  assert.equal(said.length, 2, said.join("\n"));
  assert.ok(said.some((l) => l.includes("out.refused")) && said.some((l) => l.includes('answer?.state === "failed"')));
  assert.doesNotMatch(card, /Still trying…"\s*:/, "the old line that hid the doubt is gone");
  assert.match(card, /It isn't known yet whether your answer arrived/);
});
