import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { onACall } from "./lib/callPage.mjs";

const real = { skip: !browser && "no Edge or Chrome", timeout: 90_000 };

test("the user's words show while they talk, over a breath, and go once they are sent", real, async (t) => {
  const seen = await onACall(t, `
    await call();
    const looks = [heard()];
    say("Can you check"); await wait(80); looks.push(heard());
    say("Can you check the garden"); await wait(80); looks.push(heard());
    breath(); await wait(20); await listening();
    looks.push(heard());
    say("plan for Friday"); await wait(80); looks.push(heard());
    await until(() => sent.length); await wait(80); looks.push(heard());
    reply("m1", "It is done."); await wait(300); await listening(); looks.push(heard());
    return { looks, sent };`);
  assert.deepEqual(seen, {
    looks: [null, "Can you check", "Can you check the garden", "Can you check the garden", "Can you check the garden plan for Friday", null, null],
    sent: ["Can you check the garden plan for Friday"] });
});
