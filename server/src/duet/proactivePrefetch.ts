/**
 * What a review needs to read, collected by Zeus itself before the job starts: what the reviewed session said, its
 * branch's commits and its diff. A job in T3's ask-first mode may wait for a tap for each of these; Zeus's server can
 * read all three without starting anything.
 *
 * All of it is untrusted text. Zeus runs no shell and nothing of the repository's: git only compares commits that are
 * already here, with outside diff programs, text converters, signature checks and every fetch switched off. Logins are
 * hidden before anything is cut to size, so that no cut leaves half of one behind, and files that hold logins are left
 * out whole. What was left out, cut or could not be read is always said. `jobPrompt` puts the result in the data block.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import type { T3TimelineItem } from "../types.js";
import { redactSecrets } from "./commandSentence.js";
import { headTail, ranChecks, redact, SECRET_FILES, splitCommand } from "./proactiveAudit.js";
import { safeRef, type ProactiveGuard } from "./proactiveGuard.js";

export interface ReviewContext {
  /** What the user asked, what the session last answered, and the checks T3 shows it ran. */
  transcript?: { status: string; firstRequest?: string; laterRequests?: string[]; finalReply?: string; checksItRan?: string[] };
  /** Immutable commits compared, and how the starting point was chosen. */
  comparison?: { base: string; head: string; source: "merge base" | "branch creation" };
  commitLog?: string;
  diff?: string;
  /** What is incomplete, and what could not be collected at all, in words. */
  cut: string[];
  missing: string[];
}
/** What git printed, and whether that is only its beginning. */
export interface GitOutput { stdout: string; cut: boolean }
export type GitRunner = (root: string, args: string[]) => Promise<GitOutput>;

/** Bytes each part may take in the job's first message, as it is written there. About 100 KB together; T3 takes 120,000 characters. */
export const LIMITS = { request: 4_000, later: 2_500, reply: 9_000, log: 12_000, diff: 72_000, file: 32_000 } as const;
const GIT_TIMEOUT_MS = 15_000, READ_TIMEOUT_MS = 20_000, GIT_MAX_BYTES = 8 * 1024 * 1024;
/** The most of one text that is searched for logins, and the longest line of it. */
const SCAN_CHARS = 120_000, LINE_CHARS = 1_000, PROSE_LINE_CHARS = 4_000;
/** For a diff: the most that is searched of one file and of all of them, and how many left-out files are named. */
const FILE_SCAN = 40_000, DIFF_SCAN = 600_000, NAMES = 200;
const CUT = "[… Zeus cut this here …]";

// ---------- text ----------

/** As the data block writes it: JSON, with every `<` escaped. */
export const inData = (v: unknown) => JSON.stringify(v, null, 1).replace(/</g, "\\u003c");
const cost = (s: string) => Buffer.byteLength(inData(s)) - 2;

/** The longest beginning (or end) of a text that fits. */
function fit(s: string, max: number, end = false): string {
  if (cost(s) <= max) return s;
  let lo = 0, hi = Math.min(s.length, Math.max(0, max));
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (cost(end ? s.slice(-mid) : s.slice(0, mid)) <= max) lo = mid; else hi = mid - 1; }
  if (!lo) return "";
  return end ? s.slice(-lo).replace(/^[\udc00-\udfff]/, "") : s.slice(0, lo).replace(/[\ud800-\udbff]$/, "");
}

/**
 * Text as a job may see it: logins hidden, and signs that show nothing or turn the reading order around written out.
 * Very long lines are cut first, at a space, since the hiding rules are slow on them.
 */
export function clean(s: string, longest = LINE_CHARS): { text: string; cut: boolean } {
  let cut = s.length > SCAN_CHARS;
  const whole = (part: string) => part.replace(/\S*$/, "");
  const lines = (cut ? whole(s.slice(0, SCAN_CHARS)) : s).replace(/\r\n/g, "\n").split("\n").map((line) => {
    if (line.length <= longest) return line;
    cut = true;
    return `${whole(line.slice(0, longest))}${CUT}`;
  });
  const text = redactSecrets(redact(lines.join("\n")))
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, (ch) => `‹U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}›`);
  return { text, cut };
}

/** A message: its beginning and its end, since what a session claims often stands last. */
function message(it: T3TimelineItem, max: number): { text: string; cut: boolean } {
  const raw = it.text ?? "", c = clean(it.textTruncated ? `${raw.replace(/\S*$/, "")}\n${CUT}` : raw, PROSE_LINE_CHARS);
  const cut = c.cut || Boolean(it.textTruncated);
  if (cost(c.text) <= max) return { text: c.text.trim(), cut };
  const room = max - cost(CUT) - 8;
  return { text: `${fit(c.text, Math.floor(room * 0.6))}\n${CUT}\n${fit(c.text, Math.floor(room * 0.4), true)}`, cut: true };
}

// ---------- the session ----------

type Reader = Pick<ProactiveGuard, "read" | "fullText">;

async function transcriptOf(guard: Reader, threadId: string, cut: string[]): Promise<ReviewContext["transcript"]> {
  const head = await guard.read(threadId, { view: "messages", limit: 3, maxCharsPerItem: 8_000 });
  const count = head.thread.itemCount ?? 0;
  const tail = await guard.read(threadId, { view: "activity", ...(count > 60 ? { afterPosition: count - 61 } : {}), limit: 60, maxCharsPerItem: 12_000 });
  const isUser = (it: T3TimelineItem) => it.role === "user" && Boolean(it.text?.trim());
  const first = head.items.find(isUser), last = tail.items.filter((it) => isUser(it) && it.position !== first?.position).slice(-2);
  let reply = tail.items.findLast((it) => (it.role === "assistant" || it.kind === "assistant_message") && Boolean(it.text?.trim()));
  // What it claims often stands at its end, which T3 cuts off. If the rest does not come, its beginning has to do.
  if (reply?.textTruncated) { const part = reply, text = await guard.fullText(threadId, part, "activity").catch(() => ""); if (text.length > (part.text ?? "").length) reply = { ...part, text, textTruncated: false }; }
  if (!first && !reply) throw new Error("no messages");
  const say = (it: T3TimelineItem, max: number, what: string) => { const m = message(it, max); if (m.cut) cut.push(what); return m.text; };
  const checks = tail.items.filter((it) => (it.type || it.kind) === "command_execution" && ranChecks(it)).slice(-8)
    .map((it) => `${headTail(splitCommand(it).command, 100, 40)} (T3 shows it as ${(it.status ?? "unknown").slice(0, 20)})`);
  if (count > 63) cut.push("the session's messages between its beginning and its last 60 entries");
  if (!reply) cut.push("the session's last answer, which was not among its last entries");
  return {
    status: (tail.thread.status ?? "").slice(0, 40),
    ...(first ? { firstRequest: say(first, LIMITS.request, "the first request") } : {}),
    ...(last.length ? { laterRequests: last.map((it) => say(it, LIMITS.later, "a later request")) } : {}),
    ...(reply ? { finalReply: say(reply, LIMITS.reply, "the final reply") } : {}),
    ...(checks.length ? { checksItRan: checks } : {}),
  };
}

// ---------- git ----------

/** A program that is not there, for every setting that names one for checking signatures: a commit format (`%G?`) can call for it too. */
const NO_PROGRAM = "zeus-runs-no-signature-program";
/** Before every git command: no pager, no program for watching files or checking signatures, nothing fetched, and the plain shape of a commit and of a file's name. */
export const HARDENED = ["--no-pager", ...["core.fsmonitor=false", "log.showSignature=false", "format.pretty=medium", ...["gpg", "gpg.openpgp", "gpg.x509", "gpg.ssh"].map((k) => `${k}.program=${NO_PROGRAM}`), "protocol.allow=never",
  "diff.srcPrefix=a/", "diff.dstPrefix=b/", "diff.mnemonicPrefix=false", "diff.noprefix=false", "core.quotePath=true"].flatMap((s) => ["-c", s])];
// The prefixes once more as options: git before 2.45 does not know the settings.
export const NO_PROGRAMS = ["--no-ext-diff", "--no-textconv", "--no-color", "--submodule=short", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/"];
export const logArgs = (base: string, branch: string) => [...HARDENED, "log", "--stat", "--pretty=medium", ...NO_PROGRAMS, `${base}..${branch}`, "--"];
export const diffArgs = (base: string, branch: string) => [...HARDENED, "diff", ...NO_PROGRAMS, `${base}...${branch}`, "--"];

/** Zeus's own environment without any variable that steers git. */
export function gitEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(from).filter(([k]) => !/^GIT_/i.test(k)));
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" };
}

/** Runs git without a shell. It is started outside the project, since Windows looks for a program in the folder it starts in first. */
export const runGit: GitRunner = (root, args) => new Promise((resolve, reject) => {
  execFile("git", ["-C", root, ...args], { cwd: path.dirname(process.execPath), env: gitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BYTES, windowsHide: true, encoding: "utf8" }, (err, stdout) => {
    if (!err) { resolve({ stdout, cut: false }); return; }
    const code = (err as { code?: unknown }).code;
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") { resolve({ stdout, cut: true }); return; }
    // Its own message repeats the command line and what git printed, which is the repository's text.
    reject(new Error(err.killed ? "git took too long" : `git ended with ${String(code ?? "an error")}`));
  });
});

function shortLog(out: GitOutput, cut: string[]): string {
  const c = clean(out.stdout.trim());
  const text = fit(c.text, LIMITS.log - cost(CUT) - 4), short = text.length < c.text.length || c.cut || out.cut;
  if (short) cut.push("the commit log");
  return short ? `${text}\n${CUT}` : text;
}

/** More names of files that hold logins, for what is handed on whole: `prod.env`, `.env-prod`, `.env_prod`, `.envrc`, `.secrets`, `.htpasswd`. */
const MORE_SECRET_FILES = /(?:^|[\s"/])(?:[^\s"/]*\.env|\.env[-_][^\s"/]*|\.envrc|\.secrets|\.htpasswd)(?=$|[\s"/])/i;
/** Files a tool writes, whose changes say little and can fill everything. */
const GENERATED = /(?:^|[\s"/])(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|[\w.-]+\.lock|go\.sum|packages\.lock\.json|gradle\.lockfile|[\w.-]+\.min\.(?:js|css)|[\w.-]+\.(?:js|css)\.map)(?=$|[\s"])/i;

/** The diff, file by file, until the room is used up. A file left out is named with the reason: it may be the one that matters. */
export function shortDiff(out: GitOutput, cut: string[]): string {
  // Only a line feed starts a line in git's output. In a file's own text other signs can stand before words made to look like a header.
  const parts = out.stdout.split(/(?<=^|\n)(?=diff --git )/).filter((p) => p.trim());
  const shown: string[] = [], left: string[] = [];
  // Room for the names of what is left out.
  let room = LIMITS.diff - 4_000, scan = DIFF_SCAN, unnamed = 0;
  for (const part of parts) {
    if (left.length >= NAMES) { unnamed += 1; continue; }
    const header = part.split("\n", 1)[0].slice(0, 600), name = clean(header.replace(/^diff --git /, "")).text.slice(0, 300);
    const count = (sign: string) => part.split(`\n${sign}`).length - 1 - (part.includes(`\n${sign.repeat(3)} `) ? 1 : 0);
    const size = () => `+${count("+")} -${count("-")} lines`;
    // The names on their own lines too: a rename says the old one there.
    if (part.split("\n@@ ", 1)[0].split("\n").some((l) => SECRET_FILES.test(l) || MORE_SECRET_FILES.test(l))) { left.push(`${name}: a file that can hold logins, which I do not pass on (${size()})`); continue; }
    if (GENERATED.test(header)) { left.push(`${name}: a lock file or a generated file (${size()})`); continue; }
    if (room < 400 || scan <= 0) { left.push(`${name}: no room (${size()})`); continue; }
    const whole = part.trimEnd(), c = clean(whole.length > FILE_SCAN ? whole.slice(0, FILE_SCAN).replace(/\S*$/, "") : whole), max = Math.min(room, LIMITS.file) - cost(CUT) - 4, text = fit(c.text, max);
    const short = c.cut || whole.length > FILE_SCAN || text.length < c.text.length;
    scan -= Math.min(whole.length, FILE_SCAN);
    if (short) cut.push(`the diff of ${name}`);
    const block = short ? `${text}\n${CUT}` : text;
    shown.push(block);
    room -= cost(block) + 2;
  }
  const more = left.length + unnamed;
  if (out.cut) { left.push("everything after the last file above or in this list: the diff is longer than I read"); cut.push("the end of the diff"); }
  if (left.length) {
    cut.push(more ? `${more} ${more === 1 ? "file" : "files"} left out of the diff, named at its end as far as there is room` : "what is after the end of the diff");
    const names = `[Zeus left out of this diff:\n${left.join("\n")}`, fits = fit(names, 3_600);
    shown.push(fits === names && !unnamed ? `${names}]` : `${fits}\n… and more: ${more} files in all]`);
  }
  return shown.join("\n");
}

// ---------- together ----------

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("it took too long")), ms); })]).finally(() => clearTimeout(timer));
}

export async function reviewComparison(p: { root?: string | null; defaultBranch: string; branch: string; git?: GitRunner }): Promise<NonNullable<ReviewContext["comparison"]>> {
  const hash = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
  const git = p.git ?? runGit;
  const gitRead = (root: string, args: string[]) => within(git(root, args), GIT_TIMEOUT_MS + 5_000);
  if (!p.root) throw new Error("the project has no folder here");
  if (!safeRef(p.defaultBranch) || !safeRef(p.branch)) throw new Error("a branch name that is not plain");
  const refs = await gitRead(p.root, [...HARDENED, "rev-parse", `${p.defaultBranch}^{commit}`, `refs/heads/${p.branch}^{commit}`]);
  const [main, head] = refs.stdout.trim().split(/\s+/);
  if (!hash.test(main ?? "") || !hash.test(head ?? "")) throw new Error("the comparison commits could not be resolved");
  const mergeBase = (a: string, b: string) => gitRead(p.root!, [...HARDENED, "merge-base", a, b]).then((out) => out.stdout.trim());
  const base = await mergeBase(main, head);
  if (!hash.test(base)) throw new Error("the branches have no verified common commit");
  if (base !== head) return { base, head, source: "merge base" };

  // Once the branch is merged, comparing against today's default branch hides the work.
  const reflog = await gitRead(p.root, [...HARDENED, "reflog", "show", "--format=%H %gs", `refs/heads/${p.branch}`, "--"]);
  const created = /^([a-f0-9]+) branch: Created from /.exec(reflog.stdout.trimEnd().split(/\r?\n/).at(-1) ?? "")?.[1];
  if (reflog.cut || !created || !hash.test(created) || created === head || await mergeBase(created, head) !== created) {
    throw new Error("the branch is already in the default branch and its starting commit could not be recovered");
  }
  return { base: created, head, source: "branch creation" };
}

/**
 * Collects what it can. A part that fails is named in `missing` and handed to `warn`; this never throws. Null when
 * nothing at all could be read, and then the job reads for itself as before.
 */
export async function reviewContext(p: {
  guard: Reader; threadId?: string; root?: string | null; defaultBranch: string; branch: string; git?: GitRunner; readTimeoutMs?: number; warn: (what: string, err: unknown) => void;
}): Promise<ReviewContext | null> {
  const git = p.git ?? runGit, cut = { transcript: [] as string[], log: [] as string[], diff: [] as string[] }, missing: string[] = [];
  const part = async <T>(what: string, work: () => Promise<T>): Promise<T | undefined> => {
    try { return await work(); } catch (err) { missing.push(what); p.warn(`Collecting ${what} for a review`, err); return undefined; }
  };
  const gitRead = (root: string, args: string[]) => within(git(root, args), GIT_TIMEOUT_MS + 5_000);
  const comparison = reviewComparison(p);
  const compare = async (args: (base: string, branch: string) => string[]) => {
    const { base, head } = await comparison;
    return gitRead(p.root!, args(base, head));
  };
  const [transcript, commitLog, diff] = await Promise.all([
    part("the session's messages", async () => {
      if (!p.threadId) throw new Error("no session");
      return within(transcriptOf(p.guard, p.threadId, cut.transcript), p.readTimeoutMs ?? READ_TIMEOUT_MS);
    }),
    part("the commit log", async () => shortLog(await compare(logArgs), cut.log)),
    part("the diff", async () => shortDiff(await compare(diffArgs), cut.diff)),
  ]);
  if (transcript === undefined && commitLog === undefined && diff === undefined) return null;
  return {
    ...(transcript ? { transcript } : {}), comparison: await comparison.catch(() => undefined), ...(commitLog !== undefined ? { commitLog: commitLog || "(no commits of its own)" } : {}), ...(diff !== undefined ? { diff: diff || "(no changes)" } : {}),
    cut: [...(transcript ? cut.transcript : []), ...cut.log, ...cut.diff.slice(-12)], missing,
  };
}
