import test from "node:test";
import assert from "node:assert/strict";
import { ListenGuard, OPEN_WITHIN_MS, TOO_FAST_MS, WORDS_WITHIN_MS } from "../web/src/listenGuard.ts";

function phone(t, ios = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const log = [], p = { log, state: "", permission: "granted" };
  p.guard = new ListenGuard({
    retry: (ms, why) => { log.push(why); setTimeout(() => p.guard.start(p.permission), ms); },
    show: (s) => { p.state = s; },
    giveUp: (message) => { log.push("gave up"); p.message = message; },
  }, ios);
  p.wait = (ms) => { for (let i = 0; i < ms; i += 20) t.mock.timers.tick(20); };
  p.guard.newCall();
  return p;
}

test("a healthy mic is left alone, and later silence is only someone thinking", (t) => {
  const p = phone(t);
  p.guard.start("granted");
  assert.equal(p.state, "opening");
  p.wait(1300);
  p.guard.opened();
  p.wait(4000);
  p.guard.heard();
  p.guard.start("granted");
  p.wait(1300);
  p.guard.opened();
  p.wait(60_000);
  assert.deepEqual(p.log, []);
  assert.equal(p.state, "open");
});

test("a mic that never opens is retried by itself, then says so", (t) => {
  const p = phone(t);
  p.guard.start("granted");
  p.wait(OPEN_WITHIN_MS.granted + 100);
  assert.equal(p.state, "retrying");
  p.wait(20_000);
  assert.deepEqual(p.log, ["did not open", "did not open", "gave up"]);
  assert.match(p.message, /didn't open/);
  p.guard.start("granted");
  p.wait(OPEN_WITHIN_MS.granted + 100);
  assert.equal(p.log.at(-1), "did not open", "a tap gets the full set of retries again");
});

test("a mic that opens but hears nothing is restarted once, then shown", (t) => {
  const p = phone(t);
  p.guard.start("granted");
  p.wait(500);
  p.guard.opened();
  p.wait(WORDS_WITHIN_MS + 900);
  assert.deepEqual(p.log, ["open but no words"]);
  p.guard.opened();
  p.wait(WORDS_WITHIN_MS + 100);
  assert.equal(p.state, "deaf");
  p.wait(30_000);
  assert.equal(p.log.length, 1, "it stays open: the user may just be quiet");
  p.guard.heard();
  assert.equal(p.state, "open");
});

test("sound without words yet holds off the restart", (t) => {
  const p = phone(t);
  p.guard.start("granted");
  p.wait(500);
  p.guard.opened();
  p.wait(6000);
  p.guard.sound();
  p.wait(6000);
  assert.deepEqual(p.log, []);
});

test("the permission question is not cut off while the user reads it", (t) => {
  const p = phone(t);
  p.guard.start("prompt");
  assert.equal(p.state, "permission");
  p.wait(8000);
  assert.deepEqual(p.log, []);
  p.guard.opened();
  p.guard.heard();
  p.guard.start("prompt");
  p.wait(OPEN_WITHIN_MS.granted + 100);
  assert.deepEqual(p.log, ["did not open"], "once it has opened, permission is settled");
});

test("passing errors are retried, a refusal is not", (t) => {
  const p = phone(t);
  p.guard.start("granted");
  assert.equal(p.guard.failed("not-allowed"), false);
  for (let i = 0; i < 2; i++) {
    assert.equal(p.guard.failed("audio-capture"), true);
    p.wait(1300);
  }
  p.guard.failed("audio-capture");
  assert.match(p.message, /Another app/);
});

test("ending without words: a new call tries harder than a quiet turn", (t) => {
  const p = phone(t);
  p.guard.start("granted");
  p.wait(500);
  p.guard.opened();
  for (let i = 0; i < 3; i++) { assert.equal(p.guard.endedEmpty(), true); p.wait(1000); p.guard.opened(); }
  assert.match(p.message, /couldn't hear/);
  p.guard.start("granted");
  p.guard.heard();
  assert.equal(p.guard.endedEmpty(), true);
  assert.equal(p.state, "open", "no warning for ordinary silence");
  p.wait(1000);
  p.guard.opened();
  assert.equal(p.guard.endedEmpty(), false);
});

test("desktop browsers can take their time over permission", (t) => {
  const p = phone(t, false);
  p.guard.start("prompt");
  p.wait(60_000);
  p.guard.opened();
  p.wait(60_000);
  assert.deepEqual(p.log, []);
});

test("a mic that claims to open at once is not believed", (t) => {
  const p = phone(t);
  p.guard.start("granted");
  assert.equal(p.guard.opened(), false, "no chime for it");
  assert.equal(p.state, "opening", "nothing to read for a hiccup that fixes itself");
  p.wait(1100);
  assert.equal(p.guard.opened(), true);
  assert.deepEqual(p.log, ["opened too fast"]);
  p.guard.newCall();
  p.guard.start("granted");
  assert.equal(p.guard.opened(), false);
  t.mock.timers.tick(600);
  assert.equal(p.guard.opened(), true, "only once: the user may be talking already");
  const desk = phone({ mock: { timers: { enable() {} } } }, false);
  desk.guard.start("granted");
  assert.equal(desk.guard.opened(), true, "only iPhones do this");
  assert.ok(TOO_FAST_MS < 400);
});

test("an interruption is listened to at once, with no check and no message", (t) => {
  const p = phone(t);
  const states = [];
  const show = p.guard.act.show;
  p.guard.act.show = (s) => { states.push(s); show(s); };
  p.guard.start("granted");
  p.wait(600);
  p.guard.opened();
  p.guard.heard();
  for (let i = 0; i < 3; i++) {
    p.guard.start("granted");
    assert.equal(p.guard.opened(), true, "opening instantly is fine by now");
    p.wait(200);
    p.guard.heard();
  }
  p.guard.start("granted");
  p.wait(OPEN_WITHIN_MS.granted + 1000);
  assert.deepEqual(p.log, ["did not open"], "a mic that really stays shut is still restarted");
  assert.ok(!states.includes("retrying"), "quietly");
});
