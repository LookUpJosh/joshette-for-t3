// A Zeus to try things on: a fake T3, its own port and an empty data folder. It never touches the live Zeus or the real T3.
//   node scripts/bench/zeus.mjs <folder> [zeusPort] [fakeT3Port]      (build into dist/ first; the folder is made if needed)
// The fake T3 is steered over HTTP, POST http://127.0.0.1:<fakeT3Port>/ctl with JSON:
//   {"replies":[{"text":"...","delayMs":3000,"steps":["git status"],"status":"completed|failed","ghost":true}]}  the next replies, in order
//       a step is a command (a string, or {"cmd":"npm test","out":"ok"}), {"tool":"Read","input":{...}}, {"file":"src/a.ts"}, {"search":["words"]},
//       or {"ask":"Bash: npm test"}: a request that waits for the user, as in T3's ask-first mode. Steps come out in the shapes the real T3 gives.
//   {"approve":{"threadId":"..."}} / {"deny":{"threadId":"..."}}   answers what a session is waiting for
//   {"helper":{"parentThreadId":"...","title":"...","steps":[...]}}   a helper session under another one: no run, "idle" for good, as on the real T3
//       with "status":"running|completed" it is a delegated task instead, which has a run; with "fork":true it is a copy somebody made, labelled "fork"
//   {"userSays":{"threadId":"...","text":"...","steps":[...],"open":true}}   the user types in a session in T3's app, which starts a run ("open" leaves it running)
//   {"delayMs":800}      how long replies without their own delay take
//   {"down":true}        T3 stops answering; {"down":false} brings it back
//   {"refuseSend":"why"} T3 turns messages down; null accepts them again
//   {"wake":{"threadId":"...","text":"..."}}   a run T3 starts by itself, as when a background command ends; "bare":true leaves out T3's notice, "open":true leaves it running
//   {"session":{"title":"...","status":"running|completed|failed","texts":["..."]}}   makes or changes a project session
//       also "branch", "pullRequests":[{"number":7,"checksState":"failing"}], "steps":["npm test"], "agoMs" (how long ago it last changed)
// Like the real T3 it keeps a session's runtime mode, refuses a call that carries a T3-Mode-Limit header narrower than the
// session it would start, steer or stop, and answers a launch whose clientRequestId it has seen with the session it already made.
//   {"question":{"threadId":"...","question":"...","options":["A","B"]}}
//   {"restart":true}     kills Zeus hard and starts it again; {"stop":true} / {"start":true} do one half
// GET /ctl gives everything T3 holds, and every message Zeus sent.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.resolve(process.argv[2] ?? "bench-data");
const zeusPort = Number(process.argv[3] ?? 4410), t3Port = Number(process.argv[4] ?? 4411);
if (zeusPort === 4310 || dir.includes(".duet-data")) throw new Error("That is the live Zeus.");
const now = () => new Date().toISOString();
const S = { threads: {}, replies: [], delayMs: 800, down: false, refuseSend: null, calls: [], scheduled: [], requests: {} };
const model = { instanceId: "claudeAgent", provider: "claudeAgent", model: "claude-opus-5-6" };
// Each project folder gets the two files of a repository that say which branch is its default. Nothing is ever run in them.
const projects = [{ id: "proj-garden", title: "Garden planner", workspaceRoot: path.join(dir, "work", "garden") }, { id: "proj-site", title: "Recipe site", workspaceRoot: path.join(dir, "work", "recipes") }];
const RANK = { "approval-required": 0, "auto-accept-edits": 1, auto: 2, "full-access": 3 };
/** The mode limit of the call being answered, from its T3-Mode-Limit header. */
let limit = null;
const aboveLimit = (mode) => limit !== null && RANK[mode ?? "full-access"] > RANK[limit];

const newThread = (more = {}) => {
  const id = more.threadId ?? `fake-${crypto.randomUUID()}`;
  return (S.threads[id] = { threadId: id, projectId: null, title: "Untitled", createdAt: now(), updatedAt: now(), modelSelection: { ...model }, items: [], runs: [], ...more });
};
const add = (t, run, item) => {
  t.items.push({ position: t.items.length, itemId: `item-${crypto.randomUUID()}`, runId: run.runId, status: "completed", createdAt: now(), updatedAt: now(), ...item });
  t.updatedAt = now();
};
const start = (t) => { const run = { runId: `run-${crypto.randomUUID()}`, ordinal: t.runs.length + 1, status: "running", startedAt: now(), providerInstanceId: "claudeAgent" }; t.runs.push(run); return run; };
const end = (run, status = "completed") => { if (run.status === "running") { run.status = status; run.completedAt = now(); } };
const say = (t, run, text) => add(t, run, { type: "assistant_message", role: "assistant", text, createdBy: "agent", creationSource: "provider" });
/** One step in the shape the real T3 gives it (seen with t3_thread_read, view "activity"). */
const step = (s) => {
  if (typeof s === "string") return { type: "command_execution", title: null, text: `$ ${s}\n` };
  if (s.cmd) return { type: "command_execution", title: null, text: `$ ${s.cmd}\n${s.out ?? ""}` };
  if (s.tool) return { type: "dynamic_tool", title: s.title ?? null, text: JSON.stringify({ toolName: s.tool, input: s.input ?? {}, output: s.output ?? {} }, null, 2) };
  if (s.file) return { type: "file_change", title: null, text: `${s.file}\n${s.diff ?? "+1 -0"}` };
  if (s.search) return { type: "web_search", title: null, text: JSON.stringify({ patterns: [s.search].flat(), results: [] }) };
  if (s.ask) return { type: "approval_request", title: null, text: s.ask, status: "pending" };
  return { type: "dynamic_tool", title: null, ...s };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const answer = async (t, run, message) => {
  const r = S.replies.shift() ?? {}, delay = r.delayMs ?? S.delayMs, steps = r.steps ?? [];
  for (const s of steps) {
    await sleep(delay / (steps.length + 1));
    if (run.status !== "running") return;
    const made = step(s);
    add(t, run, made);
    // A request stops the run where it is until the user answers it.
    if (made.type === "approval_request") { t.pending = t.items.at(-1); while (t.pending && run.status === "running") await sleep(80); }
  }
  await sleep(delay / (steps.length + 1));
  if (run.status !== "running") return;
  if (!r.ghost) say(t, run, r.text ?? `Reply ${run.ordinal}: I got a message of ${message.length} characters.`);
  end(run, r.status);
};
const settle = (t, status) => { if (t.pending) { t.pending.status = status; t.pending.updatedAt = now(); t.pending = null; t.updatedAt = now(); } };
const info = (t) => ({ threadId: t.threadId, projectId: t.projectId, title: t.title, status: t.pending && t.runs.at(-1)?.status === "running" ? "waiting" : t.runs.at(-1)?.status ?? "idle",
  latestRunId: t.runs.at(-1)?.runId ?? null, modelSelection: t.modelSelection,
  itemCount: t.items.length, createdAt: t.createdAt, updatedAt: t.updatedAt, link: `t3://thread/${t.threadId}`, runtimeMode: t.runtimeMode ?? "full-access", interactionMode: t.interactionMode ?? "default",
  parentThreadId: t.parentThreadId ?? null, relationshipToParent: t.parentThreadId ? t.relationship ?? "subagent" : null, pendingRequestCount: t.pending ? 1 : 0,
  ...(t.branch ? { branch: t.branch } : {}), ...(t.worktreePath ? { worktreePath: t.worktreePath } : {}), ...(t.pullRequests ? { pullRequests: t.pullRequests } : {}) });
const refuse = (m) => { throw Object.assign(new Error(m), { refuse: true }); };
const need = (id) => S.threads[id] ?? refuse("Thread not found");
const send = (a, more = {}) => {
  if (S.refuseSend) refuse(S.refuseSend);
  if (aboveLimit(need(a.threadId).runtimeMode)) refuse("That thread runs in a broader mode than this call's mode limit allows.");
  const t = need(a.threadId), run = start(t), key = a.clientRequestId ? `message:mcp:client:thread-send:${a.clientRequestId}` : `mcp:${crypto.randomUUID()}`;
  add(t, run, { type: "user_message", role: "user", text: a.message ?? "", messageId: key, itemId: `turn-item:${key}`, createdBy: "agent", creationSource: "mcp", ...more });
  void answer(t, run, a.message ?? "");
  return { threadId: t.threadId, runId: run.runId, sequence: S.calls.length };
};
const tools = {
  t3_environment_read: () => ({ environmentId: "fake", label: "Fake T3" }),
  t3_environment_links: () => ({ links: [] }),
  t3_project_list: () => ({ projects, nextCursor: null }),
  t3_thread_list: (a) => ({ threads: Object.values(S.threads).filter((t) => (!a.projectId || t.projectId === a.projectId) && (a.includeSubagents || !t.parentThreadId) && (!a.statuses || a.statuses.includes(info(t).status))).map(info).reverse(), nextCursor: null }),
  t3_thread_read: (a) => {
    const t = need(a.threadId), all = t.items.filter((i) => (a.itemId ? i.itemId === a.itemId : i.position > (a.afterPosition ?? -1)) && (a.view === "activity" || /message/.test(i.type)));
    const max = a.maxCharsPerItem ?? 20000, items = all.slice(0, a.limit ?? 50).map((i) => {
      const from = a.textOffset ?? 0, text = (i.text ?? "").slice(from, from + max), more = (i.text ?? "").length > from + max;
      return { ...i, text, ...(more ? { textTruncated: true, nextTextOffset: from + max } : {}) };
    });
    return { thread: info(t), recentRuns: t.runs.slice(-(a.runLimit ?? 10)), items, nextPosition: items.at(-1)?.position ?? a.afterPosition ?? 0, hasMore: items.length < all.length };
  },
  t3_thread_launch: (a) => {
    const mode = a.runtimeMode ?? "full-access", ws = a.workspaceStrategy;
    if (aboveLimit(mode)) refuse(`A thread in ${mode} mode is broader than this call's mode limit allows.`);
    if (ws?.type === "worktree" && (typeof ws.baseRef !== "string" || !ws.baseRef)) refuse("workspaceStrategy.baseRef is required for a worktree");
    // The same request id again: the session that was made the first time.
    const id = a.clientRequestId ? `mcp:launch:${crypto.createHash("sha256").update(JSON.stringify(["bench", a.clientRequestId])).digest("hex")}` : undefined;
    if (id && S.threads[id]) return { threadId: id, projectId: S.threads[id].projectId, runId: S.threads[id].runs[0]?.runId ?? null, link: info(S.threads[id]).link };
    const t = newThread({ ...(id ? { threadId: id } : {}), title: a.title, projectId: a.projectId ?? null, runtimeMode: mode, interactionMode: a.interactionMode ?? "default",
      ...(ws?.branch ? { branch: ws.branch, baseRef: ws.baseRef, worktreePath: path.join(dir, "worktrees", ws.branch.replace(/[^\w.-]+/g, "-")) } : {}), ...(a.modelSelection ? { modelSelection: { ...model, ...a.modelSelection } } : {}) });
    const run = a.message ? send({ ...a, threadId: t.threadId }).runId : null;
    return { threadId: t.threadId, projectId: t.projectId, runId: run, link: info(t).link };
  },
  t3_thread_send: (a) => send(a),
  t3_thread_send_attachments: (a) => send(a, { attachments: a.attachments }),
  t3_thread_interrupt: (a) => {
    const t = need(a.threadId);
    if (aboveLimit(t.runtimeMode)) refuse("That thread runs in a broader mode than this call's mode limit allows.");
    settle(t, "cancelled"); end(t.runs.at(-1) ?? {}, "interrupted");
    return { ok: true };
  },
  t3_thread_configure: (a) => { Object.assign(need(a.threadId).modelSelection, a.modelSelection); return { sequence: S.calls.length }; },
  t3_thread_update: (a) => { if (a.title) need(a.threadId).title = a.title; return { sequence: S.calls.length }; },
  t3_pending_request: (a) => {
    const mine = (S.requests[a.threadId] ??= {});
    if (a.action === "list") return { requestIds: Object.keys(mine) };
    if (!mine[a.requestId]) refuse("Request not found");
    if (a.action === "read") return { requestId: a.requestId, kind: "user_input", status: "pending", questions: mine[a.requestId] };
    delete mine[a.requestId];
    const t = need(a.threadId), run = t.runs.at(-1);
    say(t, run, `Thanks. You answered: ${JSON.stringify(a.answers)}`); end(run);
    return { sequence: S.calls.length };
  },
  orchestrator_capabilities: () => ({ providers: [{ driverKind: "claudeAgent", providerInstanceId: "claudeAgent", displayName: "Claude", canRunChildTask: true,
    models: [{ id: "claude-opus-5-6", label: "Opus 5.6" }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, { id: "claude-haiku-5-5", label: "Haiku 5.5" }] }] }),
  list_scheduled_tasks: () => ({ tasks: S.scheduled }),
  schedule_task: (a) => { const t = { id: a.scheduledTaskId ?? `sched-${S.scheduled.length + 1}`, enabled: true, ...a }; S.scheduled = [...S.scheduled.filter((x) => x.id !== t.id), t]; return t; },
  delete_scheduled_task: (a) => { S.scheduled = S.scheduled.filter((t) => t.id !== a.scheduledTaskId); return { ok: true }; },
  run_scheduled_task_now: () => ({ ok: true }),
  t3_attachment_prepare_upload: () => ({ attachmentId: `att-${crypto.randomUUID()}`, relativeUrl: "/upload" }),
  t3_worktree_list: () => ({ worktrees: [] }),
};

let zeus;
const stopZeus = () => new Promise((r) => { if (!zeus || zeus.exitCode !== null) return r(); zeus.once("exit", r); zeus.kill("SIGKILL"); });
const startZeus = () => {
  const log = fs.openSync(path.join(dir, "zeus.log"), "a");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3)/i.test(k)));
  // BENCH_SRC runs the server from its sources, for tests; BENCH_CWD is where it then looks for dist/web.
  const entry = process.env.BENCH_SRC ? ["--import", import.meta.resolve("tsx"), path.join(root, "server/src/index.ts")] : [path.join(process.env.BENCH_DIST ?? path.join(root, "dist"), "server/index.js")];
  zeus = spawn(process.execPath, entry, { cwd: process.env.BENCH_CWD ?? root, stdio: ["ignore", log, log],
    env: { ...env, ZEUS_PORT: String(zeusPort), ZEUS_DATA_DIR: path.join(dir, "data"), T3CODE_HOME: path.join(dir, "t3") } });
};

const control = async (c) => {
  let made;
  for (const k of ["delayMs", "down", "refuseSend"]) if (k in c) S[k] = c[k];
  if (c.replies) S.replies.push(...c.replies);
  for (const [key, status] of [["approve", "completed"], ["deny", "denied"]]) if (c[key]) settle(need(c[key].threadId), status);
  if (c.helper) {
    const { parentThreadId, title = "Helper", steps = [], status } = c.helper, parent = need(parentThreadId);
    made = newThread({ title, projectId: parent.projectId, parentThreadId, runtimeMode: parent.runtimeMode });
    // As on the real T3, a session's own helper has no run and reads "idle" all its life, also after a stop. With a "status" it is a delegated task, which has a run.
    if (c.helper.fork) made.relationship = "fork";
    const run = status || c.helper.fork ? start(made) : { runId: null };
    for (const s of steps) add(made, run, step(s));
    if (status && status !== "running") end(run, status);
  }
  if (c.wake) { const t = need(c.wake.threadId), run = start(t); if (!c.wake.bare) add(t, run, { type: "notification", text: "Command finished" }); if (c.wake.text) say(t, run, c.wake.text); if (!c.wake.open) end(run); }
  if (c.userSays) {
    const t = need(c.userSays.threadId), run = start(t);
    add(t, run, { type: "user_message", role: "user", text: c.userSays.text ?? "Please go on.", createdBy: "user", creationSource: "web" });
    for (const s of c.userSays.steps ?? []) add(t, run, step(s));
    if (!c.userSays.open) end(run);
  }
  if (c.session) {
    const { title, status, texts = [], projectId = "proj-garden", branch, pullRequests, steps = [], agoMs, runtimeMode } = c.session;
    made = Object.values(S.threads).find((t) => t.title === title);
    if (!made) { made = newThread({ title, projectId }); add(made, start(made), { type: "user_message", role: "user", text: `Please work on: ${title}`, createdBy: "user", creationSource: "web" }); }
    else if (status === "running" && made.runs.at(-1).status !== "running") start(made);
    if (branch) made.branch = branch;
    if (runtimeMode) made.runtimeMode = runtimeMode;
    if (pullRequests) made.pullRequests = pullRequests;
    for (const s of steps) add(made, made.runs.at(-1), step(s));
    for (const x of texts) say(made, made.runs.at(-1), x);
    if (status && status !== "running") end(made.runs.at(-1), status);
    if (agoMs) made.updatedAt = new Date(Date.now() - agoMs).toISOString();
  }
  if (c.question) {
    const { threadId, question, options = ["Yes", "No"] } = c.question;
    const t = need(threadId); if (t.runs.at(-1)?.status !== "running") start(t);
    (S.requests[threadId] ??= {})[`req-${crypto.randomUUID()}`] = [{ id: "q1", header: "Choice", question, options: options.map((label) => ({ label, description: "" })), multiSelect: false }];
  }
  if (c.restart || c.stop) await stopZeus();
  if (c.restart || c.start) startZeus();
  return { ok: true, threadId: made?.threadId };
};

const read = (req) => new Promise((r) => { const parts = []; req.on("data", (d) => parts.push(d)); req.on("end", () => r(Buffer.concat(parts))); });
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), body = await read(req);
  const json = (status, value, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(value)); };
  try {
    if (url.pathname === "/ctl") return json(200, req.method === "POST" ? await control(JSON.parse(body)) : S);
    if (S.down) return req.socket.destroy();
    if (url.pathname === "/upload" || url.pathname.startsWith("/.well-known/")) return json(200, {});
    if (url.pathname === "/oauth/mcp/register") return json(200, { client_id: "bench" });
    if (url.pathname === "/oauth/mcp/decision") return json(200, { redirectTo: "http://127.0.0.1/duet-t3-callback?code=bench" });
    if (url.pathname === "/oauth/mcp/token") return json(200, { access_token: "bench-only", expires_in: 86400 });
    if (url.pathname !== "/mcp") return json(404, {});
    if (req.method === "DELETE") return json(200, {});
    const m = JSON.parse(body);
    if (m.method === "initialize") return json(200, { jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: {} } }, { "mcp-session-id": "bench" });
    if (m.method !== "tools/call") return json(200, m.id ? { jsonrpc: "2.0", id: m.id, result: {} } : {});
    const { name, arguments: args } = m.params;
    // T3-Mode-Limit: "<runtime mode>/<interaction mode>". It can only narrow what the call may start, steer or stop.
    const header = req.headers["t3-mode-limit"];
    limit = null;
    if (header !== undefined) {
      const [runtime, interaction] = String(header).split("/");
      if (!(runtime in RANK) || !["default", "plan"].includes(interaction)) return json(400, { error: "invalid_mode_limit" });
      limit = runtime;
    }
    if (!/_list|_read$|links|capabilities|^list_/.test(name) && args.action !== "list" && args.action !== "read") S.calls.push({ at: now(), name, args, ...(header !== undefined ? { modeLimit: String(header) } : {}) });
    let result;
    try { result = { structuredContent: tools[name] ? tools[name](args) : refuse(`The bench has no tool ${name}`) }; }
    catch (err) { if (!err.refuse) throw err; result = { isError: true, content: [{ type: "text", text: err.message }] }; }
    finally { limit = null; }
    json(200, { jsonrpc: "2.0", id: m.id, result });
  } catch (err) { json(500, { error: String(err?.stack ?? err) }); }
}).listen(t3Port, "127.0.0.1", () => {
  const home = path.join(dir, "t3");
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.mkdirSync(path.join(home, "bin"), { recursive: true });
  for (const p of projects) {
    fs.mkdirSync(path.join(p.workspaceRoot, ".git", "refs", "heads"), { recursive: true });
    fs.writeFileSync(path.join(p.workspaceRoot, ".git", "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(p.workspaceRoot, ".git", "refs", "heads", "main"), `${"0123456789abcdef".repeat(3).slice(0, 40)}\n`);
  }
  fs.writeFileSync(path.join(home, "userdata", "server-runtime.json"), JSON.stringify({ origin: `http://127.0.0.1:${t3Port}`, port: t3Port, pid: 0 }));
  fs.writeFileSync(path.join(home, "bin", "t3.cmd"), '@echo {"token":"bench"}\r\n');
  fs.writeFileSync(path.join(home, "bin", "t3"), '#!/bin/sh\necho \'{"token":"bench"}\'\n', { mode: 0o755 });
  startZeus();
  console.log(`Zeus http://127.0.0.1:${zeusPort}  fake T3 http://127.0.0.1:${t3Port}/ctl  files ${dir}`);
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => stopZeus().then(() => process.exit()));
