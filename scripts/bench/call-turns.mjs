// How a scripted call is timed in this build: `npx tsx scripts/bench/call-turns.mjs`. See scripts/lib/callTurns.mjs.
import { playTurns } from "../lib/callTurns.mjs";

const after = [];
const rows = await playTurns({ after: (f) => after.push(f) });
for (const f of after) await f();
console.log(JSON.stringify(rows, null, 1));
process.exit(0);
