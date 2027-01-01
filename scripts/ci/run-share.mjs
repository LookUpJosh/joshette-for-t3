// Runs one job's share of the test files, one file at a time, and says how each went. See docs/github-tests.md.
//   node scripts/ci/run-share.mjs <share, from 1> <of how many> [words in the names of the files to run]
// Exits with 1 when a file fails, hangs or holds no test.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const share = Number(process.argv[2]), of = Number(process.argv[3]), only = process.argv[4] ?? "";
if (!(Number.isInteger(share) && Number.isInteger(of) && share >= 1 && share <= of)) { console.error("Say which share: run-share.mjs 1 8"); process.exit(2); }
// Longer than the longest limit a test sets for itself (15 minutes).
const LIMIT = 20 * 60_000;

const files = fs.readdirSync(path.join(root, "scripts")).filter((f) => f.endsWith(".test.mjs") && f.includes(only)).sort().filter((_, i) => i % of === share - 1);

function run(file) {
  return new Promise((done) => {
    const began = Date.now();
    const proc = spawn(process.execPath, [path.join(root, "node_modules/tsx/dist/cli.mjs"), "--test", "--test-reporter=spec", `scripts/${file}`], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", hung = false;
    for (const s of [proc.stdout, proc.stderr]) s.on("data", (d) => { out += d; process.stdout.write(d); });
    const end = setTimeout(() => {
      hung = true;
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(proc.pid), "/t", "/f"]); else proc.kill("SIGKILL");
      // Something it started may still hold the pipe open.
      setTimeout(() => { proc.stdout.destroy(); proc.stderr.destroy(); }, 5000).unref();
    }, LIMIT);
    proc.on("close", (code) => {
      clearTimeout(end);
      const count = (what) => Number(out.match(new RegExp(`^\\S+ ${what} (\\d+)\\s*$`, "m"))?.[1] ?? 0);
      const r = { file, tests: count("tests"), pass: count("pass"), fail: count("fail"), skipped: count("skipped"), todo: count("todo"), s: Math.round((Date.now() - began) / 1000) };
      r.result = hung ? "hung" : code !== 0 ? "FAILED" : r.tests === 0 ? "no tests" : "passed";
      if (r.result !== "passed") r.why = why(out);
      done(r);
    });
  });
}

/** The end of the output names each failed test with its error. That is what an annotation can show without a sign-in. */
function why(out) {
  const at = out.lastIndexOf("failing tests:");
  if (at < 0) return out.trim().split("\n").slice(-15).join("\n");
  return out.slice(at).split("\n").slice(1).filter((l) => l.trim() && !/^\s+at |node:internal/.test(l)).map((l) => l.trimEnd().slice(0, 240)).join("\n");
}
// As GitHub wants a text of several lines.
const escaped = (s) => s.slice(0, 3500).replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");

const all = [], began = Date.now();
for (const file of files) {
  console.log(`::group::${file}`);
  const r = await run(file);
  console.log("::endgroup::");
  console.log(`${r.result}: ${file}, ${r.pass} of ${r.tests} in ${r.s} s${r.skipped ? `, ${r.skipped} skipped` : ""}${r.todo ? `, ${r.todo} todo` : ""}`);
  if (r.result !== "passed") console.log(`::error title=${file}::${r.result}, ${r.fail} of ${r.tests} tests failed%0A${escaped(r.why)}`);
  all.push(r);
}
const sum = (k) => all.reduce((n, r) => n + r[k], 0), bad = all.filter((r) => r.result !== "passed");
const line = `Share ${share} of ${of}: ${all.length - bad.length} of ${all.length} files passed; ${sum("pass")} of ${sum("tests")} tests, ${sum("fail")} failed, ${sum("skipped")} skipped, ${sum("todo")} todo; ${Math.round((Date.now() - began) / 1000)} s`;
console.log(line);
// Readable without a sign-in, and what a fair split has to go by.
console.log(`::notice title=Share ${share} of ${of}::${escaped([line, ...[...all].sort((x, y) => y.s - x.s).map((r) => `${r.s} s ${r.file}${r.skipped ? ` (${r.skipped} skipped)` : ""}`)].join("\n"))}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = [...bad, ...all.filter((r) => !bad.includes(r))].map((r) => `| ${r.file} | ${r.result} | ${r.pass} of ${r.tests} | ${r.skipped} | ${r.todo} | ${r.s} |`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [`### ${line}`, "", "| File | Result | Passed | Skipped | Todo | Seconds |", "| --- | --- | --- | --- | --- | --- |", ...rows, "", ""].join("\n"));
}
process.exit(bad.length || !all.length ? 1 : 0);
