// Moving the private data to another folder and back. Invented data only, own ports, own list of moves.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataFolder, followMove, MOVED_NOTE } from "../server/src/dataFolder.js";
import { DuetStore } from "../server/src/store/db.ts";
import { backup } from "./backup.mjs";
import { differences, hashAll, listFiles } from "./lib/folderCopy.mjs";
import { back, move, unfit } from "./move-data.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|NODE_TEST)/i.test(k)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

/** A copy of Zeus with data in the usual place, and a list of moves of its own. */
function world(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zeus-move-"))), root = path.join(base, "zeus"), from = path.join(root, ".duet-data");
  const was = process.env.ZEUS_LOCATION_FILE;
  process.env.ZEUS_LOCATION_FILE = path.join(base, "local", "data-location.json");
  t.after(() => { if (was === undefined) delete process.env.ZEUS_LOCATION_FILE; else process.env.ZEUS_LOCATION_FILE = was; fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const store = new DuetStore(from);
  store.addMessage({ channelId: "everything", role: "user", content: "an invented message" });
  store.flush();
  fs.writeFileSync(path.join(from, "auth.json"), JSON.stringify({ version: 1, accessToken: "invented-token-invented", sessionSecret: "0".repeat(64), tokenVersion: 1 }));
  for (const [at, text] of [["uploads/a/p.png", "picture"], ["replies/c1.md", "reply"], ["history/everything.jsonl", "{}\n"], ["backups/old/state.json", "{}"], ["voice-events.log", "line\n"]]) {
    fs.mkdirSync(path.dirname(path.join(from, at)), { recursive: true });
    fs.writeFileSync(path.join(from, at), text);
  }
  const to = path.join(base, "local", ".duet-data"), copies = path.join(base, "local", ".duet-data-backups");
  return { base, root, from, to, copies, env: { ...clean, ZEUS_LOCATION_FILE: process.env.ZEUS_LOCATION_FILE }, go: () => move({ root, to, backups: { dir: copies, keep: 2, everyHours: 24 } }) };
}
const find = (w, env = {}, base = w.root) => dataFolder({ root: w.root, base, env });
const noNote = (at) => at === MOVED_NOTE || /^zeus-running\./.test(at);

test("without a move every place is as it was", (t) => {
  const w = world(t);
  assert.equal(find(w), w.from);
  assert.equal(find(w, {}, w.base), path.join(w.base, ".duet-data"));
  assert.equal(find(w, { ZEUS_DATA_DIR: path.join(w.base, "x") }), path.join(w.base, "x"));
  assert.equal(find(w, { DUET_DATA_DIR: "y" }), path.join(w.root, "y"));
});

test("a move copies every file, leaves the old folder whole, and every way to ask finds the new one", (t) => {
  const w = world(t), before = hashAll(w.from), made = w.go();
  assert.equal(made.files, before.size);
  assert.deepEqual(differences(before, hashAll(w.to)), []);
  assert.deepEqual(differences(before, hashAll(w.from, listFiles(w.from, noNote))), []);
  assert.equal(find(w), w.to);
  assert.equal(find(w, {}, w.base), w.to, "started from another folder");
  assert.equal(find(w, { ZEUS_DATA_DIR: w.from }), w.to, "a shell with an old value");
  assert.equal(followMove(w.from), w.to, "an old conversation's lookup");
  // Either of the two records is enough: the old folder deleted, or the list lost.
  const list = process.env.ZEUS_LOCATION_FILE;
  fs.renameSync(list, list + ".away");
  assert.equal(find(w), w.to);
  fs.renameSync(list + ".away", list);
  fs.rmSync(w.from, { recursive: true });
  assert.equal(find(w), w.to);
  assert.throws(w.go, /already moved/);
});

test("another checkout, and a copy of the old folder, never lead to the moved data", (t) => {
  const w = world(t);
  w.go();
  const other = path.join(w.base, "other");
  fs.cpSync(w.from, path.join(other, ".duet-data"), { recursive: true });
  assert.equal(dataFolder({ root: other, env: {} }), path.join(other, ".duet-data"));
});

test("with the new folder gone, emptied or the list damaged nothing starts and nothing is made", (t) => {
  const w = world(t);
  w.go();
  fs.renameSync(w.to, w.to + "-away");
  const run = (script, ...args) => spawnSync(process.execPath, [path.join(w.root, "scripts", script), ...args], { cwd: w.root, env: w.env, encoding: "utf8", timeout: 30_000 });
  fs.cpSync(path.join(repo, "scripts"), path.join(w.root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(w.root, "server", "src"), { recursive: true });
  fs.copyFileSync(path.join(repo, "server/src/dataFolder.js"), path.join(w.root, "server/src/dataFolder.js"));
  fs.writeFileSync(path.join(w.root, "package.json"), '{"type":"module"}');
  const server = path.join(w.root, "server.cjs");
  fs.writeFileSync(server, 'require("fs").writeFileSync(__dirname + "/started", process.env.ZEUS_DATA_DIR || "")');
  for (const how of ["gone", "empty", "no sign-in key"]) {
    if (how === "empty") fs.mkdirSync(w.to);
    if (how === "no sign-in key") fs.writeFileSync(path.join(w.to, "state.json"), "{}");
    assert.throws(() => find(w), /not started/, how);
    const kept = run("keep-running.mjs", server);
    assert.equal(kept.status, 1, how);
    assert.match(kept.stderr, /not started/);
    assert.ok(!fs.existsSync(path.join(w.root, "started")), how);
    assert.notEqual(run("setup.mjs", "--json", "--skip-build", "--skip-install").status, 0, how);
    assert.ok(!fs.existsSync(path.join(w.to, "auth.json")));
  }
  fs.rmSync(w.to, { recursive: true });
  fs.renameSync(w.to + "-away", w.to);
  // A build that knows of no move is told the folder by keep-running.
  assert.equal(run("keep-running.mjs", server).status, 0);
  assert.equal(fs.readFileSync(path.join(w.root, "started"), "utf8"), w.to);
  fs.writeFileSync(process.env.ZEUS_LOCATION_FILE, "{ broken");
  assert.throws(() => find(w), /damaged/);
});

test("the store still repairs a lost state.json from its own copy after a move", (t) => {
  const w = world(t);
  w.go();
  fs.renameSync(path.join(w.to, "state.json"), path.join(w.to, "state.json.bak"));
  assert.equal(find(w), w.to);
});

test("places that are not fit for the data are refused", (t) => {
  const w = world(t), dir = (...p) => { const d = path.join(w.base, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  assert.match(unfit(path.join(dir("OneDrive"), "z"), w.from, {}), /OneDrive/);
  assert.match(unfit(path.join(dir("OneDrive - Work"), "z"), w.from, {}), /OneDrive/);
  assert.match(unfit(path.join(dir("Cloud"), "z"), w.from, { OneDrive: path.join(w.base, "Cloud") }), /OneDrive/);
  fs.symlinkSync(path.join(w.base, "OneDrive"), path.join(w.base, "link"), "junction");
  assert.match(unfit(path.join(w.base, "link", "z"), w.from, {}), /OneDrive/);
  dir("code", ".git");
  assert.match(unfit(path.join(w.base, "code", "z"), w.from, {}), /Git/);
  assert.match(unfit(path.join(w.from, "z"), w.from, {}), /inside the other/);
  fs.writeFileSync(path.join(dir("full"), "x"), "");
  assert.match(unfit(path.join(w.base, "full"), w.from, {}), /something in it/);
  assert.equal(unfit(path.join(w.base, "fine"), w.from, {}), null);
});

test("a move that fails leaves everything as it was", (t) => {
  const w = world(t), before = hashAll(w.from), copyFile = fs.copyFileSync;
  t.mock.method(fs, "copyFileSync", (a, b) => { copyFile(a, b); if (b.endsWith("p.png")) fs.writeFileSync(b, "damaged"); });
  assert.throws(w.go, /not the same/);
  t.mock.restoreAll();
  t.mock.method(fs, "copyFileSync", (a, b) => { copyFile(a, b); fs.appendFileSync(path.join(w.from, "state.json"), " "); });
  assert.throws(w.go, /still writing/);
  t.mock.restoreAll();
  assert.ok(!fs.existsSync(w.to) && !fs.existsSync(`${w.to}.unfinished`) && !fs.existsSync(path.join(w.from, MOVED_NOTE)));
  assert.equal(find(w), w.from);
  assert.deepEqual(differences(before, hashAll(w.from)), ["state.json"]);
});

test("only the user, SYSTEM and administrators get in", { skip: process.platform !== "win32" }, (t) => {
  const w = world(t);
  // What AppData\Local really does here: another group may read everything in it.
  execFileSync("icacls", [w.base, "/grant", "*S-1-5-32-545:(OI)(CI)(RX)"], { stdio: "pipe" });
  w.go();
  const who = (p) => JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", `ConvertTo-Json @((Get-Acl -LiteralPath '${p}').Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique)`], { encoding: "utf8" }));
  const me = execFileSync("powershell", ["-NoProfile", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], { encoding: "utf8" }).trim();
  for (const p of [path.dirname(w.to), w.to, path.join(w.to, "auth.json"), path.join(w.to, "uploads", "a", "p.png"), w.copies]) assert.deepEqual(who(p).sort(), [me, "S-1-5-18", "S-1-5-32-544"].sort(), p);
  const made = backup(w.to, w.copies);
  assert.deepEqual(who(path.join(made.target, "auth.json")).sort(), [me, "S-1-5-18", "S-1-5-32-544"].sort());
});

test("going back takes along what was written since, and keeps what was there", (t) => {
  const w = world(t), before = hashAll(w.from);
  w.go();
  const store = new DuetStore(w.to);
  store.addMessage({ channelId: "everything", role: "user", content: "written after the move" });
  store.flush();
  fs.rmSync(path.join(w.to, "replies", "c1.md"));
  fs.writeFileSync(path.join(w.to, "replies", "c2.md"), "new reply");
  const now = hashAll(w.to), r = back({ root: w.root });
  assert.deepEqual(differences(now, hashAll(w.from)), []);
  assert.deepEqual(differences(before, hashAll(r.kept)), []);
  assert.deepEqual(differences(now, hashAll(r.aside)), []);
  assert.equal(r.extra, 1);
  assert.equal(find(w), w.from);
  assert.match(fs.readFileSync(path.join(w.from, "state.json"), "utf8"), /written after the move/);
  assert.equal(find(w, { ZEUS_DATA_DIR: w.from }), w.from);
  assert.equal(w.go().to, w.to, "and it can be moved again");
});

test("regular copies: only when due, capped, without old copies, and a restored one is a whole Zeus", (t) => {
  const w = world(t);
  w.go();
  for (let day = 1; day <= 4; day++) backup(w.to, w.copies, new Date(`2026-01-0${day}T10:00:00Z`), { keep: 2, skip: ["backups"] });
  fs.mkdirSync(path.join(w.copies, "mine"));
  fs.mkdirSync(path.join(w.copies, "zeus-data-2026-01-05T10-00-00.unfinished"));
  const made = backup(w.to, w.copies, new Date("2026-01-06T10:00:00Z"), { keep: 2, skip: ["backups"] });
  assert.deepEqual(fs.readdirSync(w.copies).sort(), ["mine", "zeus-data-2026-01-04T10-00-00", "zeus-data-2026-01-06T10-00-00"]);
  assert.ok(!made.parts.includes("backups"));
  // One that fails removes nothing.
  assert.throws(() => backup(w.to, w.copies, new Date("2026-01-07T10:00:00Z"), { keep: 1, room: 1e18 }), /free space/);
  assert.equal(fs.readdirSync(w.copies).length, 3);
  fs.renameSync(w.to, w.to + "-lost");
  fs.cpSync(made.target, w.to, { recursive: true });
  assert.equal(find(w), w.to);
  assert.ok(new DuetStore(w.to).getState().messagesByChannel.everything.some((m) => m.content === "an invented message"));
  assert.equal(fs.readFileSync(path.join(w.to, "uploads", "a", "p.png"), "utf8"), "picture");
});

test("the real server: direct start, keep-running, status and pairing all use the new folder, and the daily copy is made", async (t) => {
  const w = world(t), port = await freePort();
  for (const part of ["scripts", "server"]) fs.cpSync(path.join(repo, part), path.join(w.root, part), { recursive: true });
  fs.copyFileSync(path.join(repo, "package.json"), path.join(w.root, "package.json"));
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(w.root, "node_modules"), "junction");
  execFileSync(process.execPath, [path.join(repo, "node_modules/typescript/bin/tsc"), "-p", path.join(w.root, "server/tsconfig.json")]);
  w.go();
  const old = hashAll(w.from), env = { ...w.env, ZEUS_PORT: String(port), T3CODE_HOME: path.join(w.base, "no-t3"), ZEUS_PUSH_FAKE: "1", ZEUS_BACKUP_CHECK_MS: "500" };
  const entry = path.join(w.root, "dist/server/index.js"), site = `http://127.0.0.1:${port}`;
  const headers = { authorization: "Bearer invented-token-invented" };
  const cases = { "keep-running": [[path.join(w.root, "scripts/keep-running.mjs")], w.root, {}], direct: [[entry], w.root, {}], "direct from elsewhere": [[entry], w.base, {}], "an old value": [[entry], w.root, { ZEUS_DATA_DIR: w.from }] };
  for (const [how, [args, cwd, more]] of Object.entries(cases)) {
    const proc = spawn(process.execPath, args, { cwd, env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"] }), ended = new Promise((r) => proc.once("exit", r));
    let said = "";
    for (const out of [proc.stdout, proc.stderr]) out.on("data", (d) => { said = (said + d).slice(-2000); });
    try {
      for (let i = 0; ; i++) { try { if ((await fetch(`${site}/api/health`)).ok) break; } catch { if (i > 600) throw new Error(`no server: ${how}: ${said}`); } await wait(100); }
      const snap = await (await fetch(`${site}/api/snapshot`, { headers })).text();
      assert.match(snap, /an invented message/, how);
      const script = (name) => JSON.parse(execFileSync(process.execPath, [path.join(w.root, "scripts", name), "--json"], { cwd: w.base, env, encoding: "utf8" }));
      const status = script("status.mjs");
      assert.ok(status.running && status.channels > 0, how);
      assert.equal(status.dataDir, w.to);
      assert.match(script("pair.mjs").code, /^\w{4}-\w{4}$/);
      if (how === "keep-running") for (let i = 0; !fs.existsSync(w.copies) || !fs.readdirSync(w.copies).some((n) => /^zeus-data-[\dT-]+$/.test(n)); i++) { assert.ok(i < 100, "no daily copy"); await wait(100); }
    } finally {
      if (process.platform === "win32") spawnSync("taskkill", ["/F", "/T", "/PID", String(proc.pid)]); else proc.kill("SIGTERM");
      await ended;
    }
  }
  const found = execFileSync(process.execPath, [path.join(w.root, "dist/server/lookup.js"), w.from, "search", "invented message"], { encoding: "utf8" });
  assert.match(found, /an invented message/);
  assert.deepEqual(differences(old, hashAll(w.from)), [], "nothing was written to the old folder");
  assert.ok(!fs.existsSync(path.join(w.base, ".duet-data")));
});
