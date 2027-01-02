import { onACall } from "./callPage.mjs";

/**
 * The same scripted call for every build, on the pretend iPhone of `callPage.mjs`, to compare how a call is timed.
 *
 * What is pretended, and is not known from a real iPhone:
 * - the recogniser ends by itself after BREATH_MS without a word, gives its final words with punctuation, and is deaf
 *   until the reopened one is live (100 ms to end, 400 ms to open, as in `callPage.mjs`);
 * - a word said while no mic is open is lost;
 * - the voice returns each sentence with LEAD of silence before it and TAIL after it.
 * Times are read off the page's own clock: the level meter for sound (about 20 ms coarse), the recogniser callback for mic opening, 5 ms steps for words.
 */
export const BREATH_MS = 1000, LEAD = 0.2, TAIL = 0.9;

/** One call. Each entry of `turns` is what the user says, then what Zeus answers. */
export const TURNS = [
  { name: "a plain question", say: [["What's on my list for today?", 0]], reply: ["Yep.", "Three things, and the garden plan is the big one.", "Want me to read them out?"] },
  { name: "yes, after Zeus asked", say: [["Yes.", 0]], reply: ["Which one first, the garden plan or the invoices?"] },
  { name: "a short answer, after Zeus asked", say: [["The garden plan.", 0]], reply: ["If you want the short version,", "the plan is ready and waiting on you."] },
  { name: "an order without a full stop", say: [["check my tasks", 0]], reply: ["Done."] },
  { name: "a thought with a 2 s pause in the middle", say: [["So I was thinking about", 2000], ["the garden plan.", 0]], reply: ["Okay."] },
  { name: "a question, then more after 0.7 s", say: [["What's the weather like?", 700], ["And what about Friday?", 0]], reply: ["Sunny today.", "Rain on Friday."] },
  { name: "a question, then more after 1.2 s", say: [["Is the build done?", 1200], ["And the tests?", 0]], reply: ["Yes, both."] },
  { name: "a question, then more after 1.6 s", say: [["Can you check the build?", 1600], ["And the tests too.", 0]], reply: ["Both are green."] },
];

const script = `
  const now = () => performance.now();
  const { sharedVoicePlayer: player } = await import("./voiceAudio");
  const tone = (lead, sound, tail) => {
    const hz = 24000, n = Math.round((lead + sound + tail) * hz), v = new DataView(new ArrayBuffer(44 + n * 2)), s = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, hz, true); v.setUint32(28, hz * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = Math.round(lead * hz); i < Math.round((lead + sound) * hz); i++) v.setInt16(44 + i * 2, 6000 * Math.sin(i / 9), true);
    return v.buffer;
  };
  window.speech = text => tone(LEAD, Math.max(0.3, text.length * 0.055), TAIL);
  const result = (text, final) => window.mic.onresult({ results: [Object.assign([{ transcript: text }], { isFinal: final })] });

  /** The user says the parts, each followed by its pause. */
  const talk = async (parts) => {
    const due = []; let at = 0;
    for (const [words, pause] of parts) { for (const w of words.split(" ")) { due.push([at, w]); at += 170; } at += pause - 170; }
    const began = now(), before = sent.length, lost = [];
    let mic = null, here = [], lastHeard = 0, lastWord = 0;
    while (sent.length === before && now() - began < at + 9000) {
      if (window.mic !== mic) { mic = window.mic; here = []; }
      while (due.length && now() - began >= due[0][0]) {
        const word = due.shift()[1];
        lastWord = now();
        if (mic?.open) { here.push(word); lastHeard = now(); mic.onspeechstart?.(); result(here.join(" ").toLowerCase().replace(/[.,?!]/g, ""), false); }
        else lost.push(word);
      }
      if (mic?.open && here.length && now() - lastHeard >= BREATH) { result(here.join(" "), true); here = []; window.breath(); }
      await wait(5);
    }
    return { sent: sent[before] ?? null, afterLastWord: Math.round(now() - lastWord), wordsLeft: due.map(d => d[1]).join(" "), lost: lost.join(" ") };
  };

  /** Zeus answers. Gives when sound came, the silences between sentences, and when the user can be heard again. */
  const micOpenedAt = (previous) => {
    // A delayed poll must not count as time the user could not be heard.
    if (window.opened <= previous || !window.mic?.open) throw Error("mic never reopened");
    return window.mic.openedAt;
  };
  const answer = async (id, sentences) => {
    const began = now(), opened = window.opened, edges = [];
    sentences.forEach((text, seq) => stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: id, channelId: "everything", seq, text, final: seq === sentences.length - 1 }) })));
    let loud = false;
    while (now() - began < 30000 && !(window.opened > opened && window.mic?.open)) {
      const is = player.getOutputLevel() > 0.02;
      if (is !== loud) { loud = is; edges.push(now() - began); }
      await wait(4);
    }
    const micAt = micOpenedAt(opened) - began, gaps = [];
    for (let i = 1; i + 1 < edges.length; i += 2) gaps.push(Math.round(edges[i + 1] - edges[i]));
    return { firstSound: Math.round(edges[0]), gaps, micAfterLastSound: Math.round(micAt - edges.at(-1)) };
  };

  await call();
  const out = [];
  for (const [i, turn] of TURNS.entries()) {
    await wait(350);
    const said = await talk(turn.say);
    await wait(700);
    // Anything said after the send would be a second message.
    out.push({ name: turn.name, ...said, messages: sent.length, ...(await answer("m" + i, turn.reply)) });
  }
  const button = name => [...document.querySelectorAll("button")].find(b => (b.ariaLabel || b.title) === name);
  const quiet = async () => { await until(() => player.getOutputLevel() > 0.05, 9000); await until(() => player.getOutputLevel() < 0.001, 9000); };
  // "That was all" comes 300 ms after the last words, and the last words are a question.
  await wait(350); await talk([["What is next on my list?", 0]]);
  const began = now(), opened = window.opened; let end = 0;
  stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: "late", channelId: "everything", seq: 0, text: "Shall I open it?", final: false }) }));
  setTimeout(() => stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: "late", channelId: "everything", seq: 1, text: "", final: true }) })), 300);
  while (now() - began < 15000 && !(window.opened > opened && window.mic?.open)) { if (player.getOutputLevel() > 0.02) end = now(); await wait(4); }
  const lateEnd = Math.round(micOpenedAt(opened) - end);
  // A tap on the mic button in the moment between the end of a reply and the mic.
  await wait(350); await talk([["And after that?", 0]]);
  const before = window.opened;
  stream.dispatchEvent(new MessageEvent("voice_sentence", { data: JSON.stringify({ messageId: "mute", channelId: "everything", seq: 0, text: "Yep, all good.", final: true }) }));
  await quiet(); await wait(150);
  const mic = document.querySelector("button[aria-label='End call']").previousElementSibling;
  mic.click(); await wait(1500);
  const muted = { micOff: Boolean(button("Mic off")), micOpened: window.opened - before, mic: Boolean(window.mic) };
  // And it opens again when asked.
  button("Mic off")?.click(); const back = await until(() => window.mic?.open, 6000);
  return { rows: out, lateEnd, muted: { ...muted, back } };`;

/** Plays `TURNS` in the app as it is built now, then a reply whose end is told late, and a tap on Mute just after a reply. */
export function playTurns(t, turns = TURNS) {
  return onACall(t, script.replaceAll("TURNS", () => JSON.stringify(turns)).replaceAll("BREATH", String(BREATH_MS))
    .replaceAll("LEAD", String(LEAD)).replaceAll("TAIL", String(TAIL)));
}
