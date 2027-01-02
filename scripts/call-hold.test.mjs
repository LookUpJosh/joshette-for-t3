// In a call: no words thrown away, nothing from one call or tap spoiling the next, and never silent without a reason.
import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";
import { api } from "../web/src/api.ts";

test("a call keeps what was said and says what is wrong", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async t => {
  const run = await callPage(t);
  const it = (name, code, check, how) => t.test(name, async () => check(await run(code, how)));
  const start = `await z.call(); await z.ask("What is new today"); z.busy(true); z.put({ id: "u1", role: "user", content: "What is new today" }, { id: "a1", role: "assistant", content: "", streaming: true });`;
  const type = `const type = words => { const box = document.querySelector("textarea"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, words); box.dispatchEvent(new Event("input", { bubbles: true })); return wait(80); };`;
  const nav = `const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(250); };`;
  const refused = `() => new Response(JSON.stringify({ error: "Refused" }), { status: 400, headers: { "content-type": "application/json" } })`;

  await it("a draft leaves Send and a call under +", `${type}
    await type("Beans");
    const hidden = !document.querySelector('[aria-label="Talk to Zeus"]');
    const send = !!document.querySelector('[aria-label="Send"]:enabled');
    await type(""); const restored = !!document.querySelector('[aria-label="Talk to Zeus"]');
    await type("Beans ".repeat(80)); z.tap("Add attachment or action"); await wait(100);

    await z.call();
    return { hidden, send, restored, draft: document.querySelector("textarea").value };`,
  r => assert.deepEqual(r, { hidden: true, send: true, restored: true, draft: "Beans ".repeat(80) }));

  await it("settings show active models even with a stale label", `
    z.show({ coordinator: { ...z.snap.coordinator, model: "garden-chat" }, voiceCoordinator: { ...z.snap.voiceCoordinator, model: "garden-call", modelLabel: "old" } });
    await wait(200); z.tap("Open settings"); await wait(300);
    [...document.querySelectorAll("button")].find(b => b.innerText.trim() === "Zeus's model").click();
    await wait(200); return document.body.innerText;`,
  text => { assert.match(text, /Chat model: garden-chat/); assert.match(text, /Voice model: garden-call/); });

  await it("a message from an ended call that fails does not stop the next call", `let fail; z.chat = () => new Promise(r => { fail = () => r((${refused})()); });
    await z.call(); await z.words("Plant the tulips"); await z.need("on its way", () => fail); z.tap("End call"); await wait(200); z.chat = null;
    await z.call(); fail(); await wait(500); const after = { stage: z.stage(), alert: z.alert(), box: z.box() };
    await z.ask("Water the roses"); return { ...after, last: z.chats.at(-1) };`,
  (r) => assert.deepEqual(r, { stage: "listening", alert: "", box: "Plant the tulips", last: "Water the roses" }));

  await it("Mute keeps words that were not sent yet", `await z.call(); await z.words("Remember the milk", false); await wait(700); z.tap("Mute");
    await wait(300); return { box: z.box(), chats: z.chats, alert: z.alert() };`,
  (r) => { assert.equal(r.box, "Remember the milk"); assert.deepEqual(r.chats, []); assert.match(r.alert, /message box/); });

  await it("no voice: the call says so, and goes on saying it while the mic is open", `z.speak = () => "fail"; ${start}
    z.say("a1", 0, "All is well.", true); z.put({ id: "a1", content: "All is well.", streaming: false }); z.busy(false);
    await z.need("listening", () => z.stage() === "listening" && window.mic?.open); await wait(600); const then = z.alert();
    z.speak = null; await z.ask("Thank you for that answer"); await wait(100); return { then, after: z.alert() };`,
  (r) => { assert.match(r.then, /voice isn't working.*only in the chat/); assert.equal(r.after, ""); });

  await it("the small call bar on another screen says what is wrong", `${nav} await z.call(); await nav("Tasks"); await z.words("Remember the bread", false); await wait(100);
    window.mic.onerror({ error: "not-allowed" }); await wait(300); return document.querySelector("[data-call-note]").innerText;`,
  (text) => assert.match(text, /Allow the microphone/));

  await it("in another chat nothing else takes the mic or the loudspeaker during a call", `const has = () => [[...document.querySelectorAll("button")].some(b => b.innerText.trim() === "Listen"), Boolean(document.querySelector('[aria-label="Voice dictation"]'))];
    z.show({ messagesByChannel: { ...z.snap.messagesByChannel, ch_pr_watch: [{ id: "p1", channelId: "ch_pr_watch", role: "assistant", source: "chat", content: "Two reviews wait.", createdAt: new Date().toISOString() }] } });
    const go = async () => { [...document.querySelectorAll("aside button, nav button, button")].find(b => b.innerText.trim().startsWith("pr-watch")).click(); await wait(400); };
    await go(); const before = has(); [...document.querySelectorAll("button")].find(b => b.innerText.trim().startsWith("Everything")).click(); await wait(300);
    await z.call(); await go(); ${type} await type("Lettuce");
    return { before, during: has(), call: !!document.querySelector('[aria-label="Return to call"]') };`,
  (r) => assert.deepEqual(r, { before: [true, true], during: [false, false], call: true }));

  await it("in the iPhone app the page goes back to the app's call and never starts one of its own", `
    z.show({ messagesByChannel: { ...z.snap.messagesByChannel, ch_pr_watch: [{ id: "p1", channelId: "ch_pr_watch", role: "assistant", source: "chat", content: "Two reviews wait.", createdAt: new Date().toISOString() }] } });
    await wait(200); z.tap("Add attachment or action"); await wait(100); const menu = () => !!document.querySelector("#composer-actions"), opened = menu();
    const say = active => window.__zeusNativeCall({ active, stage: "listening", status: "Listening", heard: "", muted: false, speaker: true, output: "", error: "", build: "1", unsent: [] });
    say(true); await wait(200); const closed = !menu();
    [...document.querySelectorAll("button")].find(b => b.innerText.trim().startsWith("pr-watch")).click(); await wait(400);
    z.tap("Return to call"); await wait(600);
    const back = { controls: document.querySelectorAll('[aria-label="End call"]').length, web: !!window.mic, left: !document.querySelector('[aria-label="Return to call"]') };
    say(false); await wait(300);
    return { opened, closed, ...back, after: !!document.querySelector('[aria-label="Talk to Zeus"]') };`,
  (r) => assert.deepEqual(r, { opened: true, closed: true, controls: 1, web: false, left: true, after: true }), { app: true });

  await it("going on after a pause: the sound of a voice holds the message until its words are there", `z.show({ settings: { ...z.snap.settings, voicePauseMs: 1500 } });
    await z.call(); const m0 = performance.now(); await z.words("Plant the tulips in the garden"); await wait(300); await z.need("open again", () => window.mic?.open);
    await wait(Math.max(0, 1300 - (performance.now() - m0))); const early = z.chats.length; const m = window.mic; m.onspeechstart(); await wait(600); m.onresult({ results: [[{ transcript: "and the roses by the door" }]] });
    await z.need("sent", () => z.chats.length); return { early, chats: z.chats };`,
  (r) => assert.deepEqual(r, { early: 0, chats: ["Plant the tulips in the garden and the roses by the door"] }));

  await it("Cancel works at once, also when Zeus is slow to stop", `${start} const real = window.fetch; window.fetch = (u, i) => String(u).includes("/interrupt") ? new Promise(() => {}) : real(u, i);
    await z.need("thinking", () => z.stage() === "thinking"); z.tap("Cancel"); await wait(250); return z.stage();`,
  (stage) => assert.equal(stage, "muted"));

  await it("a double tap on the circle stops the reply and leaves the mic on", `${start} z.say("a1", 0, "A long story.", false); await z.need("speaking", () => z.stage() === "speaking" && z.spoken.length);
    z.tap("Speaking"); await wait(150); const b = document.querySelector("[data-call-stage]").closest("button"); b.click(); await wait(500); return z.stage();`,
  (stage) => assert.equal(stage, "listening"));

  await it("typing just as an update begins sends the words, and the update comes later", `${type} ${start} z.say("a1", 0, "All is well.", true); z.put({ id: "a1", content: "All is well.", streaming: false }); z.busy(false);
    await z.need("listening", () => z.stage() === "listening" && window.mic?.open); await type("Also the beans");
    z.send("call_notice", { id: "n1", text: "The shed is painted." }); await z.need("about to speak", () => z.stage() === "thinking", 15000); z.tap("Send"); await wait(600);
    const r = { chats: z.chats, box: z.box(), spoken: z.spoken.length }; z.busy(true); z.put({ id: "a2", role: "assistant", content: "", streaming: true }); z.say("a2", 0, "Beans noted.", true); z.put({ id: "a2", content: "Beans noted.", streaming: false }); z.busy(false);
    await z.need("the update", () => z.spoken.some(s => /shed/.test(s)), 15000); return r;`,
  (r) => assert.deepEqual(r, { chats: ["What is new today", "Also the beans"], box: "", spoken: 1 }));

  await it("the voice stops halfway through a reply: the call says the end is only in the chat", `z.speak = text => /later/.test(text) ? "fail" : null; ${start}
    z.say("a1", 0, "The beans are fine.", false); await wait(200); z.say("a1", 1, "The rest comes later.", true); z.put({ id: "a1", content: "The beans are fine. The rest comes later.", streaming: false }); z.busy(false);
    await z.need("listening", () => z.stage() === "listening" && window.mic?.open, 20000); await wait(400); return { spoken: z.spoken, alert: z.alert() };`,
  (r) => { assert.deepEqual(r.spoken, ["The beans are fine."]); assert.match(r.alert, /end of this reply is only in the chat/); });

  await it("a double tap on the mic button mutes and does not open the mic again", `await z.call(); const b = [...document.querySelectorAll("button")].find(b => b.ariaLabel === "Mute"); b.click(); await wait(120); b.click(); await wait(500); return z.stage();`,
  (r) => assert.equal(r, "muted"));

  await it("stopping a reply with the circle and then muting are two taps that both count", `${start} z.say("a1", 0, "A long story.", false); await z.need("speaking", () => z.stage() === "speaking" && z.spoken.length);
    z.tap("Speaking"); await wait(250); z.tap("Mute"); await wait(500); return z.stage();`,
  (r) => assert.equal(r, "muted"));

  await it("a cough after a pause does not leave the mic closed", `z.show({ settings: { ...z.snap.settings, voicePauseMs: 1500 } }); await z.call(); await z.words("Plant the tulips in the"); await wait(200); await z.need("open again", () => window.mic?.open);
    const m = window.mic; m.onspeechstart?.(); m.done(); await wait(600); return Boolean(window.mic?.open) && z.chats.length === 0;`,
  (r) => assert.equal(r, true));

  await it("noise without new words holds a message once, not for as long as it lasts", `z.show({ settings: { ...z.snap.settings, voicePauseMs: 1500 } });
    await z.call(); await z.words("Plant the tulips in the garden", false); const m = window.mic, t0 = performance.now(); const noise = setInterval(() => m.onspeechstart?.(), 150);
    await z.until(() => z.chats.length, 7000); clearInterval(noise); return { chats: z.chats.length, took: performance.now() - t0 };`,
  (r) => { assert.equal(r.chats, 1); assert.ok(r.took < 5500, String(r.took)); });

  await it("what is wrong in a call shows under the small bar on its own ground, inside the screen", `${nav} await z.call(); await nav("Tasks"); z.speak = () => "fail"; z.chat = body => { z.busy(true); z.put({ id: "a1", role: "assistant", content: "", streaming: true }); setTimeout(() => { z.say("a1", 0, "All is well.", true); z.put({ id: "a1", content: "All is well.", streaming: false }); z.busy(false); }, 200); };
    await z.ask("What is new today"); await z.need("note", () => document.querySelector("[data-call-note]"), 15000); const n = document.querySelector("[data-call-note]"), r = n.getBoundingClientRect();
    return { up: n.parentElement === document.querySelector("main"), left: r.left >= 0, right: r.right <= innerWidth, text: n.innerText, closed: (z.tap("Close this note"), await wait(100), !document.querySelector("[data-call-note]")) };`,
  (r) => { assert.deepEqual([r.up, r.left, r.right], [true, true, true]); assert.match(r.text, /only in the chat/); assert.ok(r.closed); });
});

test("a voice service that never answers is given up, and stopping the call is not an error of its own", async t => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  globalThis.fetch = (_, { signal }) => { asked++; return new Promise((_, no) => signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError")))); };
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const failed = api.voiceSpeak("Hello").then(() => "spoke", (e) => `${e.name}: ${e.message}`);
  for (let i = 0; i < 4; i++) { await settle(); t.mock.timers.tick(12_000); }
  await settle();
  assert.equal(await Promise.race([failed, Promise.resolve().then(settle).then(() => "still waiting")]), "Error: The voice service did not answer.");
  assert.equal(asked, 2);
  const stop = new AbortController(), stopped = api.voiceSpeak("Hello", { signal: stop.signal }).catch((e) => e.name);
  await settle(); stop.abort(); await settle(); t.mock.timers.tick(300);
  assert.equal(await stopped, "AbortError");
});
