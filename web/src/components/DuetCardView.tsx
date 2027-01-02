import { BriefPreview } from "./BriefPreview";
import { QuestionCard } from "./QuestionCard";
import { SessionCard } from "./SessionCard";
import React, { useState } from "react";
import {
  ArrowUpRight,
  Check,
  CalendarClock,
  Clock,
  FileText,
  Pin,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
  XCircle,
} from "lucide-react";
import { canAlwaysAllow } from "../../../server/src/duet/standingRules";
import type { DocumentSummary, DuetCard } from "../../../server/src/types";

interface Props {
  card: DuetCard;
  artifact?: DocumentSummary;
  onResolveCard: (
    cardId: string,
    decision: "allow_once" | "always_allow" | "deny" | "respond",
    answers?: Record<string, unknown>,
  ) => Promise<void>;
  onOpenSession: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
  onPinArtifact?: (artifactId: string) => void;
  onAskAboutSession?: (threadId: string, title: string) => void;
  /** This question is shown in full elsewhere on the screen; here it is one line that leads there. */
  onShowQuestion?: () => void;
  /** For a finished session's card: it ended with a question that is still open. */
  asking?: boolean;
  /** That question's own card. */
  question?: DuetCard;
}

export const DuetCardView: React.FC<Props> = ({
  card,
  artifact,
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onPinArtifact,
  onAskAboutSession,
  onShowQuestion,
  asking,
  question,
}) => {
  const [busy, setBusy] = useState(false);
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
        className="rounded-[22px] border px-4 py-3.5"
        style={{
          background: "var(--bg-assistant-card)",
          borderColor: "var(--border-subtle)",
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
              <div className="font-serif-duet text-base font-semibold leading-snug [overflow-wrap:anywhere]">{card.title}</div>
              {card.subtitle && (
                <div className="text-xs [overflow-wrap:anywhere]" style={{ color: "var(--text-secondary)" }}>
                  {card.subtitle}
                </div>
              )}
            </div>
          </div>
          <span
            className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={{ background: "var(--bg-surface)", color: "var(--accent)" }}
          >
            {/^(?:EOD|Evening summary)/.test(card.title) ? "Evening summary" : "Morning brief"}
          </span>
        </div>
      </div>
    );
  }

  if (card.kind === "reminder") {
    const meta = card.metadata ?? {};
    const text = (k: string) => (typeof meta[k] === "string" ? (meta[k] as string) : "");
    const isPending = card.status === "pending";
    const finished = text("outcome") || (card.status === "info" ? "Open this in Everything to act on it." : "");
    const act = (action: "done" | "later" | "start") => void runAction("respond", { action });
    return (
      <div
        className="rounded-[22px] border px-4 py-3.5"
        style={{ background: "var(--bg-surface)", borderColor: isPending ? "var(--accent)" : "var(--border-subtle)" }}
      >
        <div className="flex items-start gap-2.5">
          <div
            className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <CalendarClock className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[15.5px] font-semibold leading-snug [overflow-wrap:anywhere]">{card.title}</div>
            {card.subtitle && <div className="text-xs [overflow-wrap:anywhere]" style={{ color: "var(--text-secondary)" }}>{card.subtitle}</div>}
          </div>
        </div>
        {card.body && <p className="mt-2.5 text-[14.5px] leading-relaxed [overflow-wrap:anywhere]">{card.body}</p>}
        {text("earlier") && (
          <p className="mt-1.5 text-[13px] leading-relaxed [overflow-wrap:anywhere]" style={{ color: "var(--warn)" }}>
            That day is {text("clash")}. Better done by {text("earlier")}.
          </p>
        )}
        {text("movedFrom") && (
          <p className="mt-1.5 text-[13px] [overflow-wrap:anywhere]" style={{ color: "var(--text-secondary)" }}>Moved from {text("movedFrom")}.</p>
        )}
        {card.recommendation && (
          <div className="mt-2 rounded-lg px-3 py-2 text-[13.5px] [overflow-wrap:anywhere]" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
            <span className="font-semibold" style={{ color: "var(--text-primary)" }}>Next: </span>
            {card.recommendation}
          </div>
        )}
        {text("source") && (
          <p className="mt-2 text-[11.5px] [overflow-wrap:anywhere]" style={{ color: "var(--text-muted)" }}>From {text("source")}</p>
        )}
        {isPending ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy} onClick={() => act("done")}
              className="flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white transition disabled:opacity-50"
              style={{ background: "var(--accent)" }}>
              <Check className="h-3.5 w-3.5" />
              Done
            </button>
            <button type="button" disabled={busy} onClick={() => act("later")}
              className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition hover:opacity-80 disabled:opacity-50"
              style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}>
              <Clock className="h-3.5 w-3.5" />
              Remind me later
            </button>
            <button type="button" disabled={busy} onClick={() => act("start")}
              className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition disabled:opacity-50"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
              <Sparkles className="h-3.5 w-3.5" />
              Start this
            </button>
          </div>
        ) : finished ? (
          <p className="mt-2.5 text-xs" style={{ color: "var(--text-secondary)" }}>{finished}</p>
        ) : null}
        {err && isPending && <p role="alert" className="mt-2 text-xs" style={{ color: "var(--err)" }}>{err}</p>}
      </div>
    );
  }

  if (card.kind === "artifact_created") {
    if (artifact?.type === "brief") {
      return (
        <div className="w-full max-w-md">
          <button type="button" className="block w-full rounded-xl text-left focus-visible:outline-[var(--accent)]"
            aria-label={`Open ${artifact.title}`} onClick={() => onOpenArtifact(artifact.id)}>
            <BriefPreview artifact={artifact} />
            <span className="mt-1.5 flex items-center gap-1 px-1 text-xs font-medium text-[var(--accent)]">
              Open brief <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          </button>
          {onPinArtifact && <button type="button" onClick={() => onPinArtifact(artifact.id)}
            className="mt-1.5 flex items-center gap-1 px-1 py-2 text-xs text-[var(--text-secondary)]">
            <Pin className="h-3.5 w-3.5" aria-hidden="true" /> Pin
          </button>}
        </div>
      );
    }
    return (
      <div
        className="flex flex-col gap-3 rounded-2xl border px-4 py-3 shadow-[0_1px_4px_rgba(30,20,38,0.05)] transition hover:shadow-sm sm:flex-row sm:items-center sm:justify-between"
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
              {card.subtitle || "Document"} {card.body ? `· ${card.body}` : ""}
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

  if (card.kind === "session_event") return <SessionCard card={card} onOpenSession={onOpenSession} onAskAboutSession={onAskAboutSession} asking={asking} question={question} />;

  if (card.kind === "t3_question") return <QuestionCard key={card.id} card={card} onOpenSession={onOpenSession} onShow={onShowQuestion} onDismiss={() => onResolveCard(card.id, "deny")} />;

  // Default: Duet Recommendation / Approval Card
  const isPending = card.status === "pending";
  return (
    <div
      className="rounded-xl border p-4 shadow-xs [overflow-wrap:anywhere]"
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
          <div className="min-w-0">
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
        <p className="mt-2.5 whitespace-pre-line text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {card.body}
        </p>
      )}
      {card.recommendation && (
        <div
          className="mt-2 rounded-lg px-3 py-2 text-xs"
          style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}
        >
          <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
            Zeus recommends:{" "}
          </span>
          {card.recommendation}
        </div>
      )}

      {isPending && (
        <div className="mt-3 flex flex-wrap items-center gap-2" data-approval={card.id}>
          <button
            disabled={busy}
            onClick={() => void runAction("allow_once")}
            className="flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white transition disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            <Check className="h-3.5 w-3.5" />
            Allow once
          </button>
          {card.action && canAlwaysAllow(card.action.type) && <button
            disabled={busy}
            onClick={() => void runAction("always_allow")}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-80 disabled:opacity-50"
            style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Always allow (Add Rule)
          </button>}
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
