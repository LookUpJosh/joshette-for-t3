#!/usr/bin/env node
/**
 * Zeus for T3 — a copy of everything Zeus keeps.
 *
 *   npm run backup -- <folder to put the copy in>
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

/** Left out: half-written files and logs. Everything else is content. */
const skipped = (name) => /\.tmp$|\.log$|\.log\.\d+$/.test(name);
/** Folders a copy must hold whenever the data folder has them. Checked after copying, so a miss is said, not found out later. */
export const MUST_KEEP = ["state.json", "history", "replies"];

/** Copies `dataDir` into a new folder under `dest` and returns where it is and what it holds. */
export function backup(dataDir, dest, now = new Date()) {
  const from = path.resolve(dataDir), into = path.resolve(dest);
  if (!fs.existsSync(path.join(from, "state.json"))) throw new Error(`No Zeus data in ${from}.`);
  if (into === from || into.startsWith(from + path.sep)) throw new Error("The copy can't go inside the data folder itself.");
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const target = path.join(into, `zeus-data-${stamp}`);
  if (fs.existsSync(target)) throw new Error(`${target} is already there.`);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  fs.cpSync(from, target, { recursive: true, filter: (src) => src === from || !skipped(path.basename(src)) });
  const count = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, f) => n + (f.isDirectory() ? count(path.join(dir, f.name)) : 1), 0);
  const missing = MUST_KEEP.filter((part) => fs.existsSync(path.join(from, part)) && !fs.existsSync(path.join(target, part)));
  if (missing.length) throw new Error(`The copy is not whole: ${missing.join(", ")} did not get there.`);
  // A reply saved while the copy ran is in the folder but may not be in the copy; one that was there before must be.
  const replies = path.join(target, "replies");
  return { target, files: count(target), parts: fs.readdirSync(target).sort(), replies: fs.existsSync(replies) ? fs.readdirSync(replies).length : 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dest = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const dataDir = path.resolve(repoRoot, process.env.ZEUS_DATA_DIR || process.env.JOSHETTE_DATA_DIR || process.env.DUET_DATA_DIR || ".duet-data");
  if (!dest) { console.error("Say where the copy goes: npm run backup -- <folder>"); process.exit(2); }
  try {
    const made = backup(dataDir, dest);
    console.log(`Copied ${made.files} files to ${made.target} (${made.replies} full replies of finished sessions among them).`);
    console.log("It holds the access token and push keys: keep it private.");
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
