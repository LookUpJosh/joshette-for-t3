// Runs Zeus and starts it again after a crash. Stopping Zeus stays what it was: ending the server ends this too.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [entry = path.join(root, "dist", "server", "index.js"), ...args] = process.argv.slice(2);
const dataDir = process.env.ZEUS_DATA_DIR || process.env.JOSHETTE_DATA_DIR || process.env.DUET_DATA_DIR || path.resolve(".duet-data");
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
  child = spawn(process.execPath, [entry, ...args], { stdio: "inherit" });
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
