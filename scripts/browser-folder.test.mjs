// Edge starts a sign-in helper in the profile of every browser it opens. It kept writing there after Edge had closed,
// so tests that had passed failed while clearing up.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TEST_BROWSER_FLAGS, clearAway } from "./lib/browser.mjs";
import { browser, wait } from "./lib/realZeus.mjs";

test("every test browser starts muted and without the sign-in helper", () => {
  assert.ok(TEST_BROWSER_FLAGS.includes("--disable-sync"));
  assert.ok(TEST_BROWSER_FLAGS.includes("--mute-audio"));
  const files = ["scripts", "scripts/lib", "scripts/bench"].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith(".mjs")).map((f) => `${d}/${f}`));
  let starts = 0;
  for (const file of files) for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!/spawn\((?:browser|exe), \[/.test(line)) continue;
    starts++;
    assert.match(line, /\.\.\.TEST_BROWSER_FLAGS\b/, file);
  }
  assert.ok(starts > 10, `${starts} starts found`);
});

test("a folder that gets a new file while it is removed still goes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-clear-")), real = fs.rmSync;
  let n = 0;
  fs.rmSync = (...a) => { if (++n < 3) throw Object.assign(new Error("not empty"), { code: "ENOTEMPTY" }); return real(...a); };
  try { await clearAway(dir); } finally { fs.rmSync = real; }
  assert.equal(n, 3);
  assert.equal(fs.existsSync(dir), false);
  // One that never goes is an error, not something to pass over.
  fs.rmSync = () => { throw Object.assign(new Error("in use"), { code: "EBUSY" }); };
  try { await assert.rejects(clearAway(dir, 2), { code: "EBUSY" }); } finally { fs.rmSync = real; }
});

test("closed in its first seconds, the browser leaves no folder and no process", { skip: !browser && "no Edge or Chrome", timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-folder-")), profile = path.join(dir, "profile");
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
  const gone = new Promise((r) => proc.once("exit", r));
  try {
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      await wait(100);
      try { page = (await (await fetch(`http://127.0.0.1:${fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]}/json`)).json()).find((x) => x.type === "page"); } catch { /* starting */ }
    }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    // The helper is up by now, and still busy starting.
    await wait(2000);
    assert.equal(fs.existsSync(path.join(profile, "OneAuth")), false, "no sign-in helper");
    ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    await Promise.race([gone, wait(5000)]);
  } finally { proc.kill(); await Promise.race([gone, wait(2000)]); await clearAway(dir); }
  assert.equal(fs.existsSync(dir), false);
  if (process.platform !== "win32") return;
  const left = () => execFileSync("powershell", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'msedge*' -or $_.Name -like 'chrome*' } | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' } | ForEach-Object { $_.Name }`], { encoding: "utf8" }).trim();
  for (let i = 0; i < 5 && left(); i++) await wait(500);
  assert.equal(left(), "");
});
