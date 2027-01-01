#!/usr/bin/env node
/**
 * Zeus for T3 — moves the private data to another folder, or back. Zeus must be stopped. See docs/data-folder.md.
 *
 *   npm run move-data                      to the user's own local folder, outside OneDrive
 *   npm run move-data -- --to <folder>     to another one
 *   npm run move-data -- --back            back to where it was, with everything written since
 *
 * The data is copied and every file compared. The old folder stays as it is, with a note in it that Zeus follows.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clearMark, FOLDER, folderKey, followMove, isMark, locationFile, markedBy, MOVED_NOTE, moveOutOf, MOVING, readMoves, RUNNING, setMark } from "../server/src/dataFolder.js";
import { copyFiles, differences, hashAll, listFiles } from "./lib/folderCopy.mjs";

const inside = (dir, parent) => folderKey(dir) === folderKey(parent) || folderKey(dir).startsWith(folderKey(parent) + path.sep);
const parents = (dir) => { const all = []; for (let at = path.resolve(dir); ; at = path.dirname(at)) { all.push(at); if (at === path.dirname(at)) return all; } };

/** Why `to` is no place for the data, or null. */
export function unfit(to, from, env = process.env) {
  const synced = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(Boolean);
  // The nearest folder that exists decides, since the rest is made by us.
  const real = parents(to).find((p) => fs.existsSync(p)), full = path.join(fs.realpathSync.native(real), path.relative(real, path.resolve(to)));
  if (synced.some((dir) => inside(full, dir)) || parents(full).some((p) => /^OneDrive( - .*)?$/i.test(path.basename(p)))) return "it is inside OneDrive";
  if (parents(full).some((p) => fs.existsSync(path.join(p, ".git")))) return "it is inside a Git checkout";
  if (inside(full, from) || inside(from, full)) return "one folder would be inside the other";
  if (fs.existsSync(to) && fs.readdirSync(to).length) return "there is something in it already";
  return null;
}

/** Only this user, SYSTEM and administrators. Folders on Windows take over what their parent allows, so that is cut off. */
export function makePrivate(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") { fs.chmodSync(dir, 0o700); return; }
  const me = `${os.userInfo().domain ?? process.env.USERDOMAIN ?? os.hostname()}\\${os.userInfo().username}`;
  execFileSync("icacls", [dir, "/inheritance:r", "/grant:r", `${me}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"], { stdio: "pipe" });
}

/** In one step, and on the disk before the old file is replaced. */
function save(file, value) {
  const tmp = `${file}.tmp`, fd = fs.openSync(tmp, "w", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

const list = (dir) => listFiles(dir, isMark);
const restless = (dir) => new Error(`Something is still writing to ${dir}. Is Zeus stopped?`);
function notRunning(dir) {
  const by = markedBy(dir, RUNNING);
  if (by) throw new Error(`Zeus is running on ${dir} (process ${by.pid}). Stop it first. If that process is something else, delete ${by.file}.`);
}
/** An error when a Zeus runs there, or a file came, went or changed since `seen`. Quick, so it can be asked again at the last moment. */
function still(dir, seen) {
  notRunning(dir);
  const now = list(dir);
  if (now.size !== seen.size || [...now].some(([at, f]) => seen.get(at)?.size !== f.size || seen.get(at)?.time !== f.time)) throw restless(dir);
}

/** Holds `dir` while `work` runs: a Zeus that starts meanwhile is refused, and one that runs refuses this. */
function hold(dir, work) {
  const by = markedBy(dir, MOVING);
  if (by) throw new Error(`${dir} is being moved already. If that is not so, delete ${by.file}.`);
  setMark(dir, MOVING);
  try { notRunning(dir); return work(); } finally { clearMark(dir, MOVING); }
}

/** Copies all of `from` to `to` and compares every file. */
function copyWhole(from, to) {
  const seen = list(from), was = hashAll(from, seen);
  copyFiles(from, to, seen, isMark, true);
  if (differences(was, hashAll(from, list(from))).length) throw restless(from);
  return { was, seen };
}

/** Moves the data of the copy of Zeus in `root`. */
export function move({ root, to, from = path.join(root, FOLDER), backups, now = new Date() }) {
  if (moveOutOf(from)) throw new Error(`The data was already moved to ${moveOutOf(from).to}.`);
  if (!fs.existsSync(path.join(from, "state.json")) || !fs.existsSync(path.join(from, "auth.json"))) throw new Error(`No Zeus data in ${from}.`);
  const why = unfit(to, from);
  if (why) throw new Error(`The data can't go to ${to}: ${why}.`);
  const half = `${to}.unfinished`, size = [...list(from).values()].reduce((n, f) => n + f.size, 0);
  if (fs.existsSync(half)) throw new Error(`${half} is left from an earlier try. Look at it, then remove it.`);
  return hold(from, () => {
    makePrivate(path.dirname(locationFile()));
    makePrivate(half);
    const moves = readMoves(), note = path.join(from, MOVED_NOTE);
    let placed = false, listed = false;
    try {
      const { bavail, bsize } = fs.statfsSync(half);
      if (bavail * bsize < size * 2) throw new Error("Not enough free space.");
      const { was, seen } = copyWhole(from, half), bad = differences(was, hashAll(half));
      if (bad.length) throw new Error(`${bad.length} files are not the same in the copy.`);
      if (backups) makePrivate(backups.dir);
      if (fs.existsSync(to)) fs.rmdirSync(to);
      // No Zeus starts there either until nothing can be undone any more.
      setMark(half, MOVING);
      fs.renameSync(half, to);
      placed = true;
      const entry = { from: fs.realpathSync.native(from), to, movedAt: now.toISOString(), ...(backups ? { backups } : {}) };
      still(from, seen);
      save(note, { note: "Zeus no longer uses this folder. Its data is in the folder named in \"to\". Keep this file, also if you empty the folder.", ...entry });
      listed = true;
      save(locationFile(), { version: 1, moves: [...moves, entry] });
      // A Zeus too old to respect our mark may have started since.
      still(from, seen);
      clearMark(to, MOVING);
      return { ...entry, files: was.size, bytes: size };
    } catch (err) {
      // All of it is undone: the old folder is the one in use, and it was never touched.
      const left = [];
      for (const undo of [() => fs.rmSync(note, { force: true }), () => { if (listed) moves.length || fs.existsSync(locationFile()) ? save(locationFile(), { version: 1, moves }) : undefined; }]) try { undo(); } catch (e) { left.push(e.message); }
      // The copy goes only when nothing leads to it any more.
      let used = true;
      try { used = Boolean(moveOutOf(from)); } catch { /* cannot tell: keep it */ }
      if (used) { clearMark(to, MOVING); throw new Error(`${err.message} It could not be undone (${left.join("; ")}). The copy in ${to} is whole and was kept. See docs/data-folder.md before you start Zeus.`); }
      fs.rmSync(placed ? to : half, { recursive: true, force: true });
      throw err;
    }
  });
}

/** Puts everything back, with what Zeus wrote since. What the old folder held before goes to a folder of its own first. */
export function back({ root, from = path.join(root, FOLDER), now = new Date() }) {
  const gone = moveOutOf(from);
  if (!gone) throw new Error("The data was not moved.");
  // A restored daily backup has no `backups`, so that one may be missing. Throws when the new folder holds no whole Zeus. To restore a backup there is the way then, not this.
  followMove(from);
  fs.mkdirSync(from, { recursive: true, mode: 0o700 });
  const folders = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => f.name);
  const lacking = folders(from).filter((name) => name !== "backups" && !folders(gone.to).includes(name));
  if (lacking.length) throw new Error(`${gone.to} is not whole: ${lacking.join(", ")} is missing there. Nothing was changed. See "Backups" in docs/data-folder.md.`);
  // Both are held: until the end either of them may turn out to be the one in use.
  return hold(gone.to, () => hold(from, () => {
    const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const kept = path.join(path.dirname(gone.to), `${FOLDER}-old-folder-${stamp}`), files = list(from), old = hashAll(from, files);
    makePrivate(kept);
    copyFiles(from, kept, files, isMark, true);
    if (differences(old, hashAll(kept)).length) throw new Error("The old folder could not be kept. Nothing was changed.");
    // Until the last file has been compared the note stays, so a stop half way leaves Zeus on the folder it uses now.
    const { was, seen } = copyWhole(gone.to, from), extra = [...old.keys()].filter((at) => !was.has(at));
    for (const at of extra) fs.rmSync(path.join(from, at));
    const bad = differences(was, hashAll(from, list(from)));
    if (bad.length) throw new Error(`${bad.length} files are not the same. Zeus still uses ${gone.to}.`);
    still(gone.to, seen);
    const moves = readMoves(), note = path.join(from, MOVED_NOTE), noted = fs.existsSync(note) ? JSON.parse(fs.readFileSync(note, "utf8")) : gone;
    try {
      save(locationFile(), { version: 1, moves: moves.filter((m) => folderKey(m.from) !== folderKey(from)) });
      fs.rmSync(note, { force: true });
      still(gone.to, seen);
    } catch (err) {
      // Something was written at the last moment: the folder that has it stays the one in use.
      save(note, noted);
      save(locationFile(), { version: 1, moves });
      throw err;
    }
    // Out of the way, so that nothing opens it by its old name. Not deleted. Zeus is back whether this works or not.
    let aside = `${gone.to}-went-back-${stamp}`;
    try { fs.renameSync(gone.to, aside); clearMark(aside, MOVING); } catch { aside = null; }
    return { to: from, files: was.size, newer: [...was].filter(([at, h]) => old.get(at) !== h).length, extra: extra.length, kept, aside, unused: gone.to };
  }));
}

const answers = (port) => new Promise((done) => {
  const line = net.connect({ port, host: "127.0.0.1" });
  line.once("connect", () => { line.destroy(); done(true); });
  line.once("error", () => done(false));
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const port = Number(process.env.ZEUS_PORT || process.env.JOSHETTE_PORT || process.env.DUET_PORT || process.env.PORT || 4310);
  try {
    // 4310 too, whatever the shell says: a Zeus from before the marks can only be seen there. Tests have a Zeus of their own.
    for (const p of new Set(process.env.ZEUS_LOCATION_FILE ? [port] : [port, 4310])) if (await answers(p)) throw new Error(`Zeus is running on port ${p}. Stop it first.`);
    if (args.includes("--back")) {
      const r = back({ root });
      console.log(`Zeus uses ${r.to} again. ${r.files} files compared, ${r.newer} of them newer than before the move.`);
      console.log(`What that folder held before is in ${r.kept}${r.extra ? ` (${r.extra} files are only there now)` : ""}. ${r.aside ? `The other folder is now ${r.aside}` : `The other folder ${r.unused} could not be renamed, something has it open. Zeus no longer uses it: rename it yourself`}.`);
    } else {
      const home = path.dirname(locationFile());
      const to = path.resolve(arg("--to") ?? path.join(home, FOLDER));
      const r = move({ root, to, backups: { dir: `${to}-backups`, keep: 14, everyHours: 24 } });
      console.log(`Zeus now uses ${r.to}. ${r.files} files (${Math.round(r.bytes / 1e6)} MB) compared, all the same.`);
      console.log(`The old folder ${r.from} was left as it is, with a note in it. Backups go to ${r.backups.dir} each day, the newest ${r.backups.keep} are kept.`);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
