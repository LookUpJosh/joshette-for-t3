import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Activity,
  ArrowUp,
  Cpu,
  ExternalLink,
  GitBranch,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
} from "lucide-react";
import type {
  DuetWorkspaceSnapshot,
  T3PendingRequest,
  T3Thread,
  T3TimelineItem,
} from "../../../server/src/types";
import { api } from "../api";

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  threadId: string;
  onAskDuet: (prompt: string) => void;
  onAfterMutation: () => Promise<void>;
}

export const SessionView: React.FC<Props> = ({ snapshot, threadId, onAskDuet, onAfterMutation }) => {
  const [view, setView] = useState<"messages" | "activity">("messages");
  const [thread, setThread] = useState<T3Thread | null>(
    snapshot.t3.threads.find((t) => t.threadId === threadId) ?? null,
  );
  const [items, setItems] = useState<T3TimelineItem[]>([]);
  const [pending, setPending] = useState<T3PendingRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [freshSession, setFreshSession] = useState(false);
  const [sending, setSending] = useState(false);
  const [answerDraft, setAnswerDraft] = useState<Record<string, string>>({});
  const bottomRef = useRef<HTMLDivElement>(null);

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await api.getThreadDetail(threadId, view);
      setThread(data.thread);
      setItems(data.items);
      setPending(data.pendingRequests);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void load(false);
  }, [threadId, view]);

  // Auto-poll live transcript while session is running (pauses when tab is hidden)
  useEffect(() => {
    const s = (thread?.status || "").toLowerCase();
    const active = s === "running" || s === "working" || s === "in_progress";
    const intervalMs = active ? 2500 : 15000;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load(true);
    }, intervalMs);
    const onVisibility = () => {
      if (!document.hidden) {
        void load(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [threadId, view, thread?.status]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [items.length]);

  const summaryThread = snapshot.t3.threads.find((t) => t.threadId === threadId) ?? thread;
  const isRunning = ["running", "working", "in_progress"].includes((summaryThread?.status || "").toLowerCase());
  const isCoord = snapshot.coordinator.threadId === threadId;

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    setSending(true);
    try {
      await api.sendToThread(threadId, input.trim(), freshSession);
      setInput("");
      setFreshSession(false);
      await load(true);
      await onAfterMutation();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleModelChange = async (value: string) => {
    const [instanceId, model] = value.split("::");
    if (!instanceId || !model) return;
    await api.configureThread(threadId, { instanceId, model });
    await load(true);
    await onAfterMutation();
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
      {/* Session Header */}
      <header
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <h1 className="font-serif-duet truncate text-lg font-semibold">
              {summaryThread?.title || "T3 Session"}
            </h1>
            {isCoord && (
              <span
                className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                Duet Brain
              </span>
            )}
            <span
              className="rounded-full px-2 py-0.5 text-[10.5px] font-medium capitalize"
              style={{
                background: isRunning ? "var(--ok-soft)" : "var(--bg-subtle)",
                color: isRunning ? "var(--ok)" : "var(--text-secondary)",
              }}
            >
              {summaryThread?.status || "idle"}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
            <span>{summaryThread?.projectTitle || "Scratch"}</span>
            {summaryThread?.branch && (
              <>
                <span>·</span>
                <span className="inline-flex items-center gap-1 font-mono-duet">
                  <GitBranch className="h-3 w-3" />
                  {summaryThread.branch}
                </span>
              </>
            )}
            {summaryThread?.runtimeMode && (
              <>
                <span>·</span>
                <span className="font-mono-duet">{summaryThread.runtimeMode}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Live Provider/Model Switcher */}
          {snapshot.t3.capabilities.length > 0 && (
            <div className="flex items-center gap-1 rounded-lg border px-2 py-1 text-xs" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
              <Cpu className="h-3.5 w-3.5" style={{ color: "var(--text-muted)" }} />
              <select
                value={
                  summaryThread?.providerInstanceId && summaryThread?.model
                    ? `${summaryThread.providerInstanceId}::${summaryThread.model}`
                    : ""
                }
                onChange={(e) => void handleModelChange(e.target.value)}
                className="bg-transparent font-mono-duet text-[11px] outline-none"
                style={{ color: "var(--text-primary)" }}
                title="Switch provider/model on this T3 thread"
              >
                <option value="">
                  {summaryThread?.model ? `${summaryThread.providerInstanceId || "t3"} · ${summaryThread.model}` : "Default model"}
                </option>
                {snapshot.t3.capabilities
                  .filter((c) => c.models.length > 0)
                  .map((cap) => (
                    <optgroup key={cap.instanceId} label={cap.label || cap.instanceId}>
                      {cap.models.map((m) => (
                        <option key={`${cap.instanceId}::${m.slug}`} value={`${cap.instanceId}::${m.slug}`}>
                          {cap.label || cap.instanceId} · {m.name || m.slug}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </select>
            </div>
          )}

          {/* View Toggle */}
          <div className="flex rounded-lg border p-0.5" style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}>
            <button
              onClick={() => setView("messages")}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
              style={{
                background: view === "messages" ? "var(--bg-surface)" : "transparent",
                color: view === "messages" ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              <MessageSquare className="h-3 w-3" />
              Messages
            </button>
            <button
              onClick={() => setView("activity")}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
              style={{
                background: view === "activity" ? "var(--bg-surface)" : "transparent",
                color: view === "activity" ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              <Activity className="h-3 w-3" />
              Activity
            </button>
          </div>

          <button
            onClick={() =>
              onAskDuet(
                `Inspect T3 session "${summaryThread?.title || threadId}" (${threadId}) and give me a concise summary + recommended next step.`,
              )
            }
            className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Ask Duet
          </button>

          {isRunning && (
            <button
              onClick={async () => {
                await api.interruptThread(threadId, "Stopped from Duet Session Inspector");
                await load(true);
                await onAfterMutation();
              }}
              className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-white"
              style={{ background: "var(--err)" }}
            >
              <Square className="h-3 w-3 fill-current" />
              Stop
            </button>
          )}

          <button
            onClick={() => void load(false)}
            className="rounded-lg border p-1.5"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
            title="Refresh session"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          {summaryThread?.link && (
            <a
              href={summaryThread.link}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
              style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
            >
              Open in T3
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </header>

      {/* Pending Question Banner */}
      {pending.length > 0 && (
        <div
          className="shrink-0 border-b px-6 py-3"
          style={{ background: "var(--warn-soft)", borderColor: "var(--warn)" }}
        >
          {pending.map((req) => (
            <div key={req.requestId} className="mx-auto max-w-3xl space-y-2">
              <div className="text-xs font-semibold" style={{ color: "var(--warn)" }}>
                Session is waiting for your answer: {req.title}
              </div>
              <div className="text-xs">{req.message}</div>
              <div className="flex gap-2">
                <input
                  value={answerDraft[req.requestId] || ""}
                  onChange={(e) => setAnswerDraft((p) => ({ ...p, [req.requestId]: e.target.value }))}
                  placeholder="Type your answer to resume this T3 session…"
                  className="flex-1 rounded-lg border px-3 py-1.5 text-xs outline-none"
                  style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
                />
                <button
                  onClick={async () => {
                    const qId = req.questions?.[0]?.id || "answer";
                    await api.respondPendingRequest(threadId, req.requestId, {
                      [qId]: answerDraft[req.requestId] || "Proceed",
                    });
                    setAnswerDraft((p) => ({ ...p, [req.requestId]: "" }));
                    await load(true);
                    await onAfterMutation();
                  }}
                  className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-white"
                  style={{ background: "var(--accent)" }}
                >
                  Respond
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Timeline */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-3xl space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs" style={{ color: "var(--text-muted)" }}>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading live T3 Code transcript…
            </div>
          ) : error ? (
            <div className="rounded-xl border p-4 text-xs" style={{ background: "var(--err-soft)", borderColor: "var(--err)", color: "var(--err)" }}>
              {error}
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border p-6 text-center text-xs" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}>
              No messages in this T3 Code session yet. Send a prompt below to kick it off.
            </div>
          ) : (
            items.map((it, idx) => {
              if (it.role === "user") {
                return (
                  <div key={it.itemId || idx} className="flex justify-end">
                    <div
                      className="max-w-[85%] rounded-2xl rounded-br-sm border px-4 py-2.5 text-sm whitespace-pre-wrap"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                    >
                      {it.text}
                    </div>
                  </div>
                );
              }
              if (it.role === "assistant") {
                return (
                  <div
                    key={it.itemId || idx}
                    className="rounded-2xl border p-4"
                    style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                  >
                    <div className="mb-1.5 flex items-center justify-between text-[11px]" style={{ color: "var(--text-muted)" }}>
                      <span className="font-mono-duet font-medium">{summaryThread?.model || "T3 Agent"}</span>
                      {it.createdAt && <span>{new Date(it.createdAt).toLocaleTimeString()}</span>}
                    </div>
                    <div className="duet-prose">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{it.text || ""}</ReactMarkdown>
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={it.itemId || idx}
                  className="rounded-lg border px-3 py-2 text-xs"
                  style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                >
                  <span className="font-mono-duet font-semibold">{it.title || it.toolName || it.kind}</span>
                  {it.text && <span className="ml-2 opacity-80">{it.text.slice(0, 260)}</span>}
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Direct Session Steering Composer */}
      <form onSubmit={handleSend} className="shrink-0 border-t px-6 py-3" style={{ borderColor: "var(--border-subtle)" }}>
        <div
          className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border px-3 py-2"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend(e);
              }
            }}
            placeholder={`Steer "${summaryThread?.title || "this session"}" directly in T3 Code…`}
            className="flex-1 resize-none bg-transparent px-1 py-1 text-sm outline-none"
          />
          <button
            type="button"
            onClick={() => setFreshSession((v) => !v)}
            className="flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition"
            style={{
              borderColor: freshSession ? "var(--accent)" : "var(--border-subtle)",
              background: freshSession ? "var(--accent-soft)" : "transparent",
              color: freshSession ? "var(--accent)" : "var(--text-muted)",
            }}
            title="Start a fresh provider session context on next turn (--fresh)"
          >
            <RotateCcw className="h-3 w-3" />
            Fresh
          </button>
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="flex h-8 w-8 items-center justify-center rounded-xl text-white disabled:opacity-35"
            style={{ background: "var(--accent)" }}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
          </button>
        </div>
      </form>
    </div>
  );
};
