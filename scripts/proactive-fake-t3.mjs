// A T3 that only records, for the own-initiative tests. Invented data, temp folders, no ports, no network.
//
// It gives steps in the shapes the real T3 gives them (seen with t3_thread_read, view "activity"):
//   command_execution   text "$ <command>\n<output>", no title, no tool name
//   dynamic_tool        text is JSON {toolName, input, output}
//   file_change         text is the path, then the diff
//   web_search          text is JSON {patterns, results}
//   approval_request    a command or edit waiting for the user's tap
// and it models what the guard relies on: runtime modes, the mode limit sent with a call, a launch that is replayed
// when its request id comes again, the first message of a session, helper sessions with a parent, and cut-off text.
//
// A helper is as the real T3 shows one: a thread of its own with a parent, status "idle" from its first step to its
// last, and no run. The real T3 has not been seen to change that when a helper is sent a stop, so here the stop is
// recorded and the status stays "idle" (hooks.helperShowsStop makes it "interrupted", for the case that T3 does).
//
// Who wrote what, as T3's source records it (contracts: createdBy, creationSource, senderThreadId on a message;
// relationshipToParent on a thread). Not seen on the installed T3; PROACTIVE.md says so.
//   a message typed in the app        createdBy "user",  creationSource "web"     (add() gives a user_message this by default)
//   the user's answer to a request    createdBy "user",  creationSource "server"  (a denial with a note: deny(id, note); it starts nothing)
//   a launch or a message over MCP    createdBy "agent", creationSource "mcp"     (a job's own first message; agentSays)
//   T3 waking a session by itself     a "notification" entry, no author           (wake)
//   a helper a session started        relationshipToParent "subagent", no run     (helper; session() with a parent and no run)
//   a copy somebody made of a session relationshipToParent "fork", a run of its own (session() with a parent and a run)
// wakeBare is a new run with nothing that says what started it, for the case that T3 shows nothing.
// It has exactly the calls the guard may hold. Anything else the engine reached for throws.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { equal, ok } from "node:assert/strict";
import { Proactive } from "../server/src/duet/proactive.ts";
import { JOB_BRANCH_PREFIX, JOB_TITLE_PREFIX, launchProblem, MODE_LIMIT, requestLine } from "../server/src/duet/proactiveGuard.ts";

export const MIN = 60_000, HOUR = 60 * MIN;
// A Thursday afternoon, far from quiet hours.
export const NOON = Date.parse("2026-12-24T14:00:00Z");
export const iso = (ms) => new Date(ms).toISOString();
const RANK = { "approval-required": 0, "auto-accept-edits": 1, auto: 2, "full-access": 3 };
const ACTIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export function fakeT3(clock) {
  const calls = [], sessions = new Map(), byRequest = new Map();
  const hooks = { launch: null, failRead: null, failInterrupt: false, lazyInterrupt: false, failFullText: false, failList: false, refuseLaunch: null, helperShowsStop: false, listOmits: false };
  /** With hooks.listOmits, as the real T3 lists a session: no branch and no folder. Only reading it gives them. */
  const listed = (s) => ({ ...s.thread, ...(hooks.listOmits ? { branch: null, worktreePath: null } : {}) });
  const get = (id) => { const s = sessions.get(id); if (!s) throw new Error(`no session ${id}`); return s; };
  const touch = (s) => { s.thread.itemCount = s.items.length; s.thread.updatedAt = iso(clock.now); };
  const add = (id, it) => {
    const s = get(id);
    // A message nobody else is recorded for is one the user typed in the app.
    const author = it.type === "user_message" && it.createdBy === undefined ? { createdBy: "user", creationSource: "web" } : {};
    // Only a message typed in the app makes a session the user's; their answer to a request, recorded by T3's server, does not.
    if (it.type === "user_message" && (it.createdBy ?? author.createdBy) === "user" && ["web", "mobile"].includes(it.creationSource ?? author.creationSource)) s.userAt = calls.length;
    s.items.push({ position: s.items.length, itemId: `item-${id}-${s.items.length}`, status: "completed", role: "activity", createdBy: null, creationSource: null, ...author, ...it });
    touch(s);
    return s.items.at(-1);
  };
  const refused = (message) => Object.assign(new Error(message), { refused: true });

  const api = {
    async launchThread(p, opts = {}) {
      calls.push({ m: "launchThread", p, modeLimit: opts.modeLimit });
      if (hooks.refuseLaunch) throw refused(hooks.refuseLaunch);
      const [limit] = (opts.modeLimit ?? "full-access/default").split("/");
      if (RANK[p.runtimeMode ?? "full-access"] > RANK[limit]) throw refused(`The thread would run above the mode limit ${opts.modeLimit}.`);
      // The real T3 derives the session's id from the caller and the request id, and replays a launch it already accepted.
      const id = `mcp:launch:${crypto.createHash("sha256").update(JSON.stringify(["test", p.clientRequestId ?? crypto.randomUUID()])).digest("hex").slice(0, 16)}`;
      const make = () => {
        if (sessions.has(id)) return;
        sessions.set(id, { job: true, thread: { threadId: id, projectId: p.projectId ?? null, title: p.title, status: "running", latestRunId: `${id}-run1`, itemCount: 0, runtimeMode: p.runtimeMode,
          branch: p.workspaceStrategy?.branch ?? null, worktreePath: p.projectId ? `C:/wt/${p.workspaceStrategy?.branch?.replace(/\W+/g, "-")}` : null, parentThreadId: null, relationshipToParent: null,
          createdAt: iso(clock.now), updatedAt: iso(clock.now) }, items: [] });
        if (p.clientRequestId) byRequest.set(p.clientRequestId, id);
        add(id, { type: "user_message", kind: "user_message", role: "user", text: p.message ?? "", createdBy: "agent", creationSource: "mcp" });
      };
      if (hooks.launch) { const r = await hooks.launch(p, make, id); if (r !== undefined) return r; } else make();
      return { threadId: id, projectId: p.projectId ?? null, runId: `${id}-run1`, link: `t3://thread/${id}` };
    },
    async listThreads(opts = {}) {
      calls.push({ m: "listThreads", opts });
      if (hooks.failList) throw new Error("T3 is busy");
      // The real list filters on status when asked to. A helper is "idle", so that filter never shows one.
      return [...sessions.values()].map(listed).filter((t) => !opts.activeWithSubagents || ACTIVE.has(t.status));
    },
    async readThread(id, opts = {}) {
      calls.push({ m: "readThread", id, opts });
      if (hooks.failRead?.(id, opts)) throw new Error("T3 is busy");
      const s = get(id), after = opts.afterPosition ?? -1;
      const items = s.items.filter((it) => it.position > after && (opts.view === "activity" || it.role === "user" || it.role === "assistant")).slice(0, opts.limit ?? 50);
      return { thread: { ...s.thread }, items: items.map((it) => cut(it, opts.maxCharsPerItem ?? 20_000)), nextPosition: null, hasMore: false, runs: [], raw: {} };
    },
    async readThreadFromPosition(id, opts = {}) {
      calls.push({ m: "readThreadFromPosition", id, view: opts.view, after: opts.afterPosition });
      if (hooks.failRead?.(id, opts)) throw new Error("T3 is busy");
      const s = get(id), after = opts.afterPosition ?? -1;
      const items = s.items.filter((it) => it.position > after && (opts.view !== "messages" || it.role === "assistant" || it.role === "user"));
      return { thread: { ...s.thread }, items: items.map((it) => cut(it, opts.maxCharsPerItem ?? 20_000)), latestPosition: Math.max(after, 0, ...items.map((it) => it.position)), runs: [] };
    },
    async readFullItemText(id, item) {
      calls.push({ m: "readFullItemText", id });
      if (hooks.failFullText) throw new Error("T3 is busy");
      return get(id).items.find((it) => it.itemId === item.itemId)?.text ?? item.text ?? "";
    },
    async interruptThread(id, reason, _env, opts = {}) {
      calls.push({ m: "interruptThread", id, reason, modeLimit: opts.modeLimit });
      if (hooks.failInterrupt) throw new Error("T3 did not answer");
      const s = get(id);
      const [limit] = (opts.modeLimit ?? "full-access/default").split("/");
      if (RANK[s.thread.runtimeMode ?? "full-access"] > RANK[limit]) throw refused("That thread runs above the mode limit of this call.");
      s.stopsSent = (s.stopsSent ?? 0) + 1;
      // A thread without a run has no run to show as interrupted.
      const runless = Boolean(s.thread.parentThreadId) && !s.thread.latestRunId;
      if (!hooks.lazyInterrupt && (!runless || hooks.helperShowsStop)) { s.thread.status = "interrupted"; s.thread.openRequests = 0; }
      return {};
    },
  };
  const cut = (it, max) => ((it.text ?? "").length > max ? { ...it, text: it.text.slice(0, max), textTruncated: true, nextTextOffset: max } : { ...it });

  // Not part of T3: how a test moves a session along.
  const drive = {
    add,
    cmd: (id, c, out = "", more = {}) => add(id, { type: "command_execution", kind: "command_execution", text: out === null ? `$ ${c}` : `$ ${c}\n${out}`, ...more }),
    tool: (id, name, input, more = {}) => add(id, { type: "dynamic_tool", kind: "dynamic_tool", text: JSON.stringify({ toolName: name, input, output: {} }, null, 2), ...more }),
    file: (id, p, diff = "+1 -0\n--- a\n+++ b") => add(id, { type: "file_change", kind: "file_change", text: `${p}\n${diff}` }),
    search: (id, ...patterns) => add(id, { type: "web_search", kind: "web_search", text: JSON.stringify({ patterns, results: [] }) }),
    say: (id, text) => add(id, { type: "assistant_message", kind: "assistant_message", role: "assistant", text }),
    /** In ask-first mode a command waits for the user's tap. */
    ask: (id, prompt) => { const s = get(id); s.thread.status = "waiting"; s.thread.openRequests = 1; return add(id, { type: "approval_request", kind: "approval_request", status: "pending", text: prompt }); },
    approve: (id) => { const s = get(id); for (const it of s.items) if (it.type === "approval_request") it.status = "completed"; s.thread.status = "running"; s.thread.openRequests = 0; },
    /** The user turns the request down in T3, with a note. T3's server writes the note into the session as the user's, and the same run goes on. */
    deny: (id, noteText = "No. Do not do that.") => {
      const s = get(id);
      for (const it of s.items) if (it.type === "approval_request" && it.status === "pending") it.status = "denied";
      s.thread.status = "running"; s.thread.openRequests = 0;
      return add(id, { type: "user_message", kind: "user_message", role: "user", text: noteText, createdBy: "user", creationSource: "server" });
    },
    finish: (id, status = "completed") => { const s = get(id); s.thread.status = status; touch(s); },
    /** A new run with nothing in the session that says what started it. */
    wakeBare: (id) => { const s = get(id); s.thread.status = "running"; s.thread.latestRunId = `${s.thread.latestRunId}+`; },
    /** T3 wakes the session by itself (a helper reported back, a schedule fired, T3 restarted): its own notice, then a new run. */
    wake: (id) => { add(id, { type: "notification", kind: "notification", text: "Woken by T3" }); drive.wakeBare(id); },
    /** The user types in the session in T3's app, which starts a new run. */
    userSays: (id, text = "Please go on.") => { add(id, { type: "user_message", kind: "user_message", role: "user", text }); drive.wakeBare(id); },
    /** Another session sends it a message over MCP, which starts a new run. */
    agentSays: (id, text, sender) => { add(id, { type: "user_message", kind: "user_message", role: "user", text, createdBy: "agent", creationSource: "mcp", ...(sender ? { senderThreadId: sender } : {}) }); drive.wakeBare(id); },
    /**
     * A session that is not one of Zeus's jobs: the user's own, or one with a parent. T3 labels every child: one with
     * a run of its own is a copy somebody made ("fork"), one without is a helper ("subagent"). Pass the label to say otherwise.
     */
    session: (thread) => {
      const label = thread.parentThreadId && !("relationshipToParent" in thread) ? { relationshipToParent: thread.latestRunId ? "fork" : "subagent" } : {};
      sessions.set(thread.threadId, { thread: { parentThreadId: null, relationshipToParent: null, ...label, ...thread }, items: [] });
      return thread;
    },
    /** A helper session in the real T3's shape: "idle" all its life, and no run. */
    helper: (parent, id = `helper-${sessions.size}`) => { drive.session({ threadId: id, parentThreadId: parent, relationshipToParent: "subagent", projectId: "p1", title: "ship it", status: "idle", latestRunId: null, itemCount: 0, runtimeMode: "approval-required",
      createdAt: iso(clock.now), updatedAt: iso(clock.now) }); return id; },
    stopsSent: (id) => get(id).stopsSent ?? 0,
  };
  const allowed = new Set(Object.keys(api));
  const client = new Proxy(api, { get(t, k) { if (typeof k === "string" && !allowed.has(k)) throw new Error(`Zeus reached for T3's ${k}`); return t[k]; } });
  return { client, calls, sessions, listed, byRequest, hooks, get, ...drive, of: (m) => calls.filter((c) => c.m === m), status: (id) => get(id).thread.status,
    jobs: () => [...sessions.entries()].filter(([, s]) => s.job).map(([id]) => id) };
}

export const reportText = (o = {}) => "Here is what I found.\n\n```zeus-report\n" + JSON.stringify({
  did: "Read the diff against main.", found: [{ claim: "The sort compares only the month", evidence: "src/sort.ts:41", sure: "yes" }],
  recommend: "Fix the comparator before merging.", decision: "Merge after the fix?", uncertain: ["I did not run the tests"], failed: [], ...o }) + "\n```";

let seq = 0;
/**
 * One engine on a fake T3. A fresh install is Off and does nothing, so `setup()` stands for a user who has already
 * switched to Suggest: it writes that one setting to a new data folder before the engine loads it. `setup({ fresh: true })`
 * is the fresh install, with no file at all.
 */
export function setup(o = {}) {
  const clock = o.clock ?? { now: NOON };
  const dir = o.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "zeus-proactive-"));
  if (!o.dir && !o.fresh) fs.writeFileSync(path.join(dir, "proactive.json"), JSON.stringify({ version: 1, rev: 0, settings: { mode: "suggest" }, since: iso(clock.now), items: [], parked: [], learned: {} }));
  const t3 = o.t3 ?? fakeT3(clock);
  const w = o.w ?? { connected: true, loops: [], memories: [], skip: new Set(), waiting: new Set(), usage: 20, defaultBranch: "main" };
  const log = o.log ?? { sent: [], drafts: [], deleted: [], alerts: [], changed: 0, taps: [] };
  const world = () => ({ connected: w.connected, threads: [...t3.sessions.values()].filter((s) => !s.thread.parentThreadId).map(t3.listed).reverse(), loops: w.loops, memories: w.memories, skip: w.skip, waiting: w.waiting });
  const p = new Proactive({
    dir, now: () => clock.now, tz: () => "UTC", client: () => (w.connected ? t3.client : null), world, usage: async () => w.usage,
    model: () => ({ instanceId: "claude", model: "invented-model" }), defaultBranch: () => w.defaultBranch,
    git: o.git, projectRoot: o.projectRoot,
    saveDraft: (title, text, summary) => { const id = `art_${log.drafts.length + 1}`; log.drafts.push({ id, title, text, summary }); return id; },
    deleteDraft: (id) => { log.deleted.push(id); return true; },
    sendToSession: async (threadId, message) => { if (w.sendFails) throw new Error(w.sendFails); log.sent.push({ threadId, message }); t3.wake(threadId); },
    changed: () => { log.changed += 1; }, alert: (item, what) => { log.alerts.push({ id: item.id, waiting: Boolean(item.status === "running" && item.job?.waiting), ...(what ? { what } : {}) }); },
  });
  const later = (ms) => { clock.now += ms; };
  /** A session of the user's that finished two minutes from now; time then moves on five more, so it has settled. */
  const finished = (over = {}) => {
    const id = over.threadId ?? `s${++seq}`;
    later(2 * MIN);
    t3.session({ threadId: id, projectId: "p1", projectTitle: "Garden", title: "Sort the seed list", status: "completed", latestRunId: `${id}-r1`, branch: "feat/seeds", worktreePath: "C:/wt/seeds",
      runtimeMode: "full-access", itemCount: 12, createdAt: iso(clock.now - HOUR), updatedAt: iso(clock.now), ...over, threadId: id });
    later(5 * MIN);
    return id;
  };
  const tick = async (times = 1, step = 21_000) => { for (let i = 0; i < times; i++) { await p.tick(); later(step); } };
  /** Every tap the test makes is written down first, so the record of T3 calls can be held against it. */
  const tap = async (id, action, choice) => { log.taps.push({ at: t3.calls.length, id, action, choice, subject: p.item(id)?.subject.id }); return p.act(id, action, choice); };
  const items = (status) => p.view().items.filter((i) => !status || i.status === status);
  const e = { p, t3, w, log, clock, dir, later, finished, tick, tap, items, file: path.join(dir, "proactive.json") };
  /** A finished session, its suggestion, and the user's tap on it: one job running. */
  e.started = async (over = {}) => {
    finished(over);
    await tick();
    const s = items("suggested")[0];
    if (!s) throw new Error("setup: nothing was suggested: " + JSON.stringify(items().map((i) => [i.status, i.why])));
    await tap(s.id, "start");
    const item = p.item(s.id);
    if (item.status !== "running") throw new Error(`setup: the job is ${item.status}: ${item.why}`);
    return { item, job: item.job.threadId };
  };
  return e;
}

/** The whole record of what reached T3, held against the taps. Nothing may have gone out that a tap did not ask for. */
export function lawful(e) {
  const { t3, log, w } = e;
  const mine = new Set([...t3.sessions.entries()].filter(([, s]) => s.job || s.thread.parentThreadId).map(([id]) => id));
  const items = e.p.view().items;
  const earlier = new Set(items.filter((i) => i.legacy && i.job).map((i) => i.job.threadId));
  /** The user's own tap to stop that job: Stop on its card, or "Stop it" when asked whether they continued it. */
  const tappedStop = (index, threadId) => log.taps.some((t) => t.at <= index && (t.action === "stop" || t.choice === "stop_again") && e.p.item(t.id)?.job?.threadId === threadId);
  t3.calls.forEach((c, index) => {
    if (c.m === "launchThread") {
      const tap = log.taps.findLast((t) => t.at <= index && t.action === "start" && t.id === c.p.clientRequestId);
      ok(tap, `a job starts only from the user's tap on its own card (${c.p.clientRequestId})`);
      equal(launchProblem(c.p, { defaultBranch: w.defaultBranch }), null, "every launch passes the guard's own check");
      equal(c.p.runtimeMode, "approval-required", "ask-first mode, always");
      equal(c.modeLimit, MODE_LIMIT, "and T3 is told to refuse anything broader");
      ok(c.p.title.startsWith(JOB_TITLE_PREFIX) && !c.p.environmentId && c.p.message.startsWith(requestLine(c.p.clientRequestId)));
      if (c.p.projectId) {
        const ws = c.p.workspaceStrategy;
        ok(ws.type === "worktree" && ws.branch.startsWith(JOB_BRANCH_PREFIX) && !ws.startFromOrigin && ws.baseRef === w.defaultBranch, "its own worktree, on the default branch");
      } else equal(c.p.scratch, true);
    }
    if (c.m === "interruptThread") {
      const s = t3.sessions.get(c.id);
      // The main rule: no stop of Zeus's own reaches a session the user owns or has taken over.
      ok(s?.thread.relationshipToParent !== "fork", `a copy the user made of a job's session (${c.id}) is never stopped`);
      if (s?.userAt !== undefined && index >= s.userAt && mine.has(c.id)) ok(tappedStop(index, c.id), `after the user wrote in ${c.id}, only their own tap stops it`);
      // Only a job of an earlier version may be stopped without the limit, only straight after T3 refused the stop with one, and never a helper.
      if (mine.has(c.id)) ok(c.modeLimit === MODE_LIMIT || (earlier.has(c.id) && t3.calls.slice(0, index).findLast((b) => b.m === "interruptThread" && b.id === c.id)?.modeLimit === MODE_LIMIT), `a stop for a job carries the mode limit (${c.id})`);
      else ok(log.taps.findLast((t) => t.at <= index && t.action === "choose" && t.choice === "stop_session")?.subject === c.id, `a session of the user's (${c.id}) is only stopped by their own tap on its card`);
    }
  });
  ok(log.sent.length <= log.taps.filter((t) => t.choice === "send_findings").length, "words reach a session of the user's only on their tap");
}

/** Brings a second engine up on the same folder and the same T3, as after a restart. */
export const restart = (e) => setup({ dir: e.dir, t3: e.t3, clock: e.clock, w: e.w, log: e.log });

/** Every note of Zeus's own on a card: what it read, what it could not see, and the one line about printed text. */
export const checked = (item) => [...(item.report?.checked ?? []), ...(item.report?.unseen ?? []), ...(item.report?.printed ? [item.report.printed] : [])].join("\n");
/** What happened to a job's session after it had ended, as the card says it under the first reason. */
export const after = (item) => [item.job?.afterEvent, item.job?.afterOpen].filter(Boolean).join(" ");
export const failed = (item) => (item.report?.failed ?? []).join("\n");
