import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  HelpCircle,
  Pin,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import type { DuetCard } from "../../../server/src/types";

interface Props {
  card: DuetCard;
  onResolveCard: (
    cardId: string,
    decision: "allow_once" | "always_allow" | "deny" | "respond",
    answers?: Record<string, unknown>,
  ) => Promise<void>;
  onOpenSession: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
  onPinArtifact?: (artifactId: string) => void;
  onAskAboutSession?: (threadId: string, title: string) => void;
}

export const DuetCardView: React.FC<Props> = ({
  card,
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onPinArtifact,
  onAskAboutSession,
}) => {
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [freeText, setFreeText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const runAction = async (
    decision: "allow_once" | "always_allow" | "deny" | "respond",
    payloadAnswers?: Record<string, unknown>,
  ) => {
    setBusy(true);
    setErr(null);
    try {
      await onResolveCard(card.id, decision, payloadAnswers);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (card.kind === "morning_brief") {
    return (
      <div
        className="rounded-xl border px-4 py-3.5"
        style={{
          background: "linear-gradient(135deg, var(--accent-soft) 0%, var(--bg-surface) 72%)",
          borderColor: "var(--border-strong)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{ background: "var(--bg-surface)", color: "var(--accent)" }}
            >
              <Sun className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="font-serif-duet text-base font-semibold leading-snug break-words">{card.title}</div>
              {card.subtitle && (
                <div className="text-xs break-words" style={{ color: "var(--text-secondary)" }}>
                  {card.subtitle}
                </div>
              )}
            </div>
          </div>
          <span
            className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={{ background: "var(--bg-surface)", color: "var(--accent)" }}
          >
            Morning Brief
          </span>
        </div>
      </div>
    );
  }

  if (card.kind === "artifact_created") {
    return (
      <div
        className="flex flex-col gap-3 rounded-xl border px-4 py-3 transition hover:shadow-xs sm:flex-row sm:items-center sm:justify-between"
        style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <FileText className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{card.title}</div>
            <div className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
              {card.subtitle || "Make Artifact"} {card.body ? `· ${card.body}` : ""}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {card.artifactId && onPinArtifact && (
            <button
              onClick={() => onPinArtifact(card.artifactId!)}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-80"
              style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
              title="Pin to sidebar"
            >
              <Pin className="h-3.5 w-3.5" />
              Pin
            </button>
          )}
          {card.artifactId && (
            <button
              onClick={() => onOpenArtifact(card.artifactId!)}
              className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white transition"
              style={{ background: "var(--accent)" }}
            >
              Open
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  }

  if (card.kind === "session_event") {
    const isFailed = card.status === "failed";
    return (
      <div
        className="rounded-xl border px-3.5 py-3 sm:px-4"
        style={{
          background: "var(--bg-surface)",
          borderColor: isFailed ? "var(--err)" : "var(--border-subtle)",
        }}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <div
              className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
              style={{
                background: isFailed ? "var(--err-soft)" : "var(--ok-soft)",
                color: isFailed ? "var(--err)" : "var(--ok)",
              }}
            >
              {isFailed ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold leading-snug break-words">{card.title}</div>
              {card.subtitle && (
                <div className="mt-0.5 text-xs font-mono-duet break-words" style={{ color: "var(--text-muted)" }}>
                  {card.subtitle}
                </div>
              )}
              {card.body && (
                <div className="mt-1 text-xs leading-relaxed break-words" style={{ color: "var(--text-secondary)" }}>
                  {card.body.replace(/\*\*/g, "")}
                </div>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-9 sm:pl-0">
            {card.threadId && (
              <button
                onClick={() => onOpenSession(card.threadId!)}
                className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
                style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
              >
                <Terminal className="h-3 w-3" />
                Inspect
              </button>
            )}
            {card.threadId && onAskAboutSession && (
              <button
                onClick={() => onAskAboutSession(card.threadId!, card.title)}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Sparkles className="h-3 w-3" />
                Ask Duet
              </button>
            )}
            {card.threadLink && (
              <a
                href={card.threadLink}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition hover:opacity-80"
                style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                title="Open in T3 Code"
              >
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (card.kind === "t3_question") {
    const isPending = card.status === "pending";
    const questions = card.questions ?? [];

    const handleSubmitQuestion = () => {
      const payload: Record<string, unknown> = {};
      if (questions.length > 0) {
        for (const q of questions) {
          const val = answers[q.id];
          if (val !== undefined) payload[q.id] = val;
        }
        if (Object.keys(payload).length === 0 && freeText.trim()) {
          payload[questions[0].id] = freeText.trim();
        }
      } else if (freeText.trim()) {
        payload.answer = freeText.trim();
      }
      void runAction("respond", payload);
    };

    return (
      <div
        className="rounded-xl border p-4 shadow-xs"
        style={{
          background: "var(--bg-surface)",
          borderColor: isPending ? "var(--warn)" : "var(--border-subtle)",
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{
                background: isPending ? "var(--warn-soft)" : "var(--ok-soft)",
                color: isPending ? "var(--warn)" : "var(--ok)",
              }}
            >
              <HelpCircle className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold">{card.title}</div>
              {card.subtitle && (
                <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                  {card.subtitle}
                </div>
              )}
            </div>
          </div>
          <span
            className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={{
              background: isPending ? "var(--warn-soft)" : "var(--ok-soft)",
              color: isPending ? "var(--warn)" : "var(--ok)",
            }}
          >
            {isPending ? "Needs Input" : "Answered"}
          </span>
        </div>

        {isPending ? (
          <div className="mt-3 space-y-3">
            {questions.length > 0 ? (
              questions.map((q) => (
                <div key={q.id} className="space-y-1.5">
                  <div className="text-xs font-medium">{q.question}</div>
                  {q.options && q.options.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {q.options.map((opt) => {
                        const selected = q.multiSelect
                          ? Array.isArray(answers[q.id]) && (answers[q.id] as string[]).includes(opt.label)
                          : answers[q.id] === opt.label;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => {
                              setAnswers((prev) => {
                                if (q.multiSelect) {
                                  const cur = Array.isArray(prev[q.id]) ? (prev[q.id] as string[]) : [];
                                  const next = cur.includes(opt.label)
                                    ? cur.filter((v) => v !== opt.label)
                                    : [...cur, opt.label];
                                  return { ...prev, [q.id]: next };
                                }
                                return { ...prev, [q.id]: opt.label };
                              });
                            }}
                            className="rounded-lg border px-3 py-1.5 text-left text-xs transition"
                            style={{
                              borderColor: selected ? "var(--accent)" : "var(--border-subtle)",
                              background: selected ? "var(--accent-soft)" : "var(--bg-subtle)",
                              color: selected ? "var(--accent)" : "var(--text-primary)",
                            }}
                          >
                            <div className="font-medium">{opt.label}</div>
                            {opt.description && (
                              <div className="text-[11px] opacity-80">{opt.description}</div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ))
            ) : (
              card.body && (
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {card.body}
                </p>
              )
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={freeText}
                onChange={(e) => setFreeText(e.target.value)}
                placeholder="Or type a custom answer…"
                className="flex-1 rounded-lg border px-3 py-1.5 text-xs outline-none"
                style={{
                  background: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                disabled={busy}
                onClick={handleSubmitQuestion}
                className="flex items-center gap-1 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white transition disabled:opacity-50"
                style={{ background: "var(--accent)" }}
              >
                <Check className="h-3.5 w-3.5" />
                Send Answer
              </button>
              {card.threadId && (
                <button
                  onClick={() => onOpenSession(card.threadId!)}
                  className="rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                >
                  Open Session
                </button>
              )}
            </div>
            {err && (
              <div className="text-xs" style={{ color: "var(--err)" }}>
                {err}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-2 text-xs" style={{ color: "var(--text-secondary)" }}>
            {card.body || "Response sent to T3 Code session."}
          </div>
        )}
      </div>
    );
  }

  // Default: Duet Recommendation / Approval Card
  const isPending = card.status === "pending";
  return (
    <div
      className="rounded-xl border p-4 shadow-xs"
      style={{
        background: "var(--bg-surface)",
        borderColor: isPending ? "var(--accent)" : "var(--border-subtle)",
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div
            className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{
              background:
                card.status === "approved"
                  ? "var(--ok-soft)"
                  : card.status === "denied" || card.status === "failed"
                    ? "var(--err-soft)"
                    : "var(--accent-soft)",
              color:
                card.status === "approved"
                  ? "var(--ok)"
                  : card.status === "denied" || card.status === "failed"
                    ? "var(--err)"
                    : "var(--accent)",
            }}
          >
            {card.status === "denied" ? (
              <XCircle className="h-4 w-4" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )}
          </div>
          <div>
            <div className="text-sm font-semibold">{card.title}</div>
            {card.subtitle && (
              <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                {card.subtitle}
              </div>
            )}
          </div>
        </div>
        <span
          className="rounded-full px-2.5 py-0.5 text-[11px] font-medium capitalize"
          style={{
            background:
              card.status === "pending"
                ? "var(--accent-soft)"
                : card.status === "approved"
                  ? "var(--ok-soft)"
                  : "var(--err-soft)",
            color:
              card.status === "pending"
                ? "var(--accent)"
                : card.status === "approved"
                  ? "var(--ok)"
                  : "var(--err)",
          }}
        >
          {card.status === "pending" ? "Approval Needed" : card.status}
        </span>
      </div>

      {card.body && (
        <p className="mt-2.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {card.body}
        </p>
      )}
      {card.recommendation && (
        <div
          className="mt-2 rounded-lg px-3 py-2 text-xs"
          style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}
        >
          <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
            Duet recommends:{" "}
          </span>
          {card.recommendation}
        </div>
      )}

      {isPending && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            disabled={busy}
            onClick={() => void runAction("allow_once")}
            className="flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white transition disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            <Check className="h-3.5 w-3.5" />
            Allow once
          </button>
          <button
            disabled={busy}
            onClick={() => void runAction("always_allow")}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-80 disabled:opacity-50"
            style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Always allow (Add Rule)
          </button>
          <button
            disabled={busy}
            onClick={() => void runAction("deny")}
            className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:opacity-80 disabled:opacity-50"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-3.5 w-3.5" />
            Dismiss
          </button>
        </div>
      )}

      {err && (
        <div className="mt-2 text-xs" style={{ color: "var(--err)" }}>
          {err}
        </div>
      )}
    </div>
  );
};
