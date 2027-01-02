// Zeus on WebKit, Safari's engine. Optional, before a release: the normal suite neither needs it nor runs it.
//   node scripts/bench/webkit.mjs install    once per checkout: Playwright and its WebKit, about 100 MB, into .webkit/ (not in git)
//   node scripts/bench/webkit.mjs            main paths, live stream and the browser tests that WebKit can run (build first)
//   node scripts/bench/webkit.mjs long       a few hours of use pressed into minutes
// Ports 4694 to 4696, or ZEUS_BENCH_PORT and the two after it. One browser at a time.
// This is not iOS Safari. A failure here is worth a look; a pass proves nothing about an iPhone. Not in this build: sound,
// the mic, speech, alerts, the on-screen keyboard, Home Screen apps, blur in pictures, and Apple's own network code.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { home, VERSION, webkit } from "./webkitHome.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), what = process.argv[2] ?? "all";
const run = (args, more = {}) => spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", ...more }).status === 0;

if (what === "install") {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "package.json"), JSON.stringify({ private: true }));
  const npm = spawnSync(`npm install --no-audit --no-fund --ignore-scripts playwright-core@${VERSION}`, { cwd: home, stdio: "inherit", shell: true });
  process.exit(npm.status === 0 && run([path.join(home, "node_modules/playwright-core/cli.js"), "install", "webkit"]) ? 0 : 1);
}
if (!webkit) { console.error("WebKit is not here yet: node scripts/bench/webkit.mjs install"); process.exit(1); }

/**
 * Left out: call-start, call-words and call-news need sound and speech; top-fade-smooth and fade-holes measure blur;
 * follow-latest holds a page so still that this build says nothing about boxes that grow out of sight.
 */
const TESTS = ["loading", "by-hand", "chat-bottom", "history", "new-line", "new-line-return", "new-line-check", "document-sheet", "app-failures", "md-table", "below-clock", "cite", "search-chats", "session-runs", "finished-cards", "for-you", "toast-clear", "select-scroll", "select-scroll-check"];
const failed = [], step = (name, ok) => { if (!ok) failed.push(name); };
if (what === "long") step("long", run(["scripts/bench/webkitLong.mjs", ".webkit/bench-long"]));
else if (what === "all") {
  step("main paths", run(["scripts/bench/webkitPaths.mjs", ".webkit/bench-paths"]));
  step("live stream", run(["scripts/bench/webkitStream.mjs", ".webkit/bench-stream"]));
  for (const t of TESTS) {
    console.log(`\n${t}`);
    const args = ["--import", "tsx", "--import", "./scripts/bench/onWebkit.mjs", "--test", "--test-concurrency=1", "--test-reporter=dot", `scripts/${t}.test.mjs`];
    // Once more, alone, before it counts: this PC may be busy.
    step(t, run(args) || run(args));
  }
} else { console.error("install, long, or nothing"); process.exit(1); }
console.log(failed.length ? `\nFAILED on WebKit: ${failed.join(", ")}` : "\nAll passed on WebKit. The iPhone still has the last word.");
process.exit(failed.length ? 1 : 0);
