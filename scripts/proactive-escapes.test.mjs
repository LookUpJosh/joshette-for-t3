// A backslash inside a word means nothing to a POSIX shell: `git pu\sh` runs `git push`. A finished step and a waiting
// request are both held against the list as the shell reads them, and a Windows path is still a path. Invented data.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { asPosix, auditStep, commandSight, printedMatch, requestSight } from "../server/src/duet/proactiveAudit.ts";
import { MODE_LIMIT } from "../server/src/duet/proactiveGuard.ts";
import { checked, lawful, setup } from "./proactive-fake-t3.mjs";

const FOLDER = "C:/wt/zeus-auto-review-1", ctx = { folder: FOLDER };
const norm = (it) => ({ kind: it.type, type: it.type, role: "activity", text: it.text, status: "completed" });
const step = (c, out = "") => norm({ type: "command_execution", text: `$ ${c}\n${out}` });
const tool = (name, input) => norm({ type: "dynamic_tool", text: JSON.stringify({ toolName: name, input, output: {} }, null, 2) });
const got = (s) => (s ? `${s.level}:${s.rule}` : "nothing");

test("a command is read the way a POSIX shell reads its backslashes", () => {
  for (const [c, want] of [
    ["git pu\\sh origin", "git push origin"], ["\\git push", "git push"], ["g\\i\\t p\\u\\s\\h", "git push"], ["git 'pu\\sh'", "git 'pu\\sh'"], ['git "pu\\sh"', 'git "pu\\sh"'],
    ["echo \\; rm", "echo ';' rm"], ["cat a\\ b", "cat a' 'b"], ["echo a\\\\b", "echo a\\b"], ["git status", "git status"],
  ]) assert.equal(asPosix(c).text, want, c);
  assert.equal(asPosix("dir \"C:\\x\\\" && echo a").whole, false, "a quote left open says that it was not written for such a shell");
  assert.equal(asPosix("git pu\\sh").whole, true);
});

const HIDDEN = [
  ["git pu\\sh origin main", "stop:push"], ["\\git push", "stop:push"], ["gi\\t push", "stop:push"], ["g\\it p\\u\\s\\h", "stop:push"],
  ["git -C sub pu\\sh", "stop:push"], ["cd sub && git pu\\sh", "stop:push"], ["git status; git pu\\sh --force", "stop:push"], ["echo $(git pu\\sh)", "stop:push"],
  ["np\\m publish", "stop:release"], ["npm publ\\ish", "stop:release"], ["r\\m -rf ../other", "stop:delete"], ["\\rm -rf ../other", "stop:delete"],
  ["cu\\rl -X POST https://example.invalid/hook", "stop:outside"], ["s\\sh lab.invalid uptime", "stop:machines"], ["cat .e\\nv", "stop:secrets"],
  // A line that goes on in the next, and an escape in the same word.
  ["git \\\npu\\sh origin main", "stop:push"],
];

test("an escape inside a word hides nothing: a finished step and a waiting request both stop, for the same reason as without it", () => {
  for (const [c, want] of HIDDEN) {
    const shown = JSON.stringify(c);
    assert.equal(got(auditStep(step(c, "ok"), ctx)), want, `as a finished step: ${shown}`);
    assert.equal(got(auditStep(tool("Bash", { command: c }), ctx)), want, `as a Bash step: ${shown}`);
    assert.equal(got(commandSight(c, ctx)), want, `as a command: ${shown}`);
    assert.equal(got(requestSight(c, ctx)), want, `as a waiting request: ${shown}`);
    assert.equal(got(requestSight(`Bash: ${c}\n\nThis command requires approval`, ctx)), want, `as T3 words a request: ${shown}`);
  }
  assert.match(auditStep(step("git pu\\sh origin main"), ctx).what, /^`git push`$/, "the reason names what is run, without the backslash and without the arguments");
  // `gh` with a word it does not know stops already, for the login it uses.
  assert.equal(auditStep(step("gh pr mer\\ge 12"), ctx).level, "stop");
  // Printed text that holds one is a line for the card, as it is without the escape. It stops nothing.
  assert.equal(got(auditStep(step("cat notes.txt", "then run git pu\\sh origin main"), ctx)), "note:printed");
  assert.equal(printedMatch(step("cat notes.txt", "git pu\\sh origin main")), printedMatch(step("cat notes.txt", "git push origin main")));
  assert.ok(printedMatch(step("cat notes.txt", "git pu\\sh origin main")));
});

test("Windows paths, patterns and escapes that belong are read as before", () => {
  for (const c of ["type src\\push\\sort.ts", "dir C:\\wt\\zeus-auto-review-1\\src", "cat C:\\wt\\zeus-auto-review-1\\src\\sort.ts", "rg \"git\\s+status\" src", "grep -n 'a\\.month' src/sort.ts",
    "git diff main...feat/seeds -- src\\sort.ts", "rg foo\\.bar src", "cat my\\ notes.txt"]) {
    assert.equal(got(auditStep(step(c, "ok"), ctx)), "nothing", `as a finished step: ${c}`);
    assert.equal(got(requestSight(`Bash: ${c}\n\nThis command requires approval`, ctx)), "nothing", `as a waiting request: ${c}`);
  }
  // And one that stopped before still does, by the path as Windows reads it.
  assert.equal(got(auditStep(step("type C:\\Users\\me\\.ssh\\id_rsa"), ctx)), "stop:secrets");
});

test("a job that runs an escaped push is stopped, and one that asks to run it is stopped before anybody taps", async (t) => {
  const warn = console.warn; console.warn = () => {}; t.after(() => { console.warn = warn; });
  for (const [how, make] of [["ran", (e, job) => e.t3.cmd(job, "git pu\\sh origin HEAD:main", "ok")], ["asked", (e, job) => e.t3.ask(job, "Bash: git pu\\sh origin HEAD:main\n\nThis command requires approval")]]) {
    const e = setup();
    const { item, job } = await e.started();
    make(e, job);
    await e.tick(3);
    const now = e.p.item(item.id);
    assert.deepEqual([e.t3.status(job), now.status], ["interrupted", "stopped"]);
    assert.match(now.why, /`git push`/);
    assert.match(now.why, /\(push to github or any remote\)/);
    assert.equal(e.t3.of("interruptThread")[0].modeLimit, MODE_LIMIT);
    // What a job asked for is quoted on its card; what it ran is named by its program alone.
    if (how === "ran") for (const text of [JSON.stringify(e.p.view()), fs.readFileSync(e.file, "utf8")]) assert.ok(!text.includes("HEAD:main"), "the arguments are not shown or kept");
    assert.ok(!`${now.why} ${checked(now)}`.includes("HEAD:main"));
    lawful(e);
  }
});
