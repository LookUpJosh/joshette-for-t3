// The whole path on an iPhone-sized page: Settings, the card, the review and the answer. T3 is a stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { approvalsZeus } from "./lib/approvalsZeus.mjs";
import { browser, phone, wait } from "./lib/realZeus.mjs";

const COMMAND = `cd /srv/example-app
for f in $(ls build); do
  rm -rf "build/$f"   # a line long enough to wrap on a phone, with nothing hidden at its end: --force --recursive
done
npm run build && ./deploy.sh staging`;

test("on a phone: turn it on, review the command, allow it; then deny another", { skip: !browser && "no browser", timeout: 120_000 }, async (t) => {
  const z = await approvalsZeus(t, { on: false, web: true });
  const card = await z.ask({ command: COMMAND, reason: "This command deletes files, so it needs your approval." });
  const p = await phone(z);
  await p.go(null);
  const shot = async (name) => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), Buffer.from((await p.cdp("Page.captureScreenshot", { format: "png" })).data, "base64")); };
  const find = (words) => `[...document.querySelectorAll("button, a")].find((x) => x.checkVisibility() && x.innerText.trim() === ${JSON.stringify(words)})`;
  const sees = (words) => p.until(`!!${find(words)}`);
  /** A finger on the middle of the button, wherever that is, so anything lying over it is found out. */
  const tap = async (words) => {
    assert.ok(await sees(words), `“${words}” is there`);
    const at = await p.js(`(() => { const e = ${find(words)}; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, h: r.height }; })()`);
    assert.ok(at.h >= 43.5, `“${words}” is tall enough for a thumb: ${at.h}`);
    for (const type of ["mousePressed", "mouseReleased"]) await p.cdp("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
  };

  assert.ok(await sees("Go answer in T3"));
  assert.ok(await p.until(`!!document.querySelector("[data-approvals-hint]")`), "off: the card says how to turn it on");
  await shot("1-off");
  await tap("Open Settings");
  await tap("Turn on");
  assert.ok(await p.until(`document.body.innerText.includes("Zeus tried it with T3 and it works.")`), "one tap was enough");
  await shot("2-settings");
  await p.go(null);
  await tap("Review command");
  assert.ok(await p.until(`!!document.querySelector("[data-approval-review] pre")`));
  assert.equal(await p.js(`document.querySelector("[data-approval-review] pre").innerText`), COMMAND, "every character of it");
  assert.equal(await p.js(`(() => { const e = document.querySelector("[data-approval-review] pre"); return e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1; })()`), true, "nothing of it is hidden or needs sliding");
  assert.equal(await p.js(`${find("Allow once")}.disabled`), true, "a second tap in the same place does nothing yet");
  await wait(900);
  await shot("3-review");
  await tap("Allow once");
  assert.ok(await p.until(`document.body.innerText.includes("Allowed in Zeus.")`));
  await shot("4-allowed");
  assert.deepEqual(z.t3.state.dispatched.map((d) => [d.requestId, d.decision]), [["request-1", "accept"]]);
  assert.equal(z.card(card.requestId).status, "approved");

  await z.ask({ n: 2, command: "git push --force" });
  await tap("Review command");
  assert.ok(await sees("Deny"));
  await wait(900);
  await tap("Deny");
  assert.ok(await p.until(`document.body.innerText.includes("Denied in Zeus.")`));
  assert.deepEqual(z.t3.state.dispatched.map((d) => d.decision), ["accept", "decline"]);

  await z.ask({ n: 3, command: "ls" });
  await tap("Review command");
  assert.ok(await sees("Allow once"));
  await z.duet.approvals.disconnect();
  assert.ok(await p.until(`!${find("Allow once")} && !${find("Deny")}`), "turned off elsewhere: the answers go");
  assert.ok(await sees("Go answer in T3"));
});
