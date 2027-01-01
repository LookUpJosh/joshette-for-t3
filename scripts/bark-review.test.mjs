import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { SessionPush } from "../server/src/duet/push.ts";
import { decryptBarkPayload } from "../server/src/duet/bark.ts";

const origin = "https://zeus.example.test";
const token = () => randomBytes(32).toString("hex");
const notice = id => ({ id, threadId: "session", title: "Finished", body: "Ready", failed: false });

function fixture(t, send) {
  const state = { settings: {
    browserNotifications: false, notifyOnSessionComplete: true, notifyOnSessionError: true,
    notifyOnNeedsInput: true, notifyOnReply: true,
  } };
  const push = new SessionPush({
    getState: () => state, flush() {}, scheduleSave() {}, isUnseen: () => true,
    findCard: () => ({ card: { status: "pending" } }),
  }, async () => assert.fail("No web registration"), send);
  t.after(() => push.stop());
  const keys = push.getOrCreateBarkSetup(origin);
  const deviceToken = token();
  const { deviceKey } = push.registerBarkDevice({ deviceToken });
  return { push, keys, deviceKey, deviceToken };
}

test("Bark-only delivery covers the full set of alerts, including private actions and chat notices", async t => {
  const requests = [];
  const { push, keys } = fixture(t, async req => { requests.push(req); return { statusCode: 200 }; });
  const expected = [];
  for (const kind of ["question", "approval", "secret", "finished", "failed", "reply", "notice"]) {
    const item = { ...notice("review-" + kind), kind, failed: kind === "failed" };
    if (["question", "approval", "secret"].includes(kind)) {
      item.questionId = "card/" + kind;
      item.title = "private action";
      item.body = "private details";
      expected.push("zeus://open?question=card%2F" + kind);
    } else if (["reply", "notice"].includes(kind)) {
      item.reply = { channelId: "chat & more", messageId: item.id };
      item.body = "private reply";
      expected.push("zeus://open?channel=chat%20%26%20more");
    } else {
      expected.push("zeus://open?session=session");
    }
    push.enqueue(item);
  }
  await push.drain();
  await push.testBark();
  expected.push("zeus://open");
  assert.deepEqual(requests.map(({ envelope }) => {
    const inner = decryptBarkPayload(envelope.ciphertext, keys.aesKey, envelope.iv);
    assert.doesNotMatch(JSON.stringify(envelope), /private|zeus:\/\/|Finished/);
    assert.doesNotMatch(JSON.stringify(inner), /private/);
    return inner.url;
  }), expected);
});

test("Opening Bark and refreshing the registration cannot override a pause", async t => {
  let attempts = 0;
  const { push, deviceToken, deviceKey } = fixture(t, async () => { attempts++; return { statusCode: 200 }; });
  push.setBarkEnabled(false);
  push.registerBarkDevice({ deviceToken, deviceKey });
  push.enqueue(notice("paused"));
  await push.drain();
  assert.equal(attempts, 0);
  assert.equal(push.barkStatus(origin).enabled, false);
});

test("A failed test alert reports connectivity without exposing credentials or raw transport errors", async t => {
  const { push, keys, deviceKey, deviceToken } = fixture(t, async () => {
    throw new Error("network error " + [keys.aesKey, keys.pairToken, deviceKey, deviceToken].join(" "));
  });
  await assert.rejects(push.testBark(), err => {
    assert.match(err.message, /connect|network/i);
    const output = err.message + JSON.stringify(push.barkStatus(origin));
    for (const secret of [keys.aesKey, keys.pairToken, deviceKey, deviceToken]) {
      assert.ok(!output.includes(secret), "the alert error and status expose no full secrets");
    }
    return true;
  });
  assert.equal(push.barkStatus(origin).enabled, true);
});

for (const action of ["pause", "unlink"]) {
  test("A pending 403 cannot start a new Bark send after " + action, async t => {
    let rejectFirst;
    let attempts = 0;
    const { push } = fixture(t, async () => {
      if (++attempts === 1) return new Promise((_, reject) => { rejectFirst = reject; });
      return { statusCode: 200 };
    });
    push.enqueue(notice("expiring-provider"));
    const draining = push.drain();
    if (action === "pause") push.setBarkEnabled(false);
    else push.removeBark();
    rejectFirst(Object.assign(new Error("expired"), { statusCode: 403, reason: "ExpiredProviderToken" }));
    await draining;
    assert.equal(attempts, 1);
  });
}

for (const action of ["rotate", "refresh"]) {
  test("Delayed 410 for an old token preserves the new device and its queue after " + action, async t => {
    let rejectFirst;
    const sent = [];
    const { push, deviceKey } = fixture(t, async req => {
      sent.push(req);
      if (sent.length === 1) return new Promise((_, reject) => { rejectFirst = reject; });
      return { statusCode: 200 };
    });
    push.enqueue(notice("obsolete"));
    const draining = push.drain();
    if (action === "rotate") push.getOrCreateBarkSetup(origin, true);
    const replacement = token();
    push.registerBarkDevice({ deviceToken: replacement, deviceKey: action === "refresh" ? deviceKey : undefined });
    push.enqueue(notice("new-arrival"));
    rejectFirst(Object.assign(new Error("gone"), { statusCode: 410 }));
    await draining;
    await push.drain();
    assert.equal(push.barkStatus(origin).enabled, true);
    assert.ok(sent.some(req => req.deviceToken === replacement), "the replacement should get its own alert");
  });
}
