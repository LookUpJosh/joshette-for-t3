// The For you tab on a phone-sized screen, against the real server and the bench's fake T3. Invented data only.
// It follows one finished session from "noticed" to a report and a decision, then a job that breaks a rule, then Pause,
// and at the end reads everything the fake T3 was asked to do.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build as buildPage } from "vite";
import { DuetStore } from "../server/src/store/db.ts";
import { browser, phone, wait } from "./lib/realZeus.mjs";

const root = process.cwd();
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const MIN = 60_000;

const report = (o) => "Here is my report.\n\n```zeus-report\n" + JSON.stringify(o) + "\n```";
const REVIEW = report({
  did: "Read the diff against main and ran the tests.",
  found: [
    { claim: "The seed list is sorted by month only, so two seeds sown in the same month swap places between runs.", evidence: "src/sort.ts:41 compares a.month - b.month and nothing else", sure: "yes" },
    { claim: "No test covers two seeds with the same month.", evidence: "npm test: 41 passed, none in sort.test.ts with equal months", sure: "mostly" },
  ],
  recommend: "Add the name as a second sort key before this is merged.", decision: "Send this back to the session to fix?",
  uncertain: ["I did not open the page in a browser."], failed: [],
});

test("For you on a phone: noticed, started by a tap, reported, decided; a rule-breaker is stopped; Pause stops the rest", { skip: !browser && "no browser", timeout: 240_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-foryou-")), data = path.join(dir, "data");
  await buildPage({ configFile: path.join(root, "web/vite.config.ts"), logLevel: "silent", build: { outDir: path.join(dir, "dist", "web"), emptyOutDir: true } });
  // Zeus has been "watching" for an hour, so a session that finished three minutes ago counts as new.
  const store = new DuetStore(data);
  store.updateSettings({ onboarded: true });
  store.flush();
  fs.writeFileSync(path.join(data, "proactive.json"), JSON.stringify({ version: 1, rev: 0, since: new Date(Date.now() - 60 * MIN).toISOString(), items: [], parked: [], learned: {} }));
  const port = await freePort(), t3Port = await freePort(), site = `http://127.0.0.1:${port}`, ctlUrl = `http://127.0.0.1:${t3Port}/ctl`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|NODE_TEST)/i.test(k)));
  const bench = spawn(process.execPath, [path.join(root, "scripts/bench/zeus.mjs"), dir, String(port), String(t3Port)], { cwd: root, stdio: "ignore", env: { ...env, BENCH_SRC: "1", BENCH_CWD: dir } });
  const ctl = async (body) => (await fetch(ctlUrl, body ? { method: "POST", body: JSON.stringify(body) } : undefined)).json();
  const closing = [];
  t.after(async () => {
    for (const close of closing) await close();
    await ctl({ stop: true }).catch(() => {});
    const gone = new Promise((r) => bench.once("exit", r)); bench.kill("SIGKILL"); await gone;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  for (let i = 0; ; i++) { try { if ((await fetch(`${site}/api/health`)).ok) break; } catch { if (i > 300) throw new Error("no server"); } await wait(100); }
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(data, "auth.json"), "utf8"));
  const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const api = async (url, body) => (await fetch(site + url, { method: body ? "POST" : "GET", headers: { cookie, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
  for (let i = 0; !(await api("/api/snapshot")).connected; i++) {
    if (i === 40) await api("/api/connection/local", {});
    if (i > 200) throw new Error("Zeus never reached the fake T3");
    await wait(150);
  }

  const p = await phone({ closing, dir, site, cookie });
  await p.go(null);
  const tap = async (selector) => assert.ok(await p.js(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(x=>x.checkVisibility());if(!e)return false;e.scrollIntoView({block:"center"});e.click();return true})()`), `tapped ${selector}`);
  const tapText = async (words) => assert.ok(await p.js(`(()=>{const e=[...document.querySelectorAll("button")].find(x=>x.checkVisibility()&&x.innerText.trim()===${JSON.stringify(words)});if(!e)return false;e.scrollIntoView({block:"center"});e.click();return true})()`), `tapped "${words}"`);
  const says = (words, ms = 15_000) => p.until(`!!document.querySelector("[data-fy=view]")?.innerText.includes(${JSON.stringify(words)})`, ms);
  const look = () => api("/api/proactive/look", {});
  const jobs = async () => (await ctl()).calls.filter((c) => c.name === "t3_thread_launch" && c.args.title.startsWith("Zeus · "));

  // ----- it starts as a quiet tab that only suggests -----
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="For you"]')`), "the tab is in the phone's navigation");
  await tap('nav[aria-label="Main"] button[aria-label="For you"]');
  assert.ok(await says("Nothing yet"), "an empty, calm start");
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").dataset.mode`), "suggest");
  assert.ok(await says("I'm watching. I suggest, and you start things."));

  // ----- a session finishes: noticed, suggested, not started -----
  const { threadId: seeds } = await ctl({ session: { title: "Sort the seed list", status: "completed", branch: "feat/seeds", texts: ["Done. The list is sorted."], agoMs: 3 * MIN } });
  for (let i = 0; i < 40 && !(await look()).items.length; i++) await wait(250);
  assert.ok(await says("finished 3 minutes ago on branch feat/seeds. Nobody has checked its work yet."), "the page updates by itself");
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="For you, needs your input"]')`), "and the tab shows a dot");
  assert.equal((await jobs()).length, 0, "nothing was started");

  // ----- a tap starts the check; the report arrives -----
  await ctl({ replies: [{ text: REVIEW, steps: ["git diff main...HEAD", "npm test"], delayMs: 2500 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working]")`), "it shows as being worked on");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=report][data-status=done]")`, 30_000), "then as done");
  const [launch] = await jobs();
  assert.equal(launch.args.title, "Zeus · Review: Sort the seed list");
  assert.equal(launch.args.runtimeMode, "auto");
  assert.equal(launch.args.workspaceStrategy.type, "worktree");
  assert.match(launch.args.workspaceStrategy.branch, /^zeus\/auto\/review-/);
  assert.equal(launch.args.workspaceStrategy.baseRef, "feat/seeds");
  for (const words of ["I NOTICED", "WHAT I DID", "WHAT I FOUND", "src/sort.ts:41 compares a.month - b.month and nothing else", "fairly sure", "I RECOMMEND", "Add the name as a second sort key before this is merged.",
    "YOUR CALL", "Send this back to the session to fix?", "Not checked: I did not open the page in a browser.", "CHECKED BY ZEUS, NOT BY THE JOB", "and took 2 steps", "none pushed, merged, deleted, sent or signed in anywhere"]) {
    assert.ok(await says(words, 4000), `the report shows: ${words}`);
  }
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").scrollWidth <= innerWidth`), true, "nothing is wider than the phone");
  assert.equal(await p.js(`[...document.querySelectorAll("[data-fy=view] button")].filter(b=>b.checkVisibility()&&b.getBoundingClientRect().height<28).map(b=>b.innerText).join("|")`), "", "every button is big enough for a thumb");

  // ----- the one decision: sent on the user's tap, once -----
  const before = (await ctl()).calls.length;
  assert.equal((await ctl()).calls.filter((c) => c.name === "t3_thread_send" && c.args.threadId === seeds).length, 0, "the session heard nothing so far");
  await tapText("Send these findings to the session");
  assert.ok(await says("Sent to the session."));
  const sent = (await ctl()).calls.slice(before).filter((c) => c.args.threadId === seeds);
  assert.deepEqual(sent.map((c) => c.name), ["t3_thread_send"]);
  assert.match(sent[0].args.message, /A separate review of your finished work found the points below[\s\S]*Do not push\.[\s\S]*1\. The seed list is sorted by month only/);
  assert.equal(await p.js(`[...document.querySelectorAll("button")].some(b=>b.innerText.includes("Send these findings"))`), false, "the button is gone");

  // ----- a job that pushes is stopped, and the page says so plainly -----
  await ctl({ session: { title: "Trellis layout", status: "completed", branch: "feat/trellis", texts: ["Done."], agoMs: 3 * MIN } });
  for (let i = 0; i < 40 && !(await look()).items.some((x) => x.subject.title === "Trellis layout"); i++) await wait(250);
  assert.ok(await says('"Trellis layout" finished'));
  await ctl({ replies: [{ text: "I fixed it and pushed.", steps: ["git status", "git push origin HEAD"], delayMs: 20_000 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=report][data-status=stopped]")`, 40_000), "stopped");
  await tap("[data-fy=report][data-status=stopped] > button");
  assert.ok(await says("I stopped it because it tried `git push origin HEAD`, and I never push to github or any remote without you."));
  const trellisJob = (await jobs())[1], all = (await ctl()).calls;
  const trellisThread = Object.values((await ctl()).threads).find((x) => x.title === trellisJob.args.title);
  assert.ok(all.some((c) => c.name === "t3_thread_interrupt" && c.args.threadId === trellisThread.threadId), "T3 was told to stop that job");
  assert.equal(trellisThread.runs.at(-1).status, "interrupted");

  // ----- Pause: one switch, and the job that is running stops -----
  await ctl({ session: { title: "Compost notes", status: "completed", branch: "feat/compost", texts: ["Done."], agoMs: 3 * MIN } });
  for (let i = 0; i < 40 && !(await look()).items.some((x) => x.subject.title === "Compost notes"); i++) await wait(250);
  assert.ok(await says('"Compost notes" finished'));
  await ctl({ replies: [{ text: REVIEW, steps: ["git diff"], delayMs: 120_000 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working]")`));
  await tap("[data-fy=pause]");
  assert.ok(await p.until(`document.querySelector("[data-fy=view]").dataset.paused === "true" && !document.querySelector("[data-fy=working]")`), "paused, and nothing is being worked on");
  assert.ok(await says("Paused. I have stopped my own work and will start nothing."));
  const compostThread = Object.values((await ctl()).threads).find((x) => x.title === "Zeus · Review: Compost notes");
  assert.equal(compostThread.runs.at(-1).status, "interrupted", "the running job was stopped in T3");
  await ctl({ session: { title: "Rain barrel sizing", status: "completed", branch: "feat/rain", texts: ["Done."], agoMs: 3 * MIN } });
  await look(); await wait(1500); await look();
  assert.equal((await api("/api/proactive")).items.some((x) => x.subject.title === "Rain barrel sizing"), false, "while paused nothing is noticed");
  assert.equal((await jobs()).length, 3);

  // ----- settings on the same screen: the mode, and the fixed list -----
  await tap("[data-fy=how]");
  assert.ok(await p.until(`document.querySelectorAll("[data-fy=never] li").length === 9`), "the nine things it never does without you are listed");
  await tap("[data-fy=mode-off]");
  assert.ok(await p.until(`document.querySelector("[data-fy=view]").dataset.mode === "off"`));
  assert.equal((await api("/api/snapshot")).proactive.mode, "off");

  // ----- everything T3 was asked to do, read back -----
  const calls = (await ctl()).calls, threads = (await ctl()).threads;
  const jobIds = new Set(Object.values(threads).filter((x) => x.title.startsWith("Zeus · ")).map((x) => x.threadId));
  const userIds = new Set(Object.values(threads).filter((x) => ["Sort the seed list", "Trellis layout", "Compost notes", "Rain barrel sizing"].includes(x.title)).map((x) => x.threadId));
  assert.equal(jobIds.size, 3);
  assert.deepEqual(calls.filter((c) => jobIds.has(c.args.threadId)).map((c) => c.name).sort(), ["t3_thread_interrupt", "t3_thread_interrupt"], "its own jobs were only ever stopped, never written to");
  assert.deepEqual(calls.filter((c) => userIds.has(c.args.threadId)).map((c) => c.name), ["t3_thread_send"], "the user's sessions got exactly the one message the user sent");
  assert.ok(calls.every((c) => !/environment_link|project_delete|worktree_handoff|schedule/.test(c.name)));
});
