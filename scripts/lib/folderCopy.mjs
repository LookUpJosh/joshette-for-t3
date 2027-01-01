import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Every file under `dir` with its size and time, by its path inside it. Anything but files and folders is an error. */
export function listFiles(dir, skip = () => false, rel = "", into = new Map()) {
  for (const f of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const at = path.join(rel, f.name);
    if (skip(at)) continue;
    if (f.isDirectory()) listFiles(dir, skip, at, into);
    else if (f.isFile()) { const s = fs.statSync(path.join(dir, at)); into.set(at, { size: s.size, time: s.mtimeMs }); }
    else throw new Error(`${path.join(dir, at)} is a link or a special file. Nothing was copied in its place.`);
  }
  return into;
}

export function hashFile(file) {
  const hash = crypto.createHash("sha256"), fd = fs.openSync(file, "r"), part = Buffer.alloc(1 << 20);
  try { for (let n; (n = fs.readSync(fd, part, 0, part.length, null)) > 0;) hash.update(part.subarray(0, n)); } finally { fs.closeSync(fd); }
  return hash.digest("hex");
}

/** Path to hash, of every file. */
export const hashAll = (dir, files = listFiles(dir)) => new Map([...files.keys()].map((at) => [at, hashFile(path.join(dir, at))]));

/** The paths on which two lists of hashes differ, also those only one of them has. */
export const differences = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((at) => a.get(at) !== b.get(at));

/** Empty folders too. With `flush` each file is on the disk before this returns. Times are kept, so that a copy tells how old each file is. */
export function copyFiles(from, to, files, skip = () => false, flush = false) {
  const folders = (rel) => {
    fs.mkdirSync(path.join(to, rel), { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) if (f.isDirectory() && !skip(path.join(rel, f.name))) folders(path.join(rel, f.name));
  };
  folders("");
  for (const at of files.keys()) {
    const s = fs.statSync(path.join(from, at));
    // Windows' own copy would keep a running Zeus from saving this one meanwhile.
    if (at === "state.json") fs.writeFileSync(path.join(to, at), fs.readFileSync(path.join(from, at)), { mode: 0o600 });
    else fs.copyFileSync(path.join(from, at), path.join(to, at));
    fs.utimesSync(path.join(to, at), s.atime, s.mtime);
    if (flush) { const fd = fs.openSync(path.join(to, at), "r+"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  }
}
