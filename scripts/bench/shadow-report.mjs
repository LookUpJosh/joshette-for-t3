// What the shadow test of a faster call reply noted (docs/voice-shadow.md):
//   node scripts/bench/shadow-report.mjs [--data <folder>] [--since <ISO time, or minutes back>] [--answers <count>]
// Prints numbers only. With --answers it also writes that many shadow answers beside the real ones to
// `voice-shadow-compare.md` in the data folder. That file holds speech: it stays there.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataFolder } from "../../server/src/dataFolder.js";

const arg =(name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const dataDir = arg("data") ? path.resolve(arg("data")) : dataFolder({ root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), base: process.cwd() });
const sinceArg = arg("since");
const since = !sinceArg ? 0 : /^\d+$/.test(sinceArg) ? Date.now() - Number(sinceArg) * 60_000 : Date.parse(sinceArg);
if (Number.isNaN(since)) { console.error("--since takes a time like 2026-12-31T18:00 or a number of minutes."); process.exit(2); }
const answers = Number(arg("answers") ?? 0);

const lines = (name) => [name + ".old", name].flatMap((n) => { try { return fs.readFileSync(path.join(dataDir, n), "utf8").split("\n"); } catch { return []; } });
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
/** The value 9 in 10 are at or under. */
const ninth = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.max(0, Math.ceil(s.length * 0.9) - 1)] : NaN; };
const s1 = (x) => (Number.isFinite(x) ? `${x.toFixed(1)} s` : "-");

/** One `shadow` line of the voice log. Exported for the test. */
export function readShadowLine(detail) {
  const parts = detail.split(" / ").map((p) => p.trim());
  const out = { models: [], liveS: null, asked: 0 };
  for (const p of parts) {
    let m;
    if ((m = /^live (\d+(?:\.\d+)?)s$/.exec(p))) out.liveS = Number(m[1]);
    else if ((m = /^asked (\d+)$/.exec(p))) out.asked = Number(m[1]);
    else if ((m = /^(\S+) (\d+(?:\.\d+)?)s (done|wait|unsure) text (\d+(?:\.\d+)?)s cut (\d+)( handoff)?$/.exec(p)))
      out.models.push({ model: m[1], afterS: Number(m[2]), verdict: m[3], textS: Number(m[4]), cut: Number(m[5]), handoff: Boolean(m[6]) });
    else if ((m = /^(\S+) no answer cut (\d+)$/.exec(p))) out.models.push({ model: m[1], afterS: null, verdict: null, textS: null, cut: Number(m[2]), handoff: false });
  }
  return out;
}

/** The numbers the test is judged by, per model. Exported for the test. */
export function summarise(turns) {
  const models = [...new Set(turns.flatMap((t) => t.models.map((m) => m.model)))];
  return models.map((model) => {
    const mine = turns.map((t) => t.models.find((m) => m.model === model)).filter(Boolean);
    const got = mine.filter((m) => m.afterS !== null).map((m) => m.afterS);
    return {
      model, turns: mine.length, noAnswer: mine.length - got.length,
      medianS: median(got), ninthS: ninth(got),
      // A turn without an answer counts as too slow.
      under3: mine.length ? got.filter((x) => x < 3).length / mine.length : NaN,
      textS: median(mine.filter((m) => m.textS !== null).map((m) => m.textS)),
      cutTurns: mine.filter((m) => m.cut > 0).length, cutPauses: mine.reduce((n, m) => n + m.cut, 0),
      wait: mine.filter((m) => m.verdict === "wait").length, handoff: mine.filter((m) => m.handoff).length,
    };
  });
}

function main() {
  const turns = [];
  let talkOver = 0, first = 0, last = 0;
  for (const line of lines("voice-events.log")) {
    const m = /^(\S+) (shadow|talk-over) (.*)$/.exec(line);
    if (!m) continue;
    const at = Date.parse(m[1]);
    if (!(at >= since)) continue;
    // "talk-over result", "talk-over unused" and "talk-over mic" are other events.
    if (m[2] === "talk-over") { if (first && !/^(result|unused|mic) /.test(m[3])) talkOver++; continue; }
    turns.push(readShadowLine(m[3]));
    first ||= at;
    last = at;
  }
  if (!turns.length) { console.log(`No shadow lines in ${path.join(dataDir, "voice-events.log")}${since ? " since then" : ""}. Is "Test a faster reply" on, and was a call made?`); return; }

  const live = turns.map((t) => t.liveS).filter((x) => x !== null);
  console.log(`${turns.length} spoken turns, ${new Date(first).toISOString()} to ${new Date(last).toISOString()}`);
  console.log(`Live call: last word to first sound, middle turn ${s1(median(live))}, 9 in 10 within ${s1(ninth(live))}`);
  console.log(`Pauses asked about per turn: middle ${median(turns.map((t) => t.asked))}`);
  console.log(`Times the user spoke over a reply in that time (any reason): ${talkOver}`);
  for (const r of summarise(turns)) {
    console.log(`\n${r.model} (${r.turns} turns${r.noAnswer ? `, ${r.noAnswer} without an answer` : ""})`);
    console.log(`  would have spoken: middle turn ${s1(r.medianS)} after the last word, 9 in 10 within ${s1(r.ninthS)}, under 3 s in ${Math.round(r.under3 * 100)}%`);
    console.log(`  first sentence ready as text: middle turn ${s1(r.textS)}`);
    console.log(`  would have talked into the user: ${r.cutTurns} of ${r.turns} turns (${r.cutPauses} pauses)`);
    console.log(`  thought the user was mid-thought at the end of ${r.wait} turns; would have passed ${r.handoff} turns to the full brain`);
    console.log(`  target 1 (middle 2.0 s or less, 9 in 10 under 3 s): ${r.medianS <= 2 && r.under3 >= 0.9 ? "met" : "not met"}`);
  }
  if (answers > 0) compare(answers);
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Writes shadow answers beside the real ones. Speech: the file stays in the data folder and nothing of it is printed. */
function compare(count) {
  const noted = lines("voice-shadow.log").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } })
    .filter((e) => Date.parse(e.at) >= since && !e.dropped);
  let state;
  try { state = JSON.parse(fs.readFileSync(path.join(dataDir, "state.json"), "utf8")); } catch { console.log("\nCould not read the chat, so no side-by-side file was written."); return; }
  const pairs = [];
  for (const messages of Object.values(state.messagesByChannel ?? {})) {
    messages.forEach((msg, i) => {
      if (msg.role !== "user" || msg.source !== "voice" || !(Date.parse(msg.createdAt) >= since)) return;
      const at = Date.parse(msg.createdAt), said = norm(msg.content);
      // The last pause asked about before the turn was sent, with the same words.
      const shadow = noted.filter((e) => { const t = Date.parse(e.at); return t > at - 90_000 && t < at + 5_000 && norm(e.said) === said; }).pop();
      const real = messages.slice(i + 1).find((m) => m.role === "assistant" && m.source === "voice" && !m.failed);
      if (shadow && real) pairs.push({ at: msg.createdAt, said: msg.content, real: real.content, shadow });
    });
  }
  pairs.sort((a, b) => a.at.localeCompare(b.at));
  // Spread over the whole call, not the first few.
  const picked = pairs.length <= count ? pairs : Array.from({ length: count }, (_, i) => pairs[Math.floor((i * pairs.length) / count)]);
  const text = [
    "# Shadow answers beside the real ones", "",
    "Private: this file holds what was said on calls. Keep it in the data folder.", "",
    ...picked.flatMap((p, i) => [
      `## ${i + 1}. ${p.at}`, "", `**Heard:** ${p.said}`, "", `**Zeus said:** ${p.real}`, "",
      ...p.shadow.replies.flatMap((r) => [`**${r.model}** (${r.verdict ?? "unsure"}${r.handoff ? ", would pass it on" : ""}): ${r.text || `(${r.error ?? "nothing"})`}`, ""]),
    ]),
  ].join("\n");
  const file = path.join(dataDir, "voice-shadow-compare.md");
  fs.writeFileSync(file, text, { mode: 0o600 });
  console.log(`\n${picked.length} of ${pairs.length} matched turns written to ${file}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
