import { isHere } from "../computers";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Moon,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  Trash2,
} from "lucide-react";
import { sayWhen } from "../../../server/src/duet/schedules";
import type { DuetLoop, DuetWorkspaceSnapshot } from "../../../server/src/types";
import { draftKeys, unless, useField } from "../drafts";
import { forYouApi, type ItemAction, type ItemView, type OptionId, type ProactiveView } from "../forYouApi";
import { AskFirst } from "./AskFirst";
import { DuetCardView } from "./DuetCardView";
import { ProactiveControlsPanel } from "./ProactiveControlsPanel";
import {
  asksYou,
  isActiveReport,
  lostStart,
  ProactiveCallCard,
  ProactiveHistoryRow,
  ProactiveReportCard,
  ProactiveWorkingCard,
} from "./ProactiveTaskCard";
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
      <button type="button" className="zt-line zt-task-toggle" aria-expanded={open} onClick={() => setOpened(!open)}>
        <span className="zt-tick" aria-hidden="true" style={{ color: isDone ? "var(--ok)" : isHigh ? "var(--err)" : "var(--text-muted)" }}>
          {isDone ? <CheckCircle2 className="h-[22px] w-[22px]" /> : <Circle className="h-[22px] w-[22px]" />}
        </span>
        <span className="zt-main">
          <span className={`zt-title ${isDone ? "line-through opacity-60" : ""}`}>{loop.title}</span>
          {isHigh && !isDone && <span className="zt-high">High</span>}
          {due && <span className={`zt-due zt-due-${due.tone}`}>{due.text}</span>}
          <ChevronDown size={14} className={`zt-task-chevron ${open ? "rotate-180" : ""}`} aria-hidden="true" />
        </span>
      </button>
      {open && (edit ? <div className="zt-more"><TaskEditor edit={edit} task={loop} onChange={setEdit} onSave={(patch, was) => onEdit(loop.id, patch, was)} /></div> : (
        <div className="zt-more">
          {loop.notes && <p className="zt-notes">{loop.notes}</p>}
          <p className="zt-facts">
            {[isHigh && !isDone ? "High priority" : loop.priority === "low" ? "Low priority" : "", loop.status === "waiting" ? "Waiting" : "",
              loop.owner === "zeus" ? "Zeus is on it" : loop.owner === "t3_session" ? "A session is on it" : "",
              loop.dueAt ? `Due ${dueDate(loop.dueAt, today)}` : ""].filter(Boolean).join(" \u00b7 ")}
          </p>
          <div className="zt-actions">
            <button type="button" className="zs-btn" onClick={() => void onUpdate(loop.id, { status: isDone ? "open" : "done" })}>
              {isDone ? <Circle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
              {isDone ? "Reopen task" : "Mark done"}
            </button>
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
  // Task lists and their schedule and review settings.
  const [view, setView] = useState<"tasks" | "routines" | "controls">("tasks");
  const [syncing, setSyncing] = useState(false);
  const [importantOpen, setImportantOpen] = useState(true);
  // Open from the start when a task in there is being changed: what was typed is never out of sight.
  const [undatedOpen, setUndatedOpen] = useState(() => {
    const undated = groupTasks(snapshot.loops ?? [], todayOf()).find((g) => g.key === "none")?.tasks ?? [];
    return draftKeys("task:").some((id) => undated.some((l) => l.id === id));
  });
  const [workingOpen, setWorkingOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [scheduledOpen, setScheduledOpen] = useState(true);

  // Proactive state — loaded only in useEffect so static SSR (tasks-tab.test.mjs) never fetches.
  const [proactiveView, setProactiveView] = useState<ProactiveView | null>(null);
  const [proactiveError, setProactiveError] = useState<string | null>(null);
  const [proactiveBusy, setProactiveBusy] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const [now, setNow] = useState(() => Date.now());
  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const proactiveRev = snapshot.proactive?.rev;
  useEffect(() => {
    let stale = false;
    forYouApi.get()
      .then((v) => { if (!stale && v && v.settings) { setProactiveView((current) => current && current.rev > v.rev ? current : v); setNow(Date.now()); } })
      .catch((e: unknown) => { if (!stale) setProactiveError(e instanceof Error ? e.message : String(e)); });
    return () => { stale = true; };
  }, [proactiveRev]);

  const runProactive = useCallback(async (key: string, work: () => Promise<ProactiveView>) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setProactiveBusy(new Set(inFlight.current));
    setProactiveError(null);
    try {
      const v = await work();
      if (aliveRef.current && v && v.settings) { setProactiveView((current) => current && current.rev > v.rev ? current : v); setNow(Date.now()); }
    } catch (e) {
      if (aliveRef.current) setProactiveError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current.delete(key);
      if (aliveRef.current) setProactiveBusy(new Set(inFlight.current));
    }
  }, []);

  const actProactive = useCallback((item: ItemView, action: ItemAction, choice?: OptionId) => {
    void runProactive(`${item.id}:${choice ?? action}`, () => forYouApi.act(item.id, action, choice));
  }, [runProactive]);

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
  const quickInputRef = useRef<HTMLInputElement>(null);
  const go = (to: typeof view) => setView(to);
  // A new page starts at its top. Done with the page change itself, not a frame later,
  // so it can never undo a form that was brought into view just after.
  useLayoutEffect(() => { if (pageRef.current) pageRef.current.scrollTop = 0; }, [view]);
  const [loopTitle, setLoopTitle] = useField<string>("/api/loops", "title", "");
  const [loopPriority, setLoopPriority] = useField<DuetLoop["priority"]>("/api/loops", "priority", "normal");
  const [loopDueAt, setLoopDueAt] = useField<string>("/api/loops", "due", "");
  // Keep optional Due/Priority expanded when a draft due date or non-default priority was saved.
  const [showAddOptions, setShowAddOptions] = useState(Boolean(loopDueAt || loopPriority !== "normal"));
  const [addingLoop, setAddingLoop] = useState(false);
  const [formError, setFormError] = useState<{ form: "loop" | "schedule"; text: string } | null>(null);
  const said = (form: "loop" | "schedule") => (err: unknown) => setFormError({ form, text: `Not saved. ${err instanceof Error ? err.message : String(err)}` });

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

  // Proactive items partitioned into active Important items vs quiet History rows.
  const proactiveItems = proactiveView?.items ?? [];
  const proactiveCalls = proactiveItems.filter((i) => i.status === "suggested" || i.status === "asking" || lostStart(i) || asksYou(i));
  const proactiveWorking = proactiveItems.filter((i) => i.status === "starting" || i.status === "running" || i.status === "stopping");
  const waitingReviews = proactiveWorking.filter((i) => i.status === "running" && i.job?.waiting);
  const backgroundReviews = proactiveWorking.filter((i) => !waitingReviews.includes(i));
  const proactiveReports = proactiveItems.filter((i) => isActiveReport(i));
  const activeProactiveIds = new Set([...proactiveCalls, ...proactiveWorking, ...proactiveReports].map((i) => i.id));
  const historyProactive = proactiveItems.filter((i) => !activeProactiveIds.has(i.id));

  const importantCount = snapshot.pendingCards.length + proactiveCalls.length + waitingReviews.length + proactiveReports.length;
  const showImportant = importantCount > 0 || !snapshot.connected || snapshot.t3.threads.some((t) => t.hasPendingRequest);
  const historyCount = doneLoops.length + historyProactive.length;

  const proactiveMode = proactiveView?.settings.mode ?? snapshot.proactive?.mode ?? "off";
  const usage = proactiveView?.usage;
  const warnAt = proactiveView?.settings.usageLimit ?? 70;
  const proactivePaused = proactiveView?.settings.paused ?? snapshot.proactive?.paused ?? false;
  const proactiveStatusLabel = proactiveMode === "off" ? "Off" : proactivePaused ? "Paused" : "Suggest on";

  // The two that Zeus runs itself, and every one scheduled on the computer.
  const schedules = [
    ...(snapshot.settings.morningBriefEnabled ? [{
      id: "morning-brief", title: "Morning brief",
      timing: sayWhen({ type: "fixed_time", timeOfDay: snapshot.settings.morningBriefTime }),
    }] : []),
    ...(snapshot.settings.eodWrapEnabled ? [{
      id: "evening-summary", title: "Evening summary",
      timing: sayWhen({ type: "fixed_time", timeOfDay: snapshot.settings.eodWrapTime || "17:30" }),
    }] : []),
    ...snapshot.t3.scheduledTasks.filter((task) => task.enabled !== false).map((task) => {
      const nextRun = task.nextRunAt ? new Date(task.nextRunAt) : null;
      return {
        id: task.id,
        title: task.title || "Scheduled T3 Task",
        timing: [
          sayWhen(task.schedule),
          nextRun && Number.isFinite(nextRun.getTime())
            ? `Next run ${nextRun.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`
            : "",
        ].filter(Boolean).join(" \u00b7 "),
      };
    }),
  ];

  /** A task that loses its due date moves to the fold, which opens so the task does not seem gone. */
  const editLoop: Props["onEditLoop"] = async (id, patch, was) => {
    await onEditLoop(id, patch, was);
    const loop = allLoops.find((l) => l.id === id);
    if (loop && patch.dueAt !== undefined && groupTasks([{ ...loop, dueAt: patch.dueAt }], today)[0]?.key === "none") setUndatedOpen(true);
  };

  const handleAddLoop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loopTitle.trim()) {
      quickInputRef.current?.focus();
      return;
    }
    setAddingLoop(true);
    setFormError(null);
    try {
      await onAddLoop({
        title: loopTitle.trim(),
        priority: loopPriority,
        dueAt: loopDueAt.trim() || undefined,
      });
      if (!loopDueAt.trim()) setUndatedOpen(true);
      setLoopTitle(unless(loopTitle, ""));
      setLoopDueAt(unless(loopDueAt, ""));
      setLoopPriority(unless(loopPriority, "normal"));
      setShowAddOptions(false);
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

  const handleRefresh = () => {
    setSyncing(true);
    const tasks: Array<Promise<unknown>> = [onSyncNow()];
    if (proactiveMode === "suggest" && !proactivePaused) {
      tasks.push(forYouApi.look().then((v) => { if (aliveRef.current && v && v.settings) { setProactiveView((current) => current && current.rev > v.rev ? current : v); setNow(Date.now()); } }).catch(() => {}));
    } else {
      tasks.push(forYouApi.get().then((v) => { if (aliveRef.current && v && v.settings) { setProactiveView((current) => current && current.rev > v.rev ? current : v); setNow(Date.now()); } }).catch(() => {}));
    }
    void Promise.allSettled(tasks).finally(() => { if (aliveRef.current) setSyncing(false); });
  };

  return (
    <div
      className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
      data-fy="tasks-root"
      data-mode={proactiveMode}
      data-paused={proactivePaused || undefined}
    >
      {/* The page runs on under the top controls, as the chat does, and fades there instead of being cut off. */}
      <div
        ref={pageRef}
        data-tasks-page
        className="flex-1 overflow-y-auto px-4 sm:px-6"
        style={{
          paddingTop: "calc(var(--bar-top) + 4.25rem + 6px)",
          paddingBottom: view === "tasks"
            ? `calc(var(--nav-bottom) + var(--nav-space) + ${showAddOptions ? "10rem" : "6.5rem"})`
            : "calc(var(--nav-bottom) + var(--nav-space) + 2rem)",
        }}
      >
        <div className="mx-auto max-w-2xl space-y-6">
          {/* The header is part of the page and scrolls away with it. */}
          {view === "tasks" ? (
            <header className="zt-header">
              <h1 className="zt-h1 font-serif-duet">Tasks</h1>
              {proactiveMode !== "off" && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={proactivePaused}
                  data-fy="pause"
                  data-paused={proactivePaused ? "true" : undefined}
                  disabled={proactiveBusy.has("settings")}
                  onClick={() => void runProactive("settings", () => forYouApi.set({ paused: !proactivePaused }))}
                  className="zt-pause-pill transition active:scale-[0.98]"
                >
                  {proactivePaused ? <><Play className="h-3.5 w-3.5" />Resume</> : <><Pause className="h-3.5 w-3.5" />Pause</>}
                </button>
              )}
              <button type="button" className="zt-round" aria-label="Check for changes" title="Check for changes" disabled={syncing} onClick={handleRefresh}>
                <RefreshCw className={`h-5 w-5 ${syncing ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                className={`zt-round ${proactiveMode === "suggest" && !proactivePaused ? "zt-round-dot" : ""}`}
                aria-label="Background review controls"
                title={`Background reviews (${proactiveStatusLabel})`}
                data-fy="open-controls"
                onClick={() => go("controls")}
              >
                <SlidersHorizontal className="h-5 w-5" />
              </button>
            </header>
          ) : (
            <header className="zt-header">
              <button type="button" className="zt-back" onClick={() => go("tasks")}><ChevronLeft className="h-5 w-5" />Tasks</button>
              <h1 className="zt-h1 sr-only">{view === "routines" ? "Routines" : "Background reviews"}</h1>
            </header>
          )}

          {view === "tasks" && <>
          {/* A task that was deleted elsewhere while its edit was open here: what was typed is not lost. */}
          {draftKeys("task:").filter((id) => !allLoops.some((l) => l.id === id)).map((id) => (
            <EditWithoutTask key={id} id={id} onAdd={(t) => onAddLoop({ ...t, notes: t.notes.trim() || undefined, dueAt: t.dueAt.trim() || undefined })} />
          ))}

          {proactiveMode !== "off" && usage != null && usage >= warnAt && (
            <p role="status" className="rounded-xl bg-[var(--warn-soft)] px-3 py-2 text-sm text-[var(--warn)]">
              Review account usage is at {Math.round(usage)}%. Starting more jobs uses more of your allowance.
            </p>
          )}

          {proactiveError && (
            <p role="alert" className="rounded-xl px-3 py-2 text-[13px]" style={{ background: "var(--err-soft)", color: "var(--err)" }}>
              {proactiveError}
            </p>
          )}

          {/* Important: collapsible Duet-style group for live T3 approvals/questions and active proactive suggestions, running jobs, and finished reviews. */}
          {showImportant && (
            <section className="space-y-2.5" aria-label="Important" data-fy="important">
              <button
                type="button"
                className="zt-important-btn"
                aria-expanded={importantOpen}
                onClick={() => setImportantOpen((v) => !v)}
              >
                <span>Important</span>
                {importantCount > 0 && <span className="zt-important-count">{"\u00b7"} {importantCount}</span>}
                <ChevronDown className={`h-4 w-4 transition-transform ${importantOpen ? "" : "-rotate-90"}`} style={{ color: "var(--text-muted)" }} />
              </button>
              {importantOpen && (
                <div className="space-y-2.5">
                  {!snapshot.connected && <p className="zt-empty">I can&apos;t reach your computer right now, so I can&apos;t tell whether a session is waiting for you.</p>}
                  {snapshot.connected && snapshot.pendingCards.length === 0 && snapshot.t3.threads.some((t) => t.hasPendingRequest) && (
                    <p className="zt-empty">A session waits for you. Its question is not shown here because session questions are turned off in Settings. Open Sessions to see which one.</p>
                  )}
                  {snapshot.pendingCards.map((card) => (
                    <DuetCardView key={card.id} card={card} onResolveCard={onResolveCard} onOpenSession={onOpenSession} onOpenArtifact={onOpenArtifact} />
                  ))}
                  {proactiveCalls.map((item) => (
                    <ProactiveCallCard
                      key={item.reviewCardId ?? item.id}
                      item={item}
                      now={now}
                      busy={[...proactiveBusy].find((key) => key.startsWith(`${item.id}:`)) ?? null}
                      onAct={actProactive}
                      onOpenSession={onOpenSession}
                    />
                  ))}
                  {waitingReviews.map((item) => (
                    <ProactiveWorkingCard
                      key={item.reviewCardId ?? item.id}
                      item={item}
                      now={now}
                      busy={[...proactiveBusy].find((key) => key.startsWith(`${item.id}:`)) ?? null}
                      reportCaution={proactiveView?.reportCaution ?? ""}
                      waitLimitMin={proactiveView?.waitLimitMin ?? 120}
                      onAct={actProactive}
                      onOpenSession={onOpenSession}
                    />
                  ))}
                  {proactiveReports.map((item) => (
                    <ProactiveReportCard
                      key={item.reviewCardId ?? item.id}
                      artifact={item.artifactId ? snapshot.artifacts.find((artifact) => artifact.id === item.artifactId) : undefined}
                      item={item}
                      now={now}
                      busy={[...proactiveBusy].find((key) => key.startsWith(`${item.id}:`)) ?? null}
                      reportCaution={proactiveView?.reportCaution ?? ""}
                      onAct={actProactive}
                      onOpenSession={onOpenSession}
                      onOpenArtifact={onOpenArtifact}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {backgroundReviews.length > 0 && (
            <section aria-label="Reviews in progress">
              <button type="button" className="zt-disclosure" data-fy="working-toggle" aria-expanded={workingOpen} onClick={() => setWorkingOpen((open) => !open)}>
                <span>Reviews in progress {"\u00b7"} {backgroundReviews.length}</span>
                <ChevronRight className={`h-4 w-4 transition-transform ${workingOpen ? "rotate-90" : ""}`} aria-hidden="true" />
              </button>
              {workingOpen && (
                <div className="space-y-2.5">
                  {backgroundReviews.map((item) => (
                    <ProactiveWorkingCard
                      key={item.reviewCardId ?? item.id}
                      item={item}
                      now={now}
                      busy={[...proactiveBusy].find((key) => key.startsWith(`${item.id}:`)) ?? null}
                      reportCaution={proactiveView?.reportCaution ?? ""}
                      waitLimitMin={proactiveView?.waitLimitMin ?? 120}
                      onAct={actProactive}
                      onOpenSession={onOpenSession}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {groupTasks(allLoops, today).map((group) => (
            <section key={group.key} aria-label={group.label}>
              {group.key === "none" ? (
                <button type="button" className="zt-disclosure" aria-expanded={undatedOpen} onClick={() => setUndatedOpen((open) => !open)}>
                  <span>To do without a due date {"\u00b7"} {group.tasks.length}</span>
                  <ChevronRight className={`h-4 w-4 transition-transform ${undatedOpen ? "rotate-90" : ""}`} aria-hidden="true" />
                </button>
              ) : (
                <h2 className={`zt-group zt-group-${group.key}`}>{group.label} {"\u00b7"} {group.tasks.length}</h2>
              )}
              {(group.key !== "none" || undatedOpen) && <div className="zt-task-list">
                {group.tasks.map((loop) => (
                  <TaskRow key={loop.id} loop={loop} today={today} onUpdate={onUpdateLoop} onEdit={editLoop} onDelete={onDeleteLoop} onOpenSession={onOpenSession} />
                ))}
              </div>}
            </section>
          ))}
          {activeLoops.length === 0 && (
            <p className="zt-empty">
              {importantCount > 0 ? "No open tasks." : "Nothing on your plate."} Tell Zeus to remember something, or add a task below.
            </p>
          )}

          <section className="zt-list" aria-label="More">
            <button type="button" className="zt-link" data-fy="controls-row" onClick={() => go("controls")}>
              <SlidersHorizontal className="h-5 w-5 shrink-0" style={{ color: "var(--text-muted)" }} />
              <span className="min-w-0 flex-1">Background reviews {"\u00b7"} {proactiveStatusLabel}</span>
              <ChevronRight className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
            </button>
          </section>

          <section aria-label="Scheduled">
            <button
              type="button"
              className="zt-disclosure"
              aria-expanded={scheduledOpen}
              onClick={() => setScheduledOpen((open) => !open)}
            >
              <span>Scheduled {"\u00b7"} {schedules.length}</span>
              <ChevronRight className={`h-4 w-4 shrink-0 transition-transform ${scheduledOpen ? "rotate-90" : ""}`} />
            </button>
            {scheduledOpen && (
              <div className="zt-schedules">
                {schedules.map((task) => (
                  <div key={task.id} className="zt-schedule-row">
                    <Clock className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="zt-schedule-title">{task.title}</div>
                      {task.timing && <div className="zt-schedule-time">{task.timing}</div>}
                    </div>
                  </div>
                ))}
                <button type="button" className="zt-manage-schedules" onClick={() => go("routines")}>
                  Manage schedules
                </button>
              </div>
            )}
          </section>

          <section aria-label="Resolved">
            {historyCount > 0 && (
              <button
                type="button"
                className="zt-disclosure"
                aria-expanded={historyOpen}
                data-fy="history-toggle"
                onClick={() => setHistoryOpen((v) => !v)}
              >
                <span>Resolved {"\u00b7"} {historyCount}</span>
                <ChevronRight className={`h-4 w-4 shrink-0 transition-transform ${historyOpen ? "rotate-90" : ""}`} style={{ color: "var(--text-muted)" }} />
              </button>
            )}
            {historyOpen && (
              <>
                {doneLoops.map((loop) => (
                  <TaskRow key={loop.id} loop={loop} today={today} onUpdate={onUpdateLoop} onEdit={onEditLoop} onDelete={onDeleteLoop} onOpenSession={onOpenSession} />
                ))}
                {historyProactive.map((item) => (
                  <ProactiveHistoryRow
                    key={item.id}
                    item={item}
                    now={now}
                    busy={[...proactiveBusy].find((key) => key.startsWith(`${item.id}:`)) ?? null}
                    reportCaution={proactiveView?.reportCaution ?? ""}
                    onAct={actProactive}
                    onOpenSession={onOpenSession}
                    onOpenArtifact={onOpenArtifact}
                  />
                ))}
              </>
            )}
          </section>
          </>}

          {/* Background reviews (How I work) controls subview */}
          {view === "controls" && (
            <section aria-label="Background reviews">
              <ProactiveControlsPanel
                summary={snapshot.proactive}
                view={proactiveView}
                onViewChange={(v) => { setProactiveView((current) => current && current.rev > v.rev ? current : v); setNow(Date.now()); }}
                defaultExpanded={true}
              />
            </section>
          )}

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

      {/* Duet-style sticky bottom quick-add bar anchored cleanly above GlassNav */}
      {view === "tasks" && (
        <div className="zt-quick-bar" data-fy="quick-add">
          <form onSubmit={handleAddLoop} className="zt-quick-form" aria-label="Add a task">
            {formError?.form === "loop" && (
              <p role="alert" className="px-3 pt-1 pb-1.5 text-[12.5px]" style={{ color: "var(--err)" }}>
                {formError.text}
              </p>
            )}
            <div className="zt-quick-row">
              <button
                type="button"
                className="zt-quick-opt-btn"
                aria-label="Task options"
                title="Due date and priority"
                aria-expanded={showAddOptions}
                onClick={() => setShowAddOptions((v) => !v)}
              >
                <Plus className={`h-[18px] w-[18px] transition-transform ${showAddOptions ? "rotate-45" : ""}`} />
              </button>
              <input
                ref={quickInputRef}
                type="text"
                value={loopTitle}
                onChange={(e) => setLoopTitle(e.target.value)}
                placeholder="Add a task..."
                aria-label="Add a task"
                className="zt-quick-input"
              />
              <button
                type="submit"
                disabled={addingLoop}
                data-empty={!loopTitle.trim() ? "true" : undefined}
                aria-label="Add a task"
                className="zt-quick-submit transition active:scale-[0.98]"
              >
                Add
              </button>
            </div>
            {showAddOptions && (
              <div className="zt-quick-opts">
                <input
                  type="text"
                  value={loopDueAt}
                  onChange={(e) => setLoopDueAt(e.target.value)}
                  placeholder="Due (optional)"
                  aria-label="Due"
                  className="zt-field"
                />
                <select
                  value={loopPriority}
                  onChange={(e) => setLoopPriority(e.target.value as DuetLoop["priority"])}
                  aria-label="Priority"
                  className="zt-field"
                >
                  <option value="high">High</option>
                  <option value="normal">Normal</option>
                  <option value="low">Low</option>
                </select>
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  );
};
