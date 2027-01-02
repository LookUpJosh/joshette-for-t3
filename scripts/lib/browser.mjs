import fs from "node:fs";

/**
 * Goes with every Edge or Chrome a test starts. Without it Edge starts a sign-in helper (msedgewebview2) in the
 * test's own profile a second or two after opening. That helper is still writing there when Edge has already gone.
 */
// Mute Chromium output only. Keep Web Audio running for the call timing and meter checks.
export const TEST_BROWSER_FLAGS = ["--disable-sync", "--mute-audio"];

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

// Embedded in the test pages. A cold browser can run timers for hundreds of ms before its first paint.
export const frameHelper = `const drawn = (n = 2) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    cancelAnimationFrame(id);
    reject(new Error("Browser stopped drawing with " + n + " frames still needed"));
  }, 10000);
  const next = () => {
    if (--n) id = requestAnimationFrame(next);
    else { clearTimeout(timer); resolve(); }
  };
  let id = requestAnimationFrame(next);
});`;
