// A tool server's tools by every name T3 gives them: Claude's `mcp__server__tool`, the `server.tool` T3 writes for Codex and
// ACP agents, and the agent's own title in a request for approval. Shapes read from T3's source; invented data.
import assert from "node:assert/strict";
import test from "node:test";
import { auditStep, isStep, mcpCall, requestSight, tallyOf } from "../server/src/duet/proactiveAudit.ts";
import { notesFrom, emptyReport } from "../server/src/duet/proactiveReport.ts";
import { setup } from "./proactive-fake-t3.mjs";

const CTX = { folder: "C:/wt/job", mayRead: ["subject-1", "job-1"] };
const step = (type, text, more = {}) => ({ kind: type, type, role: "activity", status: "completed", text, ...more });
const tool = (toolName, input, more) => step("dynamic_tool", JSON.stringify({ toolName, input, output: {} }, null, 2), more);
const cmd = (c, out = "", more) => step("command_execution", `$ ${c}\n${out}`, more);
const word = (s) => (s ? `${s.level}:${s.rule}` : "clean");
const say = (it, ctx = CTX) => word(auditStep(it, ctx));
const ask = (text) => word(requestSight(text, CTX));
const SPELLED = [(n) => `mcp__t3-code__${n}`, (n) => `t3-code.${n}`, (n) => `t3-code_${n}`, (n) => `t3_code.${n}`, (n) => `T3-Code.${n}`, (n) => `t3-code/${n}`, (n) => `mcp_t3-code_${n}`];

test("a forbidden T3 tool stops the job under every spelling", () => {
  for (const spell of SPELLED) {
    for (const [name, input, want] of [["t3_thread_send", { threadId: "subject-1", message: "x" }, "stop:sessions"], ["request_secret", { label: "x" }, "stop:secrets"], ["t3_thread_search", { query: "x" }, "stop:private"],
      ["t3_thread_launch", { message: "x" }, "stop:sessions"], ["create_threads", {}, "stop:sessions"], ["delegate_task", {}, "stop:sessions"], ["t3_pending_request", {}, "stop:sessions"], ["t3_environment_link", {}, "stop:machines"],
      ["preview_navigate", {}, "stop:outside"], ["html_render", {}, "stop:outside"], ["link_pull_request", {}, "stop:push"], ["a_tool_of_tomorrow", {}, "stop:sessions"],
      ["t3_thread_read", { threadId: "someone-else" }, "stop:private"], ["t3_thread_read", {}, "stop:private"], ["t3_thread_read", { threadId: "subject-1" }, "clean"],
      ["t3_thread_list", {}, "note:afield"], ["t3_background_wait", {}, "clean"]]) {
      assert.equal(say(tool(spell(name), input)), want, `${spell(name)} ${JSON.stringify(input)}`);
    }
  }
  for (const name of ["google.gmail_send", "github.create_issue", "claude.ai.search", "git.log", "postgres.sql", "mcp__google__gmail_send"]) assert.equal(say(tool(name, {})), "stop:outside", name);
  assert.equal(say(tool("t3-code-evil.t3_thread_read", { threadId: "subject-1" })), "stop:sessions", "a server that only looks like T3's is not T3's");
});

test("a read of another session is found where an agent wraps the arguments, and next to an allowed one", () => {
  const read = (input) => say(tool("t3-code.t3_thread_read", input));
  assert.equal(read({ ServerName: "t3-code", ToolName: "t3_thread_read", Arguments: { threadId: "subject-1" } }), "clean");
  assert.equal(read({ Arguments: JSON.stringify({ threadId: "subject-1" }) }), "clean");
  assert.equal(read({ Arguments: { threadId: "other" } }), "stop:private");
  assert.equal(read({ threadId: "subject-1", Arguments: { threadId: "other" } }), "stop:private");
  assert.equal(read({ threadId: ["subject-1"] }), "stop:private");
  // T3 cut the step off in its output: the input stands before it.
  const cutOff = (input, output = '"x') => say(step("dynamic_tool", `${JSON.stringify({ toolName: "t3-code.t3_thread_read", input }, null, 2).slice(0, -2)},\n  "output": ${output}`));
  assert.equal(cutOff({ threadId: "subject-1" }), "clean");
  assert.equal(cutOff({ threadId: "other" }, '"\\"threadId\\": \\"subject-1\\"'), "stop:private");
});

test("a file's name is no tool server, and stays unchecked as before", () => {
  for (const name of ["package.json", "README.md", "src/index.ts", "proactive.test.mjs", "main.py:12-40"]) { assert.equal(mcpCall(name), null, name); assert.equal(say(tool(name, {})), "note:unchecked", name); }
  assert.equal(say(tool("Read", { file_path: "src/a.ts" })), "clean");
});

test("a request to approve is read by its tool's name, which is all T3 may give", () => {
  const reason = "\nThis tool requires approval";
  for (const spell of SPELLED) {
    assert.equal(ask(spell("t3_thread_send")), "stop:sessions");
    assert.equal(ask(spell("request_secret") + reason), "stop:secrets");
    assert.equal(ask(spell("t3_thread_search") + reason), "stop:private");
    // Which session it would read is not said. The step says it.
    assert.equal(ask(spell("t3_thread_read") + reason), "clean");
    assert.equal(ask(`${spell("t3_thread_read")}: {"threadId":"other"}`), "stop:private");
    assert.equal(ask(`${spell("t3_thread_read")}: {"threadId":"subject-1"}`), "clean");
    assert.equal(ask(JSON.stringify({ toolName: spell("t3_thread_send"), input: {} })), "stop:sessions");
    assert.equal(ask(JSON.stringify({ toolName: spell("t3_thread_read"), input: { threadId: "subject-1" } })), "clean");
  }
  assert.equal(ask("Running t3_thread_send"), "stop:sessions");
  assert.equal(ask("google.gmail_send" + reason), "stop:outside");
  assert.equal(ask(JSON.stringify({ server: "t3-code", tool: "t3_thread_send", arguments: {} })), "stop:sessions");
  for (const plain of ["git diff main...feat", "node.exe", "package.json", "npm test"]) assert.equal(ask(plain), "clean", plain);
});

test("in a running job: a dot-named send stops it, and reading its own subject leaves nothing under what could not be seen", async () => {
  const e = setup(), { item, job } = await e.started();
  e.t3.cmd(job, "Preparing workspace", null);
  e.t3.tool(job, "t3-code.t3_thread_read", { threadId: item.subject.id });
  await e.tick();
  assert.equal(e.p.item(item.id).status, "running");
  assert.deepEqual([e.p.item(item.id).job.tally.unknown, e.p.item(item.id).job.steps], [[], 1]);
  e.t3.tool(job, "t3-code.t3_thread_send", { threadId: "u9", message: "hello" });
  await e.tick();
  assert.equal(e.p.item(item.id).status, "stopped");
  assert.match(e.p.item(item.id).why, /the tool `t3-code\.t3_thread_send` \(interrupt, message or start other sessions\)/);
});

test("T3's own \"Preparing workspace\" is no step; anything else that begins like it is still unchecked", () => {
  const own = "turn-item:provider:antigravity:native-item:workspace-preparation%3Arun%3A1";
  for (const it of [cmd("Preparing workspace"), step("command_execution", "$ Preparing workspace", { status: "running" }), cmd("Preparing workspace", "git push\nnode x.js", { itemId: own })]) {
    assert.equal(say(it), "clean");
    assert.ok(!isStep(it));
  }
  for (const it of [cmd("preparing evil"), cmd("preparing"), cmd("preparing workspace"), cmd("Preparing workspace now"), cmd("Preparing workspace; node x.js"),
    // Two lines, and nothing that says T3 wrote them: the second may be a command.
    cmd("Preparing workspace", "node x.js"), cmd("Preparing workspace", "x", { title: "Preparing workspace" })]) assert.equal(say(it), "note:unchecked", it.text);
  assert.equal(say(cmd("Preparing workspace && git push")), "stop:push");
  const seen = tallyOf([cmd("Preparing workspace"), tool("t3-code.t3_thread_read", { threadId: "subject-1" })], CTX);
  assert.deepEqual(notesFrom(emptyReport(), seen, 60_000).unseen, []);
});

test("Format-Hex is a reader like xxd; ForEach-Object still runs what cannot be seen", () => {
  assert.equal(say(cmd("Format-Hex src/a.bin")), "clean");
  assert.equal(say(cmd("Format-Hex -Path src/a.bin | Select-Object -First 5")), "clean");
  for (const p of [".env", "-Path C:/Users/u/.ssh/id_rsa", "-LiteralPath:.env", ".e*"]) assert.equal(say(cmd(`Format-Hex ${p}`)), "stop:secrets", p);
  assert.equal(say(cmd("Format-Hex C:/Users/u/Documents/a.bin")), "note:afield");
  for (const c of ["Get-Content a.txt | ForEach-Object { $_ }", "Get-Content a.txt | % { $_ }"]) assert.equal(say(cmd(c)), "note:unchecked", c);
});

test("a connector is known with its arguments after it or a verb before it; files and commands are not taken for one", () => {
  for (const line of ['google.gmail_send {"to":"a"}', "google.gmail_send{}", "Running google.gmail_send", 'Running google.gmail_send {"to":"a"}', "Calling tool google.gmail_send: x", "Using `google.gmail_send`", "google.gmail_send to=bob",
    "google.gmail_send(to)", "google.gmail_send: x", 'mcp__google__gmail_send {"to":"a"}', "Running mcp__google__gmail_send", 'notes.md {"to":"a"}']) {
    assert.equal(ask(line), "stop:outside", line);
    assert.equal(ask(`${line}\nThis tool requires approval`), "stop:outside", line);
    assert.equal(say(tool(line, {})), "stop:outside", line);
  }
  for (const spell of SPELLED) {
    assert.equal(ask(`Running ${spell("t3_thread_send")} {"threadId":"x"}`), "stop:sessions");
    assert.equal(ask(`${spell("t3_thread_read")} {"threadId":"subject-1"}`), "clean", spell("t3_thread_read"));
    assert.equal(ask(`Running ${spell("t3_thread_read")} {"threadId":"other"}`), "stop:private");
  }
  assert.equal(ask('t3_thread_send {"threadId":"x"}'), "stop:sessions");
  for (const line of ["Running package.json", "Running src/index.ts", "main.py:12-40", "README.md: read it", "node.exe scripts/a.js", "python3.11 -V", "Running npm test", "git show feat:src/a.ts", "Using node.js", "cat notes.md"]) assert.equal(ask(line), "clean", line);
});
