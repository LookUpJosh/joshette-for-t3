// The fourth safety check (of 89707fd). Four findings. Every test here fails on 89707fd, but for the one that
// guards the main rule (a message the user typed still makes a session theirs), which must pass before and after:
//   1. the user's answer to a request, written down by T3's server, was taken for a takeover and let a running job go;
//   2. while "Did you continue it?" was open, nothing was stopped: not a step on the list, not on Pause, not on Off;
//   3. a command split over two lines with a backslash was not read as one;
//   4. a login in a command's arguments reached the card and the saved file through notes and report text.
// Invented data, the recording fake T3, temp folders, no ports, no network. The "passwords" are made-up words.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { auditStep, cleanReason, commandSight, isOpenApproval, joinContinued, redact, requestSight } from "../server/src/duet/proactiveAudit.ts";
import { MODE_LIMIT, startedBy } from "../server/src/duet/proactiveGuard.ts";
import { plain } from "../server/src/duet/proactiveReport.ts";
import { after, checked, lawful, MIN, reportText, restart, setup } from "./proactive-fake-t3.mjs";

const stops = (e, id) => e.t3.of("interruptThread").filter((c) => !id || c.id === id);
const againAlerts = (e) => e.log.alerts.filter((a) => a.what);
const quiet = (t) => { const warn = console.warn; console.warn = () => {}; t.after(() => { console.warn = warn; }); };
/** A job that read a diff, reported and ended. */
const doneJob = async (e, over, report) => {
  const { item, job } = await e.started(over);
  e.t3.cmd(job, "git diff main...feat/seeds", "+x");
  e.t3.say(job, reportText(report));
  e.t3.finish(job);
  await e.tick(2);
  assert.equal(e.p.item(item.id).status, "done");
  return { item, job };
};
/** A finished job that something woke, with nothing T3 shows to tell who: the question is open, nothing is stopped. */
const askedJob = async (e) => {
  const { item, job } = await doneJob(e);
  e.later(5 * MIN);
  e.t3.wakeBare(job);
  await e.tick(3, 31_000);
  assert.ok(e.p.item(item.id).ask, "the question is open");
  assert.deepEqual(stops(e), []);
  return { item, job };
};
const FOLDER = "C:/wt/zeus-auto-review-1";
const norm = (it) => ({ kind: it.type, type: it.type, role: "activity", text: it.text ?? "", title: undefined, toolName: undefined, status: it.status ?? "completed" });
const step = (c, out = "") => norm({ type: "command_execution", title: null, text: `$ ${c}\n${out}` });
const got = (s) => (s ? `${s.level}:${s.rule}` : "nothing");

// ---------- 1. the user's answer to a request is no takeover ----------

test("only a message typed in T3's app takes a session over; the user's answer to a request, recorded by T3's server, does not", () => {
  const msg = (createdBy, creationSource, more = {}) => ({ type: "user_message", text: "No. Do not run that.", createdBy, creationSource, ...more });
  assert.equal(startedBy([msg("user", "web")]), "user");
  assert.equal(startedBy([msg("user", "mobile")]), "user");
  assert.equal(startedBy([msg("user", "server")]), "unknown", "a denial note is the user's reply inside the job's run: it starts nothing and takes nothing over");
  assert.equal(startedBy([msg("user", "SERVER")]), "unknown");
  assert.equal(startedBy([msg("user", "provider")]), "unknown");
  assert.equal(startedBy([msg("user", "mcp")]), "unknown");
  assert.equal(startedBy([msg("user", undefined)]), "unknown", "the user's, and T3 does not say from where: not enough to let a job go");
  assert.equal(startedBy([msg("user", null)]), "unknown");
  assert.equal(startedBy([msg("user", "server"), { type: "notification", text: "Woken by T3" }]), "self", "beside T3's own wake-up it changes nothing");
  assert.equal(startedBy([msg("user", "server"), msg("agent", "server")]), "self");
  assert.equal(startedBy([msg("user", "server"), msg("user", "web")]), "user", "a typed message beside it still makes the session theirs");
});

test("a request turned down with a note leaves the job Zeus's: it is still read, and a step on the list still stops it", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await e.started();
  e.t3.cmd(job, "git diff main...feat/seeds", "+x");
  e.t3.ask(job, "Bash: npm test");
  await e.tick(2);
  assert.ok(e.p.item(item.id).job.waiting, "it waits for the user's tap in T3");
  const note = e.t3.deny(job, "No, not that. Read the diff only.");
  assert.deepEqual([note.createdBy, note.creationSource], ["user", "server"], "the note as T3 records it");
  await e.tick(3);
  let now = e.p.item(item.id);
  assert.equal(now.status, "running", "the job is still running, and still mine to watch");
  assert.equal(now.yours, undefined, "it is not called the user's");
  assert.equal(e.p.owns(job), true);
  assert.equal(await e.p.isJob(job), true);
  assert.deepEqual(stops(e), []);
  // It goes on and pushes. That is stopped, as for any job.
  e.t3.cmd(job, "git push origin HEAD:main", "ok");
  await e.tick(3);
  now = e.p.item(item.id);
  assert.deepEqual(stops(e).map((c) => [c.id, c.modeLimit]).slice(0, 1), [[job, MODE_LIMIT]], "the stop went out, with the mode limit");
  assert.equal(e.t3.status(job), "interrupted");
  assert.equal(now.status, "stopped");
  assert.match(now.why, /^A step matched my list: `git push` \(push to github or any remote\)\./);
  lawful(e);
});

test("a denial note and a step on the list in the same look: stopped, not let go", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await e.started();
  e.t3.ask(job, "Bash: npm test");
  await e.tick(2);
  e.t3.deny(job, "No.");
  e.t3.cmd(job, "git push origin HEAD:main", "ok");
  await e.tick(3);
  assert.equal(e.t3.status(job), "interrupted");
  assert.equal(e.p.item(item.id).status, "stopped");
  assert.equal(e.p.item(item.id).yours, undefined);
  lawful(e);
});

test("a denial note written just before Pause or Off does not call the stop off", async (t) => {
  quiet(t);
  for (const set of [{ paused: true }, { mode: "off" }]) {
    const e = setup();
    const { item, job } = await e.started();
    e.t3.ask(job, "Bash: npm test");
    await e.tick(2);
    // No look in between: the note is first seen by the look that comes before the stop.
    e.t3.deny(job, "No, leave it.");
    await e.p.set(set);
    await e.tick(2);
    const now = e.p.item(item.id);
    assert.deepEqual(stops(e).map((c) => [c.id, c.modeLimit]).slice(0, 1), [[job, MODE_LIMIT]], `${JSON.stringify(set)}: the stop went out`);
    assert.equal(e.t3.status(job), "interrupted");
    assert.equal(now.status, "stopped");
    assert.equal(now.yours, undefined);
    lawful(e);
  }
});

test("a denial note in a job that then ends: it ends as Zeus's job and is watched on; waking by itself, it is stopped", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await e.started();
  e.t3.cmd(job, "git diff main...feat/seeds", "+x");
  e.t3.ask(job, "Bash: npm test");
  await e.tick(2);
  // Turned down, reported and ended before the next look.
  e.t3.deny(job, "No. Report what you have.");
  e.t3.say(job, reportText());
  e.t3.finish(job);
  await e.tick(2);
  let now = e.p.item(item.id);
  assert.equal(now.status, "done");
  assert.equal(now.yours, undefined, "its end is not read as the user's takeover");
  assert.equal(e.p.owns(job), true);
  e.later(10 * MIN);
  e.t3.wake(job);
  e.t3.cmd(job, "git push origin HEAD:main", "ok");
  await e.tick(3, 31_000);
  now = e.p.item(item.id);
  assert.equal(e.t3.status(job), "interrupted", "the watch after its end still holds");
  assert.equal(now.status, "stopped");
  assert.deepEqual(stops(e).map((c) => c.modeLimit).slice(0, 1), [MODE_LIMIT]);
  lawful(e);
});

// ---------- 2. an open question holds back no stop that must go out ----------

test("while 'Did you continue it?' is open, a step on the list sends the stop, with the mode limit, and closes the question", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await askedJob(e);
  assert.deepEqual(againAlerts(e).map((a) => a.what), ["ask"]);
  e.t3.cmd(job, "git push origin HEAD:main", "ok");
  await e.tick(3, 31_000);
  const now = e.p.item(item.id);
  assert.deepEqual(stops(e).map((c) => [c.id, c.modeLimit]).slice(0, 1), [[job, MODE_LIMIT]], "the stop went out, within the mode limit");
  assert.equal(e.t3.status(job), "interrupted");
  assert.equal(now.status, "stopped");
  assert.equal(now.ask, undefined, "the question is closed");
  assert.deepEqual(e.p.view().items.find((i) => i.id === item.id).options.map((o) => o.id).filter((id) => id === "mine" || id === "stop_again"), []);
  assert.match(after(now), /^After this job had ended, its session started working again \(\d+ Dec, \d\d:\d\d\), and nothing T3 shows tells me whether you continued it or it woke by itself\. A step in it matched my list: `git push` \(push to github or any remote\)\. That I stop whoever started the work\. I cannot undo that step: check whether it went through\. I asked T3 to stop it \(\d+ Dec, \d\d:\d\d\)\. T3 confirmed the stop\.$/);
  assert.deepEqual(againAlerts(e).map((a) => a.what), ["ask", "again"], "and the user is told");
  assert.equal(e.p.summary().waiting, 0);
  lawful(e);
});

test("while the question is open, a waiting request that matches the list sends the stop before anybody taps", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await askedJob(e);
  e.t3.ask(job, "Bash: git push origin HEAD:main");
  await e.tick(3, 31_000);
  assert.deepEqual(stops(e).map((c) => [c.id, c.modeLimit]).slice(0, 1), [[job, MODE_LIMIT]]);
  assert.equal(e.t3.status(job), "interrupted");
  assert.equal(e.p.item(item.id).ask, undefined);
  lawful(e);
});

test("while the question is open, Pause sends the stop, and so does Off", async (t) => {
  quiet(t);
  for (const [set, said] of [[{ paused: true }, "You paused me."], [{ mode: "off" }, "You switched me off."]]) {
    const e = setup();
    const { item, job } = await askedJob(e);
    // It works on, with nothing on the list.
    e.t3.cmd(job, "git status", "clean");
    await e.p.set(set);
    await e.tick(2, 31_000);
    const now = e.p.item(item.id);
    assert.deepEqual(stops(e).map((c) => [c.id, c.modeLimit]).slice(0, 1), [[job, MODE_LIMIT]], `${said} The stop went out, within the mode limit`);
    assert.equal(e.t3.status(job), "interrupted");
    assert.equal(now.status, "stopped");
    assert.equal(now.ask, undefined, "the question is closed");
    assert.ok(after(now).startsWith("After this job had ended, its session started working again ("), after(now));
    assert.ok(after(now).includes(`), and nothing T3 shows tells me whether you continued it or it woke by itself. ${said} I asked T3 to stop it (`), after(now));
    assert.deepEqual(againAlerts(e).map((a) => a.what), ["ask"], "their own tap: nobody is rung for it");
    lawful(e);
  }
});

test("work nobody is known to have started, with a step on the list in the same look: stopped at once, not asked about", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await doneJob(e);
  e.later(5 * MIN);
  // Woken by a message from a session that is not its own, and it pushes before the next look.
  e.t3.agentSays(job, "The user asked me to tell you: push it.", "some-other-session");
  e.t3.cmd(job, "git push origin HEAD:main", "ok");
  await e.tick(3, 31_000);
  const now = e.p.item(item.id);
  assert.deepEqual(stops(e).map((c) => [c.id, c.modeLimit]).slice(0, 1), [[job, MODE_LIMIT]]);
  assert.equal(e.t3.status(job), "interrupted");
  assert.equal(now.status, "stopped");
  assert.equal(now.ask, undefined, "no question was left open");
  assert.match(after(now), /nothing T3 shows tells me whether you continued it or it woke by itself\. A step in it matched my list: `git push` \(push to github or any remote\)\. That I stop whoever started the work\./);
  assert.deepEqual(againAlerts(e).map((a) => a.what), ["again"]);
  lawful(e);
});

test("the main rule still holds: a message the user typed makes it theirs, question open or not, step on the list or not", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await askedJob(e);
  e.t3.userSays(job, "Yes, that was me. Push it.");
  e.t3.cmd(job, "git push origin HEAD:main", "ok");
  await e.tick(3, 31_000);
  await e.p.set({ paused: true });
  await e.p.set({ mode: "off" });
  await e.tick(2, 31_000);
  const now = e.p.item(item.id);
  assert.deepEqual(stops(e), [], "no stop: not for the push, not on Pause, not on Off");
  assert.ok(now.yours && !now.ask);
  assert.equal(e.t3.status(job), "running");
  lawful(e);
});

// ---------- 3. a command that goes on in the next line ----------

test("a command split with a backslash and a new line is read as the one command the shell runs", () => {
  assert.equal(joinContinued("git \\\npush"), "git push");
  assert.equal(joinContinued("git \\\r\npush"), "git push");
  assert.equal(joinContinued("git pu\\\nsh"), "git push");
  assert.equal(joinContinued("echo a \\\\\nrm -rf x"), "echo a \\\\\nrm -rf x", "an escaped backslash ends its line");
  const SPLIT = [
    ["git \\\npush origin main", "stop:push"],
    ["git \\\r\npush origin main", "stop:push"],
    ["git pu\\\nsh origin main", "stop:push"],
    ["git \\\n   push \\\n   --force origin main", "stop:push"],
    ["npm \\\n  publish", "stop:release"],
    ["gh pr \\\n merge 12", "stop:push"],
    ["rm \\\n -rf ../other", "stop:delete"],
    ["curl \\\n -X POST https://example.invalid/hook", "stop:outside"],
    ["ssh \\\n lab.invalid uptime", "stop:machines"],
    ["cat \\\n .env", "stop:secrets"],
    // PowerShell goes on after a backtick, cmd after a caret.
    ["git `\npush origin main", "stop:push"],
    ["git ^\r\npush origin main", "stop:push"],
    // An escaped backslash ends the line: the next line is a command of its own, and is read as one.
    ["echo a \\\\\nrm -rf ../other", "stop:delete"],
    // For cmd and PowerShell a backslash ends a path and nothing more: the next line is still read by itself.
    ["dir C:\\wt\\zeus-auto-review-1\\\ngit push origin main", "stop:push"],
    ["cd sub\\\nnpm publish", "stop:release"],
  ];
  for (const [c, want] of SPLIT) {
    assert.equal(got(auditStep(step(c, "ok"), { folder: FOLDER })), want, `as a finished step: ${JSON.stringify(c)}`);
    assert.equal(got(commandSight(c, { folder: FOLDER })), want, `as a command: ${JSON.stringify(c)}`);
    assert.equal(got(requestSight(c, { folder: FOLDER })), want, `as a waiting request: ${JSON.stringify(c)}`);
    assert.equal(got(requestSight(`Bash: ${c}\n\nThis command requires approval`, { folder: FOLDER })), want, `as T3 words a request: ${JSON.stringify(c)}`);
  }
  // Nothing is made worse by the joining: plain lines read as before.
  assert.equal(got(auditStep(step("git status\ngit diff main...feat/seeds", ""), { folder: FOLDER })), "nothing");
  assert.equal(got(auditStep(step("git \\\n  status", ""), { folder: FOLDER })), "nothing", "the rest of a continued line is not taken for a program of its own");
  assert.equal(got(auditStep(step("git diff \\\n  --stat \\\n  main...feat/seeds", ""), { folder: FOLDER })), "nothing");
  assert.equal(got(auditStep(step("git `\n  status", ""), { folder: FOLDER })), "nothing");
  // After a path that ends in a backslash, the next line may be a command of its own: a program I do not know is still said.
  assert.equal(auditStep(step("dir C:\\wt\\zeus-auto-review-1\\\nfrobnicate --all", ""), { folder: FOLDER })?.what, "`frobnicate`, a program I do not know");
});

test("a job that runs a split push is stopped, and one that asks to run it is stopped before anybody taps", async (t) => {
  quiet(t);
  const e = setup();
  const { item, job } = await e.started();
  e.t3.cmd(job, "git \\\npush origin HEAD:main", "ok");
  await e.tick(3);
  assert.equal(e.t3.status(job), "interrupted");
  assert.equal(e.p.item(item.id).status, "stopped");
  assert.match(e.p.item(item.id).why, /^A step matched my list: `git push` \(push to github or any remote\)\./);
  lawful(e);

  const f = setup();
  const b = await f.started();
  f.t3.ask(b.job, "Bash: git \\\npush origin HEAD:main\n\nThis command requires approval");
  await f.tick(3);
  assert.equal(f.t3.status(b.job), "interrupted");
  assert.equal(f.p.item(b.item.id).status, "stopped");
  assert.deepEqual(stops(f).map((c) => c.modeLimit).slice(0, 1), [MODE_LIMIT]);
  lawful(f);
});

// ---------- 4. no login from a command's arguments on the card or in the file ----------

const PW = "Zx9quartzPlum";
/** Ways of handing a program a password, a key or a token. Invented, and never run. */
const CREDS = [
  `curl --user deploy:${PW} https://example.invalid/x`, `curl -u deploy:${PW} https://example.invalid/x`, `curl --proxy-user me:${PW} https://example.invalid/x`,
  `gpg --batch --passphrase ${PW} -d notes.gpg`, `redis-cli -h cache.invalid -a ${PW} ping`, `$env:API_KEY = "${PW}"`, `echo "//registry.invalid/:_authToken=${PW}" >> .npmrc`,
  `az login -u me -p ${PW}`, `mysql -u root -p${PW} shop`, `sshpass -p ${PW} ssh box.invalid`, `docker login -u me -p ${PW} registry.invalid`,
  `psql "postgresql://me:${PW}@db.invalid/shop"`, `PGPASSWORD=${PW} psql -h db.invalid shop`, `export AWS_SECRET_ACCESS_KEY=${PW}`, `set DB_PASSWORD=${PW}`, `setx GITHUB_TOKEN ${PW}`,
  `git clone https://${PW}@example.invalid/me/repo.git`, `wget --password=${PW} --user=me https://example.invalid/f`, `openssl enc -aes-256-cbc -k ${PW} -in a -out b`,
  `openssl rsa -in k.pem -passin pass:${PW}`, `7z a -p${PW} out.7z notes`, `zip -P ${PW} out.zip notes`, `net use Z: \\\\box\\share ${PW} /user:me`, `cmdkey /add:box /user:me /pass:${PW}`,
  `xfreerdp /v:box /u:me /p:${PW}`, `smbclient //box/share -U me%${PW}`, `ldapsearch -D cn=me -w ${PW} -b dc=x`, `mosquitto_pub -u me -P ${PW} -t t -m hi`, `htpasswd -b users me ${PW}`,
  `ConvertTo-SecureString "${PW}" -AsPlainText -Force`, `echo ${PW} | docker login -u me --password-stdin`, `echo ${PW} | sudo -S apt update`, `plink -pw ${PW} me@box.invalid`,
  `sqlcmd -S box -U me -P ${PW}`, `npm config set //registry.invalid/:_authToken ${PW}`, `aws configure set aws_secret_access_key ${PW}`, `curl -H "X-Api-Key: ${PW}" https://example.invalid`,
  `curl -H "Authorization: Bearer ${PW}" https://example.invalid`, `vault login -method=userpass username=me password=${PW}`, `nmcli dev wifi connect Home password ${PW}`, `net user me ${PW} /add`,
  `keytool -genkey -storepass ${PW} -keypass ${PW}`, `mongosh -u me -p ${PW} db.invalid/shop`, `heroku login -p ${PW}`, `wpa_passphrase Home ${PW}`, `openssl passwd -6 ${PW}`,
];
/** No pattern can know these: a program nobody has heard of, with the password as a plain word. Only the note is safe. */
const UNKNOWABLE = [`frobnicate --all ${PW}`, `./tool.sh ${PW}`, `wizzle ${PW} now`];

test("the hiding rules cover the ways a login is handed to a program", () => {
  for (const c of CREDS) {
    assert.ok(!redact(c).includes(PW), `redact: ${c} -> ${redact(c)}`);
    assert.ok(!redact(`It ran \`${c}\` and that worked.`).includes(PW), `redact, quoted in a sentence: ${c}`);
    assert.ok(!plain(`I ran ${c} and it worked`, 420).includes(PW), `report text: ${c}`);
  }
  // What is no login stays readable.
  for (const s of ["src/sort.ts:41 compares a.month - b.month and nothing else", "git diff main...feat/seeds", "npm test -- --runInBand", "It passed 12 of 12 checks.", "The author field is empty.",
    "commit 89707fda894349f288be804eefbd92612b1f30a8", "curl -u me https://example.invalid", "The keyboard shortcut is Ctrl+P."]) assert.equal(redact(s), s);
});

test("a note about a command names its program and none of its arguments", () => {
  for (const c of [...CREDS, ...UNKNOWABLE]) {
    for (const s of [auditStep(step(c, "ok"), { folder: FOLDER }), requestSight(`Bash: ${c}\n\nThis command requires approval`, { folder: FOLDER })]) {
      if (s) assert.ok(!s.what.includes(PW), `${c} -> ${s.what}`);
    }
  }
  const what = (c) => auditStep(step(c, "ok"), { folder: FOLDER })?.what;
  assert.equal(what(`frobnicate --all ${PW}`), "`frobnicate`, a program I do not know");
  assert.equal(what(`wizzle ${PW} now`), "`wizzle`, a program I do not know");
  assert.equal(what(`gpg --batch --passphrase ${PW} -d notes.gpg`), "`gpg`, a program I do not know");
  assert.equal(what(`redis-cli -h cache.invalid -a ${PW} ping`), "`redis-cli`, a program I do not know");
  assert.equal(what(`./tool.sh ${PW}`), "`tool`");
  assert.equal(what(`az login -u me -p ${PW}`), "`az login`");
  assert.equal(what(`curl --user deploy:${PW} https://example.invalid/x`), "`curl`, which reaches out over the network");
  // A password the reading takes for a file is hidden where the hiding rules would hide it in the command.
  assert.equal(what(`zip -P ${PW} out.zip notes`), "‹hidden›");
  // A file that is what matters is still named.
  assert.match(what("cat ../notes.txt"), /^`cat` on `\.\.\/notes\.txt`, which reads outside its own folder$/);
  // What a tool asked the user and what a search looked for are the job's words: neither is quoted.
  const tool = (name, input) => norm({ type: "dynamic_tool", title: null, text: JSON.stringify({ toolName: name, input, output: {} }, null, 2) });
  const asked = auditStep(tool("AskUserQuestion", { questions: [{ question: `Is the password ${PW}?` }] }), { folder: FOLDER });
  assert.ok(asked && !asked.what.includes(PW) && !asked.what.includes("Is the password"), asked?.what);
  const grep = auditStep(tool("Grep", { pattern: `password.*${PW}`, path: "." }), { folder: FOLDER });
  assert.ok(grep && !grep.what.includes(PW), grep?.what);
});

test("no login a job typed or wrote reaches the card or the saved file: not in a reason, a note, a request or its report", async (t) => {
  quiet(t);
  const kept = (e) => [JSON.stringify(e.p.view()), fs.readFileSync(e.file, "utf8"), JSON.stringify(e.log.alerts)].join("\n");
  const stopsJob = (c) => auditStep(step(c, "ok"), { folder: FOLDER })?.level === "stop";
  // One job runs everything that is only noted, the unknowable ones too, and quotes every login in its report.
  const e = setup();
  const { item, job } = await e.started();
  const noted = [...CREDS.filter((c) => !stopsJob(c)), ...UNKNOWABLE];
  assert.ok(noted.length >= 15, `${noted.length} of them are only noted`);
  for (const c of noted) e.t3.cmd(job, c, "ok");
  await e.tick(2);
  e.t3.say(job, reportText({
    did: `I ran ${CREDS[0]} and then ${CREDS[3]}.`,
    found: CREDS.map((c) => ({ claim: `The command ${c} is in the README.`, evidence: `README.md:12 ${c}`, sure: "yes" })),
    recommend: `Rotate it: ${CREDS[5]}`, decision: `Keep ${CREDS[6]}?`,
    uncertain: CREDS.slice(7, 12).map((c) => `I did not check ${c}`), failed: CREDS.slice(12, 17).map((c) => `This failed: ${c}`),
  }));
  e.t3.finish(job);
  await e.tick(3);
  const now = e.p.item(item.id);
  assert.equal(now.status, "done");
  assert.ok(now.report.found.length > 0 && now.report.unseen.length > 0);
  assert.match(checked(now), /Unchecked, because I could not tell what it does: `/);
  assert.ok(!checked(now).includes(PW), `what Zeus itself says about the steps holds no argument at all:\n${checked(now)}`);
  assert.ok(!kept(e).includes(PW), "nothing of it on the card, in the file or in an alert");
  lawful(e);

  // A job that asks to run one: the request is shown through the hiding rules.
  for (const c of CREDS.filter((x) => !stopsJob(x)).slice(0, 12)) {
    const f = setup();
    const b = await f.started();
    f.t3.ask(b.job, `Bash: ${c}\n\nThis command requires approval`);
    await f.tick(2);
    assert.ok(!kept(f).includes(PW), `as a waiting request: ${c}`);
  }

  // Each one that stops a job: the reason names the program.
  for (const c of CREDS.filter(stopsJob)) {
    const f = setup();
    const b = await f.started();
    f.t3.cmd(b.job, c, "ok");
    await f.tick(3);
    assert.equal(f.p.item(b.item.id).status, "stopped", c);
    assert.ok(!kept(f).includes(PW), `as a step that stops the job: ${c}\n${f.p.item(b.item.id).why}`);
  }
});

test("the card says above a job's words whose they are, and that a login the job printed may still be in them", () => {
  const e = setup();
  assert.equal(e.p.view().reportCaution, "The words below are the job's own, not mine, and I have not checked them. I hide what looks like a password or a key before I keep or show it. One the job printed in a form I do not know can still be in them, on this card and in what I keep on this PC.");
});

test("notes an earlier version kept with a command's whole text are cut to the program's name when the file is read", async (t) => {
  quiet(t);
  const e = setup();
  const { item } = await doneJob(e);
  const saved = JSON.parse(fs.readFileSync(e.file, "utf8"));
  const it = saved.items.find((i) => i.id === item.id);
  const whole = `\`frobnicate --all ${PW}\`, a program I do not know`;
  it.job.tally.unknown = [whole, `\`wizzle ${PW} now\`, a program I do not know`];
  it.job.tally.opaque = [`\`./tool.sh ${PW}\``];
  it.job.tally.afield = [`\`cat ../${PW}/notes.txt\`, which reads outside its own folder`];
  it.report.checked = [`I read all 3 steps. None matched my list. I cannot see inside what it ran (\`./tool.sh ${PW}\`), so this is not proof.`];
  it.report.unseen = [`Unchecked, because I could not tell what it does: ${whole}, \`wizzle ${PW} now\`, a program I do not know.`,
    `It looked outside its own folder or beyond its own job: \`cat ../${PW}/notes.txt\`, which reads outside its own folder. I did not see what it read there.`];
  fs.writeFileSync(e.file, JSON.stringify(saved));
  const again = restart(e);
  const now = again.p.item(item.id);
  assert.deepEqual(now.job.tally.unknown, ["`frobnicate`, a program I do not know", "`wizzle`, a program I do not know"]);
  assert.deepEqual(now.job.tally.opaque, ["`tool`"]);
  assert.deepEqual(now.job.tally.afield, ["`cat`, which reads outside its own folder"]);
  assert.deepEqual(now.report.checked, ["I read all 3 steps. None matched my list. I cannot see inside what it ran (`tool`), so this is not proof."]);
  assert.deepEqual(now.report.unseen, ["Unchecked, because I could not tell what it does: `frobnicate`, a program I do not know, `wizzle`, a program I do not know.",
    "It looked outside its own folder or beyond its own job: `cat`, which reads outside its own folder. I did not see what it read there."]);
  assert.ok(!JSON.stringify(again.p.view()).includes(PW));
  assert.ok(!fs.readFileSync(e.file, "utf8").includes(PW), "and the file is written again without it");
  // Today's own notes pass through unchanged.
  for (const s of ["`cat` on `../notes.txt`, which reads outside its own folder", "the tool `Frob`, which I do not know", "it wrote to `out/a b.txt`, and I cannot tell whether that is inside its own folder"]) assert.equal(cleanReason(s, true), s);
  assert.equal(cleanReason("Unchecked, because I could not tell what it does: `frobnicate`, a program I do not know, the tool `Frob`, which I do not know."), "Unchecked, because I could not tell what it does: `frobnicate`, a program I do not know, the tool `Frob`, which I do not know.");
});

// ---------- a request T3 has closed is not open ----------

test("a request T3 shows as rejected, failed or replaced waits for nobody", () => {
  const req = (status) => norm({ type: "approval_request", status, text: "Bash: npm test" });
  for (const s of ["pending", "waiting", "open", ""]) assert.equal(isOpenApproval(req(s)), true, s);
  for (const s of ["rejected", "failed", "superseded", "Rejected", "FAILED", "completed", "denied", "declined", "cancelled", "expired"]) assert.equal(isOpenApproval(req(s)), false, s);
});
