import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { T3McpClient, T3McpError } from "../server/src/t3/mcpClient.ts";

const CHIEF = "chief-1";
const tempDir = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-rel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const until = async (check, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return; await new Promise(r => setTimeout(r, 20)); }
  assert.fail("timed out waiting");
};

/** A T3 whose Chief of Staff answers each message with "Reply N", once told to finish. */
function zeus(t, { failRead = () => false, sync = async () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-rel-"));
  const store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.updateSettings({ coordinatorThreadId: CHIEF });
  const client = new T3McpClient("http://127.0.0.1:1", "test");
  const runs = [], calls = [];
  let reads = 0;
  client.callTool = async (name, args) => {
    calls.push({ name, args });
    if (name === "t3_thread_send") {
      const runId = `run-${runs.length + 1}`;
      runs.push({ runId, status: "running", at: runs.length * 10 + 1 });
      return { threadId: args.threadId, runId };
    }
    if (name === "t3_thread_interrupt") return { ok: true };
    if (name === "t3_thread_launch") return { threadId: "launched-1" };
    if (name === "t3_pending_request") return { requests: [] };
    if (name !== "t3_thread_read") return {};
    reads++;
    const err = runs.length ? failRead(args, runs) : false;
    if (err) throw err;
    const items = runs.filter(r => r.status === "completed").map(r => ({ position: r.at, itemId: "i" + r.at, runId: r.runId,
      type: "assistant_message", role: "assistant", status: "completed", text: "Reply " + r.runId.slice(4) }))
      .filter(i => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: CHIEF, status: runs.at(-1)?.status ?? "idle" }, recentRuns: runs.map(r => ({ ...r })),
      items, nextPosition: items.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: false };
  };
  Object.assign(service, { client, ensureCoordinatorThread: async () => CHIEF, ensureVoiceCoordinatorThread: async () => CHIEF,
    syncFromT3: sync });
  const ask = (content = "Hello?", source = "chat") => service.sendChatMessage({ channelId: "everything", content, source });
  return { dir, store, service, client, runs, calls, ask, count: name => calls.filter(c => c.name === name).length };
}

test("a reply is kept when only the refresh after it fails", async t => {
  const z = zeus(t, { sync: async () => { throw Error("fetch failed"); } });
  const asked = z.ask();
  await until(() => z.runs.length);
  z.runs[0].status = "completed";
  const m = await asked;
  assert.equal(m.content, "Reply 1");
  assert.notEqual(m.failed, true);
});

test("a dropped read does not end a turn T3 is still working on", async t => {
  for (const source of ["chat", "voice"]) {
    let drops = 2;
    const z = zeus(t, { failRead: () => drops-- > 0 && new TypeError("fetch failed") });
    const asked = z.ask("Hello?", source);
    await until(() => drops <= 0);
    z.runs[0].status = "completed";
    const m = await asked;
    assert.equal(m.content, "Reply 1", source);
    assert.notEqual(m.failed, true);
    assert.equal(z.runs.length, 1, "the message is never sent again");
  }
});

test("a dropped read of the finished reply is tried again", async t => {
  let dropped = false;
  const z = zeus(t, { failRead: (args) => args.view === "messages" && !dropped && (dropped = true) && new TypeError("fetch failed") });
  const asked = z.ask();
  await until(() => z.runs.length);
  z.runs[0].status = "completed";
  assert.equal((await asked).content, "Reply 1");
  assert.ok(dropped);
});

test("reads that keep failing, or that T3 refuses, still end the turn with the reason", async t => {
  const real = Date.now;
  let skew = 0;
  Date.now = () => real() + skew;
  t.after(() => { Date.now = real; });
  const lost = await zeus(t, { failRead: () => { skew += 40_000; return new TypeError("fetch failed"); } }).ask();
  assert.equal(lost.failed, true);
  assert.match(lost.content, /lost touch with T3 Code/);
  assert.ok(skew < 5 * 60_000);
  let refusals = 0;
  const refused = await zeus(t, { failRead: () => { refusals++; return Object.assign(new T3McpError("Thread not found"), { refused: true }); } }).ask();
  assert.equal(refused.failed, true);
  assert.equal(refusals, 1);
});

test("a stopped turn winding down does not unlock the turn after it", async t => {
  const z = zeus(t);
  const first = z.ask("One?");
  await until(() => z.runs.length === 1);
  await z.service.interruptCoordinator("text");
  const second = z.ask("Two?");
  await until(() => z.runs.length === 2);
  z.runs[0].status = "interrupted";
  await first;
  assert.equal(z.service.getSnapshot().coordinator.busy, true);
  await assert.rejects(z.ask("Three?"), /finishing a turn/);
  z.runs[1].status = "completed";
  assert.equal((await second).content, "Reply 2");
  assert.equal(z.service.getSnapshot().coordinator.busy, false);
});

test("a reply cut off by a restart says so instead of thinking forever", t => {
  const dir = tempDir(t), store = new DuetStore(dir);
  const add = content => store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content, streaming: true,
    activities: [{ id: "a", label: "Thinking…", status: "running" }] }).id;
  const empty = add(""), partial = add("I checked the first file.");
  store.flush();
  const list = new DuetStore(dir).getState().messagesByChannel.everything;
  for (const id of [empty, partial]) {
    const m = list.find(x => x.id === id);
    assert.equal(m.streaming, false);
    assert.equal(m.failed, true);
    assert.match(m.content, /Zeus restarted/);
    assert.ok(m.activities.every(a => a.status !== "running"));
  }
  assert.match(list.find(x => x.id === partial).content, /^I checked the first file\./);
});

test("work T3 accepted is reported as done when only the refresh fails", async t => {
  const z = zeus(t, { sync: async () => { throw Error("fetch failed"); } });
  await z.service.sendToSession("s1", "Carry on");
  await z.service.launchSession({ title: "New", scratch: true });
  await z.service.interruptSession("s1");
  assert.equal(z.count("t3_thread_send"), 1);
});

test("an approval runs once however many devices tap it", async t => {
  const z = zeus(t);
  const card = { id: "c1", kind: "approval", title: "Launch", status: "pending", createdAt: new Date().toISOString(),
    action: { type: "launch_session", summary: "Launch", payload: { title: "X", scratch: true } } };
  z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "", cards: [card] });
  const tap = (decision = "allow_once") => z.service.resolveCard({ cardId: "c1", decision });
  const taps = await Promise.allSettled([tap(), tap(), tap("deny")]);
  assert.deepEqual(taps.map(r => r.status), ["fulfilled", "rejected", "rejected"]);
  await assert.rejects(tap(), /already/);
  assert.equal(z.count("t3_thread_launch"), 1);
  assert.equal(z.store.findCard("c1").card.status, "approved");
});

test("an approval T3 turned down can be tried again", async t => {
  const z = zeus(t);
  z.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: "", cards: [{ id: "c1", kind: "approval",
    title: "Send", status: "pending", createdAt: "", action: { type: "launch_session", summary: "x", payload: {} } }] });
  const launch = z.client.launchThread;
  z.client.launchThread = async () => { throw Error("no"); };
  await assert.rejects(z.service.resolveCard({ cardId: "c1", decision: "allow_once" }), /no/);
  z.client.launchThread = launch;
  await z.service.resolveCard({ cardId: "c1", decision: "allow_once" });
  assert.equal(z.store.findCard("c1").card.status, "approved");
});

test("damaged saved data is set aside, never overwritten", t => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "state.json"), '{"version":1,"messagesByCh');
  new DuetStore(dir);
  const kept = fs.readdirSync(dir).filter(f => f.startsWith("state.damaged-"));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, kept[0]), "utf8"), '{"version":1,"messagesByCh');
});

const DAMAGE = {
  "all zeros": (file) => fs.writeFileSync(file, Buffer.alloc(fs.statSync(file).size)),
  "cut off": (file) => fs.truncateSync(file, fs.statSync(file).size >> 1),
  "empty": (file) => fs.truncateSync(file, 0),
  "nothing in it": (file) => fs.writeFileSync(file, "{}"),
  "missing": (file) => fs.rmSync(file),
};
const notes = (store) => store.getState().messagesByChannel.everything.filter(m => /^\*\*My saved data was/.test(m.content));

for (const [name, damage] of Object.entries(DAMAGE)) test(`saved data comes back from the last good copy, and Zeus says so: ${name}`, t => {
  const dir = tempDir(t), file = path.join(dir, "state.json"), first = new DuetStore(dir);
  first.addLoop({ title: "Water the beans" }); first.flush();
  first.addMessage({ channelId: "everything", role: "user", source: "chat", content: "The newest words" }); first.flush();
  damage(file);
  const second = new DuetStore(dir), titles = () => second.getState().loops.map(l => l.title);
  assert.deepEqual(titles(), ["Water the beans"]);
  assert.equal(notes(second).length, 1);
  assert.match(notes(second)[0].content, name === "missing" ? /was missing.*last good copy, from \w+ \d+/ : /was damaged.*last good copy, from \w+ \d+/);
  assert.equal(fs.readdirSync(dir).filter(f => f.startsWith("state.damaged-")).length, name === "missing" ? 0 : 1);
  // The copy survives the first saves after that, and the note comes once.
  assert.deepEqual(JSON.parse(fs.readFileSync(file + ".bak", "utf8")).loops.map(l => l.title), ["Water the beans"]);
  second.flush();
  assert.equal(notes(new DuetStore(dir)).length, 1);
  // Damage while Zeus runs never reaches the copy.
  if (name === "missing" || name === "nothing in it") return;
  damage(file); second.flush();
  assert.deepEqual(JSON.parse(fs.readFileSync(file + ".bak", "utf8")).loops.map(l => l.title), ["Water the beans"]);
});

test("without a good copy Zeus says that it starts empty; a first start says nothing", t => {
  const dir = tempDir(t), file = path.join(dir, "state.json"), first = new DuetStore(dir);
  assert.equal(notes(first).length, 0);
  first.flush();
  for (const f of [file, file + ".bak"]) DAMAGE["all zeros"](f);
  const second = new DuetStore(dir);
  assert.match(notes(second)[0].content, /no good copy.*start empty.*still in my data folder/);
  assert.equal(fs.readdirSync(dir).filter(f => f.startsWith("state.damaged-")).length, 2);
});

test("each save is on the disk before it takes the old file's place", t => {
  const store = new DuetStore(tempDir(t)), real = { fsync: fs.fsyncSync, rename: fs.renameSync }, steps = [];
  fs.fsyncSync = (fd) => { steps.push("disk"); real.fsync(fd); };
  fs.renameSync = (a, b) => { steps.push(path.basename(b)); real.rename(a, b); };
  t.after(() => { fs.fsyncSync = real.fsync; fs.renameSync = real.rename; });
  store.flush();
  assert.deepEqual(steps, ["disk", "state.json.bak", "state.json"]);
});

test("saved data that cannot be read stops the start instead of being replaced", t => {
  const dir = tempDir(t), file = path.join(dir, "state.json");
  new DuetStore(dir);
  const before = fs.readFileSync(file, "utf8"), read = fs.readFileSync;
  let failures = Infinity;
  fs.readFileSync = (p, ...rest) => {
    if (p === file && failures-- > 0) throw Object.assign(Error("EBUSY: locked"), { code: "EBUSY" });
    return read(p, ...rest);
  };
  t.after(() => { fs.readFileSync = read; });
  assert.throws(() => new DuetStore(dir), /EBUSY/);
  failures = 2;
  assert.ok(new DuetStore(dir), "a short lock is waited out");
  fs.readFileSync = read;
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("an expired sign-in or a moved T3 reconnects without a restart", async t => {
  const http = new T3McpError("T3 MCP HTTP 401", 401), gone = new TypeError("fetch failed");
  for (const [name, err, origin, mode, expected] of [
    ["expired", http, "http://127.0.0.1:1", "local", 1],
    ["moved", gone, "http://127.0.0.1:2", "local", 1],
    ["just down", gone, null, "local", 0],
    ["same place, passing fault", gone, "http://127.0.0.1:1", "local", 0],
    ["remote", http, "http://127.0.0.1:1", "remote", 0],
  ]) {
    const z = zeus(t, { sync: async () => { throw err; } });
    z.store.setConnection({ mode, origin: "http://127.0.0.1:1", accessToken: "test" });
    let connects = 0;
    Object.assign(z.service, { discoverLocal: async () => origin && { origin, port: 1, pid: 1 },
      tryAutoConnectLocal: async () => { connects++; return false; } });
    await z.service.tick();
    await z.service.tick();
    assert.equal(connects, expected, name);
  }
});

test("a message that was accepted just before Zeus stopped is sent after the restart, once", async t => {
  const stopped = async (start) => {
    const z = zeus(t); start(z);
    // What is on disk at the moment it is killed.
    const dir = tempDir(t); fs.cpSync(z.dir, dir, { recursive: true });
    return new DuetStore(dir);
  };
  const never = () => new Promise(() => {});
  const list = (s) => s.getState().messagesByChannel.everything.slice(-2).map((m) => [m.role, m.content, m.deliveryStatus]);

  const chat = await stopped((z) => { z.service.ensureCoordinatorThread = never; void z.ask("Buy milk"); });
  assert.deepEqual(list(chat).at(-1), ["user", "Buy milk", "waiting"]);
  assert.ok(!chat.getState().messagesByChannel.everything.some((m) => m.streaming || /restarted/.test(m.content)));
  const z = zeus(t), service = new DuetService(chat);
  Object.assign(service, { client: z.client, ensureCoordinatorThread: async () => CHIEF, syncFromT3: async () => {} });
  service.sendWaiting(); await until(() => z.runs.length); z.runs[0].status = "completed";
  await until(() => list(chat).at(-1)[1] === "Reply 1");
  assert.equal(z.count("t3_thread_send"), 1);
  assert.equal(chat.getState().messagesByChannel.everything.filter((m) => m.content === "Buy milk").length, 1);

  // Nothing of the user's to send again: it says plainly that nothing happened.
  const asked = await stopped((z) => { z.service.ensureCoordinatorThread = never;
    void z.service.sendChatMessage({ channelId: "everything", content: "Make it", source: "chat", skipUserEcho: true }); z.store.flush(); });
  assert.match(list(asked).at(-1)[1], /before this was sent to T3, so nothing was done/);
});

test("a message T3 may already have is never sent again after a restart", async t => {
  const z = zeus(t); void z.ask("Buy milk"); await until(() => z.runs.length);
  const dir = tempDir(t); fs.cpSync(z.dir, dir, { recursive: true });
  const last = new DuetStore(dir).getState().messagesByChannel.everything.slice(-2);
  assert.equal(last[0].deliveryStatus, "seen"); assert.match(last[1].content, /If T3 finished it, it will appear here/);
  z.runs[0].status = "completed";
});
