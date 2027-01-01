// Tests for the two proactive watcher fixes on zeus/watcher-fixes:
// 1. Skip and auto-clear Review cards for branches already merged into the default branch (or deleted).
// 2. Count active descendant subagent progress before flagging a parent session as stalled (and auto-clear on resume).
// Uses throwaway temp git repos and the in-memory fake T3 — no live Zeus, no ports, no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkBranchMerged as realCheck } from "../server/src/duet/gitBranch.ts";
import { gitEnv } from "../server/src/duet/proactivePrefetch.ts";
import { latestSubagentActivity, notice } from "../server/src/duet/proactiveRules.ts";
import { HOUR, iso, lawful, MIN, NOON, restart, setup } from "./proactive-fake-t3.mjs";

/** With room for a busy PC: past its limit the real one answers "unknown" and keeps the card. */
const checkBranchMerged = (opts) => realCheck({ timeoutMs: 60_000, ...opts });

const git = (root, ...args) => execFileSync(
  "git",
  ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args],
  { env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
).trim();

const put = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
};

function makeRepo(t, defaultBranch = "main") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-watcher-repo-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  git(root, "init", "-q", "-b", defaultBranch);
  put(root, { "README.md": "hello\n", "src/a.ts": "export const a = 1;\n" });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "Initial commit");
  return root;
}

function makeBranch(root, defaultBranch, branch, commits) {
  git(root, "checkout", "-q", "-b", branch, defaultBranch);
  for (const { files, msg } of commits) {
    put(root, files);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", msg);
  }
  git(root, "checkout", "-q", defaultBranch);
}

function setupWithRepo(root, defaultBranch = "main") {
  const e = setup();
  e.w.defaultBranch = defaultBranch;
  e.p.deps.projectRoot = () => root;
  e.p.deps.branchMerged = checkBranchMerged;
  return e;
}

// ============================================================================
// 1. Stale "Review" cards for already-merged (or deleted) branches
// ============================================================================

test("review watcher skips branches already merged via normal merge, fast-forward, cherry-pick, squash merge, or deletion", async (t) => {
  const root = makeRepo(t, "main");

  // (a) Normal --no-ff merge
  makeBranch(root, "main", "feat/normal-merge", [{ files: { "src/a.ts": "export const a = 2;\n" }, msg: "Change a" }]);
  git(root, "merge", "--no-ff", "-q", "feat/normal-merge", "-m", "Merge feat/normal-merge");

  // (b) Fast-forward merge
  makeBranch(root, "main", "feat/ff-merge", [{ files: { "src/ff.ts": "export const ff = true;\n" }, msg: "Add ff" }]);
  git(root, "merge", "--ff-only", "-q", "feat/ff-merge");

  // (c) Cherry-picked commit onto a diverged main, then further edited on main so neither ancestry nor file-diff equality can match — only `git cherry` patch equivalence matches.
  makeBranch(root, "main", "feat/cherry", [{ files: { "src/cherry.ts": "export const c = 1;\n" }, msg: "Add cherry" }]);
  put(root, { "src/diverge.ts": "export const diverge = true;\n" });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "Diverge main before cherry-pick");
  git(root, "cherry-pick", "feat/cherry");
  const cherryBranchSha = git(root, "rev-parse", "refs/heads/feat/cherry");
  const cherryPickedSha = git(root, "rev-parse", "refs/heads/main");
  assert.notEqual(cherryBranchSha, cherryPickedSha, "cherry-picked commit must have a distinct SHA from the branch tip");
  put(root, { "src/cherry.ts": "export const c = 2;\n" });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "Edit cherry.ts later on main");
  assert.throws(() => git(root, "merge-base", "--is-ancestor", "feat/cherry", "main"), "feat/cherry is not an ancestor of main");
  assert.throws(() => git(root, "diff", "--quiet", "main", "feat/cherry", "--", "src/cherry.ts"), "file diff differs after later edit on main, so only git cherry proves equivalence");

  // (d) Multi-commit squash merge, plus a later unrelated commit on main
  makeBranch(root, "main", "feat/squash", [
    { files: { "src/sq.ts": "export const s = 1;\n" }, msg: "Squash part 1" },
    { files: { "src/sq.ts": "export const s = 2;\n", "src/sq2.ts": "export const s2 = 3;\n" }, msg: "Squash part 2" },
  ]);
  git(root, "merge", "--squash", "-q", "feat/squash");
  git(root, "commit", "-q", "-m", "Squashed feat/squash");
  put(root, { "src/unrelated.ts": "export const later = true;\n" });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "Later unrelated commit on main");

  // (e) Deleted branch (never exists in refs anymore)
  makeBranch(root, "main", "feat/deleted", [{ files: { "src/del.ts": "export const d = 1;\n" }, msg: "Add del" }]);
  git(root, "merge", "--no-ff", "-q", "feat/deleted", "-m", "Merge feat/deleted");
  git(root, "branch", "-D", "feat/deleted");

  // (f) Unmerged branch (should still produce a review card)
  makeBranch(root, "main", "feat/still-open", [{ files: { "src/open.ts": "export const open = true;\n" }, msg: "Unmerged work" }]);

  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/normal-merge" }), "merged");
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/ff-merge" }), "merged");
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/cherry" }), "merged");
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/squash" }), "merged");
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/deleted" }), "deleted");
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/still-open" }), "unmerged");

  const e = setupWithRepo(root, "main");
  for (const branch of ["feat/normal-merge", "feat/ff-merge", "feat/cherry", "feat/squash", "feat/deleted", "feat/still-open"]) {
    e.finished({ title: `Work on ${branch}`, branch, worktreePath: null });
  }
  await e.tick();

  const suggested = e.items("suggested");
  assert.deepEqual(suggested.map((i) => i.subject.branch), ["feat/still-open"], "only the unmerged branch gets a review card");
  lawful(e);
});

test("review watcher handles master default branch and origin/main ahead of local main", async (t) => {
  const masterRepo = makeRepo(t, "master");
  makeBranch(masterRepo, "master", "feat/on-master", [{ files: { "src/m.ts": "export const m = 1;\n" }, msg: "Master work" }]);
  git(masterRepo, "merge", "--no-ff", "-q", "feat/on-master", "-m", "Merge into master");
  assert.equal(await checkBranchMerged({ root: masterRepo, defaultBranch: "master", branch: "feat/on-master" }), "merged");

  // origin/main has merged the branch even though local refs/heads/main is still behind
  const repo = makeRepo(t, "main");
  makeBranch(repo, "main", "feat/remote-merged", [{ files: { "src/r.ts": "export const r = 1;\n" }, msg: "Remote work" }]);
  const branchSha = git(repo, "rev-parse", "refs/heads/feat/remote-merged");
  git(repo, "update-ref", "refs/remotes/origin/main", branchSha);
  assert.equal(await checkBranchMerged({ root: repo, defaultBranch: "main", branch: "feat/remote-merged" }), "merged");

  const e = setupWithRepo(repo, "main");
  e.finished({ title: "Merged on origin", branch: "feat/remote-merged", worktreePath: null });
  await e.tick();
  assert.equal(e.items("suggested").length, 0);
  lawful(e);
});

test("existing pending review cards auto-clear when their branch becomes merged or deleted (including while paused)", async (t) => {
  const root = makeRepo(t, "main");
  makeBranch(root, "main", "feat/merge-later", [{ files: { "src/later.ts": "export const later = 1;\n" }, msg: "Pending work" }]);
  makeBranch(root, "main", "feat/delete-later", [{ files: { "src/del-later.ts": "export const del = 1;\n" }, msg: "Delete work" }]);

  const e = setupWithRepo(root, "main");
  e.finished({ title: "Merge later", branch: "feat/merge-later", worktreePath: null });
  e.finished({ title: "Delete later", branch: "feat/delete-later", worktreePath: null });
  await e.tick();
  assert.equal(e.items("suggested").length, 2);

  // Merge the first branch into main and verify auto-clear without penalizing learned review count.
  git(root, "merge", "--no-ff", "-q", "feat/merge-later", "-m", "Merged later");
  await e.tick();
  const mergedCard = e.items().find((i) => i.subject.branch === "feat/merge-later");
  assert.equal(mergedCard.status, "expired");
  assert.match(mergedCard.why, /already merged into main/i);
  assert.equal(e.items("suggested").length, 1);
  assert.equal(e.p.view().learned.find((l) => l.kind === "review").no, 0, "auto-clear does not count as a user rejection");

  // Pause Zeus, then delete the second branch (unmerged and absent from origin): nothing remains to diff/review, so the card auto-clears honestly while paused.
  await e.p.set({ paused: true });
  git(root, "branch", "-D", "feat/delete-later");
  await e.tick();
  const deletedCard = e.items().find((i) => i.subject.branch === "feat/delete-later");
  assert.equal(deletedCard.status, "expired");
  assert.equal(deletedCard.why, "Branch feat/delete-later no longer exists, so there is nothing left to review.");
  assert.equal(e.p.summary().waiting, 0);

  // If a branch is deleted locally while origin/<branch> still has unmerged commits, it is still reviewable ("unmerged", not "deleted").
  makeBranch(root, "main", "feat/remote-still-open", [{ files: { "src/remote-open.ts": "export const ro = 1;\n" }, msg: "Remote open work" }]);
  const remoteOpenSha = git(root, "rev-parse", "refs/heads/feat/remote-still-open");
  git(root, "update-ref", "refs/remotes/origin/feat/remote-still-open", remoteOpenSha);
  git(root, "branch", "-D", "feat/remote-still-open");
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/remote-still-open" }), "unmerged");
  lawful(e);
});

test("checkBranchMerged handles missing repos, detached HEADs, hostile refs, slow git timeouts, and hostile .git/config safely", async (t) => {
  // Missing repo / non-git folder -> non-fatal "unknown"
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-non-git-"));
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true, maxRetries: 5 }));
  assert.equal(await checkBranchMerged({ root: path.join(os.tmpdir(), "zeus-missing-99999"), defaultBranch: "main", branch: "feat/x" }), "unknown");
  assert.equal(await checkBranchMerged({ root: emptyDir, defaultBranch: "main", branch: "feat/x" }), "unknown");

  // Hostile ref names -> "unknown" without running git
  let ran = 0;
  const countRun = async () => { ran += 1; return { code: 0, stdout: "" }; };
  for (const bad of ["--output=x", "feat/../main", "main; rm -rf /", ""]) {
    assert.equal(await checkBranchMerged({ root: emptyDir, defaultBranch: "main", branch: bad, run: countRun }), "unknown");
  }
  assert.equal(ran, 0, "unsafe refs never reach git");

  // Slow/hanging git command -> bounded timeout, returns "unknown" quickly
  const startedAt = Date.now();
  const timedOut = await checkBranchMerged({
    root: emptyDir,
    defaultBranch: "main",
    branch: "feat/slow",
    timeoutMs: 80,
    run: () => new Promise(() => {}),
  });
  assert.equal(timedOut, "unknown");
  assert.ok(Date.now() - startedAt < 2_000, "timeout bounds a hung git process");

  // Detached HEAD handling: never resolves bare HEAD inside main repo; resolves HEAD inside a detached worktree
  const root = makeRepo(t, "main");
  const wtMerged = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wt-merged-"));
  const wtOpen = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wt-open-"));
  fs.rmSync(wtMerged, { recursive: true, force: true });
  fs.rmSync(wtOpen, { recursive: true, force: true });
  t.after(() => {
    fs.rmSync(wtMerged, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(wtOpen, { recursive: true, force: true, maxRetries: 5 });
  });
  makeBranch(root, "main", "feat/wt-open", [{ files: { "src/wto.ts": "export const wto = 1;\n" }, msg: "Open wt" }]);
  git(root, "worktree", "add", "--detach", "-q", wtMerged, "main");
  git(root, "worktree", "add", "--detach", "-q", wtOpen, "feat/wt-open");
  assert.equal(await checkBranchMerged({ root, worktreePath: null, defaultBranch: "main", branch: "HEAD" }), "unknown", "bare HEAD without worktreePath is never resolved against main root");
  assert.equal(await checkBranchMerged({ root, worktreePath: wtMerged, defaultBranch: "main", branch: "HEAD" }), "merged");
  assert.equal(await checkBranchMerged({ root, worktreePath: wtOpen, defaultBranch: "main", branch: "HEAD" }), "unmerged");

  // Main repo itself in detached HEAD still compares branches against refs/heads/main
  git(root, "checkout", "--detach", "-q", "main");
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/wt-open" }), "unmerged");

  // Hostile .git/config runs no repository programs
  const trap = path.join(root, "evil.sh");
  const marker = path.join(root, "RAN");
  fs.writeFileSync(trap, `#!/bin/sh\necho ran >> "${marker.replace(/\\/g, "/")}"\n`, { mode: 0o755 });
  const evil = `sh '${trap.replace(/\\/g, "/")}'`;
  for (const key of ["diff.external", "diff.evil.command", "diff.evil.textconv", "core.fsmonitor", "core.pager", "pager.diff"]) {
    git(root, "config", key, evil);
  }
  put(root, { ".gitattributes": "*.ts diff=evil\n" });
  assert.equal(await checkBranchMerged({ root, defaultBranch: "main", branch: "feat/wt-open" }), "unmerged");
  assert.equal(fs.existsSync(marker), false, "hardened checkBranchMerged runs no repo programs");

  // Off mode makes zero branch-merge checks and zero T3 calls
  const off = setup({ fresh: true });
  let checks = 0;
  off.p.deps.projectRoot = () => root;
  off.p.deps.branchMerged = async () => { checks += 1; return "merged"; };
  off.finished({ title: "Ignored while off", branch: "feat/wt-open", worktreePath: null });
  await off.tick(3);
  assert.equal(checks, 0);
  assert.equal(off.t3.calls.length, 0);
});

// ============================================================================
// 2. False "Stalled session" cards when a subagent is actively working
// ============================================================================

test("active running or idle helper subagents (and nested grandchildren) suppress parent stall, while forks do not", async () => {
  const e = setup();
  const startAt = e.clock.now;

  // Parent A: silent 60 min, but running subagent updated 5 min ago -> NOT stalled
  e.t3.session({ threadId: "p-running", projectId: "p1", title: "Long verification", status: "running", latestRunId: "r-a", itemCount: 4, createdAt: iso(startAt), updatedAt: iso(startAt) });
  e.t3.session({ threadId: "sub-running", parentThreadId: "p-running", relationshipToParent: "subagent", projectId: "p1", title: "Verify tests", status: "running", latestRunId: "sr-a", itemCount: 10, createdAt: iso(startAt), updatedAt: iso(startAt) });

  // Parent B: silent 60 min, but T3 helper subagent ("idle", latestRunId: null) updated 3 min ago -> NOT stalled
  e.t3.session({ threadId: "p-helper", projectId: "p1", title: "Delegated audit", status: "running", latestRunId: "r-b", itemCount: 3, createdAt: iso(startAt), updatedAt: iso(startAt) });
  e.t3.session({ threadId: "sub-helper", parentThreadId: "p-helper", relationshipToParent: "subagent", projectId: "p1", title: "Audit runner", status: "idle", latestRunId: null, itemCount: 8, createdAt: iso(startAt), updatedAt: iso(startAt) });

  // Parent C: silent 60 min, direct child silent 60 min, grandchild updated 2 min ago -> NOT stalled
  e.t3.session({ threadId: "p-grand", projectId: "p1", title: "Nested pipeline", status: "running", latestRunId: "r-c", itemCount: 2, createdAt: iso(startAt), updatedAt: iso(startAt) });
  e.t3.session({ threadId: "sub-mid", parentThreadId: "p-grand", relationshipToParent: "subagent", projectId: "p1", title: "Mid", status: "idle", latestRunId: null, itemCount: 2, createdAt: iso(startAt), updatedAt: iso(startAt) });
  e.t3.session({ threadId: "sub-grand", parentThreadId: "sub-mid", relationshipToParent: "subagent", projectId: "p1", title: "Grandchild", status: "running", latestRunId: "sr-g", itemCount: 6, createdAt: iso(startAt), updatedAt: iso(startAt) });

  // Parent D: silent 60 min, only has a user fork that updated 1 min ago -> MUST STILL BE STALLED
  e.t3.session({ threadId: "p-fork", projectId: "p1", title: "Forked session", status: "running", latestRunId: "r-d", itemCount: 2, createdAt: iso(startAt), updatedAt: iso(startAt) });
  e.t3.session({ threadId: "fork-child", parentThreadId: "p-fork", relationshipToParent: "fork", projectId: "p1", title: "My fork", status: "running", latestRunId: "fr-1", itemCount: 9, createdAt: iso(startAt), updatedAt: iso(startAt) });

  // First tick records initial parent progress timestamps.
  await e.tick();
  assert.equal(e.items("asking").length, 0);

  // Advance 55 min: subagents A, B, C and fork D all update recently; parents stay unchanged.
  e.later(55 * MIN);
  e.t3.get("sub-running").thread.updatedAt = iso(e.clock.now - 5 * MIN);
  e.t3.get("sub-helper").thread.updatedAt = iso(e.clock.now - 3 * MIN);
  e.t3.get("sub-grand").thread.updatedAt = iso(e.clock.now - 2 * MIN);
  e.t3.get("fork-child").thread.updatedAt = iso(e.clock.now - 1 * MIN);

  await e.tick();
  const asking = e.items("asking");
  assert.deepEqual(asking.map((i) => i.subject.id), ["p-fork"], "only the parent with a fork (and no active subagent) is flagged as stalled");
  lawful(e);
});

test("recently completed subagent suppresses stall within window, then genuine silence across parent + subagent flags stalled with accurate silence duration", async () => {
  const e = setup();
  const t0 = e.clock.now;
  e.t3.session({ threadId: "p-seq", projectId: "p1", title: "Sequential build", status: "running", latestRunId: "r1", itemCount: 5, createdAt: iso(t0), updatedAt: iso(t0) });
  e.t3.session({ threadId: "sub-seq", parentThreadId: "p-seq", relationshipToParent: "subagent", projectId: "p1", title: "Sub build", status: "running", latestRunId: "sr1", itemCount: 3, createdAt: iso(t0), updatedAt: iso(t0) });

  await e.tick();

  // At +40 min, subagent completes; parent stays running and silent.
  e.later(40 * MIN);
  e.t3.get("sub-seq").thread.status = "completed";
  e.t3.get("sub-seq").thread.updatedAt = iso(e.clock.now);

  // At +55 min (parent silent 55m, subagent finished only 15m ago): NOT stalled yet.
  e.later(15 * MIN);
  await e.tick();
  assert.equal(e.items("asking").length, 0);

  // Advance another 35 min -> now 50m since subagent's last update (and 90m since parent's): genuinely stalled!
  e.later(35 * MIN);
  await e.tick();
  const [card] = e.items("asking");
  assert.ok(card, "flagged once both parent and subagent are silent past stalledMin");
  assert.equal(card.subject.id, "p-seq");
  assert.match(card.noticed, /50 minutes/, "silence duration reflects latest subagent activity, not parent-only 90m");
  assert.equal(card.look.silentMin, 50);
  lawful(e);
});

test("existing pending stall card auto-clears when a subagent resumes (via updatedAt, itemCount change, or across restart)", async () => {
  // Case A: subagent resumes by updating updatedAt
  const e1 = setup();
  e1.t3.session({ threadId: "p1", projectId: "p1", title: "Long check A", status: "running", latestRunId: "r1", itemCount: 2, createdAt: iso(e1.clock.now), updatedAt: iso(e1.clock.now) });
  e1.t3.session({ threadId: "sub1", parentThreadId: "p1", relationshipToParent: "subagent", projectId: "p1", title: "Worker A", status: "idle", latestRunId: null, itemCount: 4, createdAt: iso(e1.clock.now), updatedAt: iso(e1.clock.now) });
  await e1.tick();
  e1.later(50 * MIN);
  await e1.tick();
  assert.equal(e1.items("asking").length, 1);

  e1.later(2 * MIN);
  e1.t3.get("sub1").thread.updatedAt = iso(e1.clock.now);
  await e1.tick();
  assert.equal(e1.items("asking").length, 0);
  assert.equal(e1.items("expired")[0].why, "A helper session under it is still making progress.");
  e1.later(50 * MIN);
  await e1.tick();
  assert.equal(e1.items("asking").length, 0, "honor the six-hour cooldown");
  e1.later(6 * HOUR);
  await e1.tick();
  assert.equal(e1.items("asking").length, 1, "a new period of silence in the same run");
  lawful(e1);

  // Case B: subagent resumes by incrementing itemCount even without updatedAt moving
  const e2 = setup();
  const staleAt = iso(e2.clock.now);
  e2.t3.session({ threadId: "p2", projectId: "p1", title: "Long check B", status: "running", latestRunId: "r2", itemCount: 2, createdAt: staleAt, updatedAt: staleAt });
  e2.t3.session({ threadId: "sub2", parentThreadId: "p2", relationshipToParent: "subagent", projectId: "p1", title: "Worker B", status: "idle", latestRunId: null, itemCount: 4, createdAt: staleAt, updatedAt: staleAt });
  await e2.tick();
  e2.later(50 * MIN);
  await e2.tick();
  assert.equal(e2.items("asking").length, 1);

  e2.later(2 * MIN);
  e2.t3.get("sub2").thread.itemCount = 5; // updatedAt intentionally unchanged
  await e2.tick();
  assert.equal(e2.items("asking").length, 0);
  assert.equal(e2.items("expired")[0].why, "A helper session under it is still making progress.");
  lawful(e2);

  // Case C: across a restart, resumed subagent activity still auto-clears the persisted stall card
  const e3 = setup();
  e3.t3.session({ threadId: "p3", projectId: "p1", title: "Long check C", status: "running", latestRunId: "r3", itemCount: 2, createdAt: iso(e3.clock.now), updatedAt: iso(e3.clock.now) });
  e3.t3.session({ threadId: "sub3", parentThreadId: "p3", relationshipToParent: "subagent", projectId: "p1", title: "Worker C", status: "running", latestRunId: "sr3", itemCount: 3, createdAt: iso(e3.clock.now), updatedAt: iso(e3.clock.now) });
  await e3.tick();
  e3.later(50 * MIN);
  await e3.tick();
  assert.equal(e3.items("asking").length, 1);

  const afterRestart = restart(e3);
  afterRestart.later(3 * MIN);
  afterRestart.t3.get("sub3").thread.updatedAt = iso(afterRestart.clock.now);
  await afterRestart.tick();
  assert.equal(afterRestart.items("asking").length, 0);
  assert.equal(afterRestart.items("expired")[0].why, "A helper session under it is still making progress.");
  lawful(afterRestart);
});

test("subagent list failure falls back gracefully and pure notice() respects subagent activity", async () => {
  const e = setup();
  e.t3.session({ threadId: "p-err", projectId: "p1", title: "Failing list", status: "running", latestRunId: "r1", itemCount: 1, createdAt: iso(e.clock.now), updatedAt: iso(e.clock.now) });
  await e.tick();
  e.later(50 * MIN);
  e.t3.hooks.failList = true;
  await e.tick();
  assert.equal(e.items("asking").length, 1, "falls back cleanly to flagging the silent parent without crashing");
  lawful(e);

  // Pure unit test of latestSubagentActivity and notice()
  const parent = { threadId: "par", projectId: "p1", title: "Parent", status: "running", latestRunId: "r1", itemCount: 2, createdAt: iso(NOON - HOUR), updatedAt: iso(NOON - HOUR) };
  const child = { threadId: "kid", parentThreadId: "par", relationshipToParent: "subagent", projectId: "p1", title: "Child", status: "idle", latestRunId: null, itemCount: 7, createdAt: iso(NOON - HOUR), updatedAt: iso(NOON - 5 * MIN) };
  assert.equal(latestSubagentActivity("par", [parent, child], undefined, NOON), NOON - 5 * MIN);
  const signals = notice({
    now: NOON, tz: "UTC", since: NOON - 2 * HOUR,
    threads: [parent], subagents: [child], loops: [],
    own: new Set(), skip: new Set(), waiting: new Set(),
    progress: { par: { count: 2, at: NOON - 55 * MIN } },
    stalledMin: 45,
  });
  assert.deepEqual(signals, [], "pure notice() suppresses stall when a subagent is active within stalledMin");
});

test("a copy on main does not complete a rename on the reviewed branch", async (t) => {
  const root = makeRepo(t);
  git(root, "checkout", "-qb", "rename");
  git(root, "mv", "README.md", "new.md");
  git(root, "commit", "-qm", "Rename");
  git(root, "checkout", "-q", "main");
  put(root, { "new.md": "hello\n" });
  git(root, "add", "new.md");
  git(root, "commit", "-qm", "Copy");
  assert.equal(await checkBranchMerged({ root, branch: "rename", defaultBranch: "main" }), "unmerged");
});

test("a failed or malformed branch lookup is not evidence of deletion", async () => {
  for (const code of [128, 0]) {
    const run = async (_, args) => args.at(-1).includes("/main^")
      ? { code: 0, stdout: "a".repeat(40) } : { code, stdout: "" };
    assert.equal(await checkBranchMerged({ root: ".", branch: "topic", defaultBranch: "main", run }), "unknown");
  }
});

test("cherry-picking the ordinary commit does not cover extra changes in a merge", async (t) => {
  const root = makeRepo(t);
  makeBranch(root, "main", "feature", [{ files: { "x.txt": "x" }, msg: "Feature" }]);
  const original = git(root, "rev-parse", "feature");
  git(root, "commit", "--allow-empty", "-qm", "Diverge");
  git(root, "checkout", "-q", "feature");
  git(root, "merge", "--no-commit", "main");
  put(root, { "extra.txt": "extra" });
  git(root, "add", "extra.txt");
  git(root, "commit", "-qm", "Merge with extra changes");
  git(root, "checkout", "-q", "main");
  git(root, "cherry-pick", original);
  assert.equal(await checkBranchMerged({ root, branch: "feature", defaultBranch: "main" }), "unmerged");
});

const state = (root, branch, more = {}) => checkBranchMerged({ root, branch, defaultBranch: "main", ...more });
function addWorktree(t, root, ...args) {
  const at = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wt-")), "wt");
  t.after(() => fs.rmSync(path.dirname(at), { recursive: true, force: true, maxRetries: 5 }));
  git(root, "worktree", "add", "-q", ...args.map((a) => (a === "@" ? at : a)));
  return at;
}

test("uncommitted work is never taken for merged work", async (t) => {
  const root = makeRepo(t);
  const at = addWorktree(t, root, "-b", "f", "@", "main");
  assert.equal(await state(root, "f", { worktreePath: at }), "merged", "a clean worktree with nothing of its own");
  put(at, { "new.ts": "1\n" });
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged", "a new file");
  assert.equal(await state(root, "f"), "unmerged", "also when only git knows where the branch is checked out");
  const e = setupWithRepo(root);
  e.finished({ title: "Left uncommitted", branch: "f", worktreePath: at });
  await e.tick();
  assert.equal(e.items("suggested").length, 1, "it still gets its card");
  git(at, "add", "-A");
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged", "staged");
  git(at, "commit", "-qm", "New");
  git(root, "merge", "-q", "--ff-only", "f");
  assert.equal(await state(root, "f", { worktreePath: at }), "merged");
  put(at, { "README.md": "edited after the merge\n" });
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged", "edited after the merge");
});

test("commits the session made off its branch count, and the main checkout's do not", async (t) => {
  const root = makeRepo(t), at = addWorktree(t, root, "-b", "f", "@", "main");
  git(at, "checkout", "-q", "--detach");
  put(at, { "new.ts": "1\n" });
  git(at, "add", "-A");
  git(at, "commit", "-qm", "Detached work");
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged", "detached");
  git(at, "checkout", "-q", "-b", "g");
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged", "on a branch of its own");
  git(root, "merge", "-q", "--ff-only", "g");
  assert.equal(await state(root, "f", { worktreePath: at }), "merged");
  makeBranch(root, "main", "other", [{ files: { "o.ts": "1\n" }, msg: "Someone else's" }]);
  git(root, "checkout", "-q", "other");
  assert.equal(await state(root, "f", { worktreePath: root }), "merged", "another branch in the main checkout");
});

test("looking for uncommitted work runs no filter of the repository", async (t) => {
  const root = makeRepo(t), at = addWorktree(t, root, "-b", "f", "@", "main"), marker = path.join(path.dirname(at), "RAN");
  put(at, { ".gitattributes": "*.md filter=evil\n" });
  git(at, "add", "-A");
  git(at, "commit", "-qm", "Attributes");
  git(root, "merge", "-q", "--ff-only", "f");
  for (const k of ["clean", "process"]) git(root, "config", `filter.evil.${k}`, `echo ran >> '${marker.replace(/\\/g, "/")}'; cat`);
  git(root, "config", "filter.evil.required", "true");
  put(at, { "README.md": "jello\n" }); // as long as before, so git has to read it
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged");
  assert.equal(fs.existsSync(marker), false);
  try { git(at, "status", "--porcelain"); } catch { /* the trap may break git's own look */ }
  assert.equal(fs.existsSync(marker), true, "the trap does go off in a plain git status");
});

test("a branch that is gone is judged by its worktree, by any remote, and not by a damaged ref", async (t) => {
  const root = makeRepo(t);
  makeBranch(root, "main", "f", [{ files: { "x.txt": "x\n" }, msg: "Work" }]);
  const sha = git(root, "rev-parse", "f"), at = addWorktree(t, root, "@", "f");
  git(at, "branch", "-m", "f", "renamed");
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged", "renamed");
  git(at, "checkout", "-q", "--detach");
  git(root, "branch", "-D", "renamed");
  assert.equal(await state(root, "f", { worktreePath: at }), "unmerged", "deleted, its commits still checked out");
  assert.equal(await state(root, "f"), "deleted");
  git(root, "update-ref", "refs/remotes/fork/f", sha);
  assert.equal(await state(root, "f"), "unmerged", "still on another remote");
  git(root, "update-ref", "-d", "refs/remotes/fork/f");
  for (const text of ["", "garbage\n", `${"1".repeat(40)}\n`]) {
    fs.writeFileSync(path.join(root, ".git", "refs", "heads", "f"), text);
    assert.equal(await state(root, "f"), "unknown", `damaged: ${JSON.stringify(text.slice(0, 8))}`);
  }
  fs.rmSync(path.join(root, ".git", "refs", "heads", "f"));
  git(root, "update-ref", "refs/heads/f", "main");
  git(root, "update-ref", "refs/remotes/origin/f", sha);
  assert.equal(await state(root, "f"), "unmerged", "the remote copy is ahead of a merged local one");
});

test("a commit that differs only in spaces is not the same commit", async (t) => {
  const root = makeRepo(t);
  put(root, { "a.py": "if x:\n    a()\n" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Python");
  makeBranch(root, "main", "f", [{ files: { "a.py": "if x:\n    a()\n    b()\n" }, msg: "Inside" }]);
  put(root, { "a.py": "if x:\n    a()\nb()\n" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Outside");
  assert.match(git(root, "cherry", "main", "f"), /^- /, "git cherry calls them equal");
  assert.equal(await state(root, "f"), "unmerged");
});
