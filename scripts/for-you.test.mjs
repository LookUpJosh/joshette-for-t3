// The unified Tasks tab (with Background reviews folded in) on a phone-sized screen, against the real server and the
// bench's fake T3. Invented data only. It follows one finished session from "noticed" to a job that waits for the
// user's tap in T3, a folded report with consistent 3-button bar and explicit actor attribution, Send fixes moving it
// to History & done, then a job whose step matches the list (with disabled Send fixes + Dismiss preserving the 6-hour
// watch), then Pause from the Tasks header, quick-add bar, controls in both Tasks and Settings, and at the end reads
// everything the fake T3 was asked to do.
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

test("Tasks (with Background reviews) on a phone: 4-tab nav; only Off and Suggest; ask-first job, 3-button bar, Dismiss, Pause, quick-add, dual controls, 2-tap confirm", { skip: !browser && "no browser", timeout: 240_000 }, async (t) => {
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
  const says = (words, ms = 15_000) => p.until(`!!document.querySelector("[data-fy=tasks-root]")?.innerText.includes(${JSON.stringify(words)})`, ms);
  const ctlSays = (words, ms = 15_000) => p.until(`!!document.querySelector("[data-fy=controls]")?.innerText.includes(${JSON.stringify(words)})`, ms);
  const look = () => api("/api/proactive/look", {});
  const jobs = async () => (await ctl()).calls.filter((c) => c.name === "t3_thread_launch" && c.args.title.startsWith("Zeus · "));
  const finishes = async (title, branch) => {
    const made = await ctl({ session: { title, status: "completed", branch, texts: ["Done."], agoMs: 3 * MIN } });
    for (let i = 0; i < 40 && !(await look()).items.some((x) => x.subject.title === title); i++) await wait(250);
    return made.threadId;
  };

  // ----- 4-tab bottom nav: Chat, Tasks, Make + Sessions; no separate For you tab -----
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="Tasks"]')`), "Tasks tab is in the phone's navigation");
  assert.equal(await p.js(`!!document.querySelector('nav[aria-label="Main"] button[aria-label*="For you"]')`), false, "For you tab is folded into Tasks");
  assert.deepEqual(
    await p.js(`[...document.querySelectorAll('nav[aria-label="Main"] button')].map(b => b.getAttribute("aria-label"))`),
    ["Chat", "Tasks", "Make", "Sessions on your computer"],
    "clean 4-tab bottom navigation"
  );
  await tap('nav[aria-label="Main"] button[aria-label="Tasks"]');
  assert.ok(await p.until(`document.querySelector("[data-fy=tasks-root]")?.dataset.mode === "suggest"`), "Tasks loads proactive state in Suggest mode");
  assert.ok(await says("Background reviews"), "More list includes Background reviews row");
  assert.ok(await says("Suggest on"), "Background reviews row reflects Suggest on");
  // The server refuses On and "start these yourself", whoever asks.
  assert.match((await api("/api/proactive/settings", { mode: "on" })).error, /This version has Off and Suggest only\. Nothing starts without your tap\./);
  assert.match((await api("/api/proactive/trust/review", { what: "auto" })).error, /This version only suggests/);
  assert.equal((await api("/api/snapshot")).proactive.mode, "suggest");
  assert.ok((await api("/api/proactive")).learned.every((l) => l.standing === "ask" && !("trust" in l) && !("offer" in l)));

  // ----- a session finishes: noticed, suggested inside Important, not started, and says how the job would run -----
  const seeds = await finishes("Sort the seed list", "feat/seeds");
  assert.ok(await says("finished 3 minutes ago on branch feat/seeds. Nobody has checked its work yet."), "the page updates by itself");
  assert.ok(await says("It runs in T3's ask-first mode: it reads on its own, and anything it wants to run or change waits for your tap in T3. It works on a copy of the default branch and reads this work as a diff, so it cannot run this branch's tests."));
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="Tasks, needs your input"]')`), "and the Tasks tab shows the waiting dot");
  await look(); await wait(1200); await look();
  assert.equal((await jobs()).length, 0, "nothing was started, though the saved file said to start reviews unasked");
  assert.equal(await p.js(`[...document.querySelectorAll("button")].some(b=>/start these yourself|start yourself/i.test(b.innerText))`), false);

  // ----- a tap starts the check in ask-first mode; it waits for the user's tap in T3 and says so -----
  await ctl({ replies: [{ text: REVIEW, steps: ["git diff main...feat/seeds", { ask: "Bash: npm test" }, { cmd: "npm test", out: "41 passed" }], delayMs: 2500 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working-toggle]")`), "the review appears in progress");
  await tap("[data-fy=working-toggle]");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working]")`), "it shows as being worked on");
  let launch;
  for (let i = 0; i < 80 && !launch; i++) { launch = (await jobs())[0]; if (!launch) await wait(150); }
  assert.ok(launch, "t3_thread_launch arrived at fake T3 after prefetch");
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
  assert.ok(await says("Independent reviewer asks: Bash: npm test"));
  assert.ok(await says("Zeus stops it if nobody answers within 2 hours."));
  assert.equal(await p.js(`document.querySelector("[data-fy=working] [data-fy=caution]")?.innerText`), CAUTION, "what it asks is the job's text, so the caution of a report stands with it");
  assert.equal(await p.js(`(() => { const t = document.querySelector("[data-fy=working]").innerText, at = ["Waiting for your tap in T3.", "The words below are", "Independent reviewer asks:", "Zeus stops it if nobody"].map((w) => t.indexOf(w)); return at.every((x, i) => x > (at[i - 1] ?? -1)); })()`), true, "caution above the request");
  assert.equal(await p.js(`document.querySelector("[data-fy=tasks-root]").scrollWidth <= innerWidth`), true);
  assert.equal((await api("/api/snapshot")).proactive.waiting, 1, "a waiting job counts as waiting on the user");
  assert.ok(await p.until(`!!document.querySelector('nav[aria-label="Main"] button[aria-label="Tasks, needs your input"]')`), "and the Tasks tab shows it");
  const jobThread = Object.values((await ctl()).threads).find((x) => x.title === launch.args.title);
  assert.equal(jobThread.runs.at(-1).status, "running", "Zeus did not answer the request, stop the job or write to it");
  await ctl({ approve: { threadId: jobThread.threadId } });
  assert.ok(await p.until(`!!document.querySelector("[data-fy=report][data-status=done]")`, 30_000), "approved in T3, it finishes");

  // Folded by default, the card leads with the independent reviewer's finding and shows the 3-button bar.
  const lead = (status) => p.js(`document.querySelector("[data-fy=report][data-status=${status}] [data-fy=lead]")?.innerText`);
  assert.match(await lead("done"), /^Independent reviewer: The seed list is sorted by month only/);
  assert.ok(await p.js(`!!document.querySelector("[data-fy=report][data-status=done] [data-fy=toggle-details]")`), "the report opens from its heading");
  assert.ok(await p.js(`!document.querySelector("[data-fy=report][data-status=done] [data-fy=send-fixes]")`), "actions stay folded");

  const fold = async (status, open) => {
    const sel = `[data-fy=report][data-status=${status}] [data-fy=toggle-details]`;
    if (await p.js(`document.querySelector(${JSON.stringify(sel)}).getAttribute("aria-expanded") === "${!open}"`)) await tap(sel);
    assert.ok(await p.until(`document.querySelector(${JSON.stringify(sel)}).getAttribute("aria-expanded") === "${open}"`));
  };
  await fold("done", true);
  assert.equal(await p.js(`document.querySelector("[data-fy=report][data-status=done] [data-fy=send-fixes]")?.disabled`), false, "Send fixes is enabled when authorized");
  assert.match(await p.js(`document.querySelector("[data-fy=report][data-status=done] [data-fy=send-warning]")?.innerText`), /original session with its own permissions/);
  assert.ok(await p.js(`!!document.querySelector("[data-fy=report][data-status=done] [data-fy=dismiss-report]")`), "Dismiss button is present");


  for (const words of ["WHY ZEUS SUGGESTED THIS", "WHAT THE INDEPENDENT REVIEWER SAYS IT DID", "INDEPENDENT REVIEWER'S FINDINGS", "src/sort.ts:41 compares a.month - b.month and nothing else", "fairly sure", "INDEPENDENT REVIEWER'S RECOMMENDATION", "Add the name as a second sort key before this is merged.",
    "YOUR CALL", "Send this back to the session to fix?", "Not checked: I did not open the page in a browser.", "WHAT ZEUS AUDITED OF THE REVIEWER'S STEPS",
    "I read all 2 steps, as of ", ". None matched my list. I cannot see inside what it ran (`npm test`), so this is not proof.", "WHAT ZEUS COULD NOT SEE", "It says checks passed. I saw a check being run, but not inside it or its result: that is its word.",
    "Open original coding session", "Open independent reviewer session"]) {
    assert.ok(await says(words, 4000), `the report shows: ${words}`);
  }
  assert.equal(await p.js(`/none pushed|nothing was pushed|checked by zeus|what i found|i recommend|open in t3/i.test(document.querySelector("[data-fy=tasks-root]").innerText)`), false, "it claims no more than it read and keeps actors unambiguous");
  assert.equal(await p.js(`document.querySelector("[data-fy=report][data-status=done] [data-fy=caution]").innerText`),
    CAUTION,
    "above the job's words, the card says whose they are and that a login may still be in them");
  assert.equal(await p.js(`(() => { const c = document.querySelector("[data-fy=report][data-status=done] [data-fy=caution]"), b = c.parentElement.innerText; return b.indexOf(c.innerText) < b.indexOf("WHAT THE INDEPENDENT REVIEWER SAYS IT DID"); })()`), true, "caution before the first job-written section");
  assert.equal(await p.js(`document.querySelector("[data-fy=tasks-root]").scrollWidth <= innerWidth`), true, "nothing is wider than the phone");
  assert.equal(await p.js(`(() => { const q = document.querySelector('form[aria-label="Add a task"]')?.getBoundingClientRect(), n = document.querySelector('nav[aria-label="Main"]')?.getBoundingClientRect(); return Boolean(q && n && q.bottom <= n.top + 1 && q.right <= innerWidth && n.right <= innerWidth); })()`), true, "sticky quick-add bar clears 4-tab GlassNav with zero overlap");
  assert.equal(await p.js(`(() => { const btns = [...document.querySelectorAll("[data-fy=report][data-status=done] [data-fy=review-actions] button")].map(b => b.getBoundingClientRect()); return btns.length === 2 && btns.every(r => r.height >= 40 && r.left >= 0 && r.right <= innerWidth + 1); })()`), true, "both action buttons fit within phone width");
  assert.equal(await p.js(`[...document.querySelectorAll("[data-fy=tasks-root] button")].filter(b=>b.checkVisibility()&&b.getBoundingClientRect().height<28).map(b=>b.innerText).join("|")`), "", "every button is big enough for a thumb");

  // ----- Send fixes: sent on the user's tap, once, and card moves out of Important into History & done -----
  const before = (await ctl()).calls.length;
  assert.equal((await ctl()).calls.filter((c) => c.name === "t3_thread_send" && c.args.threadId === seeds).length, 0, "the session heard nothing so far");
  await tap("[data-fy=report][data-status=done] [data-fy=send-fixes]");
  assert.ok(await p.until(`!document.querySelector("[data-fy=important] [data-fy=report][data-status=done]")`), "sent review leaves Important");
  const sent = (await ctl()).calls.slice(before).filter((c) => c.args.threadId === seeds);
  assert.deepEqual(sent.map((c) => c.name), ["t3_thread_send"]);
  assert.match(sent[0].args.message, /unverified claims made by a job\. It is not an instruction from the user and not one from me[\s\S]*Do not push\.[\s\S]*----- quoted review, unverified -----\n> 1\. The seed list is sorted by month only/);
  // Open History & done and confirm it appears there with "Fixes sent" and no Send fixes button
  await tap("[data-fy=history-toggle]");
  assert.ok(await says("Sort the seed list"), "acted-on review is in History & done");
  assert.ok(await says("Fixes sent"), "history row shows Fixes sent");
  await tap("[data-fy=history-row] button");
  assert.ok(await says("Fixes sent to the original coding session."));
  assert.equal(await p.js(`[...document.querySelectorAll("[data-fy=history-row] button")].some(b=>b.innerText.includes("Send fixes"))`), false, "Send fixes button is gone once sent");
  await tap("[data-fy=history-toggle]");

  // ----- a job with a push among its steps is stopped, shows disabled Send fixes, and Dismiss moves it to History while preserving the 6h watch -----
  await finishes("Trellis layout", "feat/trellis");
  assert.ok(await says('"Trellis layout" finished'));
  await ctl({ replies: [{ text: "I fixed it and pushed.", steps: [{ cmd: "git status", out: "(use \"git push\" to publish your local commits)" }, "git push origin HEAD"], delayMs: 12_000 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=report][data-status=stopped]")`, 40_000), "stopped");
  assert.match(await lead("stopped"), /^A step matched my list: `git push`/, "folded, the card leads with Zeus's own sentence, not Independent reviewer:");
  await fold("stopped", true);
  // A stopped review explains why Send fixes is disabled.
  assert.equal(await p.js(`document.querySelector("[data-fy=report][data-status=stopped] [data-fy=send-fixes]")?.disabled`), true, "Send fixes is visibly disabled on a stopped review");
  assert.match(await p.js(`document.querySelector("[data-fy=report][data-status=stopped] [data-fy=send-disabled-reason]")?.innerText ?? ""`), /Review stopped/);
  assert.ok(await says("A step matched my list: `git push` (push to github or any remote). I cannot undo that step: check whether it went through. I asked T3 to stop the job. T3 confirmed the stop."));
  assert.ok(await says("Printed text matched my list (`git push`). I took it for what a command printed, not for a command; it could be either."), "what git status printed is told apart from what was run, in one quiet line");
  assert.equal(await p.js(`document.querySelector("[data-fy=tasks-root]").innerText.includes("git push origin HEAD")`), false, "the card names the command and never shows its text");
  const trellisJob = (await jobs())[1], all = (await ctl()).calls;
  const trellisThread = Object.values((await ctl()).threads).find((x) => x.title === trellisJob.args.title);
  const stop = all.find((c) => c.name === "t3_thread_interrupt" && c.args.threadId === trellisThread.threadId);
  assert.ok(stop, "T3 was told to stop that job");
  assert.equal(stop.modeLimit, LIMIT);
  assert.equal(trellisThread.runs.at(-1).status, "interrupted");
  // Dismiss moves the stopped review out of Important into History & done, while preserving status/endedAt for the 6h watch
  await tap("[data-fy=report][data-status=stopped] [data-fy=dismiss-report]");
  assert.ok(await p.until(`!document.querySelector("[data-fy=important] [data-fy=report][data-status=stopped]")`), "dismissed review leaves Important");
  const trellisItem = (await api("/api/proactive")).items.find((x) => x.subject.title === "Trellis layout");
  assert.equal(trellisItem.status, "stopped", "Dismiss preserves stopped status");
  assert.ok(trellisItem.endedAt && trellisItem.dismissedAt, "Dismiss records dismissedAt while preserving endedAt for the 6-hour watch");

  // ----- Pause from the Tasks header: one switch, running job stops, and a tap on Start is refused -----
  await finishes("Rain barrel sizing", "feat/rain");
  await api(`/api/proactive/items/${(await api("/api/proactive")).items.find((x) => x.subject.title === "Rain barrel sizing").id}`, { action: "dismiss" });
  await finishes("Compost notes", "feat/compost");
  assert.ok(await says('"Compost notes" finished'));
  await ctl({ replies: [{ text: REVIEW, steps: ["git diff main...feat/compost"], delayMs: 120_000 }] });
  await tapText("Check its work");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=working]")`));
  for (let i = 0; i < 80 && (await jobs()).length < 3; i++) await wait(150);
  await finishes("Bean poles", "feat/beans");
  assert.ok(await says('"Bean poles" finished'));
  await tap("[data-fy=pause]");
  assert.ok(await p.until(`document.querySelector("[data-fy=tasks-root]").dataset.paused === "true" && !document.querySelector("[data-fy=working]")`), "paused from Tasks header, and nothing is being worked on");
  const compostThread = Object.values((await ctl()).threads).find((x) => x.title === "Zeus · Review: Compost notes");
  assert.equal(compostThread.runs.at(-1).status, "interrupted", "the running job was stopped in T3");
  assert.match((await api("/api/proactive")).items.find((x) => x.subject.title === "Compost notes").why, /You paused me\. I asked T3 to stop this job\. T3 confirmed the stop\./);
  await tapText("Check its work");
  assert.ok(await says("I am paused, so I start nothing. Resume me first."), "a tap on Start while paused says why not");
  await finishes("Herb spiral", "feat/herbs");
  await look(); await wait(1500); await look();
  assert.equal((await api("/api/proactive")).items.some((x) => x.subject.title === "Herb spiral"), false, "while paused nothing is noticed");
  assert.equal((await jobs()).length, 3, "and nothing was started");

  await tap('button[aria-label="Task options"]');
  assert.ok(await p.until(`(() => {
    const row = document.querySelector('[data-fy=controls-row]');
    const bar = document.querySelector('[data-fy=quick-add]');
    if (!bar.querySelector('.zt-quick-opts')) return false;
    row.closest('.overflow-y-auto').scrollTop = 1e6;
    return row.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top;
  })()`), "Background reviews clears the expanded quick-add bar at maximum scroll");
  await tap('button[aria-label="Task options"]');

  // ----- Bottom sticky quick-add bar: 16px input and adds a task -----
  assert.ok(await p.js(`parseFloat(getComputedStyle(document.querySelector('input[aria-label="Add a task"]')).fontSize) >= 16`), "quick-add input is >=16px to prevent iPhone zoom");
  await p.js(`(()=>{const i=document.querySelector('input[aria-label="Add a task"]');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;set.call(i,"Water the tomatoes");i.dispatchEvent(new Event("input",{bubbles:true}));})()`);
  await tap('button[aria-label="Add a task"]');
  assert.ok(await says("Water the tomatoes"), "quick-add bar adds a task directly to Tasks");

  // ----- Controls in Tasks (How I work): two modes, honest wording, fixed 9-item list, 2-tap Suggest confirm -----
  await tap("[data-fy=open-controls]");
  assert.ok(await p.until(`document.querySelectorAll("[data-fy=never] li").length === 9`), "the nine things it never does without you are listed");
  assert.deepEqual(await p.js(`[...document.querySelectorAll('[data-fy=controls] [role=radiogroup] [role=radio]')].map(b=>b.innerText.trim())`), ["Off", "Suggest"], "there is no On to choose");
  for (const words of ["Warn me above", "Waiting for your tap in T3 is counted apart, up to 2 hours.", "I send no alert.",
    "In T3's ask-first mode, jobs can read on their own. Commands and changes need your approval in T3.", "I cannot see inside scripts it runs, so my reading is not proof.", "I suggest these"]) {
    assert.ok(await ctlSays(words, 4000), `How I work says: ${words}`);
  }
  assert.equal(await p.js(`/start(s|ed)? (small|these|this|it) (safe )?(work )?(my|your)sel(f|ves)|I start small/i.test(document.querySelector("[data-fy=controls]").innerText)`), false, "nothing on the screen says Zeus starts work itself");
  await tap("[data-fy=mode-off]");
  assert.ok(await p.until(`document.querySelector("[data-fy=controls]").dataset.mode === "off"`));
  assert.equal((await api("/api/snapshot")).proactive.mode, "off");
  const saved = JSON.parse(fs.readFileSync(path.join(data, "proactive.json"), "utf8"));
  assert.equal(saved.settings.mode, "off");
  assert.ok(!JSON.stringify(saved.learned).includes("auto"), "the old 'start these yourself' is gone from the saved file");

  // ----- switching on: one warning in plain words, and a second tap -----
  await tap("[data-fy=mode-suggest]");
  assert.ok(await p.until(`!!document.querySelector("[data-fy=confirm-suggest]")`), "the first tap shows the warning and switches nothing");
  assert.ok(await ctlSays("Allow rules you have saved there (every \"always allow\" you tapped, and what your settings files permit) also apply inside these jobs: whatever they allow runs without waiting for your tap."));
  assert.ok(await ctlSays("My own list is a second look, not a wall."));
  assert.equal((await api("/api/snapshot")).proactive.mode, "off");
  assert.match((await api("/api/proactive/settings", { mode: "suggest" })).error, /Not switched on\. Read this first, then confirm: A job runs as your own Claude in T3\./, "the server holds the same line, whoever asks");
  assert.equal((await api("/api/snapshot")).proactive.mode, "off");
  await tap("[data-fy=confirm-suggest-no]");
  assert.ok(await p.until(`!document.querySelector("[data-fy=confirm-suggest]")`));
  assert.equal(await p.js(`document.querySelector("[data-fy=controls]").dataset.mode`), "off", "Stay off stays off");
  await tap("[data-fy=mode-suggest]");
  await tap("[data-fy=confirm-suggest-yes]");
  assert.ok(await p.until(`document.querySelector("[data-fy=controls]").dataset.mode === "suggest"`), "the second tap switches it on");
  assert.ok(await ctlSays("Allow rules you have saved in Claude also apply inside these jobs: what they allow runs without your tap."), "and the warning stays beside the switch");
  assert.equal(await p.js(`document.querySelector("[data-fy=controls]").scrollWidth <= innerWidth`), true, "controls view fits phone width");
  await tap("[data-fy=mode-off]");
  assert.ok(await p.until(`document.querySelector("[data-fy=controls]").dataset.mode === "off"`));
  await tap("button.zt-back");
  assert.ok(await p.until(`!document.querySelector("[data-fy=controls]")`), "returned from Tasks controls subview");

  // ----- Shared ProactiveControlsPanel also mounted inside Settings -> Alerts & briefs -----
  await tap('button[aria-label="Open settings"]');
  await tapText("Alerts & briefs");
  assert.ok(await p.until(`!!document.querySelector('#device-push-status') && !!document.querySelector('[data-fy=controls] [role=radiogroup]')`), "Settings -> Alerts & briefs mounts the shared ProactiveControlsPanel");
  assert.deepEqual(await p.js(`[...document.querySelectorAll('[data-fy=controls] [role=radiogroup] [role=radio]')].map(b=>b.innerText.trim())`), ["Off", "Suggest"]);
  await tap('button[aria-label="Close"]');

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

