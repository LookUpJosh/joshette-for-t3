import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { DuetStore } from "../server/src/store/db.ts";
import { SessionPush } from "../server/src/duet/push.ts";

const apple = (name) => ({ endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: randomBytes(65).toString("base64url"), auth: randomBytes(16).toString("base64url") } });
const phone = "iPhone 375x812@3";
const setup = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-icons-")), store = new DuetStore(dir), sent = [];
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.updateSettings({ browserNotifications: true, notifyOnSessionComplete: true });
  const push = new SessionPush(store, async ({ endpoint }) => { sent.push(endpoint.split("/").at(-1)); });
  const alert = async (id) => { sent.length = 0; push.enqueue({ id, title: "Done", body: "", threadId: "t", failed: false }); await push.drain(); return [...sent]; };
  return { push, store, alert, sent };
};

test("a new icon on the same phone takes the alerts over, and nothing arrives twice", async (t) => {
  const { push, alert, sent } = setup(t), old = apple("old"), fresh = apple("new");
  push.subscribe(old);
  assert.deepEqual(await alert("1"), ["old"]);
  // The old app opens once more with this version, so its phone is known.
  assert.equal(push.subscribe(old, { phone, auto: true }), false);
  sent.length = 0;
  push.enqueue({ id: "2", title: "Done", body: "", threadId: "t", failed: false });
  assert.equal(push.subscribe(fresh, { phone, auto: false }), false);
  await push.drain();
  assert.deepEqual(sent, ["new"], "one that was waiting for the old icon moves along");
  assert.deepEqual(await alert("3"), ["new"]);

  // The old icon must not take them back by being opened, also not with the page it still has in memory.
  assert.equal(push.subscribe(old, { phone, auto: true }), true);
  assert.equal(push.subscribe(old), true);
  assert.equal(push.status(old.endpoint).registered, false);
  assert.deepEqual(await alert("4"), ["new"]);

  // Asked for by hand, it does.
  assert.equal(push.subscribe(old, { phone, auto: false }), false);
  assert.deepEqual(await alert("5"), ["old"]);
});

test("a registration from before this version is replaced, other devices are not", async (t) => {
  const { push, store, alert } = setup(t);
  const desktop = { ...apple("x"), endpoint: "https://fcm.googleapis.com/desktop" };
  push.subscribe(apple("old"));
  push.subscribe(desktop);
  push.subscribe(apple("tablet"), { phone: "iPhone 430x932@3" });
  assert.deepEqual((await alert("1")).sort(), ["desktop", "tablet"], "an unnamed one may be this phone, so it goes");
  push.subscribe(apple("new"), { phone });
  assert.deepEqual((await alert("2")).sort(), ["desktop", "new", "tablet"]);
  assert.ok(!JSON.stringify(store.getState().push.moved).includes("push.apple.com"), "only a hash is kept");
});

test("one taken for this phone by mistake signs up again by itself", async (t) => {
  const { push, alert } = setup(t), other = apple("other");
  push.subscribe(other);
  push.subscribe(apple("new"), { phone });
  assert.equal(push.subscribe(other, { phone: "iPhone 430x932@3", auto: true }), false);
  assert.deepEqual((await alert("1")).sort(), ["new", "other"]);
});
