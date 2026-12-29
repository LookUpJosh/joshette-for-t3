import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const keeper = path.join(path.dirname(fileURLToPath(import.meta.url)), "keep-running.mjs");

/** A pretend server: `body` sees `starts`, how many times it has been started. */
function setUp(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-keep-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = path.join(dir, "server.cjs"), count = path.join(dir, "starts");
  fs.writeFileSync(server, `const fs = require("fs");
fs.appendFileSync(${JSON.stringify(count)}, "x");
const starts = fs.readFileSync(${JSON.stringify(count)}, "utf8").length;
${body}`);
  const env = { ...process.env, ZEUS_DATA_DIR: dir, ZEUS_RESTART_PAUSE_MS: "10" };
  return {
    dir, server, env,
    run: () => spawnSync(process.execPath, [keeper, server], { env, timeout: 30_000 }).status,
    starts: () => fs.readFileSync(count, "utf8").length,
    log: () => { try { return fs.readFileSync(path.join(dir, "crash.log"), "utf8"); } catch { return ""; } },
  };
}

test("a crashed Zeus is started again, and a clean end is left alone", (t) => {
  const z = setUp(t, "process.exit(starts === 1 ? 70 : starts === 2 ? 134 : 0);");
  assert.equal(z.run(), 0);
  assert.equal(z.starts(), 3);
  assert.match(z.log(), /crashed \(70\)[\s\S]*crashed \(134\)/);
});

test("a Zeus that could not start is not tried again", (t) => {
  const z = setUp(t, "process.exit(1);");
  assert.equal(z.run(), 1);
  assert.equal(z.starts(), 1);
});

test("one that crashes over and over is given up on", (t) => {
  const z = setUp(t, "process.exit(70);");
  assert.equal(z.run(), 1);
  assert.equal(z.starts(), 6);
  assert.match(z.log(), /gave up/);
});

test("a Zeus stopped from outside stays stopped", async (t) => {
  for (const how of process.platform === "win32" ? ["Stop-Process", "taskkill"] : ["SIGTERM", "SIGKILL"]) {
    const z = setUp(t, `fs.writeFileSync(__dirname + "/pid", String(process.pid)); setInterval(() => {}, 1000);`);
    const kept = spawn(process.execPath, [keeper, z.server], { env: z.env, stdio: "ignore" });
    const ended = new Promise((r) => kept.on("exit", r));
    const file = path.join(z.dir, "pid");
    for (let i = 0; i < 200 && !(fs.existsSync(file) && fs.readFileSync(file, "utf8")); i++) await new Promise((r) => setTimeout(r, 50));
    const pid = Number(fs.readFileSync(file, "utf8"));
    if (how === "Stop-Process") spawnSync("powershell", ["-NoProfile", "-Command", `Stop-Process -Id ${pid} -Force`]);
    else if (how === "taskkill") spawnSync("taskkill", ["/F", "/PID", String(pid)]);
    else process.kill(pid, how);
    await ended;
    assert.equal(z.starts(), 1, how);
  }
});
