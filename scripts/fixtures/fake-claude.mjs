// Stands in for the claude command in voice-shadow.test.mjs: one question in on stdin, a reply out in pieces.
// The model name chooses the reply: "…-wait" is unsure the caller finished, "…-slow" never answers, "…-plain" skips the verdict.
import fs from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
const model = args[args.indexOf("--model") + 1] ?? "";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const piece = (text) => out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

readline.createInterface({ input: process.stdin }).once("line", async (line) => {
  const said = JSON.parse(line).message.content[0].text;
  out({ type: "system", subtype: "init" });
  if (model.endsWith("-slow")) return;
  await wait(30);
  if (!model.endsWith("-plain")) piece(model.endsWith("-wait") ? "WAIT\n" : "DONE\n");
  await wait(30);
  // "Which briefing" is answered with the briefing this process was started with.
  if (/which briefing/.test(said)) { piece(fs.readFileSync(args[args.indexOf("--system-prompt-file") + 1], "utf8") + ". "); return out({ type: "result", is_error: false, result: "" }); }
  piece(/look it up/.test(said) ? "HANDOFF: Let me " : "Sure, ");
  piece(/look it up/.test(said) ? "check that. " : "that works. ");
  await wait(60);
  piece("Here is the rest of it.");
  out({ type: "result", is_error: false, result: "" });
});
process.stdin.on("end", () => process.exit(0));
