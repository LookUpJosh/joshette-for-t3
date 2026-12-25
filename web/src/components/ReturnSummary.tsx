import React, { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp } from "lucide-react";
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
 * everything that finished as one folded card. While it stands, the history below leaves these notices out; once the
 * reader has caught up it is gone, and they are in the history in their places.
 */
export const ReturnSummary: React.FC<{
  summary: Summary;
  /** A card drawn in full: one that waits, so it can be answered here, and a session that stopped or may not be done. */
  renderCard: (card: DuetCard) => React.ReactNode;
  onOpenSession: (threadId: string) => void;
  computerOf: (threadId: string) => string | undefined;
}> = ({ summary, renderCard, onOpenSession, computerOf }) => {
  const [all, setAll] = useState(false);
  const card = (m: DuetMessage) => m.cards!.find((c) => c.kind === "session_event")!;
  const finished = summary.finished, shown = all ? finished : finished.slice(-NAMED);
  const failed = [...summary.stopped, ...summary.checks, ...summary.notDone, ...summary.doubtful, ...summary.unclear];
  return (
    <section data-return-summary className="zr" aria-label="Since you last read this chat">
      <p className="zr-says">
        {summarySentence(summary).map((p, i) => (p.strong ? <strong key={i}>{p.text}</strong> : <React.Fragment key={i}>{p.text}</React.Fragment>))}
      </p>
      {summary.waiting.map((c) => <div key={c.id} data-summary={c.id}>{renderCard(c)}</div>)}
      {/* Each in full, once: while this stands, the history below leaves them out. */}
      {/* Every message shown here keeps an element of its own, for what has been read and for a jump to it. */}
      {[...summary.shown].filter((id) => !failed.some((m) => m.id === id) && !shown.some((m) => m.id === id)).map((id) => <span key={id} data-msg={id} className="block h-0" />)}
      {failed.map((m) => <div key={m.id} data-msg={m.id} data-summary-session={m.id}>{renderCard(card(m))}</div>)}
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
              <button key={m.id} data-msg={m.id} type="button" disabled={!c.threadId} onClick={() => c.threadId && onOpenSession(c.threadId)} className="duet-hover-subtle flex min-h-11 w-full items-center gap-3 py-1 pl-[52px] pr-3.5 text-left sm:pr-4">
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
