// T3's events and the regular checks, on a real Zeus and the bench's fake T3. Nobody has the page open, so the
// regular check is 30 seconds away and anything told within a few seconds came from an event.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { T3Events } from "../server/src/t3/events.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const until = async (what, ms, why) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { const got = await what(); if (got) return got; }
  assert.fail(why);
};

async function bench(t, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-instant-")), port = await freePort(), t3Port = await freePort();
  const proc = spawn(process.execPath, ["scripts/bench/zeus.mjs", dir, String(port), String(t3Port)], { stdio: ["pipe", "ignore", "inherit"], env: { ...process.env, BENCH_SOURCE: "1" } });
  const t3 = `http://127.0.0.1:${t3Port}`, site = `http://127.0.0.1:${port}`;
  const ctl = async (body) => (await fetch(`${t3}/ctl`, body && { method: "POST", body: JSON.stringify(body) })).json();
  await until(() => ctl(settings).catch(() => null), 10_000, "the fake T3 did not start");
  t.after(async () => {
    await ctl({ stop: true }).catch(() => {});
    const gone = new Promise((r) => proc.once("exit", r)); proc.kill(); await gone;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  let cookie;
  const up = async () => {
    await until(() => fetch(`${site}/api/health`).then((r) => r.ok, () => false), 30_000, "Zeus did not start");
    const { accessToken } = JSON.parse(fs.readFileSync(path.join(dir, "data", "auth.json"), "utf8"));
    const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
    cookie = login.headers.getSetCookie()[0].split(";")[0];
  };
  await up();
  const cards = async (kind = "session_event") => (await (await fetch(`${site}/api/snapshot`, { headers: { cookie } })).json())
    .messagesByChannel.everything.flatMap((m) => m.cards ?? []).filter((c) => c.kind === kind);
  const told = async (title) => (await cards()).filter((c) => c.title.includes(title)).length;
  /** Zeus has looked at T3's sessions once. What is there before that is old to it, by design. */
  const firstCheck = () => until(() => { try { return Boolean(JSON.parse(fs.readFileSync(path.join(dir, "data", "state.json"), "utf8")).watch); } catch { return false; } }, 20_000, "Zeus never looked at the sessions");
  return { t3, site, ctl, cards, told, up, firstCheck, headers: () => ({ cookie }),
    listening: () => until(async () => (await ctl()).streams === 3, 15_000, "Zeus does not hear T3's events") };
}
const work = (title, status = "running", texts = []) => ({ session: { title, status, texts } });
const finish = (title) => work(title, "completed", ["All done."]);

test("with events, an end, a question and its answer elsewhere are known at once, and told once", async (t) => {
  const z = await bench(t, { newT3: true });
  await z.listening();
  await wait(1500);
  const { threadId } = await z.ctl(work("Water the beds"));
  await z.ctl(finish("Water the beds"));
  await until(() => z.told("Water the beds"), 4000, "the end was not told at once");

  // Without any last words Zeus looks twice more, soon after each other.
  await z.ctl(work("No words"));
  await z.ctl(work("No words", "failed"));
  await until(() => z.told("No words"), 9000, "a failure without a reply was not told soon");

  await z.ctl({ question: { threadId, question: "Which bed?" } });
  const card = await until(async () => (await z.cards("t3_question"))[0], 4000, "the question was not told at once");
  assert.equal(card.status, "pending");
  await new T3McpClient(z.t3, "x").callTool("t3_pending_request", { threadId, action: "respond", requestId: card.requestId, answers: {} });
  await until(async () => (await z.cards("t3_question"))[0].status !== "pending", 4000, "the answered question stayed open");
  await until(async () => await z.told("Water the beds") === 2, 4000, "the end after the answer was not told");
  assert.equal((await z.cards("t3_question")).length, 1);
});

test("events that come late, twice and in the wrong order tell nothing twice, also after a restart", async (t) => {
  const z = await bench(t, { newT3: true });
  await z.listening();
  await wait(1500);
  await z.ctl({ holdEvents: true });
  const titles = ["Sow", "Rake", "Prune"];
  for (const title of titles) await z.ctl(work(title));
  for (const title of titles) await z.ctl(finish(title));
  await wait(1500);
  assert.deepEqual(await Promise.all(titles.map(z.told)), [0, 0, 0], "no event yet, so nothing is known");
  await z.ctl({ sendEvents: { reverse: true, times: 3 } });
  await until(async () => (await Promise.all(titles.map(z.told))).every((n) => n === 1), 5000, "not every end was told");
  await z.ctl({ holdEvents: true });
  await z.ctl(work("Rake"));
  await z.ctl(finish("Rake"));
  await wait(1000); // Zeus is killed outright, so let it save the first alerts.
  await z.ctl({ restart: true });
  await z.up();
  await until(async () => await z.told("Rake") === 2, 10_000, "an end while Zeus was restarting was lost");
  await z.listening();
  await z.ctl({ sendEvents: { times: 2 } });
  await wait(2500);
  assert.deepEqual(await Promise.all(titles.map(z.told)), [1, 2, 1]);
});

test("nothing is lost or repeated when the connection drops, goes silent, or T3 is away", async (t) => {
  const z = await bench(t, { newT3: true, heartbeatMs: 300 });
  await z.listening();
  await z.ctl(work("Cut"));
  await z.ctl(work("Silent"));
  await z.ctl(work("Away"));
  await wait(2500);

  await z.ctl({ dropEvents: true });
  await z.ctl(finish("Cut"));
  await until(() => z.told("Cut"), 6000, "an end during a dropped connection was lost");
  await z.listening();

  await z.ctl({ muteEvents: true });
  await z.ctl(finish("Silent"));
  await until(() => z.told("Silent"), 6000, "Zeus did not notice that T3 went silent");

  await z.listening();
  await z.ctl({ down: true });
  await z.ctl(finish("Away"));
  await wait(2500);
  await z.ctl({ down: false });
  await until(() => z.told("Away"), 12_000, "an end while T3 was away was lost");
  await z.listening();
  await wait(2500);
  assert.deepEqual(await Promise.all(["Cut", "Silent", "Away"].map(z.told)), [1, 1, 1]);
});

test("a T3 without events is asked once and watched with the regular checks", async (t) => {
  const z = await bench(t);
  await until(async () => (await z.ctl()).eventCalls.length === 3, 10_000, "Zeus did not ask for events");
  // Somebody has the page open, which makes the checks come every four seconds.
  const page = new AbortController();
  t.after(() => page.abort());
  void fetch(`${z.site}/api/events`, { headers: z.headers(), signal: page.signal }).then((r) => r.text()).catch(() => {});
  await z.firstCheck();
  const { threadId } = await z.ctl(work("Old way"));
  await z.ctl(finish("Old way"));
  await until(() => z.told("Old way"), 9000, "the regular checks did not find the end");
  await z.ctl({ question: { threadId, question: "Which bed?" } });
  await until(async () => (await z.cards("t3_question")).length, 9000, "the regular checks did not find the question");
  await wait(5000);
  assert.equal(await z.told("Old way"), 1);
  assert.equal((await z.ctl()).eventCalls.length, 3, "a T3 without events is not asked again and again");
});

test("events begin by themselves once T3 is updated, and end when closed", async (t) => {
  const z = await bench(t);
  let checks = 0;
  const events = new T3Events(z.t3, "x", () => checks++, { recheckMs: 200, retryMs: 50 });
  t.after(() => events.close());
  events.start();
  await wait(700);
  assert.equal(checks, 0);
  assert.equal(events.connected, false);
  await z.ctl({ newT3: true });
  await until(() => events.connected, 3000, "the updated T3 was not noticed");
  assert.ok(checks >= 3, "each new connection asks for a check");
  events.close();
  const before = (await z.ctl()).eventCalls.length;
  await wait(600);
  assert.equal((await z.ctl()).eventCalls.length, before);
  assert.equal(events.connected, false);
});

test("sessions, long threads and scheduled tasks read the same from both T3 versions", async (t) => {
  const z = await bench(t);
  await z.ctl({ stop: true });
  const { threadId } = await z.ctl(work("Long", "completed", Array.from({ length: 30 }, (_, i) => `${i} ${"x".repeat(5000)}`)));
  for (let i = 0; i < 90; i++) await z.ctl(work(`${i} ${"y".repeat(400)}`, "completed"));
  await new T3McpClient(z.t3, "x").scheduleTask({ title: "Daily", prompt: "Look at the weather", schedule: { type: "interval" } });
  for (const newT3 of [false, true]) {
    await z.ctl({ newT3 });
    const c = new T3McpClient(z.t3, "x");
    assert.ok((await c.listThreads({ limit: 80 })).length >= 80, "sessions beyond the first page");
    const all = await c.readThreadFromPosition(threadId, { view: "messages" });
    assert.deepEqual(all.items.map((i) => i.position), Array.from({ length: 31 }, (_, i) => i));
    assert.equal(all.latestPosition, 30);
    const page = await c.readThread(threadId, { limit: 20, afterPosition: 5 });
    assert.deepEqual([page.items[0].position, page.items.length, page.hasMore, page.raw.items.length], [6, 20, true, 20]);
    assert.equal((await c.readThread(threadId, { limit: 100 })).items.length, 31);
    assert.equal((await c.listScheduledTasks())[0].prompt, "Look at the weather");
  }
});

test("a short session that begins while a check is under way is still told, and nothing old is told after a restart", async (t) => {
  const z = await bench(t);
  await until(async () => (await z.ctl()).eventCalls.length === 3, 10_000, "Zeus did not ask for events");
  const page = new AbortController();
  t.after(() => page.abort());
  void fetch(`${z.site}/api/events`, { headers: z.headers(), signal: page.signal }).then((r) => r.text()).catch(() => {});
  await z.firstCheck();
  // One that Zeus has known for a while.
  await z.ctl(work("Busy"));
  await z.ctl(work("Known"));
  await z.ctl(finish("Known"));
  await until(() => z.told("Known"), 9000, "an ordinary end was not told");
  // T3 hands Zeus its list, and at that moment a session begins and ends. The list holds news (another session
  // ended), so Zeus notes the time of this check, and the check goes on for a while yet.
  await z.ctl({ slowMs: 400, afterList: [{ title: "In between", status: "completed", texts: ["All done."] }], ...finish("Busy") });
  await until(async () => Object.values((await z.ctl()).threads).some((x) => x.title === "In between"), 9000, "the session was not made");
  await until(() => z.told("Busy"), 12_000, "the end in the list was not told");
  await z.ctl({ slowMs: 0 });
  await until(() => z.told("In between"), 12_000, "a session that began during a check was never told");
  await wait(4500);
  assert.deepEqual(await Promise.all(["Known", "Busy", "In between"].map(z.told)), [1, 1, 1], "each once");

  // Zeus stops and starts again, twice, the second time while T3 is slow. Nothing it had told is told again.
  for (const slowMs of [0, 400]) {
    await z.ctl({ slowMs, restart: true });
    await z.up();
    void fetch(`${z.site}/api/events`, { headers: z.headers(), signal: page.signal }).then((r) => r.text()).catch(() => {});
    await wait(9000);
    assert.deepEqual(await Promise.all(["Known", "Busy", "In between"].map(z.told)), [1, 1, 1], "nothing old after a restart");
  }
  await z.ctl({ slowMs: 0 });
});
