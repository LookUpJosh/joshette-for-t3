import fs from "node:fs";
import type { Server } from "node:http";
import path from "node:path";

const LIMIT = 256_000;
/** What Zeus ends with after a crash, so that `scripts/keep-running.mjs` can tell it from being stopped. */
export const CRASHED = 70;

/** One entry in crash.log, in the data folder. Never throws: it runs when things have already gone wrong. */
export function logCrash(dir: string, kind: string, error: unknown): void {
  const what = error instanceof Error ? error.stack ?? `${error.name}: ${error.message}` : String(error);
  console.error(`[Zeus] ${kind}:`, what);
  const file = path.join(dir, "crash.log");
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.existsSync(file) && fs.statSync(file).size > LIMIT) fs.renameSync(file, file + ".old");
    fs.appendFileSync(file, `${new Date().toISOString()} ${kind} ${what.slice(0, 4000)}\n`, { mode: 0o600 });
  } catch {
    // The console line above is all that is left.
  }
}

/**
 * A promise nobody waited for that failed leaves the rest of Zeus sound: it is written down and Zeus goes on.
 * Anything thrown outside a promise may have left things half done: it is written down, what can be saved is
 * saved, and Zeus ends.
 */
export function guardProcess(dir: string, save: () => void): void {
  process.on("unhandledRejection", (reason) => logCrash(dir, "unhandled-rejection", reason));
  process.on("uncaughtException", (error) => {
    logCrash(dir, "crash", error);
    try { save(); } catch (err) { logCrash(dir, "save-after-crash", err); }
    process.exit(CRASHED);
  });
}

/** `close` alone waits for every open live stream to end, which none of them does. */
export function closeNow(server: Server, done: () => void): void {
  server.close(() => done());
  server.closeAllConnections();
}
