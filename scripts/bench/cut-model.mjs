// A quick model of when a call sends what was said, to try waiting rules on many two-part sentences in a second.
// It copies the steps of VoiceModeOverlay.tsx and of the pretend iPhone in natural-check.mjs; the real app has the last word
// (`natural-check.mjs gaps`). Usage: npx tsx scripts/bench/cut-model.mjs [folder with web/src] [check|own] [plain|marks|late]
import path from "node:path";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import { TWO_PARTS } from "../lib/twoParts.mjs";

const [root = ".", which = "check", mode = "plain"] = process.argv.slice(2);
const load = (f) => import(pathToFileURL(path.resolve(root, "web/src", f)).href);
const { phraseKind } = await load("phrase.ts"), { silenceFor, remainingAfterReopen, saidMore } = await load("turnPause.ts");
const MID = which === "own" ? TWO_PARTS : eval(fs.readFileSync(new URL("./natural-check.mjs", import.meta.url), "utf8").match(/const MID = (\[[\s\S]*?\n\]);/)[1]);
const BREATH = mode === "late" ? 1800 : 1000, PAUSE = 1500;

export function play(one, two, gap, asked) {
  const due = []; let at = 1000;   // not 0: a time of 0 reads as "nothing said yet"
  for (const [words, pause] of [[one, gap], [two, 0]]) { for (const w of words.split(" ")) { due.push([at, w]); at += 170; } at += pause - 170; }
  let micOpen = true, opensAt = Infinity, endsAt = Infinity, here = [], heardHere = false, lastHeard = 0, lost = [];
  // The real app is a little late at every step; with 0 the model is the ideal case.
  const SLOP = Number(process.env.SLOP ?? 0);
  let prefix = "", transcript = "", lastSpeechAt = 0, fireAt = Infinity, resumes = 0;
  const onresult = (text, t) => {
    const combined = prefix ? `${prefix} ${text}` : text;
    heardHere = true;
    if (!lastSpeechAt || saidMore(transcript, combined)) lastSpeechAt = t;
    transcript = combined;
    fireAt = lastSpeechAt + silenceFor(phraseKind(combined, asked), PAUSE, asked);
  };
  for (let t = 1000; t < at + 9000; t += 2) {
    if (t >= opensAt) { micOpen = true; opensAt = Infinity; here = []; heardHere = false; }
    if (t >= endsAt) {
      endsAt = Infinity;
      if (transcript && (heardHere || prefix)) {
        if (!heardHere && prefix) { if (fireAt === Infinity) return done(t); }
        else if (resumes < 5) {
          prefix = transcript; resumes++;
          const kind = phraseKind(transcript, asked), target = silenceFor(kind, PAUSE, asked);
          fireAt = t + remainingAfterReopen(target, lastSpeechAt ? t - lastSpeechAt : 0, kind);
          opensAt = t + 80 + 400 + SLOP;
        } else return done(t);
      }
    }
    while (due.length && t >= due[0][0]) {
      const w = due.shift()[1];
      if (micOpen) { here.push(w); lastHeard = t; onresult(here.join(" "), t); } else lost.push(w);
    }
    if (micOpen && here.length && t - lastHeard >= BREATH) { onresult(here.join(" ") + (mode === "marks" ? "." : ""), t); here = []; micOpen = false; endsAt = t + 100; }
    if (t >= fireAt && transcript) return done(t);
  }
  return { cut: true, sent: null };
  function done(t) { return { cut: due.length > 0, sent: transcript, at: t, lost: lost.join(" ") }; }
}

if (process.argv[1].endsWith("cut-model.mjs")) {
  const by = {}, lists = {};
  for (const gap of [1100, 1400, 1700, 2200]) for (const [kind, one, two, asked] of MID) {
    const r = play(one, two, gap, Boolean(asked));
    by[gap] = (by[gap] ?? 0) + (r.cut ? 1 : 0);
    if (r.cut) (lists[gap] ??= []).push(one);
  }
  console.log(root, which, mode, JSON.stringify(by), "total", Object.values(by).reduce((a, b) => a + b, 0));
  if (process.env.LIST) for (const g in lists) console.log(" ", g, lists[g].join(" | "));
}
