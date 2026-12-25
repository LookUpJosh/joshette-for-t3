import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp } from "lucide-react";
import type { DuetCard, DuetMessage } from "../../../server/src/types";
import { sessionCardWords } from "../../../server/src/duet/outcome";
import { summarySentence, type ReturnSummary as Summary } from "../returnSummary";
import { whenSaid } from "../searchText";
import { NAMED } from "../sessionRuns";

/** A line between messages that says when: the day when it changes, the time after a long gap. */
export const TimeLine: React.FC<{ label: string }> = ({ label }) => (
  <div data-time-line className="zr-time">{label}</div>
);

/**
 * What stands in front of the unread part of a chat: one sentence, then what waits on the reader, then what stopped, then
 * everything that finished as one folded card. The notices themselves stay in the chat below, in order.
 */
export const ReturnSummary: React.FC<{
  summary: Summary;
  /** A waiting card, drawn in full so it can be answered here. */
  renderCard: (card: DuetCard) => React.ReactNode;
  onOpenSession: (threadId: string) => void;
  computerOf: (threadId: string) => string | undefined;
}> = ({ summary, renderCard, onOpenSession, computerOf }) => {
  const [all, setAll] = useState(false);
  const card = (m: DuetMessage) => m.cards!.find((c) => c.kind === "session_event")!;
  const finished = summary.finished, shown = all ? finished : finished.slice(-NAMED);
  const failed = [...summary.stopped, ...summary.notDone, ...summary.checks];
  return (
    <section data-return-summary className="zr" aria-label="Since you last read this chat">
      <p className="zr-says">
        {summarySentence(summary).map((p, i) => (p.strong ? <strong key={i}>{p.text}</strong> : <React.Fragment key={i}>{p.text}</React.Fragment>))}
      </p>
      {summary.waiting.map((c) => <div key={c.id} data-summary={c.id}>{renderCard(c)}</div>)}
      {failed.length > 0 && (
        <div className="zr-list zr-list-stopped">
          {failed.map((m) => {
            const c = card(m), w = sessionCardWords(c);
            return (
              <button key={m.id} type="button" disabled={!c.threadId} onClick={() => c.threadId && onOpenSession(c.threadId)} className="zr-stop">
                <span className="zr-mark" style={{ color: c.status === "failed" ? "var(--err)" : "var(--warn)" }}><AlertTriangle className="h-[18px] w-[18px]" /></span>
                <span className="min-w-0 flex-1">
                  <span className="zr-stop-top"><span className="zr-stop-title">{w.title}</span><time dateTime={m.createdAt}>{whenSaid(m.createdAt)}</time></span>
                  <span className="zr-stop-why">{w.outcome}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {finished.length > 0 && (
        <div className="zr-list">
          <button type="button" disabled={finished.length <= NAMED} aria-expanded={finished.length > NAMED ? all : undefined} onClick={() => setAll((v) => !v)} className="zr-head">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: "var(--ok-soft)", color: "var(--ok)" }}><CheckCircle2 className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1 text-[15.5px] font-semibold">{summary.finishedSessions === 1 ? "1 session finished" : `${summary.finishedSessions} sessions finished`}</span>
            {finished.length > NAMED && <>
              <span className="text-[13px]" style={{ color: "var(--text-muted)" }}>{all ? "Show less" : "Show all"}</span>
              {all ? <ChevronUp className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} /> : <ChevronDown className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />}
            </>}
          </button>
          {shown.map((m) => {
            const c = card(m), computer = c.threadId && computerOf(c.threadId);
            return (
              <button key={m.id} type="button" disabled={!c.threadId} onClick={() => c.threadId && onOpenSession(c.threadId)} className="duet-hover-subtle flex min-h-11 w-full items-center gap-3 py-1 pl-[52px] pr-3.5 text-left sm:pr-4">
                <span className="min-w-0 flex-1 truncate text-[14.5px]" style={{ color: "var(--text-secondary)" }}>{sessionCardWords(c).title}</span>
                {computer && <span className="max-w-[35%] shrink-0 truncate text-[12px]" style={{ color: "var(--text-muted)" }}>{computer}</span>}
                <time dateTime={m.createdAt} className="shrink-0 text-[12px]" style={{ color: "var(--text-muted)" }}>{whenSaid(m.createdAt)}</time>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
