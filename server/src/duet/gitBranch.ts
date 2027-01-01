/**
 * Checks whether a session's branch still has unmerged work relative to a project's default branch.
 *
 * Strictly read-only and hardened: git runs without a shell, outside the repository folder, with all repository
 * programs, external diff drivers, text converters, signature checks and fetches disabled, under a bounded total
 * timeout. Missing folders, non-git directories, detached HEADs and git errors fall back cleanly to `"unknown"`.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gitDir } from "./gitDefault.js";
import { safeRef } from "./proactiveGuard.js";
import { gitEnv, HARDENED, NO_PROGRAMS } from "./proactivePrefetch.js";

export type BranchMergeState = "merged" | "deleted" | "unmerged" | "unknown";

export interface BranchGitResult {
  code: number;
  stdout: string;
}

export type BranchGitRunner = (cwd: string, args: string[], timeoutMs: number) => Promise<BranchGitResult>;

export interface BranchMergeOptions {
  /** Project workspace root on this computer. */
  root?: string | null;
  /** Optional session worktree folder (fallback when root is missing or branch is detached HEAD). */
  worktreePath?: string | null;
  /** Project's default branch (e.g. "main", "master", or "origin/main"). */
  defaultBranch?: string | null;
  /** Branch to inspect (e.g. "feat/foo"). */
  branch?: string | null;
  /** Bounded total timeout across all git checks (ms). Default 5000. */
  timeoutMs?: number;
  /** Optional injectable git runner for tests. */
  run?: BranchGitRunner;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_SQUASH_FILES = 200;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

/** Two folders by the same name, however each is written. */
const samePath = (a: string, b: string) => {
  const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const [x, y] = [real(a), real(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/**
 * Each commit's change as text, without what moves when it is applied elsewhere (ids and line numbers). Spaces are
 * kept, unlike in `git cherry`. Binary files are told apart by their ids.
 */
function patches(log: string): string[] {
  return log.split("\0").map((p) => {
    const binary = /^Binary files /m.test(p);
    return p.replace(/^\n+|\n+$/g, "").split("\n").filter((l) => binary || !l.startsWith("index ")).map((l) => l.replace(/^@@ -\S+ \+\S+ @@.*$/, "@@")).join("\n");
  }).filter(Boolean);
}

/** Runs a hardened, read-only git command without a shell. Rejects on timeout, signal kill, or spawn error. */
export const runBranchGit: BranchGitRunner = (cwd, args, timeoutMs) => new Promise((resolve, reject) => {
  execFile(
    "git",
    ["-C", cwd, ...HARDENED, ...args],
    {
      cwd: path.dirname(process.execPath),
      env: gitEnv(),
      timeout: Math.max(50, timeoutMs),
      maxBuffer: MAX_BUFFER_BYTES,
      windowsHide: true,
      encoding: "utf8",
    },
    (err, stdout) => {
      if (!err) { resolve({ code: 0, stdout: stdout ?? "" }); return; }
      const code = (err as { code?: unknown }).code;
      if (err.killed || typeof code !== "number") {
        reject(new Error(err.killed ? "git took too long" : `git failed (${String(code ?? "error")})`));
        return;
      }
      resolve({ code, stdout: stdout ?? "" });
    },
  );
});

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return Promise.reject(new Error("git took too long"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("git took too long")), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Determines whether `branch` has already been merged into `defaultBranch` (or deleted) in the local repository.
 *
 * Returns:
 * - `"merged"`: nothing uncommitted is left in the branch's or the session's worktree, and the branch is an ancestor of default (normal/ff merge or 0 commits ahead), all commits are in default
 *   (`git cherry`), or every file touched by the branch already matches default identically (squash merge).
 * - `"deleted"`: the repository and its default branch exist, and neither the branch (here or on any remote) nor the
 *   session's worktree does. While the worktree is there, its own HEAD is judged instead.
 * - `"unmerged"`: there are commits default does not have, or uncommitted changes.
 * - `"unknown"`: repo/worktree missing, invalid/unsafe ref, detached HEAD without a worktree, or git errored/timed out.
 */
export async function checkBranchMerged(opts: BranchMergeOptions): Promise<BranchMergeState> {
  const { root, worktreePath, defaultBranch, branch } = opts;
  if (!defaultBranch || !safeRef(defaultBranch)) return "unknown";
  if (!branch || !safeRef(branch)) return "unknown";
  if (branch === defaultBranch) return "merged";

  const injected = Boolean(opts.run);
  const runner = opts.run ?? runBranchGit;
  const repoRoot = injected
    ? (root || worktreePath || null)
    : ((root && gitDir(root) ? root : null) ?? (worktreePath && gitDir(worktreePath) ? worktreePath : null));
  if (!repoRoot) return "unknown";

  const timeoutMs = Math.max(50, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const deadline = Date.now() + timeoutMs;
  const run = (cwd: string, args: string[]): Promise<BranchGitResult> => {
    const left = deadline - Date.now();
    if (left <= 0) return Promise.reject(new Error("git took too long"));
    return withDeadline(runner(cwd, args, left), left);
  };
  const resolveCommit = async (cwd: string, ref: string): Promise<string | null> => {
    const res = await run(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (res.code === 1) return null;
    const sha = res.stdout.trim();
    if (res.code !== 0 || !SHA_RE.test(sha)) throw new Error("Cannot resolve git ref");
    return sha;
  };

  try {
    // 1. Resolve default branch commit(s): local default branch plus origin/<default> if it differs.
    const baseCandidates = defaultBranch.startsWith("origin/")
      ? [`refs/remotes/${defaultBranch}`]
      : [`refs/heads/${defaultBranch}`, `refs/remotes/origin/${defaultBranch}`];
    const bases = new Set<string>();
    for (const ref of baseCandidates) {
      const sha = await resolveCommit(repoRoot, ref);
      if (sha) bases.add(sha);
    }
    if (!bases.size) return "unknown";

    // 2. Every place the branch lives: a remote copy may hold commits the local one lacks.
    const ownTree = worktreePath && (injected || gitDir(worktreePath)) ? worktreePath : null;
    const tips = new Set<string>();
    if (branch !== "HEAD") {
      const short = branch.startsWith("origin/") ? branch.slice("origin/".length) : branch;
      const refs = new Set([branch.startsWith("origin/") ? `refs/remotes/${branch}` : `refs/heads/${branch}`, `refs/remotes/origin/${short}`]);
      const remotes = await run(repoRoot, ["for-each-ref", "--format=%(refname)", `refs/remotes/*/${short}`]);
      if (remotes.code !== 0) return "unknown";
      for (const ref of remotes.stdout.split(/\r?\n/)) if (ref.startsWith("refs/remotes/")) refs.add(ref);
      for (const ref of refs) {
        const sha = await resolveCommit(repoRoot, ref);
        if (sha) { tips.add(sha); continue; }
        // A ref that is there but leads nowhere is damage, not a deletion.
        const dir = injected ? null : gitDir(repoRoot);
        if (dir && fs.statSync(path.join(dir, ...ref.split("/")), { throwIfNoEntry: false })?.isFile()) return "unknown";
        if ((await run(repoRoot, ["rev-parse", "--verify", "--quiet", ref])).code !== 1) return "unknown";
      }
      if (!tips.size && SHA_RE.test(branch)) {
        const sha = await resolveCommit(repoRoot, branch);
        if (sha) tips.add(sha);
      }
    }
    // The session may have gone on without that branch, or on another one: what its own worktree holds counts as well.
    // The main checkout's HEAD is not the session's, so it is only asked when nothing else is left.
    if (!tips.size || (ownTree && !(root && samePath(ownTree, root)))) {
      if (!ownTree) return branch === "HEAD" ? "unknown" : "deleted";
      const sha = await resolveCommit(ownTree, "HEAD");
      if (!sha) return "unknown";
      tips.add(sha);
    }

    /** Whether one commit's work is already in one default branch ref. */
    const contains = async (base: string, tip: string): Promise<boolean> => {
      if (tip === base) return true;

      // Normal merge commit, fast-forward merge, or 0 commits ahead.
      if ((await run(repoRoot, ["merge-base", "--is-ancestor", tip, base])).code === 0) return true;

      const changed = await run(repoRoot, ["diff", "--no-renames", "--name-only", "-z", "--ignore-submodules=none", ...NO_PROGRAMS, `${base}...${tip}`, "--"]);
      if (changed.code !== 0) return false;
      const files = changed.stdout.split("\0").filter(Boolean);
      const few = files.length <= MAX_SQUASH_FILES;

      // Multi-commit squash merge: every file changed on base...branch matches base identically.
      if (files.length) {
        const same = await run(repoRoot, ["--literal-pathspecs", "diff", "--quiet", "--ignore-submodules=none", ...NO_PROGRAMS, base, tip, "--", ...(few ? files : [])]);
        if (same.code === 0) return true;
      }

      // Cherry-picked / rebased commits (all commits already matched with `-`, none remaining with `+`).
      const cherry = await run(repoRoot, ["cherry", base, tip]);
      const lines = cherry.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (cherry.code !== 0 || !lines.length || !lines.every((l) => l.startsWith("- "))) return false;
      // cherry omits merge commits, including changes made during conflict resolution.
      const merges = await run(repoRoot, ["rev-list", "--merges", "-1", `${base}..${tip}`]);
      if (merges.code !== 0 || merges.stdout.trim()) return false;
      // cherry also takes a change in spaces for no change, which in Python or in a string it is not.
      const log = (range: string) => run(repoRoot, ["log", "--no-merges", "--no-notes", "-p", "--format=%x00", "--full-index", "--no-renames", "--ignore-submodules=none", ...NO_PROGRAMS, range, "--"]);
      const ours = await log(`${base}..${tip}`), theirs = await log(`${tip}..${base}`);
      if (ours.code !== 0 || theirs.code !== 0) return false;
      const there = new Set(patches(theirs.stdout));
      return patches(ours.stdout).every((p) => !p.includes("\uFFFD") && there.has(p));
    };

    // 3. Each tip has to be in one of the default branch refs.
    for (const tip of tips) {
      let inside = false;
      for (const base of bases) if (await contains(base, tip)) { inside = true; break; }
      if (!inside) return "unmerged";
    }

    // 4. Work that was never committed is in no branch at all: look in the session's worktree and wherever the branch is checked out.
    const trees = new Map<string, string>();
    if (ownTree) trees.set(ownTree, ownTree);
    if (branch !== "HEAD") {
      const list = await run(repoRoot, ["worktree", "list", "--porcelain", "-z"]);
      if (list.code !== 0) return "unknown";
      for (const entry of list.stdout.split("\0\0")) {
        const fields = entry.split("\0"), at = fields.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
        if (!at || !fields.includes(`branch refs/heads/${branch}`) || fields.some((l) => l === "prunable" || l.startsWith("prunable "))) continue;
        if (!ownTree || !samePath(at, ownTree)) trees.set(at, at);
      }
    }
    for (const tree of trees.keys()) {
      // Status may run the repository's content filters, so each one that is set is switched off for this call.
      const set = await run(tree, ["config", "--name-only", "-z", "--get-regexp", "^filter\\."]);
      if (set.code !== 0 && set.code !== 1) return "unknown";
      const names = new Set(set.stdout.split("\0").filter(Boolean).map((k) => k.slice(0, k.lastIndexOf("."))));
      if ([...names].some((n) => n.includes("="))) return "unknown";
      const off = [...names].flatMap((n) => ["-c", `${n}.clean=`, "-c", `${n}.smudge=`, "-c", `${n}.process=`, "-c", `${n}.required=false`]);
      const status = await run(tree, [...off, "status", "--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"]);
      if (status.code !== 0) return "unknown";
      if (status.stdout) return "unmerged";
    }
    return "merged";
  } catch {
    return "unknown";
  }
}
