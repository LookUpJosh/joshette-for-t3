#!/usr/bin/env node
/**
 * Zeus for T3 — a copy of everything Zeus keeps.
 *
 *   npm run backup -- <folder to put the copy in> [--keep <how many>]
 *
 * `--due` is for keep-running after a move (docs/data-folder.md): it takes the folder and the number from the move and
 * does nothing while the newest copy is recent enough.
 *
 * The whole data folder is copied, not a list of files, so nothing that is added to it later can be forgotten: the
 * chats (state.json), their older messages (history), the full replies of finished sessions (replies), uploads,
 * pictures, sounds and settings. It also holds the access token and the push keys, so keep the copy as private as
 * the data folder itself. Only what Zeus can make again is left out: files it is in the middle of writing, and logs.
 *
 * To go back to a copy: stop Zeus, put the copy's contents in the data folder, start Zeus.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataFolder, FOLDER, folderKey, isMark, moveOutOf } from "../server/src/dataFolder.js";
import { copyFiles, hashFile, listFiles } from "./lib/folderCopy.mjs";

/** Left out: half-written files and logs. Everything else is content. */
const skipped = (name) => /\.tmp$|\.log$|\.log\.\d+$/.test(name);
/** Folders a copy must hold whenever the data folder has them. Checked after copying, so a miss is said, not found out later. */
export const MUST_KEEP = ["state.json", "history", "replies"];

const COPY = /^zeus-data-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)$/;
const madeAt = (name) => Date.parse(name.replace(COPY, "$1T$2:$3:$4Z"));
/** Finished copies, oldest first. Nothing else in the folder is ever counted or removed. */
const copies = (dir) => { try { return fs.readdirSync(dir).filter((n) => COPY.test(n)).sort(); } catch { return []; } };
/** When the newest copy of a plan was made, "none yet", or null without a plan. */
export function lastBackup(plan) {
  if (!plan) return null;
  const newest = copies(plan.dir).at(-1);
  return newest ? new Date(madeAt(newest)).toISOString() : "none yet";
}

/**
 * Copies `dataDir` into a new folder under `dest` and returns where it is and what it holds. Zeus may be running: a file
 * that did not change meanwhile is compared byte for byte, and the copy is made again when messages moved between files.
 * `skip` names parts of the data folder to leave out. `keep` removes the oldest copies, only after the new one is whole.
 */
export function backup(dataDir, dest, now = new Date(), { keep, skip = [], room = 0 } = {}) {
  const from = path.resolve(dataDir), into = path.resolve(dest);
  if (!fs.existsSync(path.join(from, "state.json"))) throw new Error(`No Zeus data in ${from}.`);
  if (into === from || into.startsWith(from + path.sep)) throw new Error("The copy can't go inside the data folder itself.");
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const target = path.join(into, `zeus-data-${stamp}`), half = `${target}.unfinished`;
  if (fs.existsSync(target)) throw new Error(`${target} is already there.`);
  fs.mkdirSync(into, { recursive: true, mode: 0o700 });
  const leave = (at) => skipped(path.basename(at)) || isMark(at) || skip.includes(at);
  const size = [...listFiles(from, leave).values()].reduce((n, f) => n + f.size, 0), { bavail, bsize } = fs.statfsSync(into);
  if (bavail * bsize < size + room) throw new Error(`Not enough free space for a copy of ${Math.ceil(size / 1e6)} MB.`);
  try {
    for (let tries = 1; ; tries++) {
      fs.rmSync(half, { recursive: true, force: true });
      const before = listFiles(from, leave);
      let changed;
      try {
        // state.json first: a message that moves to the history meanwhile is then in both, and never in neither.
        copyFiles(from, half, new Map([...before].sort(([a], [b]) => (b === "state.json") - (a === "state.json"))), leave);
        const after = listFiles(from, leave);
        changed = [...new Set([...before.keys(), ...after.keys()])].filter((at) => before.get(at)?.size !== after.get(at)?.size || before.get(at)?.time !== after.get(at)?.time);
      } catch (err) {
        // A file that went away or was held for a moment.
        if (tries < 3 && ["ENOENT", "EBUSY", "EPERM", "EACCES"].includes(err.code)) continue;
        throw err;
      }
      if (tries < 3 && changed.some((at) => at.split(path.sep)[0] === "history")) continue;
      const wrong = [...before.keys()].filter((at) => !changed.includes(at) && hashFile(path.join(from, at)) !== hashFile(path.join(half, at)));
      // Zeus may have written one of them just now: look again before calling the copy bad.
      if (wrong.length && tries < 3) continue;
      if (wrong.length) throw new Error(`The copy is not the same as the data in ${wrong.length} files.`);
      break;
    }
    try { JSON.parse(fs.readFileSync(path.join(half, "state.json"), "utf8")); } catch { throw new Error("The copy is not whole: its state.json can't be read."); }
    const missing = MUST_KEEP.filter((part) => fs.existsSync(path.join(from, part)) && !fs.existsSync(path.join(half, part)));
    if (missing.length) throw new Error(`The copy is not whole: ${missing.join(", ")} did not get there.`);
    fs.renameSync(half, target);
  } catch (err) {
    fs.rmSync(half, { recursive: true, force: true });
    throw err;
  }
  if (keep >= 1) for (const old of copies(into).slice(0, -keep)) fs.rmSync(path.join(into, old), { recursive: true, force: true });
  // Left by a copy that was cut off.
  for (const name of fs.readdirSync(into)) {
    const of = name.replace(/\.unfinished$/, "");
    if (of !== name && COPY.test(of) && now.getTime() - madeAt(of) > 3_600_000) fs.rmSync(path.join(into, name), { recursive: true, force: true });
  }
  const replies = path.join(target, "replies");
  return { target, files: listFiles(target).size, parts: fs.readdirSync(target).sort(), replies: fs.existsSync(replies) ? fs.readdirSync(replies).length : 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2), at = args.indexOf("--keep"), keep = at < 0 ? undefined : Number(args[at + 1]);
  const dest = args.find((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
  const due = args.includes("--due");
  if (!dest && !due) { console.error("Say where the copy goes: npm run backup -- <folder>"); process.exit(2); }
  if (keep !== undefined && !(Number.isInteger(keep) && keep >= 1)) { console.error("--keep takes a whole number from 1."); process.exit(2); }
  try {
    const dataDir = dataFolder({ root: repoRoot });
    let made;
    if (due) {
      const plan = moveOutOf(path.join(repoRoot, FOLDER))?.backups;
      // As after going back, under a keep-running from before it.
      if (!plan) { console.log("No regular backups are set up for this Zeus."); process.exit(0); }
      // A trial on other data must not fill the real copies.
      const { to } = moveOutOf(path.join(repoRoot, FOLDER));
      if (folderKey(dataDir) !== folderKey(to)) { console.log("This is not the moved data: no regular copy."); process.exit(0); }
      // One dated ahead, from a wrong clock, counts for nothing here.
      const newest = copies(plan.dir).filter((n) => madeAt(n) < Date.now() + 3_600_000).at(-1);
      if (newest && Date.now() - madeAt(newest) < plan.everyHours * 3_600_000) process.exit(0);
      // Old copies inside the data folder are in the copy made at the move. Two gigabytes stay free for Zeus itself.
      made = backup(dataDir, plan.dir, new Date(), { keep: plan.keep, skip: ["backups"], room: 2e9 });
    } else made = backup(dataDir, dest, new Date(), { keep });
    console.log(`Copied ${made.files} files to ${made.target} (${made.replies} full replies of finished sessions among them).`);
    console.log("It holds the access token and push keys: keep it private.");
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
