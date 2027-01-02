import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";

// The public trial has the same cite.ts but a newer server. Restore the old
// archive inputs in a disposable index. No checkout or private history needed.
export function oldTree(dir, repo) {
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, "archive.index") };
  const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  git("read-tree", "2a79b42");
  const input = execFileSync("git", ["show", "HEAD:scripts/ci/old-server.patch"], { cwd: repo });
  execFileSync("git", ["apply", "--cached", "--whitespace=nowarn", "-"], { cwd: repo, env, input });
  const tree = git("write-tree");
  // 39817ea with the public command wording retained in service.ts.
  assert.equal(git("rev-parse", tree + ":server"), "1c17c3f0826a2ad0f3d1" + "967f12e2b277a8b10a0b");
  assert.equal(git("rev-parse", tree + ":package.json"), "6af634978cb19a380e9f" + "75b43e2b94f3ec7ec4e4");
  return tree;
}
