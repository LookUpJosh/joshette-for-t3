// A second independent check of moving the private data (0ab8f9e). Invented data only, own ports, own list of moves.
// The cases under "check" each showed a fault in 0ab8f9e, fixed since. The others are what was found sound then.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dataFolder, isMark, markedBy, MOVED_NOTE, MOVING, RUNNING } from "../server/src/dataFolder.js";
import { backup } from "./backup.mjs";
import { differences, hashAll, listFiles } from "./lib/folderCopy.mjs";
import { back, move } from "./move-data.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|PORT$|NODE_TEST)/i.test(k)));
const win = process.platform === "win32";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const data = (dir) => hashAll(dir, listFiles(dir, isMark));
const put = (dir, at, text) => { fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true }); fs.writeFileSync(path.join(dir, at), text); };
const AUTH = { version: 1, accessToken: "invented-token-invented", sessionSecret: "0".repeat(64), tokenVersion: 1 };

function world(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zeus-recheck-"))), root = path.join(base, "zeus"), from = path.join(root, ".duet-data");
  const was = process.env.ZEUS_LOCATION_FILE, list = path.join(base, "local", "data-location.json");
  process.env.ZEUS_LOCATION_FILE = list;
  // What runs on the folder ends before the folder goes.
  const ends = [];
  t.after(async () => { for (const end of ends) await end(); if (was === undefined) delete process.env.ZEUS_LOCATION_FILE; else process.env.ZEUS_LOCATION_FILE = was; fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  put(from, "state.json", '{"settings":{}}');
  put(from, "auth.json", JSON.stringify(AUTH));
  put(from, "replies/c1.md", "reply");
  put(from, "history/everything.jsonl", '{"id":"h1","createdAt":"2026-01-01T00:00:00Z"}\n');
  // As in the real one: copies made by hand before earlier releases.
  put(from, "backups/pre-21.1/state.json", '{"settings":{}}');
  const to = path.join(base, "local", ".duet-data"), copies = path.join(base, "local", ".duet-data-backups");
  const env = { ...clean, ZEUS_LOCATION_FILE: list, T3CODE_HOME: path.join(base, "no-t3"), ZEUS_PUSH_FAKE: "1" };
  return { base, root, from, to, copies, list, env, ends, go: () => move({ root, to, backups: { dir: copies, keep: 14, everyHours: 24 } }) };
}
const find = (w, env = {}) => dataFolder({ root: w.root, env });
function withScripts(w, { dist = false } = {}) {
  fs.cpSync(path.join(repo, "scripts"), path.join(w.root, "scripts"), { recursive: true });
  put(w.root, "server/src/dataFolder.js", fs.readFileSync(path.join(repo, "server/src/dataFolder.js")));
  fs.copyFileSync(path.join(repo, "package.json"), path.join(w.root, "package.json"));
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(w.root, "node_modules"), "junction");
  if (dist) execFileSync(process.execPath, [path.join(repo, "node_modules/typescript/bin/tsc"), "-p", path.join(repo, "server/tsconfig.json"), "--outDir", path.join(w.root, "dist/server")]);
}
const run = (w, script, args = [], env = {}) => spawnSync(process.execPath, [path.join(w.root, "scripts", script), ...args], { cwd: w.root, env: { ...w.env, ...env }, encoding: "utf8", timeout: 60_000 });
async function up(w, port, env = {}) {
  const proc = spawn(process.execPath, [path.join(w.root, "dist/server/index.js")], { cwd: w.root, env: { ...w.env, ZEUS_PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const ended = new Promise((r) => proc.once("exit", r));
  let said = "";
  for (const out of [proc.stdout, proc.stderr]) out.on("data", (d) => { said = (said + d).slice(-2000); });
  const stop = async () => { if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGKILL"); await ended; };
  w.ends.push(stop);
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { /* not yet */ }
    if (i > 300 || proc.exitCode !== null) { await stop(); throw new Error(`no server: ${said}`); }
    await wait(100);
  }
  await wait(1500);
  return { pid: proc.pid, stop };
}
/** Some other program, alive for as long as the case runs. */
async function bystander(t) {
  const proc = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] }), ended = new Promise((r) => proc.once("exit", r));
  await new Promise((r) => proc.stdout.once("data", r));
  t.after(async () => { proc.kill("SIGKILL"); await ended; });
  return proc.pid;
}

// ---------------------------------------------------------------- FAULT

test("check: after restoring a daily backup as the doc says, going back still works", (t) => {
  const w = world(t);
  w.go();
  // Exactly what keep-running's daily copy leaves out.
  const made = backup(w.to, w.copies, new Date(), { keep: 14, skip: ["backups"] });
  fs.renameSync(w.to, `${w.to}-bad`);
  fs.mkdirSync(w.to);
  fs.cpSync(made.target, w.to, { recursive: true });
  assert.equal(find(w), w.to);
  assert.doesNotThrow(() => back({ root: w.root }));
});

test("check: a move is refused while a Zeus runs whose mark a second Zeus on the same folder wrote over", async (t) => {
  const w = world(t), [a, b, other] = [await freePort(), await freePort(), await freePort()];
  withScripts(w, { dist: true });
  const first = await up(w, a);
  assert.equal(markedBy(w.from, RUNNING)?.pid, first.pid);
  const second = await up(w, b);
  await second.stop();
  assert.ok((await fetch(`http://127.0.0.1:${a}/api/health`)).ok);
  const r = run(w, "move-data.mjs", [], { ZEUS_PORT: String(other) });
  let late = null;
  if (r.status === 0) {
    const headers = { authorization: `Bearer ${AUTH.accessToken}`, "content-type": "application/json" };
    await fetch(`http://127.0.0.1:${a}/api/memories`, { method: "POST", headers, body: JSON.stringify({ content: "said after the move", category: "preference" }) });
    await wait(1500);
    late = [w.from, w.to].filter((d) => fs.readFileSync(path.join(d, "state.json"), "utf8").includes("said after the move"));
  }
  assert.notEqual(r.status, 0, `moved under the first Zeus; what it was told next is only in ${late}`);
});

test("check: a Zeus that finished starting during a move, and is idle, is noticed before the move counts", async (t) => {
  const w = world(t), pid = await bystander(t), rename = fs.renameSync;
  // It had asked for the folder just before the move began, and marks it only once its port is open.
  t.mock.method(fs, "renameSync", (a, b) => { if (b === w.to) put(w.from, `${RUNNING}.${pid}.json`, JSON.stringify({ pid, since: new Date().toISOString() })); rename(a, b); });
  let err = null;
  try { w.go(); } catch (e) { err = e; }
  assert.ok(err, `the move went through with process ${markedBy(w.from, RUNNING)?.pid} marked as running on the old folder`);
});

test("check: until a move can no longer be undone, no Zeus may start on the new folder", (t) => {
  const w = world(t), rename = fs.renameSync;
  let started = null;
  t.mock.method(fs, "renameSync", (a, b) => {
    rename(a, b);
    if (b !== w.list || started) return;
    // A Zeus starts right now, and something is written to the old folder.
    // Asked by a process of its own, as a real start is: a move does not stop itself.
    const other = spawnSync(process.execPath, ["--input-type=module", "-e", `import { dataFolder } from ${JSON.stringify(pathToFileURL(path.join(repo, "server/src/dataFolder.js")).href)}; console.log(dataFolder({ root: ${JSON.stringify(w.root)} }));`], { env: w.env, encoding: "utf8" });
    started = other.status === 0 ? other.stdout.trim() : /being moved right now/.test(other.stderr) ? "refused" : other.stderr;
    put(w.from, "replies/late.md", "late");
  });
  assert.throws(w.go, /still writing/);
  assert.equal(started, "refused", `it started on ${started}, and the undo then deleted that folder: still there = ${fs.existsSync(w.to)}`);
});

test("check: a move that could not write the list says it failed, and has not taken effect", (t) => {
  const w = world(t), rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (a, b) => { if (b === w.list) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); rename(a, b); });
  assert.throws(w.go, /EPERM/);
  t.mock.restoreAll();
  assert.deepEqual(differences(data(w.from), data(find(w))), [], "whichever is used is whole");
  assert.equal(find(w), w.from);
});

test("check: a mark left by a killed move does not stop Zeus because its process id now belongs to something else", async (t) => {
  const w = world(t), pid = await bystander(t);
  // The move was cut off an hour before that other program began.
  put(w.from, `${MOVING}.${pid}.json`, JSON.stringify({ pid, since: new Date(Date.now() - 3_600_000).toISOString() }));
  assert.doesNotThrow(() => find(w));
});

test("check: a mark left by a killed Zeus, its process id now of something else, stops a move but names the file to delete", async (t) => {
  const w = world(t), pid = await bystander(t);
  put(w.from, `${RUNNING}.${pid}.json`, JSON.stringify({ pid, since: new Date(Date.now() - 3_600_000).toISOString() }));
  // Changed after the check: stopping here is the safe mistake, as long as nobody is told to end that program.
  assert.throws(w.go, (err) => err.message.includes("If that process is something else, delete") && err.message.includes(`zeus-running.${pid}.json`));
  fs.rmSync(path.join(w.from, `${RUNNING}.${pid}.json`));
  assert.doesNotThrow(w.go);
});

test("check: going back while keep-running waits after a crash does not start Zeus empty", async (t) => {
  const w = world(t);
  withScripts(w);
  w.go();
  put(w.root, "server.mjs", `import fs from "node:fs"; import { dataFolder } from "./server/src/dataFolder.js";
if (!fs.existsSync("first")) { fs.writeFileSync("first", ""); process.exit(70); }
const dir = dataFolder({ root: process.cwd() }); fs.writeFileSync("second", JSON.stringify({ dir, whole: fs.existsSync(dir + "/state.json") }));`);
  const proc = spawn(process.execPath, [path.join(w.root, "scripts/keep-running.mjs"), path.join(w.root, "server.mjs")], { cwd: w.root, env: { ...w.env, ZEUS_RESTART_PAUSE_MS: "6000" }, stdio: "ignore" }), ended = new Promise((r) => proc.once("exit", r));
  w.ends.push(async () => { proc.kill("SIGKILL"); await ended; });
  while (!fs.existsSync(path.join(w.to, "crash.log"))) await wait(50);
  const r = run(w, "move-data.mjs", ["--back"], { ZEUS_PORT: String(await freePort()) });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(w.root, "second")), "the case was too slow to say anything");
  await ended;
  if (!fs.existsSync(path.join(w.root, "second"))) return; // Not starting is fine.
  const got = JSON.parse(fs.readFileSync(path.join(w.root, "second"), "utf8"));
  assert.ok(got.whole, `started on ${got.dir}, where there is no data`);
});

test("check: something written in the last moment of going back is noticed, as it is in a move", (t) => {
  const w = world(t), rename = fs.renameSync;
  w.go();
  t.mock.method(fs, "renameSync", (a, b) => { if (b === w.list) put(w.to, "replies/late.md", "late"); rename(a, b); });
  let r = null;
  try { r = back({ root: w.root }); } catch { /* saying so is fine */ }
  t.mock.restoreAll();
  assert.ok(fs.existsSync(path.join(find(w), "replies/late.md")), `reported as done; the late file is only in ${r?.aside}`);
});

// ---------------------------------------------------------------- found sound

test("sound: a move that fails at any step leaves the old folder whole and in use, and can be done again", (t) => {
  const names = ["copyFileSync", "renameSync", "rmdirSync", "mkdirSync", "utimesSync", "fsyncSync", "writeFileSync", "openSync"];
  let at = 1;
  for (; ; at++) {
    const w = world(t), before = data(w.from);
    let n = 0, failed = null;
    for (const name of names) { const real = fs[name]; t.mock.method(fs, name, (...a) => { if (++n === at) throw Object.assign(new Error("EIO"), { code: "EIO" }); return real(...a); }); }
    try { w.go(); } catch (err) { failed = err; }
    t.mock.restoreAll();
    assert.deepEqual(differences(before, data(w.from)), [], `step ${at}`);
    assert.deepEqual(differences(before, data(find(w))), [], `step ${at}`);
    if (!failed) break;
    assert.equal(find(w), w.from, `step ${at}`);
    assert.equal(markedBy(w.from, MOVING), null);
    fs.rmSync(`${w.to}.unfinished`, { recursive: true, force: true });
    w.go();
    assert.equal(find(w), w.to, `step ${at}: again`);
  }
  assert.ok(at > 25, `only ${at} steps`);
});

test("sound: going back that fails at any step leaves what was written since in use, and the old folder's data somewhere", (t) => {
  const names = ["copyFileSync", "renameSync", "rmSync", "mkdirSync", "utimesSync", "fsyncSync", "writeFileSync", "openSync"];
  let at = 1;
  for (; ; at++) {
    const w = world(t), old = data(w.from);
    w.go();
    put(w.to, "replies/c2.md", "new");
    fs.rmSync(path.join(w.to, "replies/c1.md"));
    const now = data(w.to);
    let n = 0, failed = null;
    for (const name of names) { const real = fs[name]; t.mock.method(fs, name, (...a) => { if (++n === at) throw Object.assign(new Error("EIO"), { code: "EIO" }); return real(...a); }); }
    try { back({ root: w.root, now: new Date("2026-02-01T00:00:00Z") }); } catch (err) { failed = err; }
    t.mock.restoreAll();
    assert.deepEqual(differences(now, data(find(w))), [], `step ${at}`);
    if (failed) { assert.equal(find(w), w.to, `step ${at}`); back({ root: w.root, now: new Date("2026-02-01T00:00:09Z") }); }
    assert.equal(find(w), w.from);
    assert.deepEqual(differences(now, data(w.from)), [], `step ${at}: again`);
    const kept = fs.readdirSync(path.dirname(w.to)).filter((f) => f.includes("-old-folder-")).map((f) => data(path.join(path.dirname(w.to), f)));
    assert.ok(kept.some((k) => !differences(old, k).length), `step ${at}: the old data is nowhere whole`);
    if (!failed && n < at) break;
  }
  assert.ok(at > 25, `only ${at} steps`);
});

test("sound: undoing one checkout's move keeps another checkout's", (t) => {
  const w = world(t), other = path.join(w.base, "other"), there = path.join(w.base, "local2", ".duet-data");
  fs.cpSync(w.from, path.join(other, ".duet-data"), { recursive: true });
  move({ root: other, to: there });
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (a, b) => { rename(a, b); if (b === w.list) put(w.from, "replies/late.md", "late"); });
  assert.throws(w.go, /still writing/);
  t.mock.restoreAll();
  assert.equal(find(w), w.from);
  assert.ok(!fs.existsSync(path.join(w.from, MOVED_NOTE)) && !fs.existsSync(w.to));
  assert.equal(dataFolder({ root: other, env: {} }), there);
  w.go();
  back({ root: w.root });
  assert.equal(dataFolder({ root: other, env: {} }), there);
});

test("sound: a Zeus started while the data is copied either way is refused, and after that it starts", (t) => {
  const w = world(t), copyFile = fs.copyFileSync;
  // Asked from another process, as a Zeus would.
  const ask = () => spawnSync(process.execPath, ["--input-type=module", "-e", `import { dataFolder } from ${JSON.stringify(pathToFileURL(path.join(repo, "server/src/dataFolder.js")).href)}; console.log(dataFolder({ root: ${JSON.stringify(w.root)} }));`], { env: w.env, encoding: "utf8" });
  const asked = [];
  t.mock.method(fs, "copyFileSync", (...a) => { copyFile(...a); if (String(a[0]).endsWith("c1.md")) asked.push(ask().stderr); });
  w.go();
  back({ root: w.root });
  t.mock.restoreAll();
  assert.equal(asked.length, 3);
  for (const said of asked) assert.match(said, /being moved right now/);
  assert.equal(ask().stdout.trim(), w.from);
});

test("sound: a fresh install starts where it did, marks its folder, and a move and a way back see it on any port", async (t) => {
  const w = world(t), port = await freePort(), other = await freePort();
  withScripts(w, { dist: true });
  fs.rmSync(w.from, { recursive: true });
  const zeus = await up(w, port);
  assert.ok(fs.existsSync(path.join(w.from, "state.json")) || fs.existsSync(path.join(w.from, "auth.json")));
  assert.ok(!fs.existsSync(path.dirname(w.list)), "nothing is made in the local folder");
  assert.equal(markedBy(w.from, RUNNING)?.pid, zeus.pid);
  put(w.from, "state.json", '{"settings":{}}');
  const refused = run(w, "move-data.mjs", [], { ZEUS_PORT: String(other) });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Zeus is running on/);
  assert.equal(run(w, "status.mjs", ["--json"], { ZEUS_PORT: String(port) }).stderr, "");
  await zeus.stop();
  assert.equal(run(w, "move-data.mjs", [], { ZEUS_PORT: String(other) }).status, 0);
  const again = await up(w, port);
  assert.equal(markedBy(w.to, RUNNING)?.pid, again.pid);
  const no = run(w, "move-data.mjs", ["--back"], { ZEUS_PORT: String(other) });
  assert.match(no.stderr, /Zeus is running on/);
  assert.equal(find(w), w.to);
  await again.stop();
  assert.equal(run(w, "move-data.mjs", ["--back"], { ZEUS_PORT: String(other) }).status, 0);
  assert.equal(find(w), w.from);
});
