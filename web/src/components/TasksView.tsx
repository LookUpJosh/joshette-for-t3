import React, { useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  Square,
  Sun,
  Terminal,
  Trash2,
} from "lucide-react";
import type { DuetWorkspaceSnapshot } from "../../../server/src/types";
import { DuetCardView } from "./DuetCardView";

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

export const TasksView: React.FC<Props> = ({
  snapshot,
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onInterruptSession,
  onOpenNewSession,
  onRunMorningBrief,
  onCreateScheduledTask,
  onDeleteScheduledTask,
  onRunScheduledTaskNow,
  onSyncNow,
}) => {
  const [statusFilter, setStatusFilter] = useState<"all" | "running" | "waiting" | "completed">("all");
  const [showNewSchedule, setShowNewSchedule] = useState(false);
  const [schedTitle, setSchedTitle] = useState("");
  const [schedPrompt, setSchedPrompt] = useState("");
  const [schedProjectId, setSchedProjectId] = useState("");
  const [schedType, setSchedType] = useState<"fixed_time" | "interval">("fixed_time");
  const [schedTime, setSchedTime] = useState("09:00");
  const [schedEveryMin, setSchedEveryMin] = useState("60");
  const [creating, setCreating] = useState(false);

  const threads = snapshot.t3.threads.filter((t) => {
    const s = t.status.toLowerCase();
    if (statusFilter === "running") return s === "running" || s === "working" || s === "in_progress";
    if (statusFilter === "waiting") return t.hasPendingRequest || s.includes("wait") || s.includes("input");
    if (statusFilter === "completed") return s === "completed" || s === "idle";
    return true;
  });

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedPrompt.trim()) return;
    setCreating(true);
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
      setSchedTitle("");
      setSchedPrompt("");
      setShowNewSchedule(false);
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
          <h1 className="font-serif-duet text-xl font-semibold">Tasks & Automations</h1>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            Monitor live T3 Code sessions, resolve waiting approvals, and schedule recurring jobs.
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

      <div className="flex-1 overflow-y-auto px-6 py-6">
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
                All clear—no T3 Code sessions or Duet recommendations are waiting for your approval right now.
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
              {threads.map((t) => {
                const s = t.status.toLowerCase();
                const isRunning = s === "running" || s === "working" || s === "in_progress";
                const isFailed = s === "failed" || s === "error";
                return (
                  <div
                    key={t.threadId}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 transition hover:shadow-xs"
                    style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 rounded-full ${isRunning ? "animate-pulse-soft" : ""}`}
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
                          className="rounded-full px-2 py-0.5 text-[10px] font-medium capitalize"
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

            {showNewSchedule && (
              <form
                onSubmit={handleCreateSchedule}
                className="space-y-3 rounded-xl border p-4"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
              >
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
                      onClick={() => setShowNewSchedule(false)}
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
