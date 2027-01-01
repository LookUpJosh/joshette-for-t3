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

// Seconds on a GitHub runner (run 53212055252), for the files that take 20 or more. Only the split uses them: a file that
// is not here counts as 5 and runs all the same.
const SECONDS = {
  "call-deaf-check": 856, "call-reply-lock-check": 435, "call-resume-check": 397, "page-pictures-check": 389,
  "natural-orders": 350, "page-pictures": 278, "call-reply-lock-recheck": 229, "make-check": 128,
  "select-scroll-check": 101, "icon-badge": 97, "call-trouble": 96, "instant-alerts": 92,
  "by-hand": 91, "natural-calls": 89, "late-replies": 80, "call-hold": 75,
  "call-words": 74, "together": 74, "select-scroll": 70, "quiet-noise": 68,
  "for-you": 63, "cite": 54, "make-bubble": 51, "kept-forms": 48,
  "call-deaf": 45, "chat-bottom": 45, "call-resume": 44, "morning-brief": 44,
  "move-data-recheck": 44, "older-stretch": 44, "move-data-check": 41, "sent-once": 41,
  "call-reply-lock": 40, "echo-model": 40, "below-clock": 37, "waiting": 36,
  "history": 34, "call-news": 32, "typed-kept": 31, "chat-use": 29,
  "turn-outcome": 28, "move-data-last": 26, "toast-clear": 26, "paste": 25,
  "search-chats": 25, "audio-release": 24, "proactive-prefetch": 23, "call-start": 22,
  "loading": 22, "top-fade-smooth": 22, "voice-shadow-call": 22, "reliability": 21,
  "watcher-fixes": 21,
};
const seconds = (f) => SECONDS[f.replace(".test.mjs", "")] ?? 5;

// The longest file first, each to the share with the least to do so far. Every job works out the same split.
const shares = Array.from({ length: of }, () => ({ files: [], s: 0 }));
for (const f of fs.readdirSync(path.join(root, "scripts")).filter((f) => f.endsWith(".test.mjs") && f.includes(only)).sort().sort((a, b) => seconds(b) - seconds(a))) {
  const least = shares.reduce((a, b) => (b.s < a.s ? b : a));
  least.files.push(f); least.s += seconds(f);
}
const files = shares[share - 1].files;

/** For now, until page-pictures-check is sorted out: it hides the browsers by changing these settings for the server it
 * starts. Says for each whether a started program sees the change, and nothing else of the environment. */
function hiding() {
  const names = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"], none = "C:\\zeus-none";
  const env = { ...process.env, ...Object.fromEntries(names.map((n) => [n, none])) };
  const look = `console.log(${JSON.stringify(names)}.map((n) => n + (process.env[n] === ${JSON.stringify(none)} ? " hidden" : " NOT hidden")).join(", "))`;
  const said = spawnSync(process.execPath, ["-e", look], { env, encoding: "utf8" }).stdout.trim();
  console.log(`::notice title=Browser hiding::${said}; Chrome in Program Files: ${fs.existsSync("C:/Program Files/Google/Chrome/Application/chrome.exe") ? "yes" : "no"}`);
}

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
  if (file === "page-pictures-check.test.mjs") hiding();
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
