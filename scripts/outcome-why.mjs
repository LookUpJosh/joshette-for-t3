// Says why a reply was sorted as it was: each sentence, what is left of it once the fine parts are out, and the verdict.
//   npx tsx scripts/outcome-why.mjs "The reply."
import { sortReply, withoutFine } from "../server/src/duet/sortReply.ts";
for (const reply of process.argv.slice(2)) {
  const r = sortReply(reply);
  console.log(`${r.sort.toUpperCase()}  ${reply.replace(/\s+/g, " ").slice(0, 100)}`);
  for (const s of reply.split(/(?<=[.!?])\s+|\n+/).filter(Boolean)) console.log(`   "${withoutFine(s)}"  → ${sortReply(s).sort}`);
}
