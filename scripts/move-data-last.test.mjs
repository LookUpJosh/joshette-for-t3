// A third, short check of moving the private data (3725b87). Invented data only, own list of moves, nothing listens on a fixed port.
// The cases under "open" show something that can still go wrong and fail until it is fixed. The others were found sound.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataFolder, isMark, MOVING, refuseWhileMoving, RUNNING, setMark } from "../server/src/dataFolder.js";
import { hashAll, listFiles } from "./lib/folderCopy.mjs";
import { back, move } from "./move-data.mjs";

const self = fileURLToPath(import.meta.url), repo = path.resolve(path.dirname(self), ".."), win = process.platform === "win32";
const OPS = ["renameSync", "rmSync", "rmdirSync", "writeFileSync", "openSync", "copyFileSync", "mkdirSync", "utimesSync"];
const put = (dir, at, text) => { fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true }); fs.writeFileSync(path.join(dir, at), text); };
const data = (dir) => JSON.stringify([...hashAll(dir, listFiles(dir, isMark))].sort());
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const places = (base) => ({ base, root: path.join(base, "zeus"), from: path.join(base, "zeus", ".duet-data"), to: path.join(base, "local", ".duet-data"), list: path.join(base, "local", "data-location.json") });
const go = (w) => move({ root: w.root, to: w.to, backups: { dir: `${w.to}-backups`, keep: 14, everyHours: 24 } });

/** Counts what changes the disk, and at number `n` of them: ends the process at once, or fails that one, or that one and all after it. */
function breakAt(n, how) {
  let count = 0;
  const was = Object.fromEntries(OPS.map((op) => [op, fs[op]]));
  for (const op of OPS) fs[op] = (...args) => {
    if (op === "openSync" && !/^(w|r\+)/.test(args[1])) return was[op](...args);
    count++;
    if (how === "kill" && count === n) process.reallyExit(99);
    if (how === "once" && count === n || how === "on" && count >= n) throw Object.assign(new Error(`EPERM ${op}`), { code: "EPERM" });
    return was[op](...args);
  };
  return () => { Object.assign(fs, was); return count; };
}

if (process.argv[2] === "child") {
  const [, , , base, what, n, how] = process.argv, w = places(base), undo = breakAt(Number(n), how);
  let failed = false;
  try { what === "move" ? go(w) : back({ root: w.root }); } catch { failed = true; }
  fs.writeSync(1, JSON.stringify({ count: undo(), failed }));
} else {
  const world = (t) => {
    const w = places(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zeus-last-")))), was = process.env.ZEUS_LOCATION_FILE;
    process.env.ZEUS_LOCATION_FILE = w.list;
    w.ends = [];
    t.after(async () => {
      for (const end of w.ends) await end();
      if (was === undefined) delete process.env.ZEUS_LOCATION_FILE; else process.env.ZEUS_LOCATION_FILE = was;
      fs.rmSync(w.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    });
    put(w.from, "state.json", '{"settings":{}}');
    put(w.from, "auth.json", JSON.stringify({ version: 1, accessToken: "invented-token-invented", sessionSecret: "0".repeat(64), tokenVersion: 1 }));
    put(w.from, "replies/c1.md", "reply");
    w.env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|PORT$|NODE_TEST)/i.test(k))), ZEUS_LOCATION_FILE: w.list, T3CODE_HOME: path.join(w.base, "no-t3"), ZEUS_PUSH_FAKE: "1" };
    return w;
  };
  const find = (w, env = {}) => dataFolder({ root: w.root, env });

  /** The server as built from this source, in a copy of Zeus of its own. */
  const build = (w) => {
    put(w.root, "package.json", fs.readFileSync(path.join(repo, "package.json")));
    fs.symlinkSync(path.join(repo, "node_modules"), path.join(w.root, "node_modules"), "junction");
    execFileSync(process.execPath, [path.join(repo, "node_modules/typescript/bin/tsc"), "-p", path.join(repo, "server/tsconfig.json"), "--outDir", path.join(w.root, "dist/server")]);
  };
  const up = async (w, env = {}) => {
    const port = await freePort(), proc = spawn(process.execPath, [path.join(w.root, "dist/server/index.js")], { cwd: w.root, env: { ...w.env, ZEUS_PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const ended = new Promise((r) => proc.once("exit", r));
    let said = "", ok = false;
    for (const out of [proc.stdout, proc.stderr]) out.on("data", (d) => { said = (said + d).slice(-3000); });
    w.ends.push(async () => { if (proc.exitCode === null) proc.kill("SIGKILL"); await ended; });
    for (let i = 0; i < 300 && !ok && proc.exitCode === null; i++) { ok = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false); if (!ok) await new Promise((r) => setTimeout(r, 100)); }
    return { ok, said };
  };

  for (const what of ["move", "back"]) for (const how of ["kill", "once", "on"]) {
    test(`sound: ${what} broken off at every step (${how}): what Zeus then opens is whole`, (t) => {
      const bad = [];
      let steps = 0;
      for (let n = 1; n < 200; n++) {
        const w = world(t);
        if (what === "back") { go(w); put(w.to, "replies/new.md", "since the move"); put(w.to, "state.json", '{"settings":{"newer":1}}'); }
        const want = data(what === "move" ? w.from : w.to);
        const r = spawnSync(process.execPath, [self, "child", w.base, what, String(n), how], { env: w.env, encoding: "utf8" });
        let got;
        try { const dir = find(w); got = data(dir) === want ? "whole" : `NOT WHOLE: ${dir}`; } catch (err) { got = `refuses: ${err.message}`; }
        if (got !== "whole") bad.push(`${n}: ${got}`);
        // Past the last step: nothing was broken any more.
        if (r.status === 0 && JSON.parse(r.stdout).count < n) { steps = n - 1; break; }
      }
      t.diagnostic(`${steps} steps`);
      assert.ok(steps > 10);
      assert.deepEqual(bad, []);
    });
  }

  test("check: a mark left by a forced stop that something holds open does not keep Zeus from starting", { skip: !win }, async (t) => {
    const w = world(t);
    build(w);
    const dead = spawnSync(process.execPath, ["-e", ""]).pid, mark = path.join(w.from, `${RUNNING}.${dead}.json`);
    fs.writeFileSync(mark, "{}");
    // As a virus scanner or a sync program can: others may read it, not delete it.
    const held = spawn("powershell", ["-NoProfile", "-Command", `$f=[IO.File]::Open('${mark}','Open','Read','Read'); 'held'; Start-Sleep 120`], { stdio: ["ignore", "pipe", "ignore"] }), ended = new Promise((r) => held.once("exit", r));
    w.ends.push(async () => { held.kill("SIGKILL"); await ended; });
    await new Promise((r) => held.stdout.once("data", r));
    const zeus = await up(w);
    assert.ok(zeus.ok, zeus.said);
  });

  test("open: a server told the folder just before going back does not start empty", { todo: "start nothing during --back, see docs/data-folder.md" }, async (t) => {
    const w = world(t);
    build(w);
    go(w);
    // What keep-running asks for, and hands to the server it starts.
    const told = find(w);
    back({ root: w.root });
    const zeus = await up(w, { ZEUS_DATA_DIR: told });
    assert.ok(!zeus.ok, `it runs, empty, on ${told}: ${fs.readdirSync(told)}`);
  });

  test("check: a start that asked for the folder just before a whole, very quick move is stopped", (t) => {
    const w = world(t), dir = find(w);
    go(w);
    // The next two steps of the server.
    setMark(dir, RUNNING);
    assert.throws(() => refuseWhileMoving(dir), undefined, `nothing stops it on ${dir}, and the data is in ${w.to}`);
  });

  test("check: while going back can still be undone, no Zeus may start on the old folder", (t) => {
    const w = world(t), rm = fs.rmSync;
    go(w);
    let started = null;
    t.mock.method(fs, "rmSync", (at, o) => {
      rm(at, o);
      if (!String(at).endsWith("ZEUS-DATA-MOVED.json") || started) return;
      const other = spawnSync(process.execPath, ["--input-type=module", "-e", `import { dataFolder } from ${JSON.stringify(new URL("../server/src/dataFolder.js", import.meta.url).href)}; console.log(dataFolder({ root: ${JSON.stringify(w.root)} }));`], { env: w.env, encoding: "utf8" });
      started = other.status === 0 ? other.stdout.trim() : "refused";
      put(w.to, "replies/late.md", "late");
    });
    assert.throws(() => back({ root: w.root }), /still writing/);
    assert.equal(find(w), w.to);
    assert.equal(started, "refused", `one started on ${started}, and Zeus's data is in ${w.to}`);
  });

  test("check: a move's mark left empty by a power cut counts for an hour at most, as any other", (t) => {
    const w = world(t), file = path.join(w.from, `${MOVING}.${process.ppid}.json`), old = new Date(Date.now() - 86_400_000);
    fs.writeFileSync(file, "");
    fs.utimesSync(file, old, old);
    assert.doesNotThrow(() => find(w));
  });
}
