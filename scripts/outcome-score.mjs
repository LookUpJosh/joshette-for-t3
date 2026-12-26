// Scores the sorting of finished sessions on a set of endings.
//   npx tsx scripts/outcome-score.mjs scripts/fixtures/endings-first.json [--misses]
// Prints, for each kind of ending, how many came out clean (folded, green), unclear (a plain card) and problem (amber).
import fs from "node:fs";
import * as outcome from "../server/src/duet/outcome.ts";
import { plainSummary } from "../server/src/duet/service.ts";
import { inDoubt } from "../web/src/sessionRuns.ts";

/** How a reply is sorted, through the card the server would write for it. */
export function sortOf(reply) {
  const body = plainSummary(reply) ?? "", words = outcome.outcomeOf(body, reply);
  const card = { id: "c", kind: "session_event", status: "completed", title: "Finished: A session", body, createdAt: new Date().toISOString(),
    metadata: { ...(words ? { outcome: words.outcome, ...(words.caveat ? { caveat: words.caveat } : {}) } : {}),
      ...(outcome.sortReply ? { sort: outcome.sortReply(reply) } : {}) } };
  // Before there were three outcomes, a card was either folded under the green tick or amber.
  if (!outcome.sortReply) return inDoubt(card) ? "problem" : "clean";
  return outcome.sessionCardWords(card).sort;
}

export function score(set) {
  const groups = { problem: set.problem ?? [], clean: set.clean ?? [], ask: set.ask ?? [], "other language, problem": set.other?.problem ?? [],
    "other language, clean": set.other?.clean ?? [], "skipped for a bad reason": set.skipProblem ?? [] };
  const out = {};
  for (const [name, list] of Object.entries(groups)) {
    if (!list.length) continue;
    out[name] = { n: list.length, clean: [], unclear: [], problem: [] };
    for (const text of list) out[name][sortOf(text)].push(text);
  }
  return out;
}

if (process.argv[1]?.endsWith("outcome-score.mjs")) {
  const file = process.argv[2], result = score(JSON.parse(fs.readFileSync(file, "utf8")));
  console.log(file);
  for (const [name, r] of Object.entries(result)) {
    console.log(`  ${name.padEnd(26)} ${String(r.n).padStart(3)}: clean ${r.clean.length}, unclear ${r.unclear.length}, problem ${r.problem.length}`);
    if (process.argv.includes("--misses")) {
      const wrong = /clean/.test(name) && !/problem/.test(name) ? r.problem : r.clean;
      for (const t of wrong) console.log("      WRONG: " + t.replace(/\s+/g, " ").slice(0, 110));
      if (/clean/.test(name) && !/problem/.test(name)) for (const t of r.unclear) console.log("      unclear: " + t.replace(/\s+/g, " ").slice(0, 110));
    }
  }
}
