import { MadePage } from "./MadePage";
import { useSessionClock } from "../useSessionClock";
import { placeOf } from "../computers";
import { BACKGROUND_WORK, inBackground, isReplying, quietLabel } from "../sessionState";
import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import { tableComponents } from "./MarkdownTable";
import { useDocument } from "../documentText";
import remarkGfm from "remark-gfm";
import {
  Brain,
  ExternalLink,
  FileText,
  Pin,
  Plus,
  Laptop,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import type { DuetWorkspaceSnapshot } from "../../../server/src/types";

interface Props {
  sessionsCurrent: boolean;
  snapshot: DuetWorkspaceSnapshot;
  selectedArtifactId: string | null;
  onClose: () => void;
  onOpenSession: (threadId: string) => void;
  onOpenNewSession: () => void;
  onOpenMake: (artifactId: string) => void;
  onPinArtifact: (artifactId: string) => void;
  onOpenRulesSettings: () => void;
}

export const RightPanel: React.FC<Props> = ({
  snapshot, sessionsCurrent,
  selectedArtifactId,
  onClose,
  onOpenSession,
  onOpenNewSession,
  onOpenMake,
  onPinArtifact,
  onOpenRulesSettings,
}) => {
  const [tab, setTab] = useState<"radar" | "artifact" | "memory">(selectedArtifactId ? "artifact" : "radar");
  const artifact =
    (selectedArtifactId ? snapshot.artifacts.find((a) => a.id === selectedArtifactId) : null) ??
    snapshot.artifacts[0] ??
    null;

  const { doc, problem } = useDocument(tab === "artifact" ? artifact : null);

  const waiting = snapshot.pendingCards.filter((c) => c.kind !== "t3_question" || c.wait).length + snapshot.t3.pendingRequests.length;
  const now = useSessionClock();
  const activeThreads = snapshot.t3.threads.filter((t) => isReplying(t) || inBackground(t) || t.hasPendingRequest);

  return (
    <>
    <div className="fixed inset-0 z-40 bg-black/30 xl:hidden" onClick={onClose} aria-hidden />
    <aside
      aria-label="Sessions on your computer"
      className="fixed inset-x-0 bottom-0 z-50 flex max-h-[78dvh] flex-col overflow-hidden rounded-t-[28px] border-t pb-[env(safe-area-inset-bottom)] xl:static xl:h-full xl:max-h-none xl:w-[340px] xl:shrink-0 xl:rounded-none xl:border-t-0 xl:border-l xl:pb-0"
      style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
    >
      <div
        className="flex items-center justify-between border-b px-3 py-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-1">
          <button
            onClick={() => setTab("radar")}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
            style={{
              background: tab === "radar" ? "var(--bg-surface)" : "transparent",
              color: tab === "radar" ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            <Laptop className="h-3.5 w-3.5" />
            Sessions
          </button>
          <button
            onClick={() => setTab("artifact")}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
            style={{
              background: tab === "artifact" ? "var(--bg-surface)" : "transparent",
              color: tab === "artifact" ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            <FileText className="h-3.5 w-3.5" />
            Document
          </button>
          <button
            onClick={() => setTab("memory")}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
            style={{
              background: tab === "memory" ? "var(--bg-surface)" : "transparent",
              color: tab === "memory" ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            <Brain className="h-3.5 w-3.5" />
            What Zeus knows
          </button>
        </div>
        <button
          onClick={onClose}
          className="flex h-10 w-10 items-center justify-center rounded-full transition hover:opacity-75"
          style={{ color: "var(--text-muted)" }}
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {tab === "radar" && (
          <div className="space-y-4">
            <button type="button" onClick={onOpenNewSession} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--accent-soft)] px-3 text-sm font-semibold text-[var(--accent)]">
              <Plus size={16} aria-hidden="true" /> New session
            </button>
            <div className="grid grid-cols-2 gap-2">
              <div
                className="rounded-xl border p-3"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
              >
                <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  Working now
                </div>
                <div className="mt-0.5 font-serif-duet text-2xl font-semibold">
                  {activeThreads.length}
                  <span className="ml-1 font-sans text-xs font-normal" style={{ color: "var(--text-muted)" }}>
                    / {snapshot.t3.threads.filter((t) => t.threadId !== snapshot.settings.coordinatorThreadId && t.threadId !== snapshot.settings.voiceCoordinatorThreadId).length}
                  </span>
                </div>
              </div>
              <div
                className="rounded-xl border p-3"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
              >
                <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  Waiting for you
                </div>
                <div
                  className="mt-0.5 font-serif-duet text-2xl font-semibold"
                  style={{ color: waiting > 0 ? "var(--warn)" : "var(--ok)" }}
                >
                  {waiting}
                </div>
              </div>
            </div>

            <div>
              <div className="mb-2 text-[11px] font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                Sessions working now
              </div>
              {activeThreads.length === 0 ? (
                <div
                  className="rounded-xl border p-3.5 text-xs"
                  style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
                >
                  No sessions actively running right now.
                </div>
              ) : (
                <div className="space-y-2">
                  {activeThreads.map((t) => (
                    <button
                      key={t.threadId}
                      onClick={() => onOpenSession(t.threadId)}
                      className="w-full rounded-xl border p-3 text-left transition hover:shadow-xs"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 rounded-full animate-pulse-soft"
                          style={{ background: t.hasPendingRequest ? "var(--warn)" : "var(--ok)" }}
                        />
                        <span className="truncate text-xs font-semibold">{t.title}</span>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 truncate text-[11px]" style={{ color: "var(--text-muted)" }}>
                        <Terminal className="h-3 w-3 shrink-0" />
                        <span className="truncate">{placeOf(t, "Scratch")}</span>
                        {quietLabel(t, now, sessionsCurrent) && <span className="shrink-0">{quietLabel(t, now, sessionsCurrent)}</span>}
                        {inBackground(t) && <span className="shrink-0">· {BACKGROUND_WORK}</span>}
                        {t.model && (
                          <>
                            <span>·</span>
                            <span className="font-mono-duet">{t.model}</span>
                          </>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {snapshot.t3.projects.length > 0 && (
              <div>
                <div className="mb-2 text-[11px] font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                  Projects ({snapshot.t3.projects.length})
                </div>
                <div className="space-y-1">
                  {snapshot.t3.projects.slice(0, 8).map((p) => (
                    <div
                      key={p.id}
                      className="rounded-lg border px-2.5 py-2 text-xs"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                    >
                      <div className="truncate font-medium">{p.title}</div>
                      <div className="truncate font-mono-duet text-[10px]" style={{ color: "var(--text-muted)" }}>
                        {[p.computer, p.workspaceRoot || "Workspace"].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "artifact" &&
          (artifact ? (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-serif-duet text-base font-semibold">{artifact.title}</div>
                  <div className="text-[11px] uppercase" style={{ color: "var(--text-muted)" }}>
                    Document · {artifact.type}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => onPinArtifact(artifact.id)}
                    className="rounded-lg border p-1.5"
                    style={{
                      borderColor: artifact.pinnedToSidebar ? "var(--accent)" : "var(--border-subtle)",
                      color: artifact.pinnedToSidebar ? "var(--accent)" : "var(--text-secondary)",
                    }}
                    title="Pin to sidebar"
                  >
                    <Pin className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => onOpenMake(artifact.id)}
                    className="rounded-lg border p-1.5"
                    style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                    title="Open in Make"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div
                className="duet-prose rounded-xl border p-4 text-xs"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
              >
                {!doc ? (
                  <p role="status">{problem ?? "Loading…"}</p>
                ) : artifact.type === "html" ? (
                  <MadePage key={artifact.id} current={doc.updatedAt === artifact.updatedAt}
                    autoOpen={artifact.id === selectedArtifactId}
                    title={artifact.title}
                    srcDoc={doc.content}
                    sandbox="allow-scripts"
                    className="h-96 w-full rounded border-0 bg-white"
                  />
                ) : (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={tableComponents}>{doc.content}</ReactMarkdown>
                )}
              </div>
            </div>
          ) : (
            <div className="text-xs" style={{ color: "var(--text-muted)" }}>
              No artifact selected.
            </div>
          ))}

        {tab === "memory" && (
          <div className="space-y-4">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                  Rules ({snapshot.rules.filter((r) => r.enabled).length} active)
                </span>
                <button
                  onClick={onOpenRulesSettings}
                  className="text-[11px] font-medium"
                  style={{ color: "var(--accent)" }}
                >
                  Manage
                </button>
              </div>
              <div className="space-y-1.5">
                {snapshot.rules.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-lg border p-2.5 text-xs"
                    style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", opacity: r.enabled ? 1 : 0.5 }}
                  >
                    <div className="flex items-center gap-1.5 font-medium">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0" style={{ color: r.mode === "auto_allow" ? "var(--ok)" : "var(--warn)" }} />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{r.name}</span>
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {r.mode === "auto_allow" ? "Auto-allow" : "Always ask"} · {r.actionType}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-2 text-[11px] font-semibold tracking-wider uppercase" style={{ color: "var(--text-muted)" }}>
                What Zeus knows ({snapshot.memories.length})
              </div>
              <div className="space-y-1.5">
                {snapshot.memories.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-lg border p-2.5 text-xs"
                    style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                  >
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                      style={{ background: "var(--bg-subtle)", color: "var(--text-muted)" }}
                    >
                      {m.category}
                    </span>
                    <p className="mt-1 leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                      {m.content}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
    </>
  );
};
