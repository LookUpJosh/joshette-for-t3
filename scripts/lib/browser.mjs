import fs from "node:fs";

/**
 * Goes with every Edge or Chrome a test starts. Without it Edge starts a sign-in helper (msedgewebview2) in the
 * test's own profile a second or two after opening. That helper is still writing there when Edge has already gone.
 */
export const NO_SIGN_IN = "--disable-sync";

/**
 * Removes a folder a browser has just used. rmSync's own retries go over the list of files it made at the start, so one
 * new file makes it fail however long it tries. Each pass here looks again. What still cannot go after that is an error.
 */
export async function clearAway(dir, tries = 20) {
  for (let i = 1; ; i++) {
    try { return fs.rmSync(dir, { recursive: true, force: true }); }
    catch (err) { if (i >= tries) throw err; }
    await new Promise((r) => setTimeout(r, Math.min(50 * i, 500)));
  }
}
