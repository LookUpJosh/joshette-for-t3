import React from "react";
import { CheckCircle2, ChevronDown, ChevronUp } from "lucide-react";
import type { DuetMessage } from "../../../server/src/types";
import { whenSaid } from "../searchText";
import { NAMED, noticeTitle } from "../sessionRuns";

/** Many finished sessions in a row as one card: how many, the newest by name, and the rest on a tap. */
export const SessionRun: React.FC<{ run: DuetMessage[]; onOpen: () => void; onOpenSession: (threadId: string) => void;
  /** The other computer a session is on, if it is not on this one. */
  computerOf: (threadId: string) => string | undefined }> = ({ run, onOpen, onOpenSession, computerOf }) => {
  const hidden = run.slice(0, -NAMED), named = run.slice(-NAMED);
  return (
    <div data-run className="overflow-hidden rounded-[21px] border py-1.5 shadow-[0_1px_4px_rgba(30,20,38,0.05)]" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
      {/* Every message keeps its place in the list, for the "New" line and for what has been read. */}
      {hidden.map((m) => <span key={m.id} data-msg={m.id} className="block h-0" />)}
      <button type="button" onClick={onOpen} aria-expanded={false} className="flex min-h-11 w-full items-center gap-2.5 px-3.5 text-left sm:px-4">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: "var(--ok-soft)", color: "var(--ok)" }}><CheckCircle2 className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1 text-[15.5px] font-semibold">{run.length} sessions finished</span>
        <span className="text-[13px]" style={{ color: "var(--text-muted)" }}>Show all</span>
        <ChevronDown className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
      </button>
      {named.map((m) => {
        const id = m.cards![0].threadId, computer = id && computerOf(id);
        return (
          <button key={m.id} data-msg={m.id} type="button" disabled={!id} onClick={() => id && onOpenSession(id)} className="duet-hover-subtle flex min-h-11 w-full items-center gap-3 py-1 pl-[52px] pr-3.5 text-left sm:pr-4">
            <span className="min-w-0 flex-1 truncate text-[14.5px]" style={{ color: "var(--text-secondary)" }}>{noticeTitle(m)}</span>
            {computer && <span className="max-w-[35%] shrink-0 truncate text-[12px]" style={{ color: "var(--text-muted)" }}>{computer}</span>}
            <time dateTime={m.createdAt} className="shrink-0 text-[12px]" style={{ color: "var(--text-muted)" }}>{whenSaid(m.createdAt)}</time>
          </button>
        );
      })}
    </div>
  );
};

export const RunHeader: React.FC<{ count: number; onClose: () => void }> = ({ count, onClose }) => (
  <button type="button" onClick={onClose} aria-expanded className="flex min-h-11 w-full items-center gap-1.5 px-2 text-left text-[13px]" style={{ color: "var(--text-muted)" }}>
    <span className="flex-1">{count} sessions finished</span>Show less<ChevronUp className="h-4 w-4" />
  </button>
);
