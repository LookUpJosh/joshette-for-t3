// The independent check of 21.4: 21.2's "hold on" / "hang up" and coming back to the app, mixed in one call with 21.4's
// Mute after a reply, with "Interrupt while speaking" on (the stream) and off (the iPhone's plain player). Pretend iPhone.
import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "./lib/realZeus.mjs";
import { onACall } from "./lib/callPage.mjs";

const real = { skip: !browser && "no Edge or Chrome", timeout: 400_000 };

const script = `
  const { sharedVoicePlayer: player } = await import("./voiceAudio"), now = () => performance.now();
  const tone = (sound) => {
    const hz = 24000, n = Math.round((0.2 + sound + 0.9) * hz), v = new DataView(new ArrayBuffer(44 + n * 2)), s = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, hz, true); v.setUint32(28, hz * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = Math.round(0.2 * hz); i < Math.round((0.2 + sound) * hz); i++) v.setInt16(44 + i * 2, 6000 * Math.sin(i / 9), true);
    return v.buffer;
  };
  const voiced = []; window.speech = text => { voiced.push(text); return tone(text.length > 40 ? 6 : 0.8); };
  // How many recognisers run at once: more than one is a mic nobody closes.
  let alive = 0, most = 0; const Rec = window.SpeechRecognition.prototype, start = Rec.start, stop = Rec.stop;
  Rec.start = function () { if (!this.on) { this.on = true; most = Math.max(most, ++alive); } return start.call(this); };
  Rec.stop = function () { if (this.on) { this.on = false; alive--; } return stop.call(this); };
  Rec.abort = function () { this.stop(); };
  const piece = (id, seq, text, final) => stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: id, channelId: "everything", seq, text, final }) }));
  const button = name => [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === name);
  const micB = () => document.querySelector("button[aria-label='End call']").previousElementSibling;
  const stage = () => micB()?.nextElementSibling && ["Opening the mic", "Listening", "Thinking", "Speaking", "Mic off", "Tap to play the reply"].find(s => button(s)) || "";
  const waits = () => /Take your time/.test(document.body.innerText);
  const need = async (what, f, ms = 9000) => { if (!await until(f, ms)) throw Error("never: " + what + " / " + stage() + " / sent " + JSON.stringify(sent) + " / " + document.body.innerText.slice(-200)); };
  const mic = async () => { await need("open mic", () => stage() === "Listening" && window.mic?.open); await wait(80); };
  const leave = () => { window.away = true; document.dispatchEvent(new Event("visibilitychange")); };
  // iOS takes a mic that was opened while the app was away. Without that, 21.3 and 21.4 alike go on showing "Opening the mic".
  const taken = () => { const m = window.mic; if (!m) return; window.mic = null; if (m.on) { m.on = false; alive--; } setTimeout(() => m.onend?.(), 50); };
  const back = () => { taken(); window.away = false; document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("pageshow")); window.dispatchEvent(new Event("focus")); };
  const saidThenBreath = async words => { await mic(); say(words); await wait(1000); if (window.mic) breath(); };
  const ask = async words => { const n = sent.length; await saidThenBreath(words); await need("sent " + words, () => sent.length > n); await wait(600); };
  const holdOn = async () => { const n = sent.length; await saidThenBreath("Hold on"); await need("take your time", waits); await wait(700); await mic();
    // A second mic that hears nothing: from here on "Hold on" is behind us. Words before that go out with "Hold on" in front, as in 21.3.
    breath(); await wait(200); await mic(); if (sent.length !== n) throw Error("hold on was sent"); };
  // Since 21.5 a second tap on the same button within half a second is the end of a double tap and does nothing.
  const TWO_TAPS = 650;
  const LONG = "This reply goes on for quite a while, so that a tap in the middle of it is easy to place.";
  // Asked how things stand, Zeus says it is still at work, as the real one does while a reply is due. Otherwise the call takes the words for lost.
  const plainFetch = window.fetch;
  window.fetch = async (url, init) => { const res = await plainFetch(url, init); if (!String(url).startsWith("/api/snapshot")) return res; const now = await res.json(); return new Response(JSON.stringify({ ...now, voiceCoordinator: { ...now.voiceCoordinator, busy: true } }), { status: 200 }); };
  let turn = 0;
  const begins = async text => { const id = "r" + ++turn; piece(id, 0, text, true); await need("a reply playing", () => NATIVE ? player.native && !player.native.paused && player.native.currentTime > 0.3 : player.getOutputLevel() > 0.05); };
  const middle = async () => { await begins(LONG); await wait(1200); };
  /** Until every word is out, then \`ms\` more. The plain player gives no level: its end is when the button says Mute. */
  const wordsOver = async ms => { if (NATIVE) await need("the end", () => micB().ariaLabel === "Mute" && stage() === "Speaking"); else { let end = now(); while (now() - end < 40) { if (player.getOutputLevel() > 0.02) end = now(); await wait(3); } } await wait(ms); };
  const look = () => ({ stage: stage(), mic: Boolean(window.mic) });
  const box = () => document.querySelector("textarea")?.value ?? "";
  const out = {}; const step = async (name, f) => { try { out[name] = await f(); } catch (e) { out[name] = "FAILED " + e.message; } };
  await call();

  await step("hold on after a whole reply, then a question", async () => {
    await ask("Question one"); await begins("Yep, all good."); await holdOn(); await ask("What about Friday"); return { ...look(), sent: sent.splice(0) };
  });
  await step("tap in mid reply, hold on, Mute while it waits, leave and come back", async () => {
    await middle(); const label = micB().ariaLabel; micB().click(); await holdOn(); micB().click(); await wait(300); const muted = look();
    leave(); await wait(500); back(); await wait(2500); return { label, muted, later: look(), box: box(), sent: sent.splice(0) };
  });
  await step("open again, reply, Mute right after it, leave and come back", async () => {
    micB().click(); await ask("Question two"); await begins("The garden is next."); await wordsOver(LAG); const at = stage(), opened = window.opened; micB().click(); await wait(300); const muted = look();
    leave(); await wait(500); back(); await wait(2500); return { at, muted, later: look(), opened: window.opened - opened, sent: sent.splice(0) };
  });
  await step("open again, hold on, leave and come back, go on", async () => {
    micB().click(); await holdOn(); leave(); await wait(600); const gone = Boolean(window.mic); back(); await mic(); const still = waits(); await wait(1500); const n = sent.length;
    await ask("Carry on with the roses"); return { gone, still, quiet: n, sent: sent.splice(0) };
  });
  await step("leave in mid reply, come back while it still plays", async () => {
    await middle(); leave(); await wait(400); back(); await wait(400); const at = stage(); await mic(); await ask("Question three"); return { at, sent: sent.splice(0) };
  });
  await step("leave in mid reply, it ends while away", async () => {
    await middle(); leave(); await wait(9500); back(); await mic(); await wait(1500); const r = look(); await holdOn(); await ask("Question four"); return { ...r, sent: sent.splice(0) };
  });
  await step("leave in the moment after a reply, come back at once", async () => {
    await begins("Yes it is."); await wordsOver(100); leave(); await wait(60); back(); await mic(); await wait(1500); const r = look(); await ask("Question five"); return { ...r, sent: sent.splice(0) };
  });
  await step("leave in the moment after a reply, come back, Mute at once", async () => {
    await begins("Yes it is."); await wordsOver(60); leave(); await wait(40); back(); const at = stage(); micB().click(); await wait(2500); return { at, ...look() };
  });
  await step("two taps after a reply: off, then on", async () => {
    micB().click(); await ask("Question six"); await begins("Yes it is."); await wordsOver(LAG); micB().click(); await wait(TWO_TAPS); const off = stage(); micB().click(); await mic(); await wait(1500); const r = look(); await ask("Question seven"); return { off, ...r, sent: sent.splice(0) };
  });
  await step("Mute after a reply, then more of that reply comes", async () => {
    const id = "late" + ++turn; piece(id, 0, "Yes it is.", true); await need("playing", () => NATIVE ? player.native && !player.native.paused && player.native.currentTime > 0.3 : player.getOutputLevel() > 0.05);
    await wordsOver(LAG); micB().click(); await wait(100); piece(id, 1, "Words that come too late.", true); await wait(2500); return { ...look(), late: voiced.includes("Words that come too late.") };
  });
  await step("news after a reply: Mute after it, then hold on keeps other news back", async () => {
    micB().click(); await ask("Question eight"); await begins("Yes it is."); await mic();
    const news = (id, text) => stream.dispatchEvent(new MessageEvent("call_notice", { data: JSON.stringify({ id, text }) }));
    news("n1", "The shed is painted."); await need("the news", () => voiced.includes("The shed is painted."), 20000); await need("news playing", () => stage() === "Speaking" && (NATIVE ? player.native && !player.native.paused && player.native.currentTime > 0.3 : player.getOutputLevel() > 0.05));
    await wordsOver(LAG); micB().click(); await wait(2000); const muted = look();
    micB().click(); await holdOn(); news("n2", "The fence is painted."); await wait(9000); const kept = !voiced.includes("The fence is painted."), at = look();
    await ask("Question nine"); return { muted, kept, at, sent: sent.splice(0) };
  });
  await step("typed words in the moment after a reply go once", async () => {
    const field = document.querySelector("textarea"); await begins("Yes it is."); await wordsOver(60);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "Typed words"); field.dispatchEvent(new Event("input", { bubbles: true })); await wait(40); const at = stage();
    button("Send").click(); await wait(1200); return { at, now: stage(), mic: Boolean(window.mic), box: box(), sent: sent.splice(0) };
  });
  await step("tap in mid reply, then hang up", async () => {
    await middle(); micB().click(); await mic(); say("Okay thanks, you can hang up."); await need("the end of the call", () => !inCall()); await wait(1500); return { mic: Boolean(window.mic), sent: sent.splice(0) };
  });
  await step("next call: a mid reply tap still listens", async () => {
    await call(); await ask("Question ten"); await middle(); const label = micB().ariaLabel; micB().click(); await mic(); await wait(1200); return { label, ...look(), sent: sent.splice(0) };
  });
  await step("Mute after a reply, open again, hang up, call again", async () => {
    await ask("Question eleven"); await begins("Yes it is."); await wordsOver(LAG); micB().click(); await wait(TWO_TAPS); const off = stage(); micB().click(); await mic(); say("Bye"); await need("the end of the call", () => !inCall()); await wait(1200);
    const gone = !window.mic; await call(); await ask("Question twelve"); return { off, gone, sent: sent.splice(0) };
  });
  await step("hang up is said, and the app is left before it is taken", async () => {
    await begins("Yes it is."); await mic(); say("Hang up"); await wait(100); leave(); await wait(400); back(); await need("the end of the call", () => !inCall()); await wait(1500); return { mic: Boolean(window.mic), sent: sent.splice(0) };
  });
  out.most = most; out.alive = alive; return out;`;

const muted = { stage: "Mic off", mic: false }, on = { stage: "Listening", mic: true };
const want = {
  "hold on after a whole reply, then a question": { stage: "Thinking", mic: false, sent: ["Question one", "What about Friday"] },
  "tap in mid reply, hold on, Mute while it waits, leave and come back": { label: "Interrupt and speak", muted, later: muted, box: "", sent: [] },
  "open again, reply, Mute right after it, leave and come back": { at: "Speaking", muted, later: muted, opened: 0, sent: ["Question two"] },
  "open again, hold on, leave and come back, go on": { gone: false, still: true, quiet: 0, sent: ["Carry on with the roses"] },
  "leave in mid reply, come back while it still plays": { at: "Speaking", sent: ["Question three"] },
  "leave in mid reply, it ends while away": { ...on, sent: ["Question four"] },
  "leave in the moment after a reply, come back at once": { ...on, sent: ["Question five"] },
  "leave in the moment after a reply, come back, Mute at once": { at: "Speaking", ...muted },
  "two taps after a reply: off, then on": { off: "Mic off", ...on, sent: ["Question six", "Question seven"] },
  "Mute after a reply, then more of that reply comes": { ...muted, late: false },
  "news after a reply: Mute after it, then hold on keeps other news back": { muted, kept: true, at: on, sent: ["Question eight", "Question nine"] },
  "typed words in the moment after a reply go once": { at: "Speaking", now: "Thinking", mic: false, box: "", sent: ["Typed words"] },
  "tap in mid reply, then hang up": { mic: false, sent: [] },
  "next call: a mid reply tap still listens": { label: "Interrupt and speak", ...on, sent: ["Question ten"] },
  "Mute after a reply, open again, hang up, call again": { off: "Mic off", gone: true, sent: ["Question eleven", "Question twelve"] },
  "hang up is said, and the app is left before it is taken": { mic: false, sent: [] },
};
for (const native of [false, true]) test(`"hold on", "hang up", leaving the app and Mute after a reply in one call, "Interrupt while speaking" ${native ? "off" : "on"}`, real, async t => {
  const { most, alive, ...got } = await onACall(t, script.replaceAll("NATIVE", String(native)).replaceAll("LAG", native ? "120" : "150"), {}, native ? `localStorage.setItem("zeus.voice.bargeIn", "false");` : "");
  if (process.env.SHOW) console.log(JSON.stringify({ native, most, alive, got }, null, 1));
  assert.deepEqual(got, want);
  assert.deepEqual({ most, alive }, { most: 1, alive: 0 });
});
