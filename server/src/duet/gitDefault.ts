/**
 * The default branch of a project, read from the files in its `.git` folder. Nothing is run: no git, no hooks, no
 * configuration of the repository is loaded. Used to give a job a clean copy to work in, so the answer never comes
 * from T3, a session or the branch under review.
 */
import fs from "node:fs";
import path from "node:path";

const NAME = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,120}$/;
const safe = (name: string | undefined) => (name && NAME.test(name) && !name.includes("..") ? name : null);

function read(file: string): string | null {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
}

/** The folder that holds the repository's refs, also when `root` is itself a worktree. */
export function gitDir(root: string): string | null {
  const dot = path.join(root, ".git");
  try {
    if (fs.statSync(dot).isDirectory()) return dot;
  } catch { return null; }
  const link = /^gitdir:\s*(.+)$/m.exec(read(dot) ?? "")?.[1]?.trim();
  if (!link) return null;
  const own = path.resolve(root, link), common = read(path.join(own, "commondir"))?.trim();
  return common ? path.resolve(own, common) : own;
}

/** `main`, or `origin/main` when there is no local branch of that name, or null when it cannot be told. */
export function defaultBranchOf(root: string | undefined | null): string | null {
  if (!root) return null;
  const dir = gitDir(root);
  if (!dir) return null;
  const packed = read(path.join(dir, "packed-refs")) ?? "";
  const has = (ref: string) => fs.existsSync(path.join(dir, ...ref.split("/"))) || new RegExp(`^[0-9a-f]{40,64} ${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").test(packed);
  // What the remote calls its default, if this clone knows.
  const remote = safe(/^ref:\s*refs\/remotes\/origin\/(.+)$/m.exec(read(path.join(dir, "refs", "remotes", "origin", "HEAD")) ?? "")?.[1]?.trim());
  if (remote) {
    if (has(`refs/heads/${remote}`)) return remote;
    if (has(`refs/remotes/origin/${remote}`)) return `origin/${remote}`;
  }
  for (const name of ["main", "master", "trunk", "develop"]) if (has(`refs/heads/${name}`)) return name;
  return null;
}
