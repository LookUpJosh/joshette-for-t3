// The independent check of the natural calls work. Same file in the build before and after:
//   npx tsx scripts/bench/natural-check.mjs deadlines|gaps|echo|final|states|taps|native|broken|pauses [plain|marks|late]   prints JSON
// CASES=own with `gaps` plays the 48 sentences of scripts/lib/twoParts.mjs instead of the checker's 34.
// Phrases are the checker's own. The recogniser, sound and server are fake; see callPage.mjs.
//   plain: ends 1.0 s after the last word, no punctuation. marks: the same, with a full stop or question mark at the end.
//   late: ends only 1.8 s after the last word, no punctuation.
import { onACall } from "../lib/callPage.mjs";
import { TWO_PARTS } from "../lib/twoParts.mjs";

const Q = "question", S = "statement or order", A = "short answer";
/** [kind, words, Zeus asked before, end mark] */
const DONE = [
  [Q, "what time is my dentist appointment tomorrow", 0, "?"], [Q, "did the backup finish last night", 0, "?"], [Q, "how many tasks are still open", 0, "?"],
  [Q, "is anything waiting for me", 0, "?"], [Q, "who replied on the invoice thread", 0, "?"], [Q, "could you move the meeting to thursday", 0, "?"],
  [Q, "any news from the printer", 0, "?"], [Q, "where did we leave the kitchen budget", 0, "?"], [Q, "what's left", 0, "?"],
  [S, "tell me how the upload went", 0, "."], [S, "move the dentist to friday", 0, "."], [S, "add milk eggs and bread to the list", 0, "."], [S, "read me the last message", 0, "."],
  [A, "yes", 1, "."], [A, "no", 1, "."], [A, "tuesday", 1, "."], [A, "the blue one", 1, "."], [A, "both of them", 1, "."], [A, "not yet", 1, "."], [A, "around noon", 1, "."], [A, "go with the first", 1, "."], [A, "forty two", 1, "."],
];
/** [kind, before the pause, after it, Zeus asked before]. A person who says the first part has not finished. */
const MID = [
  ["opening clause", "when i get home tonight", "remind me to water the plants", 0], ["opening clause", "what i really want", "is a shorter summary", 0],
  ["opening clause", "when the build is finished", "send me a message", 0], ["opening clause", "where we left off yesterday", "is a good place to start", 0],
  ["opening clause", "if the tests pass tonight", "go ahead and release it", 0], ["opening clause", "after lunch tomorrow", "call the printer", 0],
  ["question goes on", "can you check the backup", "and then restart the printer", 0], ["question goes on", "is the report ready", "or does it need another day", 0],
  ["question goes on", "how about thursday afternoon", "or friday if that's easier", 0], ["statement goes on", "i talked to sam yesterday", "and he wants to move the date", 0],
  ["unfinished", "so i was thinking about", "the garden plan", 0], ["unfinished", "i need you to", "check the invoices", 0], ["unfinished", "the main problem is", "the old database", 0],
  ["list", "can you add milk eggs", "bread and rice", 0], ["list", "we need paint and brushes", "some tape and a ladder", 0], ["list", "apples pears", "and plums", 1],
  ["number", "the code is seven", "four nine two", 0], ["number", "four zero five", "five five five", 1], ["number", "four zero", "five nine", 1], ["number", "is it forty two", "or forty three", 0],
  ["thinking", "let me see", "the second week of may", 0], ["thinking", "i think we should", "wait for the review", 0], ["thinking", "well maybe", "we could ask sam", 0],
  ["um", "um", "what's next on the list", 0], ["um", "what should we um", "do about the garden", 0], ["um", "can you uh", "open the window plan", 0], ["um", "tuesday um", "no wednesday", 1],
  ["answer goes on", "the second one", "but change the title first", 1], ["answer goes on", "tuesday", "no wait wednesday", 1], ["answer goes on", "yes", "but only after lunch", 1],
  ["answer goes on", "my sister", "and her two kids", 1], ["answer goes on", "right", "so about the garden", 0], ["answer goes on", "sure", "if it's not too expensive", 0], ["answer goes on", "not really", "but tell me more", 0],
];

/** Round 2, written by the checker after the builder's lists: CASES=fresh. */
const FRESH = [
  ["question", "when does the library open", "and is it open on holidays", 0], ["question", "why is the build so slow", "since we added the pictures", 0], ["question", "will it rain on saturday", "or can we eat outside", 0],
  ["opening", "whatever we decide tonight", "write it down please", 0], ["opening", "how it works right now", "is far too complicated", 0], ["opening", "where the old shed was", "we want a small pond", 0], ["opening", "should anyone ask about it", "say i'm on holiday", 0],
  ["order", "open the notes from monday", "and read me the second one", 0], ["statement", "the parcel came this morning.", "but the box was empty", 0], ["statement", "i think we're done here", "unless you found something", 0],
  ["short", "correct", "but there is one more", 0], ["short", "of course", "if you have the time", 0], ["short", "perfect", "then send it off", 0], ["short", "sounds good", "but not today", 0],
  ["answer", "saturday", "in the evening", 1], ["answer", "the last two", "not the first", 1], ["answer", "zero seven", "eight one", 1], ["answer", "no thanks", "actually wait yes", 1], ["answer", "all of them", "except the red one", 1], ["um", "i was going to um", "ask about the roof", 0],
];

const lib = `
  const now = () => performance.now();
  const { sharedVoicePlayer: player } = await import("./voiceAudio");
  const events = []; let connected = true, chatFails = false, voiceDelay = 0;
  const realFetch = window.fetch;
  const tone = (lead, sound, tail) => {
    const hz = 24000, n = Math.round((lead + sound + tail) * hz), v = new DataView(new ArrayBuffer(44 + n * 2)), s = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, hz, true); v.setUint32(28, hz * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = Math.round(lead * hz); i < Math.round((lead + sound) * hz); i++) v.setInt16(44 + i * 2, 6000 * Math.sin(i / 9), true);
    return v.buffer;
  };
  const voiced = [], stops = [];
  window.fetch = async (url, init) => {
    const at = String(url).split("?")[0];
    if (at === "/api/voice/speak") { const { text } = JSON.parse(init.body); voiced.push(text); if (voiceDelay) await wait(voiceDelay); return new Response(tone(0.2, Math.max(0.3, text.length * 0.055), 0.9), { status: 200 }); }
    if (at === "/api/voice/event") { events.push(JSON.parse(init.body).detail); return json({}); }
    if (at === "/api/chat" && chatFails) return new Response('{"error":"no"}', { status: chatFails });
    if (/interrupt/.test(at)) stops.push(at);
    return realFetch(url, init);
  };
  const SHOT = await (await realFetch("/api/snapshot")).json();
  const snap = over => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ ...SHOT, ...over }) }));
  const piece = (id, seq, text, final) => stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: id, channelId: "everything", seq, text, final }) }));
  const result = (text, final) => window.mic.onresult({ results: [Object.assign([{ transcript: text }], { isFinal: final })] });
  const MODE = "MODE_NAME", BREATH = MODE === "late" ? 1800 : 1000;
  /** Says parts, each followed by its pause. Words said with no mic open are lost. Ends at the first message, plus what was still being said. */
  const talk = async (parts, mark) => {
    const due = []; let at = 0;
    for (const [words, pause] of parts) { for (const w of words.split(" ")) { due.push([at, w]); at += 170; } at += pause - 170; }
    const began = now(), before = sent.length, lost = []; let mic = null, here = [], lastHeard = 0, lastWord = 0;
    while (sent.length === before && now() - began < at + 9000) {
      if (window.mic !== mic) { mic = window.mic; here = []; }
      while (due.length && now() - began >= due[0][0]) {
        const w = due.shift()[1]; lastWord = now();
        if (mic?.open) { here.push(w); lastHeard = now(); mic.onspeechstart?.(); result(here.join(" "), false); } else lost.push(w);
      }
      if (mic?.open && here.length && now() - lastHeard >= BREATH) { result(here.join(" ") + (MODE === "marks" ? mark : ""), true); here = []; window.breath(); }
      await wait(4);
    }
    return { sent: sent[before] ?? null, after: Math.round(now() - lastWord), left: due.map(d => d[1]).join(" "), lost: lost.join(" ") };
  };
  const openAgain = async () => { if (!await until(() => window.mic?.open, 15000)) throw Error("mic never opened: " + document.body.innerText.slice(-200) + events.slice(-12).join("|")); await wait(60); };
  let turnNo = 0;
  const answer = async text => { const opened = window.opened; piece("a" + ++turnNo, 0, text, true); await until(() => window.opened > opened, 15000); await openAgain(); };
  const button = name => [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === name);
  const stage = () => ["Listening", "Speaking", "Thinking", "Mic off", "Opening the mic", "Tap to play the reply"].find(s => button(s)) ?? "no call";
  /** Primes "Zeus asked" or not. */
  const prime = async asked => { await talk([["hello there zeus friend", 0]], "."); await answer(asked ? "Which one?" : "Okay."); };
`;
const jobs = {
  deadlines: (mode, shard) => [lib + `
    const list = LIST, out = []; await call(); let asked = null;
    for (const [group, kind, words, isAsked, mark] of list) {
      if (asked !== isAsked) { await prime(isAsked); }
      const r = await talk([[words, 0]], mark);
      out.push({ group, kind, words, asked: isAsked, after: r.after, whole: r.sent?.replace(/[.?]/g, "") === words });
      asked = isAsked; await answer(asked ? "Which one?" : "Okay.");
    }
    return out;`, [...DONE.map(([k, w, a, m]) => ["done", k, w, a, m]), ...MID.map(([k, w, , a]) => ["mid", k, w, a, "."])], shard],
  gaps: (mode, shard) => [lib + `
    const list = LIST, out = []; await call();
    for (const [kind, one, two, isAsked, gap] of list) {
      await prime(isAsked);
      const r = await talk([[one, gap], [two, 0]], ".");
      out.push({ kind, one, two, gap, sent: r.sent, cut: Boolean(r.left) || r.sent === null, lost: r.lost, left: r.left });
      await answer("Okay.");
    }
    return out;`, (process.env.GAPS ? process.env.GAPS.split(",").map(Number) : [1100, 1400, 1700, 2200]).flatMap(g => ({ own: TWO_PARTS, fresh: FRESH }[process.env.CASES] ?? MID).map(m => [...m, g])), shard],
};
const pick = (list, [i, n]) => list.filter((_, k) => k % n === i);

/** Zeus's own sound reaches the mic LATENCY ms after the page thinks it was played (Bluetooth, car), and is understood as words. */
const echo = `${lib}
  const out = [], Rec = window.SpeechRecognition;
  for (const [latency, openMs] of [[0, 400], [0, 50], [200, 50], [350, 50], [400, 50], [450, 50], [500, 50], [600, 50], [500, 200], [700, 200], [800, 50], [1100, 50]]) {
    window.SpeechRecognition; Rec.prototype.start = function () { window.mic = this; setTimeout(() => { if (window.mic === this) { this.open = true; window.opened++; this.onaudiostart?.(); } }, openMs); };
    if (!document.querySelector("[aria-label='End call']")) await call(); else await openAgain();
    const before = sent.length;
    await talk([["what is next on my list", 0]], "?");
    const id = "e" + latency + "-" + openMs, loud = []; let heardSelf = false, end = 0, micAt = 0; const opened = window.opened;
    piece(id, 0, "Yep.", false); piece(id, 1, "The garden plan is next on your list.", true);
    const t0 = now();
    while (now() - t0 < 15000 && !(end && micAt && now() - micAt > 900)) {
      const l = player.getOutputLevel() > 0.02; loud.push([now(), l]); if (l) end = now();
      if (window.mic?.open && window.opened > opened) { micAt ||= now(); const past = loud.findLast(([t]) => t <= now() - latency); if (past?.[1]) { heardSelf = true; } }
      await wait(5);
    }
    out.push({ latency, openMs, micAfterLastSound: Math.round(micAt - end), heardSelf });
  }
  return out;`;

/** The server sends the reply's last words first and "that was all" later. How soon the mic is back then. */
const final = `${lib}
  const out = []; await call();
  for (const [lag, voice] of [[0, 100], [50, 100], [300, 100], [1000, 100], [0, 800], [300, 800]]) for (const text of ["The garden plan is next.", "Shall I open it?"]) {
    voiceDelay = voice; await talk([["what is next on my list", 0]], "?");
    const id = "f" + lag + voice + text, opened = window.opened, t0 = now(); let end = 0; piece(id, 0, text, false);
    setTimeout(() => piece(id, 1, "", true), lag);
    while (now() - t0 < 15000 && !(window.opened > opened && window.mic?.open)) { if (player.getOutputLevel() > 0.02) end = now(); await wait(4); }
    out.push({ lag, voice, text, micAfterLastSound: Math.round(now() - end) }); await wait(100);
  }
  return out;`;

/** Taps on the mic button at a moment of a reply. Native: "Interrupt while speaking" off, or in a car; the iPhone then uses its plain player. */
const taps = `${lib}
  const out = [], micB = () => document.querySelector("button[aria-label='End call']").previousElementSibling;
  const settle = async () => { for (let i = 0; i < 4 && !window.mic?.open; i++) { if (stage() === "Mic off") button("Mic off").click(); if (stage() === "Thinking") piece("z" + ++turnNo, 0, "Okay.", true); await until(() => window.mic?.open, 6000); } await openAgain(); };
  let playing = 0; const realPlay = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { if (!this.srcObject) { playing = now(); this.addEventListener("ended", () => { playing = 0; }, { once: true }); } return realPlay.call(this); };
  await call();
  const long = "This reply goes on for quite a while, so that a tap in the middle of it is easy to place.";
  for (const [name, lag, when] of NATIVE_MODE ? [["first reply, middle", 0, "mid"], ["second reply, middle", 0, "mid"], ["third reply, middle", 0, "mid"], ["fourth, end mark late", 9000, "mid"], ["loading, no sound yet", 0, "load"], ["in the short first piece", 0, "first"], ...[60, 150, 250].map(w => ["after its last piece ended", 0, w])]
    : [["middle of a reply", 0, "mid"], ["middle, end mark late", 9000, "mid"], ...[0, 3500].flatMap(l => [30, 150, 300, 500].map(w => ["after the last sound", l, w]))]) {
    await settle(); await talk([["what is next on my list", 0]], "."); const id = "t" + ++turnNo, n = sent.length, s0 = stops.length;
    voiceDelay = when === "load" ? 1500 : 0; piece(id, 0, "Yep.", false); voiceDelay = when === "load" ? 1500 : 0; piece(id, 1, isNaN(when) ? long : "The garden plan is next.", false); setTimeout(() => piece(id, 2, "", true), lag);
    if (NATIVE_MODE) {
      if (when === "load") await wait(700);
      else if (when === "first") { const a0 = now(); await until(() => player.native && !player.native.paused && player.native.duration < 2 && player.native.currentTime > 0.3 && now() - a0 > 30, 12000); }
      else if (when === "mid") await until(() => player.native && !player.native.paused && player.native.duration > 4 && player.native.currentTime > 1.5, 12000);
      else { await until(() => player.native && !player.native.paused && player.native.duration > 2, 12000); await until(() => !player.isSpeaking(), 12000); await wait(when); }
    }
    else { await until(() => player.getOutputLevel() > 0.05, 9000); await wait(1500);
      if (when !== "mid") { let end = now(); while (now() - end < when) { if (player.getOutputLevel() > 0.02) end = now(); await wait(3); } } }
    const label = micB().ariaLabel, a = player.native, place = NATIVE_MODE ? a.currentTime.toFixed(1) + " of " + a.duration.toFixed(1) + " s, playing " + !a.paused : ""; micB().click(); await wait(1500);
    out.push({ name, lag, when, place, label, then: stage(), mic: Boolean(window.mic), interrupts: stops.length - s0, stillPlaying: NATIVE_MODE ? Boolean(playing && !player.native?.paused) : player.getOutputLevel() > 0.02 });
  }
  return out;`;

/** The last piece cannot be made by the voice: when is the mic back after the last sound that was heard. */
const broken = `${lib}
  const out = []; await call(); const f = window.fetch;
  window.fetch = async (u, i) => String(u).includes("/api/voice/speak") && JSON.parse(i.body).text.startsWith("Broken") ? (await wait(300), new Response("no", { status: 500 })) : f(u, i);
  for (const first of ["Yep.", "If you want the short version,", "The garden plan is next."]) {
    await talk([["what is next on my list", 0]], "."); const id = "b" + ++turnNo, opened = window.opened, t0 = now(); let end = 0; piece(id, 0, first, false); piece(id, 1, "Broken piece.", true);
    while (now() - t0 < 15000 && !(window.opened > opened && window.mic?.open)) { if (player.getOutputLevel() > 0.02) end = now(); await wait(4); }
    out.push({ first, micAfterLastSound: Math.round(now() - end) }); await wait(100);
  }
  return out;`;

/** Silence between the pieces of one reply. */
const pauses = `${lib}
  await call(); await talk([["what is next on my list", 0]], "."); const t0 = now(), edges = []; let on = false;
  ["Yep.", "If you want the short version,", "the plan is ready and paid for.", "Really?", "Yes, it is all done now."].forEach((t, i) => piece("p1", i, t, i === 4));
  while (now() - t0 < 14000) { const l = player.getOutputLevel() > 0.02; if (l !== on) { on = l; edges.push(now()); } await wait(3); }
  const gaps = []; for (let i = 1; i + 1 < edges.length; i += 2) gaps.push(Math.round(edges[i + 1] - edges[i])); return gaps;`;

const states = `${lib}
  let live = 0, voiceGain = null;
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), g = ctx.createGain(); g.gain.value = 0.0001; g.connect(out);
    for (const [f, a] of [[140, 0.5], [280, 0.3], [420, 0.2], [700, 0.15]]) { const o = ctx.createOscillator(), a1 = ctx.createGain(); o.frequency.value = f; a1.gain.value = a; o.connect(a1).connect(g); o.start(); }
    const track = out.stream.getAudioTracks()[0], stop = track.stop.bind(track); live++;
    track.getSettings = () => ({ echoCancellation: false }); track.stop = () => { if (track.readyState === "live") live--; stop(); }; voiceGain = g; return out.stream;
  };
  const out = {}, look = () => ({ stage: stage(), mic: Boolean(window.mic), replyMics: live, loud: player.getOutputLevel() > 0.02, inCall: inCall(), sent: sent.length });
  const long = "This is a long reply about the garden plan, and it goes on for quite a while so there is time to act.";
  const loud = () => until(() => player.getOutputLevel() > 0.05, 9000);
  const reply = async (id, ...t) => { t.forEach((x, i) => piece(id, i, x, i === t.length - 1)); await loud(); };
  const ask = async words => { await openAgain(); return talk([[words, 0]], "."); };
  /** Whatever the last step left: a call with an open mic and nothing said. */
  const ready = async () => {
    chatFails = false; snap({ connected: true }); await wait(200);
    // Since 21.2 words that were not sent go to the message box, where they take the call button's place.
    const field = document.querySelector("textarea"); if (field?.value) { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ""); field.dispatchEvent(new Event("input", { bubbles: true })); await wait(100); }
    if (!inCall()) button("Talk to Zeus").click();
    for (let i = 0; i < 3 && !window.mic?.open; i++) {
      if (stage() === "Thinking") piece("r" + ++turnNo, 0, "Okay.", true);
      if (stage() === "Mic off") button("Mic off").click();
      await until(() => window.mic?.open, 5000);
    }
    await openAgain();
  };
  const step = async (name, f, first = true) => { try { if (first) await ready(); out[name] = await f(); } catch (e) { out[name] = "FAILED " + e.message; } };

  await call();
  await step("talk over", async () => {
    await ask("tell me about the garden"); await reply("s1", "Yep.", long, "Shall I go on?"); await wait(1200);
    voiceGain.gain.value = 0.7; const t0 = now(); const quiet = await until(() => stage() !== "Speaking", 4000), took = Math.round(now() - t0); voiceGain.gain.value = 0.0001;
    const at = { quiet, took, ...look() }; piece("s1", 3, "Late words that must not be said.", true); await wait(900);
    const later = look(), n = sent.length; await openAgain(); const r = await talk([["stop the garden talk please", 0]], ".");
    await wait(300); return { at, later, sent: r.sent, messages: sent.length - n, lateVoiced: voiced.includes("Late words that must not be said.") };
  });
  await step("tap to stop a reply, then late pieces", async () => {
    await ask("tell me more"); piece("s2", 0, long, false); await loud(); button("Speaking").click(); await wait(100); piece("s2", 1, "More of the old reply.", true);
    await wait(900); const a = look(); return { ...a, oldVoiced: voiced.includes("More of the old reply.") };
  });
  await step("mute and unmute while listening", async () => {
    await openAgain(); say("half a thought"); await wait(100); const n = sent.length; button("Mute")?.click(); await wait(2500); const m = look();
    button("Mic off").click(); await openAgain(); await wait(2500); return { muted: m, sentHalf: sent.length - n, after: look() };
  });
  await step("mute in the moment between the reply's end and the mic", async () => {
    await ask("what is next on my list"); await reply("s3", "Yep, all good."); await until(() => player.getOutputLevel() < 0.001, 9000); await wait(150);
    const at = stage(); const b = document.querySelector("button[aria-label='End call']").previousElementSibling; b.click(); await wait(1500); return { at, label: b.ariaLabel, after: look() };
  });
  await step("five quick taps on the mic, then five on the mark", async () => {
    const mark = () => button(stage()), micB = () => document.querySelector("button[aria-label='End call']").previousElementSibling, n = sent.length;
    for (let i = 0; i < 5; i++) { micB().click(); await wait(40); } await wait(1500); const a = look();
    for (let i = 0; i < 5; i++) { mark().click(); await wait(40); } await wait(1500); const b = look();
    if (stage() === "Mic off") mark().click(); await openAgain(); return { a, b, extraMessages: sent.length - n, end: look() };
  });
  await step("tap to send at the very moment it sends itself", async () => {
    await openAgain(); const n = sent.length; say("what is next on my list?"); await wait(970); const m = () => button("Listening");
    for (let i = 0; i < 12; i++) { m()?.click(); await wait(8); } await wait(1200); return { messages: sent.length - n, ...look() };
  });
  await step("connection lost while thinking and speaking", async () => {
    await ask("what is next on my list"); snap({ connected: false }); await wait(300); snap({ connected: true }); await reply("s5", "Back again, and here is the list.");
    const speaking = look(); snap({ connected: false }); await wait(3500); const lost = look(); snap({ connected: true }); await openAgain(); return { speaking, lost, back: look() };
  });
  await step("connection lost while listening, half a thought said", async () => {
    await openAgain(); const n = sent.length; say("so i was thinking about"); snap({ connected: false }); await wait(4500); const a = { ...look(), texts: sent.slice(n) }; snap({ connected: true }); await wait(1500); return { a, back: look(), texts: sent.slice(n) };
  });
  await step("Zeus away for a moment as the words are sent", async () => {
    const n = sent.length; chatFails = 502; say("is the garden plan ready?"); await wait(1700); chatFails = false; await wait(3500); return { messages: sent.slice(n), ...look() };
  });
  const list = (id, content) => snap({ messagesByChannel: { ...SHOT.messagesByChannel, everything: [...(SHOT.messagesByChannel.everything ?? []), { id, channelId: "everything", role: "assistant", source: "voice", content, streaming: true, createdAt: new Date().toISOString() }] } });
  for (const LISTED of [false, true]) await step("hang up in mid reply, call again at once, old reply still comes, " + (LISTED ? "in the chat already" : "never in the chat"), async () => {
    await ask("what is next on my list"); piece("s7", 0, long, false); await loud(); if (LISTED) list("s7", long); await wait(100); button("End call").click(); await wait(30); const closed = look();
    button("Talk to Zeus").click(); await wait(60); piece("s7", 1, "Old words for the first call.", true); await openAgain(); await wait(500); const a = look();
    const r = await talk([["is this the second call", 0]], "?"); piece("s7", 2, "Old words again.", true); await wait(500); const n = voiced.length; const spoke = stage(); await reply("s8" + LISTED, "Yes it is.");
    return { closed, a, second: r.sent, stageAfterOld: spoke, oldVoiced: voiced.splice(0).filter(v => /^Old words/.test(v)), n };
  });
  await step("hang up while thinking, call again, the old answer comes first", async () => {
    await ask("tell me the first thing"); await wait(100); button("End call").click(); await wait(50); button("Talk to Zeus").click(); await openAgain();
    piece("s9", 0, "Answer to the first call.", true); await wait(700); const idle = look(); const r = await talk([["and the second thing now", 0]], "."); await wait(100);
    return { idle, sent: r.sent, oldVoiced: voiced.includes("Answer to the first call.") };
  });
  await step("hang up in the gap before the mic opens", async () => {
    await ask("one more thing please"); await reply("s10", "All done."); await until(() => player.getOutputLevel() < 0.001, 9000); await wait(150); button("End call").click(); await wait(2000); return look();
  });
  await step("five quick call and hang up taps", async () => {
    button("End call").click(); await wait(300); for (let i = 0; i < 5; i++) { button("Talk to Zeus")?.click(); await wait(60); button("End call")?.click(); await wait(60); } await wait(2500); return look();
  });
  // Last: words in the message box take the call button's place.
  await step("message refused", async () => {
    const n = sent.length; chatFails = 400; say("is the garden plan ready?"); await wait(2500); chatFails = false;
    const a = look(), box = [...document.querySelectorAll("textarea")].map(x => x.value).join(""); (button("Mic off"))?.click(); await openAgain(); return { a, box, sent: sent.length - n, back: look() };
  });
  out.doubles = sent.filter((s, i) => sent.indexOf(s) !== i); out.sentAll = sent; return out;`;

const [what, mode = "plain"] = process.argv.slice(2), after = [], t = { after: (f) => after.push(f) };
const run = async (script) => onACall(t, script.replaceAll("MODE_NAME", mode), {}, what === "native" ? `localStorage.setItem("zeus.voice.bargeIn", "false");` : "");
let got;
if (jobs[what]) {
  const n = 4, parts = await Promise.all([...Array(n).keys()].map((i) => { const [script, list, shard] = jobs[what](mode, [i, n]); return run(script.replace("LIST", () => JSON.stringify(pick(list, shard)))); }));
  got = parts.flat();
} else got = await run({ echo, final, states, broken, pauses, taps: taps.replaceAll("NATIVE_MODE", "false"),
  native: taps.replaceAll("NATIVE_MODE", "true") }[what]);
for (const f of after) await f();
console.log(JSON.stringify(got, null, 1));
process.exit(0);
