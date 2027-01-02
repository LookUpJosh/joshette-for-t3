// An independent check of moving the private data (f666e8e). Invented data only, own ports, own list of moves.
// The cases under "check" each showed a fault in f666e8e, fixed since. The others are what was found sound then.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dataFolder, isMark, MOVED_NOTE } from "../server/src/dataFolder.js";
import { DuetStore } from "../server/src/store/db.ts";
import { backup } from "./backup.mjs";
import { differences, hashAll, listFiles } from "./lib/folderCopy.mjs";
import { back, makePrivate, move } from "./move-data.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|PORT$|NODE_TEST)/i.test(k)));
const win = process.platform === "win32";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
// A process killed half way leaves its marks. They are not data and count only while that process lives.
const noNote = isMark;
const put = (dir, at, text) => { fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true }); fs.writeFileSync(path.join(dir, at), text); };
const AUTH = { version: 1, accessToken: "invented-token-invented", sessionSecret: "0".repeat(64), tokenVersion: 1 };

function world(t, { store = true } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zeus-check-"))), root = path.join(base, "zeus"), from = path.join(root, ".duet-data");
  const was = process.env.ZEUS_LOCATION_FILE, list = path.join(base, "local", "data-location.json");
  process.env.ZEUS_LOCATION_FILE = list;
  const clear = () => { if (was === undefined) delete process.env.ZEUS_LOCATION_FILE; else process.env.ZEUS_LOCATION_FILE = was; fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); };
  if (t) t.after(clear);
  if (store) {
    const s = new DuetStore(from);
    s.addMessage({ channelId: "everything", role: "user", content: "an invented message" });
    s.flush();
  } else put(from, "state.json", '{"settings":{}}');
  put(from, "auth.json", JSON.stringify(AUTH));
  put(from, "uploads/att_1.bin", "picture");
  put(from, "replies/c1.md", "reply");
  put(from, "history/everything.jsonl", '{"id":"h1","createdAt":"2026-01-01T00:00:00Z"}\n');
  fs.mkdirSync(path.join(from, "sounds"), { recursive: true });
  const to = path.join(base, "local", ".duet-data"), copies = path.join(base, "local", ".duet-data-backups");
  const env = { ...clean, ZEUS_LOCATION_FILE: list, T3CODE_HOME: path.join(base, "no-t3"), ZEUS_PUSH_FAKE: "1" };
  return { base, root, from, to, copies, list, env, clear, go: () => move({ root, to, backups: { dir: copies, keep: 14, everyHours: 24 } }) };
}
const find = (w, env = {}, base = w.root) => dataFolder({ root: w.root, base, env });
/** What is needed to run the scripts of this copy. */
function withScripts(w, { dist = false } = {}) {
  fs.cpSync(path.join(repo, "scripts"), path.join(w.root, "scripts"), { recursive: true });
  put(w.root, "server/src/dataFolder.js", fs.readFileSync(path.join(repo, "server/src/dataFolder.js")));
  fs.copyFileSync(path.join(repo, "package.json"), path.join(w.root, "package.json"));
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(w.root, "node_modules"), "junction");
  if (dist) execFileSync(process.execPath, [path.join(repo, "node_modules/typescript/bin/tsc"), "-p", path.join(repo, "server/tsconfig.json"), "--outDir", path.join(w.root, "dist/server")]);
}
const run = (w, script, args = [], env = {}, cwd = w.root) => spawnSync(process.execPath, [path.join(w.root, "scripts", script), ...args], { cwd, env: { ...w.env, ...env }, encoding: "utf8", timeout: 60_000 });
async function up(w, args, env, port) {
  const proc = spawn(process.execPath, args, { cwd: w.root, env: { ...w.env, ZEUS_PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const ended = new Promise((r) => proc.once("exit", r));
  let said = "";
  for (const out of [proc.stdout, proc.stderr]) out.on("data", (d) => { said = (said + d).slice(-2000); });
  const stop = async () => { if (win) spawnSync("taskkill", ["/F", "/T", "/PID", String(proc.pid)]); else proc.kill("SIGTERM"); await ended; };
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { /* not yet */ }
    if (i > 300 || proc.exitCode !== null) { await stop(); throw new Error(`no server: ${said}`); }
    await wait(100);
  }
  return { stop };
}
const headers = { authorization: `Bearer ${AUTH.accessToken}`, "content-type": "application/json" };

// ---------------------------------------------------------------- check: start

test("check: a checkout that was renamed after the move does not start on the old data", (t) => {
  const w = world(t);
  w.go();
  const renamed = path.join(w.base, "zeus-renamed");
  fs.renameSync(w.root, renamed);
  let got = null;
  try { got = dataFolder({ root: renamed, env: {} }); } catch { return; }
  assert.notEqual(got, path.join(renamed, ".duet-data"), "opened the folder Zeus moved out of, note and all");
});

test("check: with the old folder deleted, another spelling of its path still finds the data", (t) => {
  const w = world(t), link = path.join(w.base, "link");
  fs.symlinkSync(w.root, link, "junction");
  w.go();
  assert.equal(find(w, { ZEUS_DATA_DIR: path.join(link, ".duet-data") }), w.to, "while the old folder is there");
  fs.rmSync(w.from, { recursive: true });
  assert.equal(find(w, { ZEUS_DATA_DIR: path.join(link, ".duet-data") }), w.to);
});

test("check: old folder emptied but for its note, and the whole local folder gone, is not a fresh install", (t) => {
  const w = world(t);
  w.go();
  // Changed after the check: with this note gone too nothing is left to go by, so docs/data-folder.md says to keep it.
  for (const f of fs.readdirSync(w.from)) if (f !== MOVED_NOTE) fs.rmSync(path.join(w.from, f), { recursive: true });
  // The list of moves, the data and the backups are all in this one folder.
  fs.rmSync(path.dirname(w.to), { recursive: true });
  assert.throws(() => find(w), /not started/);
});

test("check: after a crash, keep-running looks again whether the data is still there", (t) => {
  const w = world(t);
  withScripts(w);
  w.go();
  const server = path.join(w.root, "server.cjs");
  // An older build: it makes whatever folder it is told to use.
  fs.writeFileSync(server, `const fs = require("fs"), d = process.env.ZEUS_DATA_DIR, mark = __dirname + "/second";
if (fs.existsSync(__dirname + "/first")) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(mark, String(fs.existsSync(d + "/state.json"))); process.exit(0); }
fs.writeFileSync(__dirname + "/first", ""); fs.renameSync(d, d + "-away"); process.exit(70);`);
  run(w, "keep-running.mjs", [server], { ZEUS_RESTART_PAUSE_MS: "10" });
  assert.ok(!fs.existsSync(path.join(w.root, "second")), "started again on a folder without data");
});

test("check: the instructions every session loads do not tell it to start the server directly", () => {
  assert.doesNotMatch(fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8"), /Start `dist\/server\/index\.js`/);
});

test("check: npm start -- --lan still starts the server", (t) => {
  const w = world(t);
  withScripts(w);
  put(w.root, "dist/server/index.js", 'import fs from "node:fs"; fs.writeFileSync("started", process.argv.slice(2).join(" "));');
  const r = run(w, "keep-running.mjs", ["--lan"]);
  assert.ok(fs.existsSync(path.join(w.root, "started")), r.stderr);
});

// ---------------------------------------------------------------- check: moving and going back

test("check: a move is refused while Zeus runs, also from a shell with another ZEUS_PORT", async (t) => {
  const w = world(t), port = await freePort(), other = await freePort();
  withScripts(w, { dist: true });
  const zeus = await up(w, [path.join(w.root, "dist/server/index.js")], {}, port);
  let r, posted;
  try {
    await wait(2000);
    assert.match(run(w, "move-data.mjs", [], { ZEUS_PORT: String(port) }).stderr, /is running on port/);
    r = run(w, "move-data.mjs", [], { ZEUS_PORT: String(other) });
    posted = await fetch(`http://127.0.0.1:${port}/api/memories`, { method: "POST", headers, body: JSON.stringify({ content: "said after the move", category: "preference" }) });
    await wait(2000);
  } finally { await zeus.stop(); }
  assert.ok(posted.ok, `memory not taken: ${posted.status}`);
  if (r.status === 0) {
    const has = (dir) => fs.readFileSync(path.join(dir, "state.json"), "utf8").includes("said after the move");
    assert.fail(`moved under a running Zeus. Written since: in the old folder ${has(w.from)}, in the folder now used ${has(w.to)}`);
  }
});

test("check: something written to the old folder in the last moments of a move is noticed", (t) => {
  const w = world(t), rename = fs.renameSync;
  // The copy has been compared and is about to get its name. A Zeus that started meanwhile saves.
  t.mock.method(fs, "renameSync", (a, b) => { if (b === w.to) put(w.from, "replies/late.md", "a late reply"); rename(a, b); });
  let failed = false;
  try { w.go(); } catch { failed = true; }
  t.mock.restoreAll();
  assert.ok(failed || fs.existsSync(path.join(w.to, "replies", "late.md")), "the move says all is well and the reply is only in the old folder");
});

for (const how of ["empty", "without state.json"]) test(`FAULT: going back from a new folder that is ${how} is refused`, (t) => {
  const w = world(t);
  w.go();
  if (how === "empty") { fs.rmSync(w.to, { recursive: true }); fs.mkdirSync(w.to); } else for (const f of ["state.json", "state.json.bak"]) fs.rmSync(path.join(w.to, f), { force: true });
  assert.throws(() => find(w), /not started/);
  let r = null;
  try { r = back({ root: w.root }); } catch { /* as it should */ }
  assert.ok(fs.existsSync(path.join(w.from, "state.json")), `went back, removed ${r?.extra} files from the old folder, and Zeus now starts empty in ${r && find(w)}`);
});

test("check: a move that reports an error has not taken effect", (t) => {
  const w = world(t), open = fs.openSync;
  t.mock.method(fs, "openSync", (file, ...rest) => { if (String(file).includes(MOVED_NOTE)) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); return open(file, ...rest); });
  assert.throws(w.go, /EBUSY/);
  t.mock.restoreAll();
  assert.equal(find(w), w.from);
});

test("check: going back says so when it worked, also when the new folder can't be renamed", (t) => {
  const w = world(t), rename = fs.renameSync;
  w.go();
  // As when a terminal or Explorer has the folder open.
  t.mock.method(fs, "renameSync", (a, b) => { if (a === w.to) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); rename(a, b); });
  let failed = false;
  try { back({ root: w.root }); } catch { failed = true; }
  t.mock.restoreAll();
  assert.equal(find(w), failed ? w.to : w.from);
});

// ---------------------------------------------------------------- check: backups

test("check: a second Zeus with its own ZEUS_DATA_DIR does not put its data among the real backups", (t) => {
  const w = world(t);
  withScripts(w);
  w.go();
  const real = path.join(w.copies, "zeus-data-2026-01-01T00-00-00");
  for (let d = 1; d <= 14; d++) put(w.copies, `zeus-data-2026-01-${String(d).padStart(2, "0")}T00-00-00/state.json`, '{"settings":{}}');
  const trial = path.join(w.base, "trial");
  put(trial, "state.json", '{"settings":{},"trial":true}');
  put(trial, "auth.json", JSON.stringify(AUTH));
  // What keep-running starts for it after two minutes.
  const r = run(w, "backup.mjs", ["--due"], { ZEUS_DATA_DIR: trial });
  const newest = fs.readdirSync(w.copies).sort().at(-1);
  assert.ok(!fs.readFileSync(path.join(w.copies, newest, "state.json"), "utf8").includes("trial"), `${newest} holds the trial's data; exit ${r.status}; oldest real backup still there: ${fs.existsSync(real)}`);
});

test("check: a backup dated in the future does not stop the daily ones", (t) => {
  const w = world(t);
  withScripts(w);
  w.go();
  put(w.copies, "zeus-data-2031-01-01T00-00-00/state.json", '{"settings":{}}');
  const r = run(w, "backup.mjs", ["--due"]);
  assert.equal(fs.readdirSync(w.copies).length, 2, `exit ${r.status}, nothing made and nothing said: ${JSON.stringify(r.stderr)}`);
});

test("check: a message that moves into the history during each try is not missing from the backup", (t) => {
  const w = world(t, { store: false }), copyFile = fs.copyFileSync;
  let n = 0;
  const state = (list) => put(w.from, "state.json", JSON.stringify({ settings: {}, messages: list }));
  state(["m1", "m2", "m3", "m4"]);
  t.mock.method(fs, "copyFileSync", (a, b) => {
    copyFile(a, b);
    if (String(a).endsWith("everything.jsonl")) { n++; fs.appendFileSync(a, `{"id":"m${n}"}\n`); state(["m1", "m2", "m3", "m4"].slice(n)); }
  });
  let made = null;
  try { made = backup(w.from, w.copies); } catch { /* saying so is fine */ }
  t.mock.restoreAll();
  if (!made) return;
  const all = fs.readFileSync(path.join(made.target, "state.json"), "utf8") + fs.readFileSync(path.join(made.target, "history/everything.jsonl"), "utf8");
  assert.deepEqual(["m1", "m2", "m3", "m4"].filter((m) => !all.includes(`"${m}"`)), [], "called whole, but these are in neither file");
});

// ---------------------------------------------------------------- found sound

/** Runs `what` in a process of its own that is killed just before its `at`th change to the disk, half way when that is a copy. */
function killedAt(w, what, at) {
  const code = `import fs from "node:fs";
let n = 0; const real = { ...fs }, end = () => process.kill(process.pid, "SIGKILL");
for (const name of ["copyFileSync", "renameSync", "rmSync", "rmdirSync", "mkdirSync", "utimesSync", "fsyncSync", "writeFileSync"]) fs[name] = (...a) => {
  if (++n === ${at}) { if (name === "copyFileSync") { const whole = real.readFileSync(a[0]); real.writeFileSync(a[1], whole.subarray(0, whole.length >> 1)); } end(); }
  return real[name](...a);
};
const m = await import(${JSON.stringify(pathToFileURL(path.join(repo, "scripts/move-data.mjs")).href)});
${what === "move" ? `m.move({ root: ${JSON.stringify(w.root)}, to: ${JSON.stringify(w.to)}, backups: { dir: ${JSON.stringify(w.copies)}, keep: 14, everyHours: 24 } });` : `m.back({ root: ${JSON.stringify(w.root)}, now: new Date("2026-02-01T00:00:00Z") });`}
console.log("done");`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: w.env, encoding: "utf8", timeout: 60_000 });
  if (/done/.test(r.stdout)) return false;
  assert.equal(r.stderr, "", `step ${at}`);
  return true;
}

test("sound: a move killed before any of its steps leaves one whole set of data in use, and can be done again", () => {
  let at = 1;
  for (; ; at++) {
    const w = world(null, { store: false });
    try {
      const before = hashAll(w.from), killed = killedAt(w, "move", at), used = find(w);
      assert.deepEqual(differences(before, hashAll(used, listFiles(used, noNote))), [], `step ${at}`);
      assert.deepEqual(differences(before, hashAll(w.from, listFiles(w.from, noNote))), [], `step ${at}: the old folder`);
      if (!killed) break;
      if (used === w.from) {
        // What the message asks for.
        fs.rmSync(`${w.to}.unfinished`, { recursive: true, force: true });
        fs.rmSync(w.to, { recursive: true, force: true });
        w.go();
        assert.deepEqual(differences(before, hashAll(w.to, listFiles(w.to, noNote))), [], `step ${at}: again`);
      }
    } finally { w.clear(); }
  }
  assert.ok(at > 25, `only ${at} steps`);
});

test("sound: going back killed before any of its steps never loses new writes or the old folder, and nothing removed returns", () => {
  let at = 1;
  for (; ; at++) {
    const w = world(null, { store: false });
    try {
      const old = hashAll(w.from);
      w.go();
      put(w.to, "state.json", '{"settings":{},"newer":true}');
      put(w.to, "replies/c2.md", "new reply");
      fs.rmSync(path.join(w.to, "replies/c1.md"));
      const now = hashAll(w.to), killed = killedAt(w, "back", at);
      const same = (when) => { const used = find(w); assert.deepEqual(differences(now, hashAll(used, listFiles(used, noNote))), [], `step ${at} ${when}, in ${used}`); return used; };
      if (same("after") === w.to) { back({ root: w.root, now: new Date("2026-02-01T00:00:09Z") }); assert.equal(same("again"), w.from); }
      const kept = fs.readdirSync(path.dirname(w.to)).filter((n) => n.includes("-old-folder-")).map((n) => hashAll(path.join(path.dirname(w.to), n)));
      assert.ok(kept.some((k) => !differences(old, k).length), `step ${at}: the old folder's own data is nowhere whole`);
      if (!killed) break;
    } finally { w.clear(); }
  }
  assert.ok(at > 25, `only ${at} steps`);
});

test("sound: a file held by another program stops a move and a way back without harm", { skip: !win }, async (t) => {
  const w = world(t), before = hashAll(w.from);
  const held = async (file, work) => {
    const ps = spawn("powershell", ["-NoProfile", "-Command", `$f=[IO.File]::Open('${file}','Open','ReadWrite','None'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()`], { stdio: ["pipe", "pipe", "ignore"] });
    await new Promise((r) => ps.stdout.once("data", r));
    try { work(); } finally { const end = new Promise((r) => ps.once("exit", r)); ps.stdin.end("\n"); await end; }
  };
  await held(path.join(w.from, "uploads", "att_1.bin"), () => assert.throws(w.go));
  assert.equal(find(w), w.from);
  assert.ok(!fs.existsSync(w.to) && !fs.existsSync(`${w.to}.unfinished`));
  w.go();
  put(w.to, "replies/c2.md", "new reply");
  await held(path.join(w.from, "uploads", "att_1.bin"), () => assert.throws(() => back({ root: w.root })));
  assert.equal(find(w), w.to);
  await held(path.join(w.to, "uploads", "att_1.bin"), () => assert.throws(() => back({ root: w.root, now: new Date(Date.now() + 5000) })));
  assert.equal(find(w), w.to);
  const r = back({ root: w.root, now: new Date(Date.now() + 9000) });
  assert.deepEqual(differences(before, hashAll(w.from)), ["replies\\c2.md"]);
  assert.ok(fs.existsSync(r.kept));
});

test("sound: each record alone, damaged or out of reach, never leads to the old or an empty folder", (t) => {
  const w = world(t);
  w.go();
  const note = path.join(w.from, MOVED_NOTE), whole = fs.readFileSync(note), list = fs.readFileSync(w.list);
  for (const bad of ["", "{", "\0\0\0\0", '{"moves":{}}', '{"moves":[{}]}', '{"moves":[null]}', "\ufeff" + list]) {
    fs.writeFileSync(w.list, bad);
    assert.throws(() => find(w), /damaged/, JSON.stringify(bad.slice(0, 20)));
  }
  fs.rmSync(w.list);
  fs.mkdirSync(w.list);
  assert.throws(() => find(w), /could not be read/);
  fs.rmdirSync(w.list);
  fs.writeFileSync(note, "{");
  assert.throws(() => find(w), /damaged/);
  fs.writeFileSync(note, whole);
  // Only the note kept of a folder that was otherwise emptied.
  for (const f of fs.readdirSync(w.from)) if (f !== MOVED_NOTE) fs.rmSync(path.join(w.from, f), { recursive: true });
  assert.equal(find(w), w.to);
  fs.rmSync(path.dirname(w.to), { recursive: true });
  assert.throws(() => find(w), /not started/);
});

test("sound: other spellings of the folder lead to the data while the old folder exists", (t) => {
  const w = world(t), link = path.join(w.base, "link");
  fs.symlinkSync(w.root, link, "junction");
  w.go();
  const spellings = [w.from + path.sep, path.join(link, ".duet-data"), ...(win ? [w.from.toUpperCase(), w.from.replaceAll("\\", "/"), `\\\\?\\${w.from}`] : [])];
  for (const s of spellings) assert.equal(find(w, { ZEUS_DATA_DIR: s }), w.to, s);
  for (const s of [".duet-data", "./.duet-data/"]) assert.equal(find(w, { ZEUS_DATA_DIR: s }), w.to, s);
  assert.equal(dataFolder({ root: link, env: {} }), w.to);
  if (win) { fs.rmSync(w.from, { recursive: true }); assert.equal(find(w, { ZEUS_DATA_DIR: w.from.toUpperCase() }), w.to, "deleted, other case"); }
});

const who = (p) => JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", `ConvertTo-Json @((Get-Acl -LiteralPath '${p}').Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique)`], { encoding: "utf8" })).sort();
test("sound: later files, a remade backup folder, a restored backup and what going back leaves are private too", { skip: !win }, (t) => {
  const w = world(t);
  execFileSync("icacls", [w.base, "/grant", "*S-1-5-32-545:(OI)(CI)(RX)"], { stdio: "pipe" });
  w.go();
  const me = execFileSync("powershell", ["-NoProfile", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], { encoding: "utf8" }).trim(), only = [me, "S-1-5-18", "S-1-5-32-544"].sort();
  const s = new DuetStore(w.to);
  s.addMessage({ channelId: "everything", role: "user", content: "later" });
  s.flush();
  put(w.to, "new-folder/x.json", "{}");
  fs.rmSync(w.copies, { recursive: true });
  const made = backup(w.to, w.copies, new Date(), { keep: 14, skip: ["backups"] });
  for (const p of [w.list, path.join(w.to, "state.json"), path.join(w.to, "state.json.bak"), path.join(w.to, "new-folder/x.json"), w.copies, path.join(made.target, "auth.json")]) assert.deepEqual(who(p), only, p);
  // By the doc: a new folder beside it, with the contents copied in.
  fs.renameSync(w.to, `${w.to}-bad`);
  fs.mkdirSync(w.to);
  fs.cpSync(made.target, w.to, { recursive: true });
  assert.deepEqual(who(path.join(w.to, "auth.json")), only);
  assert.equal(find(w), w.to);
  const r = back({ root: w.root });
  for (const p of [path.join(r.kept, "auth.json"), path.join(r.aside, "auth.json")]) assert.deepEqual(who(p), only, p);
});

test("sound: permissions are set without USERDOMAIN in the environment", { skip: !win }, (t) => {
  const w = world(t), dir = path.join(w.base, "p"), was = process.env.USERDOMAIN;
  delete process.env.USERDOMAIN;
  try { makePrivate(dir); } finally { if (was !== undefined) process.env.USERDOMAIN = was; }
  fs.writeFileSync(path.join(dir, "x"), "");
  assert.equal(who(path.join(dir, "x")).length, 3);
});

test("sound: the cap removes only finished copies by their exact name, and only after a good new one", (t) => {
  const w = world(t, { store: false });
  const others = ["zeus-data-2025-01-01T00-00-00-mine", "zeus-data-2025-01-01", "my zeus-data-2025-01-01T00-00-00", "zeus-data-2025-01-01T00-00-00.zip", ".duet-data-old"];
  for (const n of others) put(w.copies, `${n}/x`, "");
  for (let d = 1; d <= 20; d++) backup(w.from, w.copies, new Date(Date.UTC(2026, 0, d)), { keep: 14 });
  const left = fs.readdirSync(w.copies).filter((n) => !others.includes(n)).sort();
  assert.equal(left.length, 14);
  assert.equal(left[0], "zeus-data-2026-01-07T00-00-00");
  for (const n of others) assert.ok(fs.existsSync(path.join(w.copies, n, "x")), n);
  fs.writeFileSync(path.join(w.from, "state.json"), "{ torn");
  assert.throws(() => backup(w.from, w.copies, new Date(Date.UTC(2026, 1, 1)), { keep: 1 }), /state\.json/);
  assert.equal(fs.readdirSync(w.copies).length, 14 + others.length);
});

test("sound: backups made while a store writes hold every message that was saved before them", async (t) => {
  const w = world(t), writer = path.join(w.base, "writer.mjs");
  fs.writeFileSync(writer, `const { DuetStore } = await import(${JSON.stringify(pathToFileURL(path.join(repo, "server/src/store/db.ts")).href)});
const s = new DuetStore(${JSON.stringify(w.from)});
for (let i = 0; i < 300; i++) s.addMessage({ channelId: "everything", role: "user", content: "seq-" + i + "-end" });
s.flush(); console.log(299);
let i = 300, failed = 0; setInterval(() => { s.addMessage({ channelId: "everything", role: "user", content: "seq-" + i + "-end" }); try { s.flush(); } catch { failed++; return s.scheduleSave(); } console.log(i, failed); i++; }, 150);`);
  const proc = spawn(process.execPath, ["--import", "tsx", writer], { cwd: repo, env: w.env, stdio: ["ignore", "pipe", "inherit"] }), ended = new Promise((r) => proc.once("exit", r));
  let saved = -1, refused = 0, unsure = 0;
  proc.stdout.on("data", (d) => { [saved, refused = 0] = String(d).trim().split("\n").at(-1).split(" ").map(Number); });
  try {
    while (saved < 299) await wait(50);
    for (let n = 0; n < 12; n++) {
      await wait(300);
      const upTo = saved;
      let made;
      // A save between the look at the times and the comparing, three tries in a row. It is said, and nothing bad is kept.
      try { made = backup(w.from, w.copies, new Date(Date.UTC(2026, 0, 1 + n))); } catch (err) { assert.match(err.message, /not the same as the data|EPERM|EBUSY/); unsure++; continue; }
      const all = fs.readFileSync(path.join(made.target, "state.json"), "utf8") + fs.readFileSync(path.join(made.target, "history/everything.jsonl"), "utf8");
      const gone = [];
      for (let i = 0; i <= upTo; i++) if (!all.includes(`seq-${i}-end`)) gone.push(i);
      assert.deepEqual(gone, [], `copy ${n}`);
    }
    assert.ok(saved > 310, `the writer stopped at ${saved}`);
    t.diagnostic(`${saved} messages saved, ${refused} saves refused by Windows while a backup read state.json, ${unsure} of 12 backups given up`);
    assert.ok(unsure < 6);
  } finally { proc.kill(); await ended; }
});

test("sound: a failed daily backup is written to crash.log and Zeus runs on", async (t) => {
  const w = world(t);
  withScripts(w);
  w.go();
  fs.writeFileSync(w.copies + "-x", "");
  fs.rmSync(w.copies, { recursive: true });
  fs.renameSync(w.copies + "-x", w.copies);
  const server = path.join(w.root, "server.cjs");
  fs.writeFileSync(server, "setTimeout(() => process.exit(0), 4000);");
  assert.equal(run(w, "keep-running.mjs", [server], { ZEUS_BACKUP_CHECK_MS: "500" }).status, 0);
  // One more look may have begun as it ended.
  await wait(2000);
  assert.match(fs.readFileSync(path.join(w.to, "crash.log"), "utf8"), /daily backup failed: \S/);
});

test("sound: the real build from before this change uses the new folder when keep-running starts it", async (t) => {
  const w = world(t), port = await freePort(), old = path.join(w.base, "old");
  withScripts(w);
  fs.mkdirSync(old);
  const tar = path.join(w.base, "old.tar");
  execFileSync("git", ["archive", "-o", tar, (await import("./ci/old-tree.mjs")).oldTree(w.base, repo), "server", "package.json"], { cwd: repo });
  execFileSync(win ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar", ["-xf", tar, "-C", old]);
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(old, "node_modules"), "junction");
  execFileSync(process.execPath, [path.join(repo, "node_modules/typescript/bin/tsc"), "-p", path.join(old, "server/tsconfig.json"), "--outDir", path.join(w.root, "dist/server")]);
  assert.ok(!fs.existsSync(path.join(w.root, "dist/server/dataFolder.js")));
  w.go();
  const before = hashAll(w.from), zeus = await up(w, [path.join(w.root, "scripts/keep-running.mjs")], {}, port);
  try { assert.ok((await fetch(`http://127.0.0.1:${port}/api/memories`, { method: "POST", headers, body: JSON.stringify({ content: "said to the old build", category: "preference" }) })).ok); await wait(1500); } finally { await zeus.stop(); }
  assert.match(fs.readFileSync(path.join(w.to, "state.json"), "utf8"), /said to the old build/);
  assert.deepEqual(differences(before, hashAll(w.from)), []);
});
