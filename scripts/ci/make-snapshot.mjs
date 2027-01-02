// Prepares a branch for a test run on GitHub, where everything is public: one commit with the branch's files and none of
// its history. It never pushes. Each snapshot needs the user's yes before it goes public.
//   node scripts/ci/make-snapshot.mjs <branch or commit>
//
// - The commit stands on what zeus/github-tests is on GitHub now, so a normal push would work.
// - HANDOFF.md and docs/ stay as they are there. The workflow and scripts/ci come from the commit checked out here.
// - What must not become public is in a file outside the repo, ~/.zeus-snapshot.json or ZEUS_SNAPSHOT_PRIVATE:
//     { "replacements": [{ "file", "from", "to" }], "words": ["..."], "allowed": ["fingerprint"] }
//   Each `from` has to be in its file exactly once. A fingerprint is what this script prints for a finding; put it under
//   `allowed` only after looking at the place.
// - Any finding, or a replacement that does not match, ends it with 1 and no commit. Values are never printed.
//
// The scan knows patterns and the words it was given. It does not understand text: read what is new as well.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BRANCH = "refs/heads/zeus/github-tests";
const PUBLIC = (f) => f === "HANDOFF.md" || f.startsWith("docs/");
const OURS = (f) => f === ".github/workflows/tests.yml" || f.startsWith("scripts/ci/");

const stop = (...lines) => { console.error(["STOPPED, no snapshot was made.", ...lines].join("\n")); process.exit(1); };
const raw = (args, more = {}) => execFileSync("git", args, { cwd: root, maxBuffer: 1024 ** 3, stdio: ["pipe", "pipe", "pipe"], ...more, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...more.env } });
const git = (...args) => raw(args).toString("utf8").trim();
const commit = (ref) => { try { return git("rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`); } catch { return ""; } };
/** Each file of a commit: its path, with the mode and the id of its content. */
const tree = (ref) => new Map(raw(["ls-tree", "-r", "-z", ref]).toString("utf8").split("\0").filter(Boolean).map((l) => {
  const [, mode, , id, file] = /^(\d+) (\w+) (\w+)\t([^]*)$/.exec(l);
  return [file, { mode, id }];
}));
const content = (id) => raw(["cat-file", "blob", id]);

function readPrivate() {
  const at = path.resolve(process.env.ZEUS_SNAPSHOT_PRIVATE || path.join(os.homedir(), ".zeus-snapshot.json"));
  if (!fs.existsSync(at)) stop("The file with the private wording is missing. See the top of this script.");
  const real = fs.realpathSync.native(at).toLowerCase();
  for (const l of git("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "))) {
    const dir = path.resolve(l.slice(9));
    if (fs.existsSync(dir) && real.startsWith(fs.realpathSync.native(dir).toLowerCase() + path.sep)) stop("The file with the private wording is inside the repo. Move it out.");
  }
  let p;
  // The error of JSON.parse quotes the file.
  try { p = JSON.parse(fs.readFileSync(at, "utf8")); } catch { stop("The file with the private wording is not valid JSON."); }
  const text = (x) => typeof x === "string" && x.trim() !== "";
  if (!["replacements", "words", "allowed"].every((k) => Array.isArray(p?.[k])) || ![...p.words, ...p.allowed].every(text)
    || !p.replacements.every((r) => text(r?.file) && text(r.from) && typeof r.to === "string" && !r.to.includes(r.from))) stop("The file with the private wording does not have the expected form. See the top of this script.");
  return p;
}

const quoted = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (s) => new RegExp(`(?<![\\p{L}\\p{N}])${quoted(s).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu");
const KINDS = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY/g],
  ["access token", /\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|sk-[\w-]{16,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|tskey-[\w-]{10,}|npm_\w{30,}|ya29\.[\w-]{20,})/g],
  ["signed token", /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g],
  ["sign-in inside an address", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`$<>]+:[^\s/@"'`$<>]+@/gi],
  ["long random text", /(?<![\w+/=-])(?=[\w+/-]*\d)(?=[\w+/-]*[a-z])[A-Za-z0-9+/_-]{32,}={0,2}(?![\w+/-])/gi],
  ["email address", /[\w.+-]+@(?!(?:[\w-]+\.)*(?:example|test|invalid|localhost)\b|example\.(?:com|org|net)\b|(?:users\.)?noreply\.github\.com|noreply\b|anthropic\.com)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi],
  ["phone number", /(?<![\w.+-])(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\w-])/g],
  ["address in a private network", /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.])/g],
  ["Tailscale name", /\b[\w-]+\.ts\.net\b/gi],
  ["folder of a person", /(?:[a-z]:[\\/]+Users|\/(?:Users|home))[\\/]+(?!(?:Public|runner\w*|user|me|you|name|example)\b)[\w.-]+/gi],
];

const allowed = new Set(), findings = [];
function found(where, file, kind, value) {
  const print = crypto.createHash("sha256").update(`${file}\0${kind}\0${value}`).digest("hex").slice(0, 16);
  if (!allowed.has(print)) findings.push(`  ${where}: ${kind} [${print}]`);
}
/** `shown` is the place as printed. The path itself may hold what was found. */
function scan(text, shown, file, kinds) {
  for (const [kind, pattern] of kinds) for (const m of text.matchAll(pattern)) {
    // Not the checksums of packages, and not a name or path of plain words, such as a-long-name/of-a-file2.
    if (kind === "long random text" && ((/"integrity": /.test(text) && /package-lock\.json$/.test(file)) || m[0].split(/[-_/+]+/).every((w) => /^(?:[a-z]*\d{0,3}|\d+)$/i.test(w)))) continue;
    found(shown, file, kind, m[0]);
  }
}

const args = process.argv.slice(2);
const reviewed = args[0] === "--reviewed";
if (reviewed) args.shift();
const [from, ...extra] = args;
if (!from || extra.length || from.startsWith("-")) { console.error("Say which branch or commit: make-snapshot.mjs <branch>"); process.exit(2); }

const priv = readPrivate();
priv.allowed.forEach((a) => allowed.add(a));
const source = commit(from);
if (!source) stop("There is no such branch or commit here.");

let base = "";
try { base = git("ls-remote", "--exit-code", "origin", BRANCH).split(/\s/)[0]; } catch { stop("Could not read zeus/github-tests on GitHub."); }
if (!commit(base)) try { git("fetch", "--no-tags", "--no-write-fetch-head", "origin", BRANCH); } catch { stop("Could not fetch zeus/github-tests from GitHub."); }
if (!commit(base)) stop("zeus/github-tests on GitHub changed meanwhile. Start again.");

// Which file comes from where.
const mine = tree(source), there = tree(base), here = tree("HEAD"), files = new Map();
for (const [f, e] of mine) if (!PUBLIC(f) && !OURS(f)) files.set(f, e);
for (const [f, e] of there) if (PUBLIC(f)) files.set(f, e);
for (const [f, e] of here) if (OURS(f)) files.set(f, e);

const replaced = new Map(), missed = [];
if (reviewed) {
  const { clean } = await import("../../docs/github-tests-clean.mjs");
  for (const [f, e] of files) {
    if (there.get(f)?.id === e.id || PUBLIC(f) || OURS(f)) continue;
    const bytes = content(e.id), original = bytes.toString("utf8"), result = clean(f, e.id, original);
    if (result === original) continue;
    if (!Buffer.from(original).equals(bytes)) stop("Cannot edit a non-text file.");
    files.set(f, { mode: e.mode, id: raw(["hash-object", "-w", "--stdin"], { input: result }).toString().trim() });
    replaced.set(f, 1);
  }
}
priv.replacements.forEach((r, i) => {
  const e = files.get(r.file), text = e && content(e.id).toString("utf8"), times = text ? text.split(r.from).length - 1 : 0;
  if (times !== 1) { missed.push(`  replacement ${i + 1}: ${e ? `found ${times} times, expected once` : "its file is not in the snapshot"}`); return; }
  if (!Buffer.from(text, "utf8").equals(content(e.id))) { missed.push(`  replacement ${i + 1}: its file is not plain text`); return; }
  files.set(r.file, { mode: e.mode, id: raw(["hash-object", "-w", "--stdin"], { input: text.replace(r.from, () => r.to) }).toString().trim() });
  replaced.set(r.file, (replaced.get(r.file) ?? 0) + 1);
});
if (missed.length) stop("The neutral wording no longer fits. Look at the private file:", ...missed);

// The name of this computer and of its user are looked for without being written down anywhere.
const kinds = [...KINDS,
  ...[os.hostname(), os.userInfo().username].filter((w) => w.length > 2).map((w) => ["name of this computer or its user", word(w)]),
  ...priv.words.map((w, i) => [`private word ${i + 1}`, word(w)]),
  ...priv.replacements.map((r, i) => [`text of replacement ${i + 1}`, new RegExp(quoted(r.from), "gi")])];
const known = new Set([...there.values()].map((e) => e.id)), fresh = [];
let lines = 0, changed = 0;
for (const [f, e] of files) {
  const old = there.get(f);
  if (!old) {
    const before = findings.length;
    scan(f, "", f, kinds);
    // A name with something private in it is not printed.
    for (let i = before; i < findings.length; i++) findings[i] = `  the name of file ${crypto.createHash("sha256").update(f).digest("hex").slice(0, 8)}${findings[i].trimStart()}`;
    fresh.push(findings.length > before ? "(a name with a finding)" : f);
  }
  if (old?.id === e.id) continue;
  changed++;
  const shown = !old && fresh.at(-1) !== f ? "a file with a finding in its name" : f;
  if (e.mode === "160000") { found(shown, f, "another repo inside this one", e.id); continue; }
  if (known.has(e.id)) continue;
  const data = content(e.id);
  if (data.includes(0)) { scan(data.toString("latin1"), shown, f, kinds.filter(([k]) => k !== "long random text" && k !== "phone number")); found(shown, f, "not text, so look at it", e.id); continue; }
  const was = new Set(old && old.mode !== "160000" ? content(old.id).toString("utf8").split(/\r?\n/) : []);
  data.toString("utf8").split(/\r?\n/).forEach((l, i) => { if (!was.has(l)) { lines++; scan(l, `${shown}:${i + 1}`, f, kinds); } });
  // Private wording may run over the end of a line.
  const over = kinds.filter(([k]) => /^(private word|text of)/.test(k));
  const whole = data.toString("utf8"), before = old && old.mode !== "160000" ? content(old.id).toString("utf8") : "";
  for (const [kind, p] of over) for (const m of whole.matchAll(p)) if (/\n/.test(m[0]) && !before.includes(m[0])) found(`${shown}:${whole.slice(0, m.index).split("\n").length}`, f, kind, m[0]);
}
// The name and address on the commit become public too, so they have to be so already.
const who = ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"].map((v) => git("var", v).replace(/ \d+ [+-]\d+$/, ""));
const publicNames = new Set(git("log", "--format=%an <%ae>%n%cn <%ce>", base).split("\n"));
for (const w of new Set(who)) if (!publicNames.has(w)) found("the commit itself", "", "a name or address not used in public so far", w);

if (findings.length) stop(`The scan found ${findings.length} place(s) in what would become public:`, ...findings);
if (!changed && files.size === there.size) stop("Nothing would change on GitHub.");

// An index of its own, so nothing that is checked out or staged is touched.
const tmp = fs.mkdtempSync(path.join(root, ".zeus-snapshot-"));
let made;
try {
  const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
  raw(["update-index", "-z", "--index-info"], { env, input: [...files].map(([f, e]) => `${e.mode} ${e.id}\t${f}\0`).join("") });
  const id = raw(["write-tree"], { env }).toString().trim();
  made = raw(["commit-tree", id, "-p", base], { input: "Zeus as one snapshot, for a run of the full test suite\n\nCo-Authored-By: Claude Code <noreply@anthropic.com>\n" }).toString().trim();
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

// Read back from the finished commit: it may differ from the branch in the agreed places only.
const end = tree(made), differs = [...new Set([...mine.keys(), ...end.keys()])].filter((f) => mine.get(f)?.id !== end.get(f)?.id || mine.get(f)?.mode !== end.get(f)?.mode).sort();
const odd = differs.filter((f) => !PUBLIC(f) && !OURS(f) && !replaced.has(f));
if (odd.length || end.size !== files.size || git("rev-list", "--count", `${base}..${made}`) !== "1") { console.error(`STOPPED. Commit ${made} is not as it should be. Do not push it.`); process.exit(1); }

const gone = [...there.keys()].filter((f) => !end.has(f)).length;
console.log(`Snapshot ${made}
  of     ${source}
  on     ${base} (zeus/github-tests on GitHub now)

Would become public: ${changed} files new or changed (${lines} new lines, all scanned, nothing found), ${gone} removed.
New files:${fresh.length ? "" : " none"}${fresh.map((f) => `\n  ${f}`).join("")}

Differs from the branch in ${differs.length} files, all expected:`);
for (const f of differs) {
  const why = PUBLIC(f) ? (end.has(f) ? "public version kept" : "a note that is not public") : OURS(f) ? "from the commit checked out here" : `neutral wording, ${replaced.get(f)} place(s)`;
  console.log(`  ${!end.has(f) ? "left out " : !mine.has(f) ? "added    " : "different"} ${f} (${why})`);
}
console.log("\nNot pushed. The scan only knows patterns and listed words, so read the new text too: git diff " + `${base.slice(0, 10)} ${made.slice(0, 10)}\nIt needs the user's yes before it goes public.`);
