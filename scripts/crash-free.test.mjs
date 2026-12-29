import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeNow } from "../server/src/crashGuard.ts";
import { SessionPush } from "../server/src/duet/push.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { describeFault, watchForFaults } from "../web/src/crashReport.ts";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TSX = pathToFileURL(path.join(ROOT, "node_modules", "tsx", "dist", "loader.mjs")).href;
const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-crash-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const run = (args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, ["--import", TSX, ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const timer = setTimeout(() => child.kill(), 20_000);
  child.on("exit", (code) => { clearTimeout(timer); resolve({ code, out }); });
});

function guarded(dir, body) {
  const file = path.join(dir, "child.mjs");
  const guard = pathToFileURL(path.join(ROOT, "server", "src", "crashGuard.ts")).href;
  fs.writeFileSync(file, `import fs from "node:fs";
import { guardProcess } from ${JSON.stringify(guard)};
guardProcess(${JSON.stringify(dir)}, () => fs.writeFileSync(${JSON.stringify(path.join(dir, "saved"))}, "yes"));
${body}`);
  return run([file]);
}

test("a stray failed promise is written down and Zeus goes on", async (t) => {
  const dir = tempDir(t);
  const { code, out } = await guarded(dir, `void Promise.reject(new Error("nobody waited")); setTimeout(() => console.log("still here"), 100);`);
  assert.equal(code, 0, out);
  assert.match(out, /still here/);
  assert.match(fs.readFileSync(path.join(dir, "crash.log"), "utf8"), /unhandled-rejection Error: nobody waited/);
});

test("a crash is written down and the state is saved before Zeus ends", async (t) => {
  const dir = tempDir(t);
  const { code } = await guarded(dir, `setTimeout(() => { throw new Error("boom in a timer"); }, 10);`);
  assert.equal(code, 70);
  assert.match(fs.readFileSync(path.join(dir, "crash.log"), "utf8"), /crash Error: boom in a timer/);
  assert.ok(fs.existsSync(path.join(dir, "saved")));
});

test("a second Zeus on a taken port ends instead of running unreachable", async (t) => {
  const dir = tempDir(t);
  const taken = net.createServer();
  await new Promise((r) => taken.listen(0, "127.0.0.1", r));
  t.after(() => taken.close());
  const { code, out } = await run(["server/src/index.ts"], {
    ZEUS_PORT: String(taken.address().port), ZEUS_HOST: "127.0.0.1", ZEUS_DATA_DIR: dir,
    T3CODE_HOME: path.join(dir, "no-t3"), ZEUS_PUSH_FAKE: "1",
  });
  assert.equal(code, 1, out);
  assert.doesNotMatch(out, /Daemon listening/);
  assert.match(fs.readFileSync(path.join(dir, "crash.log"), "utf8"), /could-not-listen/);
});

test("stopping does not wait for a page that keeps its live stream open", async () => {
  const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: 1\n\n"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const request = http.get({ port: server.address().port, host: "127.0.0.1" }, (res) => res.on("data", () => {}).on("error", () => {}));
  request.on("error", () => {});
  await new Promise((r) => request.on("response", r));
  let timer;
  await Promise.race([
    new Promise((r) => closeNow(server, r)),
    new Promise((_, no) => { timer = setTimeout(() => no(new Error("still waiting")), 3000); }),
  ]).finally(() => clearTimeout(timer));
});

test("a save that keeps failing does not turn an alert drain into a stray error", async (t) => {
  const store = new DuetStore(tempDir(t));
  const push = new SessionPush(store, async () => {});
  t.after(() => push.stop());
  store.getState().push = {
    keys: { publicKey: "p", privateKey: "k" },
    devices: [{ endpoint: "https://push.example/a", keys: {}, ref: "a", history: [] }],
    queue: [{ endpoint: "https://push.example/a", expires: Date.now() + 60_000, attempts: 0, notice: { id: "n1", kind: "notice", title: "t", body: "b" } }],
  };
  const flush = store.flush.bind(store);
  store.flush = () => { throw new Error("disk full"); };
  await push.drain().finally(() => { store.flush = flush; flush(); });
});

test("a fault of the page is told without the words it quotes, and a lost connection not at all", () => {
  const said = describeFault(new SyntaxError(`Unexpected token in "my private words to Zeus" at all`));
  assert.doesNotMatch(said, /private words/);
  assert.match(describeFault(new TypeError("Cannot read properties of undefined (reading 'id')")), /reading 'id'/);
  assert.equal(describeFault(new Error("something of the user's")), "Error");

  const heard = {}, sent = [];
  watchForFaults((event, detail) => sent.push([event, detail]), { addEventListener: (name, fn) => { heard[name] = fn; } });
  heard.unhandledrejection({ reason: new TypeError("Zeus isn't reachable. Check the connection and try again.") });
  heard.unhandledrejection({ reason: new DOMException("no", "NotAllowedError") });
  heard.unhandledrejection({ reason: new TypeError("x is not a function") });
  assert.deepEqual(sent, [["web-error", "TypeError x is not a function"]]);
});
