import React, { useMemo, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronDown, Circle, ExternalLink, HelpCircle, RefreshCw } from "lucide-react";
import type { DuetCard } from "../../../server/src/types";
import { linesAbove, sessionCardWords } from "../../../server/src/duet/outcome";
import { api } from "../api";
import { whenSaid } from "../searchText";
import { Markdown } from "./Markdown";
import { tableComponents } from "./MarkdownTable";
import { canHand, HandedStatus, isWithZeus, ZeusAnswer } from "./ZeusAnswer";

/**
 * A session that finished or stopped, in a few lines: its name, when, the outcome in its own first sentence, anything it took
 * back, and where it stands. A tap opens the whole reply with its headings and lists; what that says is not said above it too.
 */
export const SessionCard: React.FC<{
  card: DuetCard;
  onOpenSession: (threadId: string) => void;
  onAskAboutSession?: (threadId: string, title: string) => void;
  /** It ended with a question that is still open: it waits on the reader, and is not shown as finished. */
  asking?: boolean;
  /** That question's own card, which may be in another chat. */
  question?: DuetCard;
}> = ({ card, onOpenSession, onAskAboutSession, asking, question }) => {
  const w = sessionCardWords(card);
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "gone">("idle");
  const kept = typeof card.metadata?.reply === "string";
  // Anything behind the few lines: the reply, a next step, or the ways on to the session.
  const more = kept || Boolean(w.rest) || Boolean(w.next) || (Boolean(card.threadId) && card.status !== "failed");
  const running = card.status === "running";
  // Neither clearly clean nor clearly a problem: no tick and no amber, only the session's words.
  const unclear = !w.stopped && !running && !asking && !w.doubt && card.status === "completed" && w.sort !== "clean";
  // The text under the line, once there is one.
  const body = !open ? null : kept ? reply : w.rest ?? null;
  const above = useMemo(() => linesAbove({ outcome: w.outcome, caveat: w.caveat, next: w.next }, body, unclear), [w.outcome, w.caveat, w.next, body, unclear]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && kept && reply === null && state !== "loading") {
      setState("loading");
      api.cardReply(card.id).then((r) => { setReply(r.reply); setState("idle"); }, () => setState("gone"));
    }
  };
  const handed = question ?? (asking ? undefined : card);
  const actions = (
    <div className="zs-actions">
      {card.threadId && <button type="button" className="zs-btn" onClick={() => onOpenSession(card.threadId!)}>See session</button>}
      {card.threadId && onAskAboutSession && (
        <button type="button" className={`zs-btn ${w.stopped ? "zs-btn-fix" : ""}`} onClick={() => onAskAboutSession(card.threadId!, card.title)}>
          {w.stopped ? "Diagnose & Fix" : "Ask Zeus"}
        </button>
      )}
      {card.prUrl && (
        <a className="zs-btn" href={card.prUrl} target="_blank" rel="noreferrer">
          {card.prNumber ? `PR #${card.prNumber}` : "Pull request"}<ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
  const head = (
    <>
      <span className={`zs-mark ${w.stopped ? "zs-mark-stop" : running ? "zs-mark-run" : asking || w.doubt ? "zs-mark-doubt" : unclear ? "zs-mark-plain" : ""}`}>
        {w.stopped ? <AlertTriangle className="h-[18px] w-[18px]" /> : running ? <RefreshCw className="h-[17px] w-[17px]" />
          : asking ? <HelpCircle className="h-[19px] w-[19px]" /> : w.doubt ? <AlertCircle className="h-[19px] w-[19px]" /> : unclear ? <Circle className="h-[17px] w-[17px]" /> : <CheckCircle2 className="h-[19px] w-[19px]" />}
      </span>
      <span className="zs-text">
        <span className="zs-top">
          <span className="zs-title">{w.title}</span>
          <time className="zs-time" dateTime={card.createdAt}>{whenSaid(card.createdAt)}</time>
        </span>
        {asking && <span className="zs-caveat">{question && isWithZeus(question) ? "Ended with a question." : "Ended with a question for you. It is waiting under Needs you."}</span>}
        {/* With no later sentence to show, the outcome is itself the one that may take it back. */}
        {above.outcome && <span className={`zs-outcome ${w.doubt && !w.caveat && !asking ? "zs-outcome-doubt" : ""}`}>{w.outcome}</span>}
        {above.caveat && <span className={unclear ? "zs-also" : "zs-caveat"}>{w.caveat}</span>}
        {(w.standing || more) && (
          <span className="zs-standing">
            <span>{w.standing}</span>
            {more && <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />}
          </span>
        )}
      </span>
    </>
  );
  return (
    <div className={`zs ${w.stopped ? "zs-stopped" : ""}`} data-session-card={w.stopped ? "stopped" : asking ? "asking" : w.doubt ? "doubt" : running ? "running" : unclear ? "unclear" : "finished"}>
      {more
        ? <button type="button" className="zs-head" aria-expanded={open} onClick={toggle}>{head}</button>
        : <div className="zs-head">{head}</div>}
      {open && (
        <div className="zs-body">
          {kept && state === "loading" && <p className="zs-note">Getting the full reply…</p>}
          {kept && state === "gone" && <p className="zs-note">The full reply isn't here any more. See the session for it.</p>}
          {reply !== null && <div className="zs-reply duet-prose"><Markdown components={tableComponents}>{reply}</Markdown></div>}
          {!kept && w.rest && <p className="zs-rest">{w.rest}</p>}
          {above.next && <p className="zs-next"><b>Next</b> {w.next}</p>}
        </div>
      )}
      {/* A question with a card of its own shows at once. One only in the reply shows once the reply is open. */}
      {handed && (handed.handed || ((question || open) && canHand(handed))) && <div className="zs-zeus"><HandedStatus card={handed} />{canHand(handed) && (question || open) && <ZeusAnswer card={handed} />}</div>}
      {(open || w.stopped || !more) && actions}
    </div>
  );
};
