import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { callOrder } from "../web/src/callOrders.ts";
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

test("a warning about the mic is never hidden behind the user's own words", real, async (t) => {
  const seen = await onACall(t, `
    await call();
    say("Can you check"); await wait(80);
    const before = heard();
    mic.onerror({ error: "not-allowed" });
    await until(() => document.querySelector("[role=alert]"), 3000);
    return { before, after: heard(), warned: document.querySelector("[role=alert]")?.textContent };`);
  assert.deepEqual(seen, { before: "Can you check", after: null, warned: "Allow the microphone for Zeus, then tap the mic. Your words are in the chat's message box." });
});

test("only the whole of what was said counts as hold on or hang up", () => {
  for (const said of ["Hold on.", "Wait", "okay hold on a second", "Hang on, let me think.", "One sec", "um, give me a minute please", "Wait a minute, Zeus", "let me think about that", "Hold on one second"]) assert.equal(callOrder(said), "wait", said);
  for (const said of ["Hang up.", "Okay, you can hang up now.", "End the call please", "Bye", "Thanks, bye bye", "Alright goodbye Zeus", "That's all, thank you, bye", "Okay talk to you later", "Good night"]) assert.equal(callOrder(said), "end", said);
  for (const said of ["Hold on to the receipts", "How do I hang up a picture", "Wait for the build and then tell me", "Let me think about the garden first", "Tell the plumber I said goodbye", "Don't hang up", "Say goodbye to the team for me", "Bye the way what about Friday",
    "I need a minute hand for the clock", "Okay", "Thank you", "That's all", "Stop", "end the session", ""]) assert.equal(callOrder(said), null, said);
});

test("after hold on the call waits in silence with the mic open, then takes what comes next", real, async (t) => {
  const seen = await onACall(t, `
    const note = () => /Take your time/.test(document.body.innerText);
    await call();
    say("Hold on"); await wait(100); breath(); await wait(20); await listening();
    const waited = await until(note, 5000);
    // Three times iOS ends a mic that hears nothing.
    const before = window.opened;
    for (let i = 0; i < 3; i++) { breath(); await wait(150); await listening(); await wait(300); }
    const kept = { waited, still: note(), sent: sent.length, reopened: window.opened - before, muted: /Mic off/.test(document.body.innerText) };
    say("What about Friday?"); await wait(80); const after = heard();
    await until(() => sent.length);
    return { ...kept, after, sentThen: sent };`);
  assert.deepEqual(seen, { waited: true, still: true, sent: 0, reopened: 3, muted: false, after: "What about Friday?", sentThen: ["What about Friday?"] });
});

test("hang up ends the call and sends nothing", real, async (t) => {
  const seen = await onACall(t, `
    await call();
    say("What is next?"); await until(() => sent.length === 1);
    reply("m1", "The garden."); await wait(300); await listening();
    const during = inCall();
    say("Okay thanks, you can hang up."); const ended = await until(() => !inCall(), 6000);
    await wait(700);
    return { during, ended, sent, mic: Boolean(window.mic) };`);
  assert.deepEqual(seen, { during: true, ended: true, sent: ["What is next?"], mic: false });
});

test("hang up is an order and not a message, also after a breath and while the phone still hears a sound", real, async (t) => {
  const seen = await onACall(t, `
    await call();
    say("Okay you can"); breath(); await wait(20); await listening();
    say("hang up"); await wait(900); window.mic?.onspeechstart?.();
    const ended = await until(() => !inCall(), 8000);
    await wait(500);
    return { ended, sent };`);
  assert.deepEqual(seen, { ended: true, sent: [] });
});

/** What ends a turn before its pause is over: a tap on the circle, or coming back to the app. */
const EARLY = {
  "a tap on the circle": `await wait(600); [...document.querySelectorAll("button")].find(b => b.ariaLabel === "Listening").click();`,
  "coming back to the app": `window.away = true; document.dispatchEvent(new Event("visibilitychange")); await wait(300); window.away = false; document.dispatchEvent(new Event("visibilitychange"));`,
};
for (const [name, early] of Object.entries(EARLY)) {
  test(`${name} right after "hang up" ends the call, and after "hold on" the call goes on listening`, real, async (t) => {
    // The longest pause there is, so the words cannot go by themselves first.
    const seen = await onACall(t, `
      await call(); say("Hang up"); ${early}
      const ended = await until(() => !inCall(), 4000); await wait(500); const first = [...sent]; if (!ended) return { ended, first };
      await call(); say("Hold on"); ${early}
      const waits = await until(() => /Take your time/.test(document.body.innerText), 4000); await wait(1800); await listening(); const quiet = sent.length;
      say("What about Friday?"); await until(() => sent.length); return { ended, first, waits, quiet, sent };`, { voicePauseMs: 4000 });
    assert.deepEqual(seen, { ended: true, first: [], waits: true, quiet: 0, sent: ["What about Friday?"] });
  });
}
