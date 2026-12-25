import { isHere, placeOf } from "../computers";
import { isHelperThread } from "../../../server/src/t3/computerIds";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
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
import { AskFirst } from "./AskFirst";
import { DuetCardView } from "./DuetCardView";
import { dueDate, dueWords, groupTasks, todayOf, watchDay } from "../taskGroups";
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
  today: string;
  onUpdate: Props["onUpdateLoop"];
  onEdit: Props["onEditLoop"];
  onDelete: Props["onDeleteLoop"];
  onOpenSession: Props["onOpenSession"];
}> = ({ loop, today, onUpdate, onEdit, onDelete, onOpenSession }) => {
  const [edit, setEdit] = useTaskEdit(loop.id);
  const [asking, setAsking] = useState(false);
  const [opened, setOpened] = useState(false);
  const isDone = loop.status === "done";
  const isHigh = loop.priority === "high";
  const due = isDone ? null : dueWords(loop.dueAt, today);
  // An edit that was under way is still open after a look at another screen.
  const open = opened || Boolean(edit);
  return (
    <div className={`zt-row ${open ? "zt-open" : ""}`} data-task={loop.id}>
      <div className="zt-line">
        <button
          type="button"
          onClick={() => void onUpdate(loop.id, { status: isDone ? "open" : "done" })}
          className="zt-tick"
          style={{ color: isDone ? "var(--ok)" : isHigh ? "var(--err)" : "var(--text-muted)" }}
          title={isDone ? "Reopen task" : "Mark done"}
          aria-label={`${isDone ? "Reopen" : "Mark done"}: ${loop.title}`}
        >
          {isDone ? <CheckCircle2 className="h-[22px] w-[22px]" /> : <Circle className="h-[22px] w-[22px]" />}
        </button>
        <button type="button" className="zt-main" aria-expanded={open} onClick={() => setOpened(!open)}>
          <span className={`zt-title ${isDone ? "line-through opacity-60" : ""}`}>{loop.title}</span>
          {/* Said in a word: the colour of the circle alone does not tell why a row stands where it does. */}
          {isHigh && !isDone && <span className="zt-high">High</span>}
          {due && <span className={`zt-due zt-due-${due.tone}`}>{due.text}</span>}
        </button>
      </div>
      {open && (edit ? <div className="zt-more"><TaskEditor edit={edit} task={loop} onChange={setEdit} onSave={(patch, was) => onEdit(loop.id, patch, was)} /></div> : (
        <div className="zt-more">
          {loop.notes && <p className="zt-notes">{loop.notes}</p>}
          <p className="zt-facts">
            {[isHigh && !isDone ? "High priority" : loop.priority === "low" ? "Low priority" : "", loop.status === "waiting" ? "Waiting" : "",
              loop.owner === "zeus" ? "Zeus is on it" : loop.owner === "t3_session" ? "A session is on it" : "",
              loop.dueAt ? `Due ${dueDate(loop.dueAt, today)}` : ""].filter(Boolean).join(" \u00b7 ")}
          </p>
          <div className="zt-actions">
            {loop.threadId && <button type="button" className="zs-btn" onClick={() => onOpenSession(loop.threadId!)}>See session</button>}
            <button type="button" className="zs-btn" onClick={() => setEdit(startTaskEdit(loop))} aria-label={`Edit ${loop.title}`}><Pencil className="h-4 w-4" />Edit</button>
            <button type="button" className="zs-btn" onClick={() => setAsking(true)} aria-label={`Delete ${loop.title}`}><Trash2 className="h-4 w-4" />Delete</button>
          </div>
          {asking && <TaskDeleteCheck title={loop.title} onDelete={() => onDelete(loop.id)} onKeep={() => setAsking(false)} />}
        </div>
      ))}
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
  // One job per screen: the tasks, and behind a row each, the sessions and the routines.
  const [view, setView] = useState<"tasks" | "sessions" | "routines">("tasks");
  const [syncing, setSyncing] = useState(false);
  // The groups go by the day, so they are made again when the day changes and when the app comes back.
  const [today, setToday] = useState(() => todayOf());
  useEffect(() => watchDay(setToday, {
    now: () => new Date(), setTimeout: (run, ms) => window.setTimeout(run, ms), clearTimeout: (t) => window.clearTimeout(t),
    onBack: (back) => {
      const seen = () => { if (!document.hidden) back(); };
      document.addEventListener("visibilitychange", seen);
      window.addEventListener("focus", seen);
      window.addEventListener("pageshow", seen);
      return () => { document.removeEventListener("visibilitychange", seen); window.removeEventListener("focus", seen); window.removeEventListener("pageshow", seen); };
    },
  }), []);
  const pageRef = useRef<HTMLDivElement>(null);
  const go = (to: typeof view) => setView(to);
  // A new page starts at its top. Done with the page change itself, not a frame later,
  // so it can never undo a form that was brought into view just after.
  useLayoutEffect(() => { if (pageRef.current) pageRef.current.scrollTop = 0; }, [view]);
  const [statusFilter, setStatusFilter] = useState<"all" | "running" | "waiting" | "completed">("all");
  const [loopFilter, setLoopFilter] = useState<"active" | "done">("active");
  const [loopTitle, setLoopTitle] = useField<string>("/api/loops", "title", "");
  const [loopPriority, setLoopPriority] = useField<DuetLoop["priority"]>("/api/loops", "priority", "normal");
  const [loopDueAt, setLoopDueAt] = useField<string>("/api/loops", "due", "");
  // A task half typed is on screen again, not only kept.
  const [adding, setAdding] = useState(Boolean(loopTitle || loopDueAt));
  const [addingLoop, setAddingLoop] = useState(false);
  const [formError, setFormError] = useState<{ form: "loop" | "schedule"; text: string } | null>(null);
  const said = (form: "loop" | "schedule") => (err: unknown) => setFormError({ form, text: `Not saved. ${err instanceof Error ? err.message : String(err)}` });

  const [allThreads, setAllThreads] = useState(false);
  /** The routine whose deletion is being asked about. */
  const [dropping, setDropping] = useState<string | null>(null);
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
      isHelperThread(t.threadId) ||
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

  const isRunning = (status: string) => ["running", "working", "in_progress", "streaming"].includes(status.toLowerCase());
  const ownSessions = snapshot.t3.threads.filter((t) => t.threadId !== coordId && t.threadId !== voiceCoordId && !isHelperThread(t.threadId)
    && !["Zeus Chief of Staff", "Joshette Chief of Staff", "Duet Chief of Staff", "Zeus Live Voice", "Joshette Live Voice"].includes(t.title.trim()));
  const sessionCount = ownSessions.length, runningCount = ownSessions.filter((t) => isRunning(t.status)).length;
  // The two that Zeus runs itself, and every one scheduled on the computer.
  const routineCount = 2 + snapshot.t3.scheduledTasks.length;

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
      {/* The page runs on under the top controls, as the chat does, and fades there instead of being cut off. */}
      <div ref={pageRef} data-tasks-page className="flex-1 overflow-y-auto px-4 sm:px-6" style={{ paddingTop: "calc(var(--bar-top) + 4.25rem + 6px)", paddingBottom: "calc(var(--nav-bottom) + var(--nav-space) + 1.5rem)" }}>
        <div className="mx-auto max-w-4xl space-y-6">
          {/* The header is part of the page and scrolls away with it. */}
          {view === "tasks" ? (
            <header className="zt-header">
              <h1 className="zt-h1 font-serif-duet">Tasks</h1>
              <button type="button" className="zt-round" aria-label="Check for changes" title="Check for changes" disabled={syncing}
                onClick={() => { setSyncing(true); void onSyncNow().finally(() => setSyncing(false)); }}>
                <RefreshCw className={`h-5 w-5 ${syncing ? "animate-spin" : ""}`} />
              </button>
              <button type="button" className="zt-round zt-round-main" aria-label="Add a task" title="Add a task" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
                <Plus className="h-5 w-5" />
              </button>
            </header>
          ) : (
            <header className="zt-header">
              <button type="button" className="zt-back" onClick={() => go("tasks")}><ChevronLeft className="h-5 w-5" />Tasks</button>
              <h1 className="zt-h1 sr-only">{view === "sessions" ? "Sessions" : "Routines"}</h1>
              {view === "sessions" && <button type="button" className="zs-btn" onClick={onOpenNewSession}><Plus className="h-4 w-4" />New session</button>}
            </header>
          )}

          {view === "tasks" && <>
          {adding && (
            <form onSubmit={handleAddLoop} className="zt-add" aria-label="Add a task">
              <input type="text" value={loopTitle} onChange={(e) => setLoopTitle(e.target.value)} placeholder="What needs doing?" autoFocus className="zt-field" />
              <div className="zt-add-two">
                <input type="text" value={loopDueAt} onChange={(e) => setLoopDueAt(e.target.value)} placeholder="Due (optional)" aria-label="Due" className="zt-field" />
                <select value={loopPriority} onChange={(e) => setLoopPriority(e.target.value as DuetLoop["priority"])} aria-label="Priority" className="zt-field">
                  <option value="high">High</option>
                  <option value="normal">Normal</option>
                  <option value="low">Low</option>
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" className="zs-btn" onClick={() => setAdding(false)}>Close</button>
                <button type="submit" disabled={addingLoop || !loopTitle.trim()} className="zs-btn zt-btn-main">Add</button>
              </div>
              {formError?.form === "loop" && <p role="alert" className="px-1 text-[13px]" style={{ color: "var(--err)" }}>{formError.text}</p>}
            </form>
          )}

          {/* A task that was deleted elsewhere while its edit was open here: what was typed is not lost. */}
          {draftKeys("task:").filter((id) => !allLoops.some((l) => l.id === id)).map((id) => (
            <EditWithoutTask key={id} id={id} onAdd={(t) => onAddLoop({ ...t, notes: t.notes.trim() || undefined, dueAt: t.dueAt.trim() || undefined })} />
          ))}

          {/* What waits on the user: questions, approvals and reminders, as their own cards. */}
          {(snapshot.pendingCards.length > 0 || !snapshot.connected || snapshot.t3.threads.some((t) => t.hasPendingRequest)) && (
            <section className="space-y-2.5" aria-label="Needs you">
              <h2 className="zt-group zt-group-needs">Needs you{snapshot.pendingCards.length ? ` \u00b7 ${snapshot.pendingCards.length}` : ""}</h2>
              {!snapshot.connected && <p className="zt-empty">I can't reach your computer right now, so I can't tell whether a session is waiting for you.</p>}
              {snapshot.connected && snapshot.pendingCards.length === 0 && (
                <p className="zt-empty">A session waits for you. Its question is not shown here because session questions are turned off in Settings. Open it below.</p>
              )}
              {snapshot.pendingCards.map((card) => (
                <DuetCardView key={card.id} card={card} onResolveCard={onResolveCard} onOpenSession={onOpenSession} onOpenArtifact={onOpenArtifact} />
              ))}
            </section>
          )}

          {groupTasks(allLoops, today).map((group) => (
            <section key={group.key} aria-label={group.label}>
              <h2 className={`zt-group zt-group-${group.key}`}>{group.label} {"\u00b7"} {group.tasks.length}</h2>
              <div className="zt-list">
                {group.tasks.map((loop) => (
                  <TaskRow key={loop.id} loop={loop} today={today} onUpdate={onUpdateLoop} onEdit={onEditLoop} onDelete={onDeleteLoop} onOpenSession={onOpenSession} />
                ))}
              </div>
            </section>
          ))}
          {activeLoops.length === 0 && (
            <p className="zt-empty">
              {snapshot.pendingCards.length ? "No open tasks." : "Nothing on your plate."} Tell Zeus to remember something, or add a task with the plus above.
            </p>
          )}

          <section className="zt-list" aria-label="More">
            {doneLoops.length > 0 && (
              <button type="button" className="zt-link" aria-expanded={loopFilter === "done"} onClick={() => setLoopFilter(loopFilter === "done" ? "active" : "done")}>
                <CheckCircle2 className="h-5 w-5 shrink-0" style={{ color: "var(--text-muted)" }} />
                <span className="min-w-0 flex-1">{doneLoops.length} done</span>
                <ChevronRight className={`h-4 w-4 shrink-0 transition-transform ${loopFilter === "done" ? "rotate-90" : ""}`} style={{ color: "var(--text-muted)" }} />
              </button>
            )}
            {loopFilter === "done" && doneLoops.map((loop) => (
              <TaskRow key={loop.id} loop={loop} today={today} onUpdate={onUpdateLoop} onEdit={onEditLoop} onDelete={onDeleteLoop} onOpenSession={onOpenSession} />
            ))}
            <button type="button" className="zt-link" onClick={() => go("sessions")}>
              <Terminal className="h-5 w-5 shrink-0" style={{ color: "var(--text-muted)" }} />
              <span className="min-w-0 flex-1">{sessionCount === 1 ? "1 session" : `${sessionCount} sessions`}{runningCount ? ` \u00b7 ${runningCount} running` : ""}</span>
              <ChevronRight className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
            </button>
            <button type="button" className="zt-link" onClick={() => go("routines")}>
              <CalendarClock className="h-5 w-5 shrink-0" style={{ color: "var(--text-muted)" }} />
              <span className="min-w-0 flex-1">{routineCount === 1 ? "1 routine" : `${routineCount} routines`}</span>
              <ChevronRight className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
            </button>
          </section>
          </>}

          {/* Sessions, behind their row */}
          {view === "sessions" && <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                <Terminal className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                Sessions ({threads.length})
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

            <div className="zt-list">
              {threads.length === 0 && (
                <p className="zt-empty" style={{ padding: "12px 14px" }}>
                  {!snapshot.connected ? "I can't reach your computer right now." : statusFilter === "all" ? "No sessions here." : `No ${statusFilter} sessions.`}
                </p>
              )}
              {(allThreads ? threads : threads.slice(0, 8)).map((t) => {
                const s = t.status.toLowerCase();
                const isRunning = s === "running" || s === "working" || s === "in_progress";
                const isFailed = s === "failed" || s === "error";
                const says = t.hasPendingRequest ? "Needs you" : isRunning ? "Running" : isFailed ? "Stopped" : s === "completed" || s === "idle" ? "Done" : t.status;
                return (
                  <div key={t.threadId} className="zt-row zt-line">
                    <button type="button" className="zt-session" onClick={() => onOpenSession(t.threadId)}>
                      <span className={`zt-dot ${isRunning ? "animate-pulse-soft" : ""}`}
                        style={{ background: t.hasPendingRequest ? "var(--warn)" : isRunning ? "var(--ok)" : isFailed ? "var(--err)" : "var(--border-strong)" }} />
                      <span className="min-w-0 flex-1">
                        <span className="zt-title">{t.title}</span>
                        <span className="zt-sub">{placeOf(t, "No project")} {"\u00b7"} <span style={{ color: t.hasPendingRequest ? "var(--warn)" : isFailed ? "var(--err)" : undefined }}>{says}</span></span>
                      </span>
                    </button>
                    {isRunning && (
                      <button type="button" onClick={() => void onInterruptSession(t.threadId)} className="zt-stop" aria-label={`Stop ${t.title}`}>
                        <Square className="h-3.5 w-3.5 fill-current" />Stop
                      </button>
                    )}
                  </div>
                );
              })}
              {!allThreads && threads.length > 8 && (
                <button type="button" onClick={() => setAllThreads(true)} className="zs-btn" style={{ margin: "10px 14px" }}>Show all {threads.length}</button>
              )}
            </div>
          </section>}

          {/* Routines, behind their row */}
          {view === "routines" && <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                <CalendarClock className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                Routines
              </h2>
              <button
                onClick={() => setShowNewSchedule((v) => !v)}
                className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add a routine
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
                  <div className="text-sm font-semibold">Morning brief</div>
                  <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                    {snapshot.settings.morningBriefEnabled
                      ? `Every day at ${snapshot.settings.morningBriefTime}`
                      : "Paused in Settings"}
                    {snapshot.settings.lastMorningBriefDate ? ` · Last run ${snapshot.settings.lastMorningBriefDate}` : ""}
                  </div>
                </div>
              </div>
              <button
                onClick={() => void onRunMorningBrief()}
                disabled={!snapshot.connected || snapshot.coordinator.busy}
                className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-45"
                style={{ background: "var(--accent)" }}
              >
                <Play className="h-3 w-3 fill-current" />
                Run now
              </button>
            </div>

            {/* Built-in Evening summary routine card */}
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
                  <div className="text-sm font-semibold">Evening summary</div>
                  <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                    {snapshot.settings.eodWrapEnabled
                      ? `Every day at ${snapshot.settings.eodWrapTime || "17:30"}`
                      : "Only when you run it. Settings can give it a time."}
                    {snapshot.settings.lastEodWrapDate ? ` · Last run ${snapshot.settings.lastEodWrapDate}` : ""}
                  </div>
                </div>
              </div>
              <button
                onClick={() => void onRunEndOfDayWrapUp()}
                disabled={!snapshot.connected || snapshot.coordinator.busy}
                className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-45"
                style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
              >
                <Play className="h-3 w-3 fill-current" />
                Run now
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
                <div className="text-sm font-semibold">New routine</div>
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
                    {snapshot.t3.projects.filter((p) => isHere(p.id)).map((p) => (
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
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
              >
                <div className="min-w-0 flex-1">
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
                    onClick={() => setDropping(task.id)}
                    aria-label={`Delete ${task.title || "Scheduled T3 Task"}`}
                    className="rounded-lg border p-1.5 transition hover:opacity-80"
                    style={{ borderColor: "var(--border-subtle)", color: "var(--err)" }}
                    title="Delete scheduled task"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                {dropping === task.id && <AskFirst label={`Delete ${task.title || "Scheduled T3 Task"}?`} ask="Delete this routine? It will not run again."
                  onYes={() => onDeleteScheduledTask(task.id)} onKeep={() => setDropping(null)} />}
              </div>
            ))}
          </section>}
        </div>
      </div>
    </div>
  );
};
