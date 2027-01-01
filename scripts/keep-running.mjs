// Runs Zeus and starts it again after a crash. Stopping Zeus stays what it was: ending the server ends this too.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataFolder, folderKey, moveOutOf } from "../server/src/dataFolder.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const given = process.argv.slice(2), own = given[0] && !given[0].startsWith("--");
const entry = own ? given[0] : path.join(root, "dist", "server", "index.js"), args = own ? given.slice(1) : given;
let dataDir;
try { dataDir = dataFolder({ root, base: process.cwd() }); } catch (err) {
  console.error(`[Zeus keep-running] ${err.message}`);
  // Started at sign-in the window would close before anyone could read it.
  if (process.stdin.isTTY) await new Promise((r) => { console.error("Press Enter to close."); process.stdin.once("data", r); });
  process.exit(1);
}
// Told to the server outright, so an older build in `dist`, which knows of no move, opens the same folder.
const env = { ...process.env, ZEUS_DATA_DIR: dataDir };
const PAUSE = Number(process.env.ZEUS_RESTART_PAUSE_MS || 2000);

/**
 * A crash, as against being stopped or not starting. 70 is Zeus's own "I crashed", 134 is Node giving up (out of
 * memory), and from 0xC0000000 up Windows ends a program that broke. Not among them: Ctrl+C and a forced end.
 */
function crashed(code, signal) {
  if (signal) return ["SIGABRT", "SIGSEGV", "SIGBUS", "SIGILL", "SIGFPE"].includes(signal);
  return code === 70 || code === 134 || (code >= 0xc0000000 && code !== 0xc000013a && code !== 0xffffffff);
}

function note(text) {
  console.error(`[Zeus keep-running] ${text}`);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(path.join(dataDir, "crash.log"), `${new Date().toISOString()} keep-running ${text}\n`, { mode: 0o600 });
  } catch { /* the line above is all that is left */ }
}

let recent = [], child, stopping = false, waiting;

function start() {
  // Asked again after a crash: the data may have been moved meanwhile.
  try { dataDir = env.ZEUS_DATA_DIR = dataFolder({ root, base: process.cwd() }); } catch (err) { console.error(`[Zeus keep-running] ${err.message}`); process.exit(1); }
  child = spawn(process.execPath, [entry, ...args], { stdio: "inherit", env });
  child.on("exit", (code, signal) => {
    if (stopping || !crashed(code, signal)) process.exit(code ?? 1);
    recent = [...recent.filter((at) => Date.now() - at < 600_000), Date.now()];
    if (recent.length > 5) {
      note(`gave up: ${recent.length} crashes in 10 minutes`);
      process.exit(1);
    }
    note(`Zeus crashed (${signal ?? code}), starting it again`);
    waiting = setTimeout(start, PAUSE * recent.length);
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    clearTimeout(waiting);
    if (!child || child.exitCode !== null || child.signalCode) process.exit(0);
    // On Windows Ctrl+C reaches the server by itself, and `kill` would end it before it has saved.
    if (process.platform !== "win32") child.kill(signal);
  });
}

start();

// After a move out of a synced folder nothing else keeps a copy, so one is made here each day. See docs/data-folder.md.
const moved = moveOutOf(path.join(root, ".duet-data"));
if (moved?.backups && folderKey(moved.to) === folderKey(dataDir)) {
  let busy = false;
  const copy = () => {
    if (busy || stopping) return;
    busy = true;
    const job = spawn(process.execPath, [path.join(root, "scripts", "backup.mjs"), "--due"], { stdio: ["ignore", "ignore", "pipe"], env, windowsHide: true });
    let said = "";
    job.stderr.on("data", (d) => { said = (said + d).slice(-500); });
    job.on("error", (err) => { busy = false; note(`the daily backup failed: ${err.message}`); });
    job.on("exit", (code) => { busy = false; if (code) note(`the daily backup failed: ${said.trim().replace(/\s+/g, " ")}`); });
    job.unref();
    job.stderr.unref();
  };
  setTimeout(copy, Number(process.env.ZEUS_BACKUP_CHECK_MS || 120_000)).unref();
  setInterval(copy, Number(process.env.ZEUS_BACKUP_CHECK_MS || 1_800_000)).unref();
}
