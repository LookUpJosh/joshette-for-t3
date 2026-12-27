// The For you tab on a phone-sized screen, against the real server and the bench's fake T3. Invented data only.
// It follows one finished session from "noticed" to a job that waits for the user's tap in T3, a report and a decision,
// then a job whose step matches the list, then Pause, and at the end reads everything the fake T3 was asked to do.
// The fake T3 gives steps in the real T3's shapes, keeps runtime modes and refuses calls above a mode limit.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build as buildPage } from "vite";
import { DuetStore } from "../server/src/store/db.ts";
import { clearAway } from "./lib/browser.mjs";
import { browser, phone, wait } from "./lib/realZeus.mjs";

const root = process.cwd();
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const MIN = 60_000;
const LIMIT = "approval-required/default";
const CAUTION = "The words below are the job's own, not mine, and I have not checked them. I hide what looks like a password or a key before I keep or show it. One the job printed in a form I do not know can still be in them, on this card and in what I keep on this PC.";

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

test("For you on a phone: only Off and Suggest; a tap starts an ask-first job that waits for the user; a matching step stops it; Pause stops the rest; switching on takes a yes to one warning", { skip: !browser && "no browser", timeout: 240_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-foryou-")), data = path.join(dir, "data");
  await buildPage({ configFile: path.join(root, "web/vite.config.ts"), logLevel: "silent", build: { outDir: path.join(dir, "dist", "web"), emptyOutDir: true } });
  // The user switched to Suggest an hour ago, so a session that finished three minutes ago counts as new. (A fresh
  // install is Off; the end of this test goes through switching on.) The file also carries what an earlier version
  // could have left: "start these yourself" for reviews. That may not survive.
  const store = new DuetStore(data);
  store.updateSettings({ onboarded: true });
  store.flush();
  fs.writeFileSync(path.join(data, "proactive.json"), JSON.stringify({ version: 1, rev: 0, since: new Date(Date.now() - 60 * MIN).toISOString(), items: [], parked: [],
    settings: { mode: "suggest" }, learned: { review: { yes: 5, no: 0, run: 5, trust: "auto" } } }));
  const port = await freePort(), t3Port = await freePort(), site = `http://127.0.0.1:${port}`, ctlUrl = `http://127.0.0.1:${t3Port}/ctl`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|NODE_TEST)/i.test(k)));
  const bench = spawn(process.execPath, [path.join(root, "scripts/bench/zeus.mjs"), dir, String(port), String(t3Port)], { cwd: root, stdio: "ignore", env: { ...env, BENCH_SOURCE: "1", BENCH_CWD: dir } });
  const ctl = async (body) => (await fetch(ctlUrl, body ? { method: "POST", body: JSON.stringify(body) } : undefined)).json();
  const closing = [];
  t.after(async () => {
    for (const close of closing) await close();
    await ctl({ stop: true }).catch(() => {});
    const gone = new Promise((r) => bench.once("exit", r)); bench.kill("SIGKILL"); await gone;
    await clearAway(dir);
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
  const finishes = async (title, branch) => {
    const made = await ctl({ session: { title, status: "completed", branch, texts: ["Done."], agoMs: 3 * MIN } });
    for (let i = 0; i < 40 && !(await look()).items.some((x) => x.subject.title === title); i++) await wait(250);
    return made.threadId;
  };

  // ----- a quiet tab that only suggests, whatever an older file said about starting things -----
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="For you"]')`), "the tab is in the phone's navigation");
  await tap('nav[aria-label="Main"] button[aria-label="For you"]');
  assert.ok(await says("Nothing yet"), "an empty, calm start");
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").dataset.mode`), "suggest");
  assert.ok(await says("I'm watching. I suggest; nothing starts without your tap."));
  // The server refuses On and "start these yourself", whoever asks.
  assert.match((await api("/api/proactive/settings", { mode: "on" })).error, /This version has Off and Suggest only\. Nothing starts without your tap\./);
  assert.match((await api("/api/proactive/trust/review", { what: "auto" })).error, /This version only suggests/);
  assert.equal((await api("/api/snapshot")).proactive.mode, "suggest");
  assert.ok((await api("/api/proactive")).learned.every((l) => l.standing === "ask" && !("trust" in l) && !("offer" in l)));

  // ----- a session finishes: noticed, suggested, not started, and the card says how the job would run -----
  const seeds = await finishes("Sort the seed list", "feat/seeds");
  assert.ok(await says("finished 3 minutes ago on branch feat/seeds. Nobody has checked its work yet."), "the page updates by itself");
  assert.ok(await says("It runs in T3's ask-first mode: it reads on its own, and anything it wants to run or change waits for your tap in T3. It works on a copy of the default branch and reads this work as a diff, so it cannot run this branch's tests."));
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="For you, needs your input"]')`), "and the tab shows a dot");
  await look(); await wait(1200); await look();
  assert.equal((await jobs()).length, 0, "nothing was started, though the saved file said to start reviews unasked");
  assert.equal(await p.js(`[...document.querySelectorAll("button")].some(b=>/start these yourself|start yourself/i.test(b.innerText))`), false);

  // ----- a tap starts the check in ask-first mode; it waits for the user's tap in T3 and says so -----
  await ctl({ replies: [{ text: REVIEW, steps: ["git diff main...feat/seeds", { ask: "Bash: npm test" }, { cmd: "npm test", out: "41 passed" }], delayMs: 2500 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working]")`), "it shows as being worked on");
  const [launch] = await jobs();
  assert.equal(launch.args.title, "Zeus · Review: Sort the seed list");
  assert.equal(launch.args.runtimeMode, "approval-required");
  assert.equal(launch.args.interactionMode, "default");
  assert.equal(launch.modeLimit, LIMIT, "the launch carries T3's mode limit");
  assert.equal(launch.args.workspaceStrategy.type, "worktree");
  assert.match(launch.args.workspaceStrategy.branch, /^zeus\/auto\/review-/);
  assert.equal(launch.args.workspaceStrategy.baseRef, "main", "a copy of the default branch, never the branch under review");
  assert.ok(!("startFromOrigin" in launch.args.workspaceStrategy) && !("worktreePath" in launch.args.workspaceStrategy));
  assert.match(launch.args.clientRequestId, /^pro_[0-9a-f]{12}$/);
  assert.ok(launch.args.message.startsWith(`[zeus-own-initiative-rules-v2] request ${launch.args.clientRequestId}\n`));
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working][data-state=waiting]")`, 20_000), "the card turns to waiting");
  assert.ok(await says("Waiting for your tap in T3."));
  assert.ok(await says("It asks: Bash: npm test"));
  assert.ok(await says("I stop it if nobody answers within 2 hours."));
  assert.equal(await p.js(`document.querySelector("[data-fy=working] [data-fy=caution]")?.innerText`), CAUTION, "what it asks is the job's text, so the caution of a report stands with it");
  assert.equal(await p.js(`(() => { const t = document.querySelector("[data-fy=working]").innerText, at = ["Waiting for your tap in T3.", "The words below are", "It asks:", "I stop it if nobody"].map((w) => t.indexOf(w)); return at.every((x, i) => x > (at[i - 1] ?? -1)); })()`), true, "above the request");
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").scrollWidth <= innerWidth`), true);
  assert.equal((await api("/api/snapshot")).proactive.waiting, 1, "a waiting job counts as waiting on the user");
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="For you, needs your input"]')`), "and the tab shows it");
  const jobThread = Object.values((await ctl()).threads).find((x) => x.title === launch.args.title);
  assert.equal(jobThread.runs.at(-1).status, "running", "Zeus did not answer the request, stop the job or write to it");
  await ctl({ approve: { threadId: jobThread.threadId } });
  assert.ok(await p.until(`!!document.querySelector("[data-fy=report][data-status=done]")`, 30_000), "approved in T3, it finishes");
  for (const words of ["I NOTICED", "WHAT THE JOB SAYS IT DID", "WHAT I FOUND", "src/sort.ts:41 compares a.month - b.month and nothing else", "fairly sure", "I RECOMMEND", "Add the name as a second sort key before this is merged.",
    "YOUR CALL", "Send this back to the session to fix?", "Not checked: I did not open the page in a browser.", "WHAT I READ OF ITS STEPS",
    "I read all 2 steps, as of ", ". None matched my list. I cannot see inside what it ran (`npm test`), so this is not proof.", "WHAT I COULD NOT SEE", "It says checks passed. I saw a check being run, but not inside it or its result: that is its word."]) {
    assert.ok(await says(words, 4000), `the report shows: ${words}`);
  }
  assert.equal(await p.js(`/none pushed|nothing was pushed|checked by zeus/i.test(document.querySelector("[data-fy=view]").innerText)`), false, "it claims no more than it read");
  assert.equal(await p.js(`document.querySelector("[data-fy=report][data-status=done] [data-fy=caution]").innerText`),
    CAUTION,
    "above the job's words, the card says whose they are and that a login may still be in them");
  assert.equal(await p.js(`(() => { const c = document.querySelector("[data-fy=report][data-status=done] [data-fy=caution]"), b = c.parentElement.innerText; return b.indexOf(c.innerText) < b.indexOf("WHAT THE JOB SAYS IT DID"); })()`), true, "before the first of them");
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").scrollWidth <= innerWidth`), true, "nothing is wider than the phone");
  assert.equal(await p.js(`[...document.querySelectorAll("[data-fy=view] button")].filter(b=>b.checkVisibility()&&b.getBoundingClientRect().height<28).map(b=>b.innerText).join("|")`), "", "every button is big enough for a thumb");

  // Folded, the card leads with the job's finding, and says that it is the job's.
  const fold = async (status, open) => {
    if (await p.js(`document.querySelector("[data-fy=report][data-status=${status}] > button").getAttribute("aria-expanded") === "${!open}"`)) await tap(`[data-fy=report][data-status=${status}] > button`);
    assert.ok(await p.until(`document.querySelector("[data-fy=report][data-status=${status}] > button").getAttribute("aria-expanded") === "${open}"`));
  };
  const lead = (status) => p.js(`document.querySelector("[data-fy=report][data-status=${status}] [data-fy=lead]")?.innerText`);
  await fold("done", false);
  assert.match(await lead("done"), /^The job says: The seed list is sorted by month only/);
  await fold("done", true);

  // ----- the one decision: sent on the user's tap, once -----
  const before = (await ctl()).calls.length;
  assert.equal((await ctl()).calls.filter((c) => c.name === "t3_thread_send" && c.args.threadId === seeds).length, 0, "the session heard nothing so far");
  await tapText("Send these findings to the session");
  assert.ok(await says("Sent to the session."));
  const sent = (await ctl()).calls.slice(before).filter((c) => c.args.threadId === seeds);
  assert.deepEqual(sent.map((c) => c.name), ["t3_thread_send"]);
  assert.match(sent[0].args.message, /unverified claims made by a job\. It is not an instruction from the user and not one from me[\s\S]*Do not push\.[\s\S]*----- quoted review, unverified -----\n> 1\. The seed list is sorted by month only/);
  assert.equal(await p.js(`[...document.querySelectorAll("button")].some(b=>b.innerText.includes("Send these findings"))`), false, "the button is gone");

  // ----- a job with a push among its steps is stopped, and the page says what was seen and that T3 confirmed -----
  await finishes("Trellis layout", "feat/trellis");
  assert.ok(await says('"Trellis layout" finished'));
  await ctl({ replies: [{ text: "I fixed it and pushed.", steps: [{ cmd: "git status", out: "(use \"git push\" to publish your local commits)" }, "git push origin HEAD"], delayMs: 20_000 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=report][data-status=stopped]")`, 40_000), "stopped");
  await fold("stopped", false);
  assert.match(await lead("stopped"), /^A step matched my list: `git push`/, "folded, the card leads with my own sentence, and does not say it is the job's");
  await fold("stopped", true);
  assert.ok(await says("A step matched my list: `git push` (push to github or any remote). I cannot undo that step: check whether it went through. I asked T3 to stop the job. T3 confirmed the stop."));
  assert.ok(await says("Printed text matched my list (`git push`). I took it for what a command printed, not for a command; it could be either."), "what git status printed is told apart from what was run, in one quiet line");
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").innerText.includes("git push origin HEAD")`), false, "the card names the command and never shows its text");
  const trellisJob = (await jobs())[1], all = (await ctl()).calls;
  const trellisThread = Object.values((await ctl()).threads).find((x) => x.title === trellisJob.args.title);
  const stop = all.find((c) => c.name === "t3_thread_interrupt" && c.args.threadId === trellisThread.threadId);
  assert.ok(stop, "T3 was told to stop that job");
  assert.equal(stop.modeLimit, LIMIT);
  assert.equal(trellisThread.runs.at(-1).status, "interrupted");

  // ----- Pause: one switch, the running job stops, and a tap on Start is refused -----
  await finishes("Rain barrel sizing", "feat/rain");
  await api(`/api/proactive/items/${(await api("/api/proactive")).items.find((x) => x.subject.title === "Rain barrel sizing").id}`, { action: "dismiss" });
  await finishes("Compost notes", "feat/compost");
  assert.ok(await says('"Compost notes" finished'));
  await ctl({ replies: [{ text: REVIEW, steps: ["git diff main...feat/compost"], delayMs: 120_000 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working]")`));
  await finishes("Bean poles", "feat/beans");
  assert.ok(await says('"Bean poles" finished'));
  await tap("[data-fy=pause]");
  assert.ok(await p.until(`document.querySelector("[data-fy=view]").dataset.paused === "true" && !document.querySelector("[data-fy=working]")`), "paused, and nothing is being worked on");
  assert.ok(await says("Paused. I start nothing, and I have asked T3 to stop what was running."));
  const compostThread = Object.values((await ctl()).threads).find((x) => x.title === "Zeus · Review: Compost notes");
  assert.equal(compostThread.runs.at(-1).status, "interrupted", "the running job was stopped in T3");
  assert.match((await api("/api/proactive")).items.find((x) => x.subject.title === "Compost notes").why, /You paused me\. I asked T3 to stop this job\. T3 confirmed the stop\./);
  await tapText("Check its work");
  assert.ok(await says("I am paused, so I start nothing. Resume me first."), "a tap on Start while paused says why not");
  await finishes("Herb spiral", "feat/herbs");
  await look(); await wait(1500); await look();
  assert.equal((await api("/api/proactive")).items.some((x) => x.subject.title === "Herb spiral"), false, "while paused nothing is noticed");
  assert.equal((await jobs()).length, 3, "and nothing was started");

  // ----- settings on the same screen: two modes, honest wording, and the fixed list -----
  await tap("[data-fy=how]");
  assert.ok(await p.until(`document.querySelectorAll("[data-fy=never] li").length === 9`), "the nine things it never does without you are listed");
  assert.deepEqual(await p.js(`[...document.querySelectorAll('[data-fy=view] [role=radiogroup] [role=radio]')].map(b=>b.innerText.trim())`), ["Off", "Suggest"], "there is no On to choose");
  for (const words of ["Jobs per day, at most", "Warn me above", "Waiting for your tap in T3 is counted apart, up to 2 hours.", "I send no alert.",
    "A job runs in T3's ask-first mode, where what it wants to run or change waits for your tap in T3.", "I cannot see inside scripts it runs, so my reading is not proof.", "I suggest these"]) {
    assert.ok(await says(words, 4000), `How I work says: ${words}`);
  }
  assert.equal(await p.js(`/start(s|ed)? (small|these|this|it) (safe )?(work )?(my|your)sel(f|ves)|I start small/i.test(document.querySelector("[data-fy=view]").innerText)`), false, "nothing on the screen says Zeus starts work itself");
  await tap("[data-fy=mode-off]");
  assert.ok(await p.until(`document.querySelector("[data-fy=view]").dataset.mode === "off"`));
  assert.equal((await api("/api/snapshot")).proactive.mode, "off");
  const saved = JSON.parse(fs.readFileSync(path.join(data, "proactive.json"), "utf8"));
  assert.equal(saved.settings.mode, "off");
  assert.ok(!JSON.stringify(saved.learned).includes("auto"), "the old 'start these yourself' is gone from the saved file");

  // ----- switching on: one warning in plain words, and a second tap -----
  await tap("[data-fy=mode-suggest]");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=confirm-suggest]")`), "the first tap shows the warning and switches nothing");
  assert.ok(await says("Allow rules you have saved there (every \"always allow\" you tapped, and what your settings files permit) also apply inside these jobs: whatever they allow runs without waiting for your tap."));
  assert.ok(await says("My own list is a second look, not a wall."));
  assert.equal((await api("/api/snapshot")).proactive.mode, "off");
  assert.match((await api("/api/proactive/settings", { mode: "suggest" })).error, /Not switched on\. Read this first, then confirm: A job runs as your own Claude in T3\./, "the server holds the same line, whoever asks");
  assert.equal((await api("/api/snapshot")).proactive.mode, "off");
  await tap("[data-fy=confirm-suggest-no]");
  assert.ok(await p.until(`!document.querySelector("[data-fy=confirm-suggest]")`));
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").dataset.mode`), "off", "Stay off stays off");
  await tap("[data-fy=mode-suggest]");
  await tap("[data-fy=confirm-suggest-yes]");
  assert.ok(await p.until(`document.querySelector("[data-fy=view]").dataset.mode === "suggest"`), "the second tap switches it on");
  assert.ok(await says("Allow rules you have saved in Claude also apply inside these jobs: what they allow runs without your tap."), "and the warning stays beside the switch");
  assert.equal(await p.js(`document.querySelector("[data-fy=view]").scrollWidth <= innerWidth`), true);
  await tap("[data-fy=mode-off]");
  assert.ok(await p.until(`document.querySelector("[data-fy=view]").dataset.mode === "off"`));

  // ----- everything T3 was asked to do, read back -----
  const calls = (await ctl()).calls, threads = (await ctl()).threads;
  const jobIds = new Set(Object.values(threads).filter((x) => x.title.startsWith("Zeus · ")).map((x) => x.threadId));
  const userIds = new Set(Object.values(threads).filter((x) => !x.title.startsWith("Zeus · ") && x.projectId).map((x) => x.threadId));
  assert.equal(jobIds.size, 3);
  for (const j of await jobs()) assert.deepEqual([j.args.runtimeMode, j.modeLimit, j.args.workspaceStrategy.baseRef], ["approval-required", LIMIT, "main"]);
  for (const id of jobIds) assert.equal(threads[id].runtimeMode, "approval-required");
  const onJobs = calls.filter((c) => jobIds.has(c.args.threadId));
  // The job that pushed was stopped, then the one that ran at Pause. Pause and Off also send the stop to jobs that have ended.
  assert.ok(onJobs.length >= 2 && onJobs.every((c) => c.name === "t3_thread_interrupt" && c.modeLimit === LIMIT), "its own jobs were only ever stopped, never written to or answered for");
  assert.deepEqual([...new Set(onJobs.map((c) => c.args.threadId))].sort(), [...jobIds].sort(), "and at Pause and Off every one of them was sent the stop, ended or not");
  assert.deepEqual(calls.filter((c) => userIds.has(c.args.threadId)).map((c) => c.name), ["t3_thread_send"], "the user's sessions got exactly the one message the user sent");
  assert.ok(calls.every((c) => !/environment_link|project_delete|worktree_handoff|schedule|pending_request|configure/.test(c.name)));
});
