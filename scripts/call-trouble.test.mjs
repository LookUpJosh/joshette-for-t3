// Calls when something goes wrong around them: the line drops, T3 is away, the mic breaks, Zeus restarts.
import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";

test("a call gets through trouble", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async t => {
  const run = await callPage(t);
  const it = (name, code, check) => t.test(name, async () => check(await run(code)));
  const start = `await z.call(); await z.ask("What is new today"); z.busy(true); z.put({ id: "u1", role: "user", content: "What is new today" }, { id: "a1", role: "assistant", content: "", streaming: true });`;
  const heard = `z.busy(true); z.say("a1", 0, "First sentence.", false); await z.need("speaking", () => z.spoken.length === 1);`;

  await it("the line drops in the middle of a reply: the rest is still said, once", `${start} ${heard}
    z.line = false; z.say("a1", 1, "Second sentence.", false); await wait(300); z.line = true;
    for (const [i, text] of ["First sentence.", "Second sentence.", "Third sentence."].entries()) z.say("a1", i, text, i === 2, { again: true });
    await z.need("listening again", () => z.stage() === "listening");
    z.say("a1", 0, "First sentence.", true, { again: true }); await wait(500);
    return { spoken: z.spoken, stage: z.stage() };`,
  ({ spoken, stage }) => { assert.deepEqual(spoken, ["First sentence.", "Second sentence.", "Third sentence."]); assert.equal(stage, "listening"); });

  await it("the rest never comes: the call goes on by itself", `${start} ${heard}
    z.line = false; z.put({ id: "a1", content: "First sentence. Lost.", streaming: false }); z.busy(false); z.line = true;
    await z.need("listening again", () => z.stage() === "listening", 15000); return z.spoken;`,
  (spoken) => assert.deepEqual(spoken, ["First sentence."]));

  await it("T3 was away for a moment during a reply: listening starts again", `${start} z.busy(true); z.show({ connected: false }); await wait(200);
    z.say("a1", 0, "Only sentence.", true); await z.need("speaking", () => z.spoken.length === 1); await wait(200); z.show({ connected: true });
    await z.need("listening", () => z.stage() === "listening" && window.mic?.open, 6000); return z.alert();`,
  (alert) => assert.equal(alert, ""));

  await it("a mic error in mid-sentence loses no words", `await z.call(); await z.words("I would like to talk about the", false); await wait(100);
    window.breaks.push("aborted"); const m = window.mic; m.onerror({ error: "audio-capture" }); m.done();
    await z.words("garden in the spring"); await z.need("sent", () => z.chats.length); return z.chats;`,
  (chats) => assert.deepEqual(chats, ["I would like to talk about the garden in the spring"]));

  await it("ending the call, or another voice, with words not sent yet", `await z.call(); await z.words("Remember the milk", false); await wait(100); z.tap("End call");
    await z.need("words in the box", () => z.box() === "Remember the milk"); return z.chats;`,
  (chats) => assert.deepEqual(chats, []));

  await it("typed words wait for the reply to stop, the call is ended meanwhile: they are back in the box", `z.slowToStop = true; ${start} ${heard} z.busy(true);
    const box = document.querySelector("textarea"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, "Also the beans"); box.dispatchEvent(new Event("input", { bubbles: true })); await wait(100);
    z.tap("Send"); await z.need("taken from the box", () => z.box() === ""); await wait(300); z.tap("End call");
    await z.need("words in the box", () => z.box() === "Also the beans"); return z.chats;`,
  (chats) => assert.deepEqual(chats, ["What is new today"]));

  await it("an answer overtaken by a newer state does not undo it", `z.show({ made: { run: "r1", n: 5 }, settings: { ...z.snap.settings, userInitials: "NW" } });
    const shown = () => document.body.innerText.includes("NW"); await z.need("the newer one", shown);
    const now = z.snap; z.show({ made: { run: "r1", n: 4 }, settings: { ...now.settings, userInitials: "OL" } }); await wait(300); const kept = shown();
    z.show({ made: { run: "r2", n: 1 }, settings: { ...now.settings, userInitials: "RE" } }); await z.need("after a restart it counts from the start", () => document.body.innerText.includes("RE")); return kept;`,
  (kept) => assert.equal(kept, true));

  await it("a mic that is refused from now on", `await z.call(); await z.words("Remember the bread", false); await wait(100); window.mic.onerror({ error: "not-allowed" });
    await z.need("words in the box", () => z.box() === "Remember the bread"); return z.alert();`,
  (alert) => assert.match(alert, /Allow the microphone.*message box/));

  await it("eight pauses are one turn", `await z.call(); const parts = ["one and", "two and", "three and", "four and", "five and", "six and", "seven and", "eight apples"];
    for (const p of parts) { await z.words(p); await z.until(() => !window.mic?.open, 1000); }
    await z.need("sent", () => z.chats.length); return z.chats;`,
  (chats) => assert.deepEqual(chats, ["one and two and three and four and five and six and seven and eight apples"]));

  await it("Zeus restarts and never saw the words: they come back", `await z.call(); await z.ask("Plant the tulips"); z.show();
    await z.need("words in the box", () => z.box() === "Plant the tulips", 15000); return { alert: z.alert(), stage: z.stage() };`,
  ({ alert, stage }) => { assert.match(alert, /restarted/); assert.equal(stage, "muted"); });

  await it("a new call waits for the old call's answer, and does not hear it", `${start} z.tap("End call"); await wait(300); await z.call();
    z.chat = () => z.snap.voiceCoordinator.busy ? new Response(JSON.stringify({ error: "Zeus is currently finishing a voice reply." }), { status: 400, headers: { "content-type": "application/json" } }) : null;
    await z.words("And tomorrow"); await wait(4500); const early = z.chats.length;
    z.say("a1", 0, "The old answer.", true); z.put({ id: "a1", content: "The old answer.", streaming: false }); z.busy(false);
    await z.need("sent", () => z.chats.length === 2); await wait(300); return { early, chats: z.chats, spoken: z.spoken, alert: z.alert() };`,
  (r) => assert.deepEqual(r, { early: 1, chats: ["What is new today", "And tomorrow"], spoken: [], alert: "" }));

  await it("Cancel stops a send that is still being retried", `let tries = 0; z.chat = () => { tries++; return "fail"; };
    await z.call(); await z.words("Never mind this"); await z.need("a try", () => tries > 0); await z.need("thinking", () => z.stage() === "thinking"); z.tap("Cancel");
    await z.need("words in the box", () => z.box() === "Never mind this"); const then = tries; z.chat = null; await wait(3000); return { more: tries - then, chats: z.chats };`,
  (r) => assert.deepEqual(r, { more: 0, chats: [] }));

  await it("a sentence whose sound fails once is still said", `const failed = new Set(); z.speak = (text) => { if (text.startsWith("Second") && !failed.has(text)) { failed.add(text); return "fail"; } };
    ${start} z.say("a1", 0, "First sentence.", false); z.say("a1", 1, "Second sentence.", true); await z.need("listening", () => z.stage() === "listening"); return z.spoken;`,
  (spoken) => assert.deepEqual(spoken, ["First sentence.", "Second sentence."]));

  await it("an answer that comes after T3 was away is said in a gap", `${start} z.busy(true); z.say("a1", 9999, "Sorry.", true); z.put({ id: "a1", content: "Lost touch.", failed: true, late: true, streaming: false }); z.busy(false);
    await z.need("listening", () => z.stage() === "listening"); z.put({ id: "a1", content: "Rain at four.", failed: undefined, late: undefined });
    await z.need("said", () => z.spoken.length > 1, 12000); await z.need("listening", () => z.stage() === "listening"); return z.spoken.join(" ");`,
  (spoken) => assert.match(spoken, /^Sorry\. .*from before\. Rain at four\.$/));
});
