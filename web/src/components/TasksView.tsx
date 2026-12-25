import React, { useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  ListChecks,
  Moon,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Square,
  Sun,
  Terminal,
  Trash2,
} from "lucide-react";
import { sayWhen } from "../../../server/src/duet/schedules";
import type { DuetLoop, DuetWorkspaceSnapshot } from "../../../server/src/types";
import { draftKeys, unless, useField } from "../drafts";
import { DuetCardView } from "./DuetCardView";
import { EditWithoutTask, startTaskEdit, TaskDeleteCheck, TaskEditor, useTaskEdit, type TaskFields } from "./TaskEditor";

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  onResolveCard: (
    cardId: string,
    decision: "allow_once" | "always_allow" | "deny" | "respond",
    answers?: Record<string, unknown>,
  ) => Promise<void>;
  onOpenSession: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
  onInterruptSession: (threadId: string) => Promise<void>;
  onOpenNewSession: () => void;
  onRunMorningBrief: () => Promise<void>;
  onRunEndOfDayWrapUp: () => Promise<void>;
  onAddLoop: (payload: {
    title: string;
    priority?: DuetLoop["priority"];
    dueAt?: string;
    owner?: DuetLoop["owner"];
    notes?: string;
  }) => Promise<void>;
  onUpdateLoop: (id: string, patch: Partial<Pick<DuetLoop, "status" | "priority" | "title">>) => Promise<void>;
  /** Fails with the reason, for the form to show. */
  onEditLoop: (id: string, patch: Partial<TaskFields>, was?: Partial<TaskFields>) => Promise<void>;
  onDeleteLoop: (id: string) => Promise<void>;
  onCreateScheduledTask: (payload: {
    title: string;
    prompt: string;
    projectId?: string;
    schedule: Record<string, unknown>;
  }) => Promise<void>;
  onDeleteScheduledTask: (id: string) => Promise<void>;
  onRunScheduledTaskNow: (id: string) => Promise<void>;
  onSyncNow: () => Promise<void>;
}

const TaskRow: React.FC<{
  loop: DuetLoop;
  onUpdate: Props["onUpdateLoop"];
  onEdit: Props["onEditLoop"];
  onDelete: Props["onDeleteLoop"];
  onOpenSession: Props["onOpenSession"];
}> = ({ loop, onUpdate, onEdit, onDelete, onOpenSession }) => {
  const [edit, setEdit] = useTaskEdit(loop.id);
  const [asking, setAsking] = useState(false);
  const isDone = loop.status === "done";
  const isHigh = loop.priority === "high";
  return (
    <div
      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5"
      style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
    >
      <button
        type="button"
        onClick={() => void onUpdate(loop.id, { status: isDone ? "open" : "done" })}
        className="-m-3 mt-[-10px] shrink-0 p-3 transition hover:opacity-80"
        style={{ color: isDone ? "var(--ok)" : isHigh ? "var(--err)" : "var(--text-muted)" }}
        title={isDone ? "Reopen task" : "Mark done"}
        aria-label={`${isDone ? "Reopen" : "Mark done"}: ${loop.title}`}
      >
        {isDone ? <CheckCircle2 className="h-4 w-4" /> : <Circle className="h-4 w-4" />}
      </button>
      {edit ? <TaskEditor edit={edit} task={loop} onChange={setEdit} onSave={(patch, was) => onEdit(loop.id, patch, was)} /> : <>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`min-w-0 text-xs font-semibold ${isDone ? "line-through opacity-60" : ""}`}
          >
            {loop.title}
          </span>
          {isHigh && !isDone && (
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{ background: "var(--err-soft)", color: "var(--err)" }}
            >
              high
            </span>
          )}
          {loop.status === "waiting" && (
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{ background: "var(--warn-soft)", color: "var(--warn)" }}
            >
              waiting
            </span>
          )}
          {loop.owner !== "user" && (
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}
            >
              {loop.owner === "zeus" ? "Zeus" : "T3 session"}
            </span>
          )}
          {loop.dueAt && (
            <span className="flex min-w-0 items-center gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
              <Clock className="h-3 w-3 shrink-0" />
              <span className="min-w-0">{loop.dueAt}</span>
            </span>
          )}
        </div>
        {loop.notes && (
          <div className="mt-0.5 text-[11px] whitespace-pre-line" style={{ color: "var(--text-muted)" }}>
            {loop.notes}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {loop.threadId && (
          <button
            type="button"
            onClick={() => onOpenSession(loop.threadId!)}
            className="rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-80"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            Session
          </button>
        )}
        <button
          type="button"
          onClick={() => setEdit(startTaskEdit(loop))}
          className="-my-1 rounded-lg p-3 transition hover:opacity-75"
          style={{ color: "var(--text-muted)" }}
          title="Edit task"
          aria-label={`Edit ${loop.title}`}
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setAsking(true)}
          className="-my-1 -mr-2 rounded-lg p-3 transition hover:opacity-75"
          style={{ color: "var(--text-muted)" }}
          title="Delete task"
          aria-label={`Delete ${loop.title}`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      {asking && <TaskDeleteCheck title={loop.title} onDelete={() => onDelete(loop.id)} onKeep={() => setAsking(false)} />}
      </>}
    </div>
  );
};

/** A form that opens further down is brought on screen, clear of the bar at the bottom. */
const bringIntoView = (el: HTMLElement | null) => {
  if (!el) return;
  el.style.scrollMargin = "24px 0 130px";
  el.scrollIntoView({ block: "nearest" });
};

const SCHEDULE = "/api/t3/scheduled-tasks";

export const TasksView: React.FC<Props> = ({
  snapshot,
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onInterruptSession,
  onOpenNewSession,
  onRunMorningBrief,
  onRunEndOfDayWrapUp,
  onAddLoop,
  onUpdateLoop,
  onEditLoop,
  onDeleteLoop,
  onCreateScheduledTask,
  onDeleteScheduledTask,
  onRunScheduledTaskNow,
  onSyncNow,
}) => {
  const [statusFilter, setStatusFilter] = useState<"all" | "running" | "waiting" | "completed">("all");
  const [loopFilter, setLoopFilter] = useState<"active" | "done">("active");
  const [loopTitle, setLoopTitle] = useField<string>("/api/loops", "title", "");
  const [loopPriority, setLoopPriority] = useField<DuetLoop["priority"]>("/api/loops", "priority", "normal");
  const [loopDueAt, setLoopDueAt] = useField<string>("/api/loops", "due", "");
  const [addingLoop, setAddingLoop] = useState(false);
  const [formError, setFormError] = useState<{ form: "loop" | "schedule"; text: string } | null>(null);
  const said = (form: "loop" | "schedule") => (err: unknown) => setFormError({ form, text: `Not saved. ${err instanceof Error ? err.message : String(err)}` });

  const [allThreads, setAllThreads] = useState(false);
  const [schedTitle, setSchedTitle] = useField<string>(SCHEDULE, "title", "");
  const [schedPrompt, setSchedPrompt] = useField<string>(SCHEDULE, "prompt", "");
  const [showNewSchedule, setShowNewSchedule] = useState(Boolean(schedTitle || schedPrompt));
  const [schedProjectId, setSchedProjectId] = useField<string>(SCHEDULE, "project", "");
  const [schedType, setSchedType] = useField<"fixed_time" | "interval">(SCHEDULE, "type", "fixed_time");
  const [schedTime, setSchedTime] = useField<string>(SCHEDULE, "time", "09:00");
  const [schedEveryMin, setSchedEveryMin] = useField<string>(SCHEDULE, "every", "60");
  const [creating, setCreating] = useState(false);

  const allLoops = snapshot.loops ?? [];
  const activeLoops = allLoops.filter((l) => l.status !== "done");
  const doneLoops = allLoops.filter((l) => l.status === "done");
  const visibleLoops = loopFilter === "active" ? activeLoops : doneLoops;

  const coordId = snapshot.coordinator.threadId;
  const voiceCoordId = snapshot.voiceCoordinator?.threadId ?? null;
  const threads = snapshot.t3.threads.filter((t) => {
    if (
      t.threadId === coordId ||
      t.threadId === voiceCoordId ||
      t.threadId.startsWith("thread:delegated-task:") ||
      t.threadId.startsWith("thread:provider:") ||
      ["Zeus Chief of Staff", "Joshette Chief of Staff", "Duet Chief of Staff", "Zeus Live Voice", "Joshette Live Voice"].includes(
        t.title.trim(),
      )
    ) {
      return false;
    }
    const s = t.status.toLowerCase();
    if (statusFilter === "running") return s === "running" || s === "working" || s === "in_progress" || s === "streaming";
    if (statusFilter === "waiting") return t.hasPendingRequest || s.includes("wait") || s.includes("input");
    if (statusFilter === "completed") return s === "completed" || s === "idle";
    return true;
  });

  const handleAddLoop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loopTitle.trim()) return;
    setAddingLoop(true);
    setFormError(null);
    try {
      await onAddLoop({
        title: loopTitle.trim(),
        priority: loopPriority,
        dueAt: loopDueAt.trim() || undefined,
      });
      setLoopTitle(unless(loopTitle, ""));
      setLoopDueAt(unless(loopDueAt, ""));
      setLoopPriority(unless(loopPriority, "normal"));
      setLoopFilter("active");
    } catch (err) {
      said("loop")(err);
    } finally {
      setAddingLoop(false);
    }
  };

  /** All of the form, or only what has not been changed since it was sent. */
  const forgetSchedule = (sent: boolean) => {
    setSchedTitle(sent ? unless(schedTitle, "") : "");
    setSchedPrompt(sent ? unless(schedPrompt, "") : "");
    setSchedProjectId(sent ? unless(schedProjectId, "") : "");
    setSchedType(sent ? unless(schedType, "fixed_time") : "fixed_time");
    setSchedTime(sent ? unless(schedTime, "09:00") : "09:00");
    setSchedEveryMin(sent ? unless(schedEveryMin, "60") : "60");
  };
  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedPrompt.trim()) return;
    setCreating(true);
    setFormError(null);
    try {
      const schedule =
        schedType === "fixed_time"
          ? { type: "fixed_time", timeOfDay: schedTime }
          : { type: "interval", everyMs: Math.max(1, Number(schedEveryMin) || 60) * 60_000 };
      await onCreateScheduledTask({
        title: schedTitle.trim() || schedPrompt.slice(0, 50),
        prompt: schedPrompt.trim(),
        projectId: schedProjectId || undefined,
        schedule,
      });
      forgetSchedule(true);
      setShowNewSchedule(false);
    } catch (err) {
      said("schedule")(err);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <header
        className="flex shrink-0 items-center justify-between border-b px-6 py-3.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div>
          <h1 className="font-serif-duet text-xl font-semibold">Tasks, Loops & Automations</h1>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            Track open commitments, monitor live T3 Code sessions, resolve approvals, and schedule routines.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void onSyncNow()}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-80"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Sync
          </button>
          <button
            onClick={onOpenNewSession}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
            style={{ background: "var(--accent)" }}
          >
            <Plus className="h-3.5 w-3.5" />
            New T3 Session
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 pt-6 sm:px-6" style={{ paddingBottom: "calc(var(--nav-bottom) + var(--nav-space) + 1.5rem)" }}>
        <div className="mx-auto max-w-4xl space-y-8">
          {/* Section 1: Pending Approvals & Questions */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                <AlertCircle className="h-3.5 w-3.5" style={{ color: "var(--warn)" }} />
                Waiting for Your Review ({snapshot.pendingCards.length})
              </h2>
            </div>
            {snapshot.pendingCards.length === 0 ? (
              <div
                className="rounded-xl border px-4 py-4 text-xs"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
              >
                {snapshot.connected && snapshot.t3.threads.some((t) => t.hasPendingRequest)
                  ? "A session waits for you. Its question is not shown here because session questions are turned off in Settings. Open it below."
                  : snapshot.connected
                  ? "All clear—no T3 Code sessions or Zeus recommendations are waiting for your approval right now."
                  : "Zeus can't reach T3 Code right now, so it can't tell whether a session is waiting for you."}
              </div>
            ) : (
              <div className="space-y-2.5">
                {snapshot.pendingCards.map((card) => (
                  <DuetCardView
                    key={card.id}
                    card={card}
                    onResolveCard={onResolveCard}
                    onOpenSession={onOpenSession}
                    onOpenArtifact={onOpenArtifact}
                  />
                ))}
              </div>
            )}
          </section>

          {/* Section 1b: Open Loops & Commitments */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                <ListChecks className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                Open Loops & Commitments ({activeLoops.length})
              </h2>
              <div className="flex items-center gap-1 rounded-lg border p-0.5 text-[11px]" style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}>
                <button
                  type="button"
                  onClick={() => setLoopFilter("active")}
                  className="rounded-md px-2.5 py-1 font-medium transition"
                  style={{
                    background: loopFilter === "active" ? "var(--accent-soft)" : "transparent",
                    color: loopFilter === "active" ? "var(--accent)" : "var(--text-muted)",
                  }}
                >
                  Open ({activeLoops.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLoopFilter("done")}
                  className="rounded-md px-2.5 py-1 font-medium transition"
                  style={{
                    background: loopFilter === "done" ? "var(--accent-soft)" : "transparent",
                    color: loopFilter === "done" ? "var(--accent)" : "var(--text-muted)",
                  }}
                >
                  Closed ({doneLoops.length})
                </button>
              </div>
            </div>

            <form
              onSubmit={handleAddLoop}
              className="flex flex-wrap items-center gap-2 rounded-xl border p-2.5"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
            >
              <input
                type="text"
                value={loopTitle}
                onChange={(e) => setLoopTitle(e.target.value)}
                placeholder="Track a commitment or follow-up (Zeus also tracks these from chat & voice)…"
                className="min-w-[200px] flex-1 bg-transparent px-2 py-1 text-xs outline-none"
                style={{ color: "var(--text-primary)" }}
              />
              <input
                type="text"
                value={loopDueAt}
                onChange={(e) => setLoopDueAt(e.target.value)}
                placeholder="Due (optional)"
                className="w-28 rounded-lg border px-2 py-1 text-xs outline-none"
                style={{ background: "var(--bg-elevated)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
              />
              <select
                value={loopPriority}
                onChange={(e) => setLoopPriority(e.target.value as DuetLoop["priority"])}
                className="rounded-lg border px-2 py-1 text-xs outline-none"
                style={{ background: "var(--bg-elevated)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
              >
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </select>
              <button
                type="submit"
                disabled={addingLoop || !loopTitle.trim()}
                className="flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium text-white disabled:opacity-45"
                style={{ background: "var(--accent)" }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </form>

            {formError?.form === "loop" && <p role="alert" className="px-1 text-xs" style={{ color: "var(--err)" }}>{formError.text}</p>}

            {draftKeys("task:").filter((id) => !allLoops.some((l) => l.id === id)).map((id) => (
              <EditWithoutTask key={id} id={id} onAdd={(t) => onAddLoop({ ...t, notes: t.notes.trim() || undefined, dueAt: t.dueAt.trim() || undefined })} />
            ))}

            {visibleLoops.length === 0 ? (
              <div
                className="rounded-xl border px-4 py-4 text-xs"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
              >
                {loopFilter === "active"
                  ? "No open loops right now. Tell Zeus in chat or voice to remember any follow-up, or add one above."
                  : "No closed loops yet."}
              </div>
            ) : (
              <div className="space-y-2">
                {visibleLoops.map((loop) => (
                  <TaskRow key={loop.id} loop={loop} onUpdate={onUpdateLoop} onEdit={onEditLoop} onDelete={onDeleteLoop} onOpenSession={onOpenSession} />
                ))}
              </div>
            )}
          </section>

          {/* Section 2: Live T3 Code Sessions */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                <Terminal className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                T3 Code Sessions ({threads.length})
              </h2>
              <div className="flex items-center gap-1 rounded-lg border p-0.5" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}>
                {(["all", "running", "waiting", "completed"] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setStatusFilter(tab)}
                    className="rounded-md px-2.5 py-1 text-[11px] font-medium capitalize transition"
                    style={{
                      background: statusFilter === tab ? "var(--bg-surface)" : "transparent",
                      color: statusFilter === tab ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              {(allThreads ? threads : threads.slice(0, 8)).map((t) => {
                const s = t.status.toLowerCase();
                const isRunning = s === "running" || s === "working" || s === "in_progress";
                const isFailed = s === "failed" || s === "error";
                return (
                  <div
                    key={t.threadId}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 transition hover:shadow-xs"
                    style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                  >
                    <div className="min-w-0 flex-1 basis-52">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${isRunning ? "animate-pulse-soft" : ""}`}
                          style={{
                            background: t.hasPendingRequest
                              ? "var(--warn)"
                              : isRunning
                                ? "var(--ok)"
                                : isFailed
                                  ? "var(--err)"
                                  : "var(--border-strong)",
                          }}
                        />
                        <button
                          onClick={() => onOpenSession(t.threadId)}
                          className="truncate text-left text-sm font-semibold hover:underline"
                        >
                          {t.title}
                        </button>
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium whitespace-nowrap capitalize"
                          style={{
                            background: isRunning
                              ? "var(--ok-soft)"
                              : isFailed
                                ? "var(--err-soft)"
                                : "var(--bg-subtle)",
                            color: isRunning ? "var(--ok)" : isFailed ? "var(--err)" : "var(--text-secondary)",
                          }}
                        >
                          {t.hasPendingRequest ? "needs input" : t.status}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
                        <span>{t.projectTitle || "Scratch"}</span>
                        {t.providerInstanceId && (
                          <>
                            <span>·</span>
                            <span className="font-mono-duet">{t.providerInstanceId}</span>
                          </>
                        )}
                        {t.model && (
                          <>
                            <span>·</span>
                            <span className="font-mono-duet">{t.model}</span>
                          </>
                        )}
                        {t.branch && (
                          <>
                            <span>·</span>
                            <span className="font-mono-duet">{t.branch}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {isRunning && (
                        <button
                          onClick={() => void onInterruptSession(t.threadId)}
                          className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
                          style={{ borderColor: "var(--err)", color: "var(--err)" }}
                        >
                          <Square className="h-3 w-3 fill-current" />
                          Stop
                        </button>
                      )}
                      <button
                        onClick={() => onOpenSession(t.threadId)}
                        className="rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
                        style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                      >
                        Inspect
                      </button>
                      {t.link && (
                        <a
                          href={t.link}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-lg border p-1.5 transition hover:opacity-80"
                          style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                          title="Open in T3 Code"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
              {threads.length === 0 && (
                <p className="rounded-xl border px-4 py-4 text-xs" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}>
                  {!snapshot.connected ? "Zeus can't reach T3 Code right now." : statusFilter === "all" ? "No sessions yet." : `No ${statusFilter} sessions.`}
                </p>
              )}
              {!allThreads && threads.length > 8 && (
                <button type="button" onClick={() => setAllThreads(true)} className="min-h-10 w-full rounded-xl border px-3 text-xs font-medium"
                  style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}>Show all {threads.length}</button>
              )}
            </div>
          </section>

          {/* Section 3: Proactive Routines & Real T3 Code Scheduled Tasks */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                <CalendarClock className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                Scheduled Routines & T3 Schedules
              </h2>
              <button
                onClick={() => setShowNewSchedule((v) => !v)}
                className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add T3 Schedule
              </button>
            </div>

            {/* Built-in Morning Brief routine card */}
            <div
              className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
            >
              <div className="flex items-center gap-3">
                <div
                  className="flex h-8 w-8 items-center justify-center rounded-lg"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Sun className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold">Daily Morning Brief</div>
                  <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                    {snapshot.settings.morningBriefEnabled
                      ? `Scheduled daily at ${snapshot.settings.morningBriefTime}`
                      : "Paused in Settings"}
                    {snapshot.settings.lastMorningBriefDate ? ` · Last run ${snapshot.settings.lastMorningBriefDate}` : ""}
                  </div>
                </div>
              </div>
              <button
                onClick={() => void onRunMorningBrief()}
                disabled={!snapshot.connected || snapshot.coordinator.busy}
                className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-45"
                style={{ background: "var(--accent)" }}
              >
                <Play className="h-3 w-3 fill-current" />
                Run Now
              </button>
            </div>

            {/* Built-in End-of-Day Executive Wrap-Up routine card */}
            <div
              className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
            >
              <div className="flex items-center gap-3">
                <div
                  className="flex h-8 w-8 items-center justify-center rounded-lg"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Moon className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold">End-of-Day Executive Wrap-Up</div>
                  <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                    {snapshot.settings.eodWrapEnabled
                      ? `Scheduled daily at ${snapshot.settings.eodWrapTime || "17:30"}`
                      : "Manual trigger (enable schedule in Settings)"}
                    {snapshot.settings.lastEodWrapDate ? ` · Last run ${snapshot.settings.lastEodWrapDate}` : ""}
                  </div>
                </div>
              </div>
              <button
                onClick={() => void onRunEndOfDayWrapUp()}
                disabled={!snapshot.connected || snapshot.coordinator.busy}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-45"
                style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
              >
                <Play className="h-3 w-3 fill-current" />
                Run Now
              </button>
            </div>

            {showNewSchedule && (
              <form
                ref={bringIntoView}
                onSubmit={handleCreateSchedule}
                className="space-y-3 rounded-xl border p-4"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
              >
                {formError?.form === "schedule" && <p role="alert" className="text-xs" style={{ color: "var(--err)" }}>{formError.text}</p>}
                <div className="text-sm font-semibold">New T3 Code Scheduled Task</div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    value={schedTitle}
                    onChange={(e) => setSchedTitle(e.target.value)}
                    placeholder="Task title (e.g. Nightly test triage)"
                    className="rounded-lg border px-3 py-2 text-xs outline-none"
                    style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                  />
                  <select
                    value={schedProjectId}
                    onChange={(e) => setSchedProjectId(e.target.value)}
                    className="rounded-lg border px-3 py-2 text-xs outline-none"
                    style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                  >
                    <option value="">Default / Any Project</option>
                    {snapshot.t3.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  rows={2}
                  required
                  value={schedPrompt}
                  onChange={(e) => setSchedPrompt(e.target.value)}
                  placeholder="Prompt for the T3 Code agent to run on schedule…"
                  className="w-full rounded-lg border px-3 py-2 text-xs outline-none"
                  style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <select
                      value={schedType}
                      onChange={(e) => setSchedType(e.target.value as "fixed_time" | "interval")}
                      className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                      style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                    >
                      <option value="fixed_time">Daily at time</option>
                      <option value="interval">Every N minutes</option>
                    </select>
                    {schedType === "fixed_time" ? (
                      <input
                        type="time"
                        value={schedTime}
                        onChange={(e) => setSchedTime(e.target.value)}
                        className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                        style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                      />
                    ) : (
                      <input
                        type="number"
                        min={5}
                        value={schedEveryMin}
                        onChange={(e) => setSchedEveryMin(e.target.value)}
                        className="w-24 rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                        style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                      />
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => { forgetSchedule(false); setShowNewSchedule(false); }}
                      className="rounded-lg px-3 py-1.5 text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={creating}
                      className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      style={{ background: "var(--accent)" }}
                    >
                      {creating ? "Saving…" : "Save Schedule"}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {snapshot.t3.scheduledTasks.map((task) => (
              <div
                key={task.id}
                className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                    <span className="truncate text-sm font-semibold">{task.title || "Scheduled T3 Task"}</span>
                    {task.enabled !== false && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--ok)" }} />
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                    {task.prompt}
                  </p>
                  {sayWhen(task.schedule) && <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>{sayWhen(task.schedule)}</div>}
                  {task.nextRunAt && (
                    <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                      Next run: {new Date(task.nextRunAt).toLocaleString()}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    onClick={() => void onRunScheduledTaskNow(task.id)}
                    className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
                    style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                  >
                    <Play className="h-3 w-3" />
                    Run
                  </button>
                  <button
                    onClick={() => void onDeleteScheduledTask(task.id)}
                    className="rounded-lg border p-1.5 transition hover:opacity-80"
                    style={{ borderColor: "var(--border-subtle)", color: "var(--err)" }}
                    title="Delete scheduled task"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
};
