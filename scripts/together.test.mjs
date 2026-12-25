// Two linked computers with the features that came in beside them: the search, folded notices, events and newer T3
// versions. The real server and page, two fake T3s that repeat each other's ids, invented sessions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { build as buildPage } from "vite";
import { DuetStore } from "../server/src/store/db.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { onComputer } from "../server/src/t3/computerIds.ts";
import { browser, phone, wait } from "./lib/realZeus.mjs";

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const until = async (what, ms, why) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) { const got = await what(); if (got) return got; }
  assert.fail(why);
};

/** This PC's T3 linked to a laptop's. With `page`, a Zeus runs on this PC. */
async function pair(t, { here = {}, laptop = {}, page = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-together-")), procs = [], closing = [];
  const start = async (name, more) => {
    const port = await freePort(), t3Port = await freePort(), at = path.join(dir, name);
    // No morning brief here: it is due from 08:30, and a test must not depend on what time it is run.
    fs.mkdirSync(path.join(at, "data"), { recursive: true });
    fs.writeFileSync(path.join(at, "data", "state.json"), JSON.stringify({ settings: { morningBriefEnabled: false } }));
    procs.push(spawn(process.execPath, ["scripts/bench/zeus.mjs", at, String(port), String(t3Port)], { stdio: ["pipe", "ignore", "inherit"], env: { ...process.env, ...more } }));
    const ctl = async (body) => (await fetch(`http://127.0.0.1:${t3Port}/ctl`, body && { method: "POST", body: JSON.stringify(body) })).json();
    await until(() => ctl().catch(() => null), 10_000, "a fake T3 did not start");
    return { port, t3Port, ctl, at };
  };
  t.after(async () => {
    for (const close of closing) await close();
    await one?.ctl({ stop: true }).catch(() => {});
    for (const p of procs) { const gone = new Promise((r) => p.once("exit", r)); p.kill(); await gone; }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  let one;
  const two = await start("laptop", { BENCH_T3_ONLY: "1" });
  await two.ctl(laptop);
  if (page) {
    await buildPage({ configFile: path.resolve("web/vite.config.ts"), logLevel: "silent", build: { outDir: path.join(dir, "dist", "web"), emptyOutDir: true } });
    const store = new DuetStore(path.join(dir, "here", "data"));
    store.updateSettings({ onboarded: true });
    store.flush();
  }
  one = await start("here", page ? { BENCH_SOURCE: "1", BENCH_CWD: dir } : { BENCH_T3_ONLY: "1" });
  await one.ctl({ ...here, links: [{ environmentId: "laptop", label: "Kitchen laptop", port: two.t3Port }] });
  if (!page) return { here: one, laptop: two };
  const site = `http://127.0.0.1:${one.port}`;
  await until(() => fetch(`${site}/api/health`).then((r) => r.ok, () => false), 30_000, "Zeus did not start");
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(one.at, "data", "auth.json"), "utf8"));
  const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const snapshot = async () => (await fetch(`${site}/api/snapshot`, { headers: { cookie } })).json();
  return { here: one, laptop: two, dir, site, cookie, closing, snapshot };
}
const there = (id) => onComputer("laptop", id);
const work = (threadId, title, status = "running", texts = []) => ({ session: { threadId, title, status, texts } });

test("an older T3 here and a newer one there: a long session is read from its start, or Zeus says what is missing", async (t) => {
  const texts = Array.from({ length: 30 }, (_, i) => `${i} ${"x".repeat(5000)}`);
  for (const [here, laptop, first] of [[false, true, 1], [true, true, 0], [false, false, 0], [true, false, 0]]) {
    const w = await pair(t, { here: { newT3: here }, laptop: { newT3: laptop } });
    await w.laptop.ctl(work("long", "Long", "completed", texts));
    const c = new T3McpClient(`http://127.0.0.1:${w.here.t3Port}`, "x"), name = `here ${here ? "new" : "old"}, there ${laptop ? "new" : "old"}`;
    const all = await c.readThreadFromPosition(there("long"), { view: "messages" });
    assert.deepEqual(all.items.map((i) => i.position), Array.from({ length: 31 - first }, (_, i) => i + first), name);
    assert.equal(all.startMissing, first > 0, name);
    assert.equal((await c.listThreads({ environmentId: "laptop", limit: 80 }))[0].threadId, there("long"), name);
  }
});

test("on a phone: the same sessions on two computers, told, folded, searched and opened", { timeout: 240_000, skip: !browser }, async (t) => {
  const w = await pair(t, { page: true, here: { newT3: true }, laptop: { newT3: true } });
  const jobs = [["photos", "Tidy the photos"], ["taxes", "Sort the receipts"], ["trip", "Plan the trip"]];
  for (const [id, title] of jobs) { await w.here.ctl(work(id, title)); await w.laptop.ctl(work(id, title)); }
  await w.laptop.ctl(work("stops", "Water the plants"));
  await w.laptop.ctl(work("asks", "Pick a colour"));
  const p = await phone(w);
  await p.go(null);
  assert.ok(await p.until(`!!document.querySelector('[aria-label="Toggle navigation"]')`));
  await until(async () => (await w.snapshot()).t3.threads.filter((x) => x.status === "running").length === 8, 20_000, "not every session was seen");

  for (const [id, title] of jobs) { await w.here.ctl(work(id, title, "completed", [`Done here: ${title}.`])); await w.laptop.ctl(work(id, title, "completed", [`Done on the laptop: ${title}.`])); }
  const cards = async () => (await w.snapshot()).messagesByChannel.everything.flatMap((m) => m.cards ?? []);
  await until(async () => (await cards()).filter((c) => /^Finished/.test(c.title)).length === 6, 25_000, "not every end was told");
  await w.laptop.ctl(work("stops", "Water the plants", "failed", ["The hose is gone."]));
  await until(async () => (await cards()).some((c) => c.status === "failed"), 25_000, "the stopped session was not told");
  await w.laptop.ctl({ question: { threadId: "asks", question: "Which colour?", options: ["Blue", "Green"] } });
  await until(async () => (await cards()).some((c) => c.kind === "t3_question"), 25_000, "the question was not told");
  await wait(10_000);
  // Each reply is read once more before it may fold, one at a time.
  await until(async () => (await cards()).every((c) => c.metadata?.check !== "pending"), 60_000, "not every reply was read");
  const told = await cards();
  for (const [id, title] of jobs) {
    assert.deepEqual(told.filter((c) => c.title === `Finished: ${title}`).map((c) => [c.threadId, c.subtitle.startsWith("Kitchen laptop · ")]).sort(), [[id, false], [there(id), true]].sort(), "each once, with its computer");
  }
  assert.equal(told.filter((c) => c.threadId === there("stops")).length, 1);
  assert.equal(told.filter((c) => c.threadId === there("asks")).length, 1);

  await p.go(null);
  assert.ok(await p.until(`!!document.querySelector("[data-run]")`), "folded");
  const run = await p.js(`document.querySelector("[data-run]").textContent`);
  assert.match(run, /^6 sessions finished/);
  assert.match(run, /Kitchen laptop/, "the folded card says which are on the laptop");
  const shown = await p.js(`document.body.innerText`);
  assert.match(shown, /Stopped: Water the plants/, "a stopped session keeps its card");
  assert.match(shown, /Which colour\?/, "a question keeps its card");
  const onLaptop = await p.js(`(() => { const row = [...document.querySelectorAll("[data-run] button[data-msg]")].find((b) => b.textContent.includes("Kitchen laptop")); const title = row.querySelector("span").textContent; row.click(); return title; })()`);
  assert.ok(await p.until(`document.body.innerText.includes(${JSON.stringify(`Done on the laptop: ${onLaptop}.`)})`), "a tap opens the laptop's session");

  const press = (name) => p.js(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.getClientRects().length && b.textContent.trim() === ${JSON.stringify(name)}); b?.click(); return !!b; })()`);
  for (const [place, words] of [["Kitchen laptop", "Done on the laptop: Tidy the photos."], ["Fake T3", "Done here: Tidy the photos."]]) {
    await p.go(null);
    assert.ok(await p.until(`!!document.querySelector("[data-run]")`));
    await p.js(`document.querySelector('[aria-label="Toggle navigation"]').click()`);
    await wait(400);
    assert.ok(await press("Search"));
    assert.ok(await p.until(`document.activeElement?.type === "search"`));
    await p.cdp("Input.insertText", { text: "tidy the" });
    const rows = `[...document.querySelectorAll('[aria-label="Search"] button')].filter((b) => b.textContent.includes("Session"))`;
    assert.ok(await p.until(`${rows}.length === 2 && document.querySelectorAll("[data-hit]").length === 2`), "both sessions and both notices");
    assert.equal(await p.js(`[...document.querySelectorAll("[data-hit]")].filter((h) => h.textContent.includes("on Kitchen laptop")).length`), 1, "the notices are told apart");
    await p.js(`${rows}.find((b) => b.textContent.includes(${JSON.stringify(place)})).click()`);
    assert.ok(await p.until(`document.body.innerText.includes(${JSON.stringify(words)})`), `the session on ${place} opens`);
  }
});
