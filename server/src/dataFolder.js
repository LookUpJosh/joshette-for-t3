/**
 * Where Zeus's private data is. Every way of starting Zeus and every script asks here, so none of them can open an old
 * or an empty folder after the data was moved.
 *
 * Without a move nothing is different: ZEUS_DATA_DIR, else `.duet-data` in the start folder. `scripts/move-data.mjs`
 * writes a move down twice: in one file in the user's own local folder (`locationFile`), which needs no environment
 * variable and survives the old folder being deleted, and as a note inside the old folder. Either one is enough.
 *
 * Plain JavaScript, because `scripts/keep-running.mjs` must be able to read it whatever build is in `dist`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const FOLDER = ".duet-data";
/** The note left in a folder Zeus has moved out of. */
export const MOVED_NOTE = "ZEUS-DATA-MOVED.json";
/** In the folder while it is being moved, and while a Zeus runs on it: one file for each process, which counts only while that lives. */
export const MOVING = "zeus-moving", RUNNING = "zeus-running";
/** Not data: never copied, compared or backed up. @param {string} at */
export const isMark = (at) => at === MOVED_NOTE || at === `${MOVED_NOTE}.tmp` || /^zeus-(moving|running)\.\d+\.json$/.test(at);

/**
 * @typedef {{ dir: string, keep: number, everyHours: number }} BackupPlan
 * @typedef {{ from: string, to: string, movedAt: string, backups?: BackupPlan }} Move
 */

/** Holds the list of moves, and by default the moved data and its backups. Asked of the system, not of the shell's environment. */
export function localHome() {
  let home = os.homedir();
  try { home = os.userInfo().homedir || home; } catch { /* no such user: the environment has to do */ }
  return process.platform === "win32" ? path.join(home, "AppData", "Local", "ZeusForT3") : path.join(home, ".local", "share", "zeus-for-t3");
}
/** ZEUS_LOCATION_FILE is for tests only. */
export const locationFile = () => process.env.ZEUS_LOCATION_FILE || path.join(localHome(), "data-location.json");

/** One spelling for one folder. @param {string} dir @returns {string} */
export function folderKey(dir) {
  let full = path.resolve(dir);
  // What is left of it decides, so that a folder deleted since is still known by its other spellings.
  for (let at = full, rest = ""; ; rest = path.join(path.basename(at), rest), at = path.dirname(at)) {
    try { full = path.join(fs.realpathSync.native(at), rest); break; } catch { if (at === path.dirname(at)) break; }
  }
  return process.platform === "win32" ? full.toLowerCase() : full;
}

/** @param {string} file @returns {any} Null when there is none. One that cannot be read is an error, never "none". */
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return null;
    throw new Error(`Zeus can't tell where its data is: ${file} could not be read. Zeus was not started.`);
  }
  try { return JSON.parse(text); } catch { throw new Error(`Zeus can't tell where its data is: ${file} is damaged. Zeus was not started.`); }
}

/** @returns {Move[]} */
export function readMoves() {
  const found = readJson(locationFile());
  if (!found) return [];
  if (!Array.isArray(found.moves) || found.moves.some((/** @type {any} */ m) => typeof m?.from !== "string" || typeof m?.to !== "string")) {
    throw new Error(`Zeus can't tell where its data is: ${locationFile()} is damaged. Zeus was not started.`);
  }
  return found.moves;
}

/** The move out of `dir`, from the list or from the note in the folder. @param {string} dir @returns {Move | null} */
export function moveOutOf(dir) {
  const key = folderKey(dir), listed = readMoves().find((m) => folderKey(m.from) === key);
  if (listed) return listed;
  const note = readJson(path.join(path.resolve(dir), MOVED_NOTE));
  if (!note) return null;
  if (typeof note.from !== "string" || typeof note.to !== "string") throw new Error(`Zeus can't tell where its data is: ${MOVED_NOTE} in ${dir} is damaged. Zeus was not started.`);
  if (folderKey(note.from) === key) return note;
  // In a copy of the old folder the note is about another one that is still there. Without that one this folder was renamed.
  if (fs.existsSync(note.from)) return null;
  throw new Error(`The data in ${dir} is old: it was moved to ${note.to} when this folder was ${note.from}. Zeus was not started. See docs/data-folder.md.`);
}

/** @param {string} dir @param {string} mark @param {number} [pid] */
export const markFile = (dir, mark, pid = process.pid) => path.join(dir, `${mark}.${pid}.json`);
/**
 * Another process that left `mark` in `dir` and lives. Windows gives the number of an ended process to new ones, so this
 * can be wrong the safe way. A move takes minutes: its mark counts for an hour.
 * @param {string} dir @param {string} mark @returns {{ pid: number, file: string } | null}
 */
export function markedBy(dir, mark) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  for (const name of names) {
    const pid = Number(new RegExp(`^${mark}\\.(\\d+)\\.json$`).exec(name)?.[1]), file = path.join(dir, name);
    if (!pid || pid === process.pid) continue;
    if (mark === MOVING) {
      let since = NaN;
      try { since = Date.parse(JSON.parse(fs.readFileSync(file, "utf8")).since); } catch { /* half written: its file says when */ }
      if (Number.isNaN(since)) { try { since = fs.statSync(file).mtimeMs; } catch { continue; } }
      if (Date.now() - since >= 3_600_000) continue;
    }
    try { process.kill(pid, 0); } catch (err) { if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EPERM") continue; }
    return { pid, file };
  }
  return null;
}
/** Also clears away what ended processes left. @param {string} dir @param {string} mark */
export function setMark(dir, mark) {
  for (const name of fs.readdirSync(dir)) {
    const pid = Number(new RegExp(`^${mark}\\.(\\d+)\\.json$`).exec(name)?.[1]);
    if (!pid) continue;
    try { process.kill(pid, 0); } catch (err) { if (/** @type {NodeJS.ErrnoException} */ (err).code === "ESRCH") { try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* held by a scanner or a sync: it counts for nothing anyway */ } } }
  }
  fs.writeFileSync(markFile(dir, mark), JSON.stringify({ pid: process.pid, since: new Date().toISOString() }), { mode: 0o600 });
}
/** @param {string} dir @param {string} mark */
export function clearMark(dir, mark) {
  try { fs.rmSync(markFile(dir, mark), { force: true }); } catch { /* it counts for nothing once we have ended */ }
}

/** Throws while `dir` is being moved, or when that is done since it was asked for. @param {string} dir */
export function refuseWhileMoving(dir) {
  const by = markedBy(dir, MOVING);
  if (by) throw new Error(`Zeus's data in ${dir} is being moved right now. Zeus was not started. Try again in a minute. If nobody is moving it, delete ${by.file}.`);
  if (moveOutOf(dir)) throw new Error(`Zeus's data was moved out of ${dir} while Zeus was starting. Start it again.`);
}

/** `dir`, or where its data has gone. Throws when that place holds no Zeus data. @param {string} dir @returns {string} */
export function followMove(dir) {
  const move = moveOutOf(dir);
  if (!move) return dir;
  if (moveOutOf(move.to)) throw new Error(`Zeus's data was moved from ${move.to} as well. Zeus was not started. See docs/data-folder.md.`);
  // Both are in every folder Zeus has run on. Without one of them Zeus would begin anew and look empty.
  for (const part of ["state.json", "auth.json"]) {
    // A lost state.json with its own copy beside it is for the store to repair.
    if (![part, `${part}.bak`].some((name) => fs.existsSync(path.join(move.to, name)))) {
      throw new Error(`Zeus's data should be in ${move.to}, but ${part} is not there. Zeus was not started, so that it does not begin empty or on old data. See docs/data-folder.md.`);
    }
  }
  return move.to;
}

/**
 * The data folder to use. `root` is the folder of this copy of Zeus, `base` the folder a plain `.duet-data` is in.
 * @param {{ root: string, base?: string, env?: NodeJS.ProcessEnv }} where
 * @returns {string}
 */
export function dataFolder(where) {
  const dir = findFolder(where);
  refuseWhileMoving(dir);
  return dir;
}

/** @param {{ root: string, base?: string, env?: NodeJS.ProcessEnv }} where @returns {string} */
function findFolder({ root, base = root, env = process.env }) {
  const given = env.ZEUS_DATA_DIR || env.JOSHETTE_DATA_DIR || env.DUET_DATA_DIR;
  // A shell with an old value still finds the data.
  if (given) return followMove(path.resolve(base, given));
  const own = path.join(root, FOLDER);
  return moveOutOf(own) ? followMove(own) : followMove(path.resolve(base, FOLDER));
}
