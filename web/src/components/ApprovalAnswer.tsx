import React, { useContext, useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { DuetCard } from "../../../server/src/types";
import { api } from "../api";
import { afterFailure, type ApprovalReview, ApprovalsContext, isHere, REMOTE_HINT } from "../approvals";
import { approvalParts, CANCEL_WARNING } from "../approvalCard";

/** The answers come up where the finger just was. They take no tap for this long. */
const ARM_MS = 700;

/** The whole tool call, as T3 has it now. Nothing scrolls inside it: the answers below come after its last line. */
const ReviewView: React.FC<{ review: ApprovalReview; known: string }> = ({ review, known }) => {
  const hidden = review.parts.reduce((n, p) => n + p.hidden, 0);
  return (
    <div className="zq-review" data-approval-review>
      {review.says && review.says !== known && <p className="zq-context whitespace-pre-line"><span className="zq-why">T3 says: </span>{review.app ? `${review.app}: ` : ""}{review.says}</p>}
      {review.parts.map((p, i) => (
        <React.Fragment key={i}>
          <p className="zq-part">{p.label}{p.lines > 1 ? ` · ${p.lines} lines` : ""}</p>
          <pre dir="ltr" tabIndex={0} role="region" aria-label={`${p.label}, exactly as the session wrote it`}>{p.text}</pre>
        </React.Fragment>
      ))}
      {hidden > 0 && <p className="zq-note" role="alert">{hidden === 1 ? "One hidden or unusual character is" : `${hidden} hidden or unusual characters are`} written out above, like ⟦U+200B⟧. Look closely.</p>}
      {review.warnings.map((w, i) => <p key={i} className="zq-note">{w}</p>)}
      {review.missing && <p className="zq-context">{review.missing}</p>}
    </div>
  );
};

/** The lower half of an approval card: the command, and the ways to answer it. */
export const ApprovalAnswer: React.FC<{ card: DuetCard; command: React.ReactNode; onOpen: () => void; first?: ApprovalReview }> = ({ card, command, onOpen, first }) => {
  const approvals = useContext(ApprovalsContext);
  const [review, setReview] = useState<ApprovalReview | null>(first ?? null);
  const [busy, setBusy] = useState<"" | "review" | "allow_once" | "deny">("");
  const [armed, setArmed] = useState(false);
  const [note, setNote] = useState("");
  const [said, setSaid] = useState("");
  const state = approvals?.status.state;
  const here = isHere(card), ready = here && state === "ready";
  useEffect(() => {
    setArmed(false);
    if (!review || !ready) return;
    const timer = window.setTimeout(() => setArmed(true), ARM_MS);
    return () => window.clearTimeout(timer);
  }, [review, ready]);

  const look = async () => {
    setBusy("review");
    setNote("");
    try { setReview(await api.approvalReview(card.id)); } catch (err) { setNote(afterFailure(err, false).note); }
    setBusy("");
  };
  const answer = async (decision: "allow_once" | "deny") => {
    if (!review || busy || !armed) return;
    setBusy(decision);
    setNote("");
    navigator.vibrate?.(10);
    try {
      setSaid((await api.approvalAnswer(card.id, decision, review.seen)).note);
    } catch (err) {
      const after = afterFailure(err, true);
      if (!after.keep) setReview(null);
      setNote(after.note);
    }
    setBusy("");
  };

  const toT3 = (main: boolean) => card.threadLink && (
    <a className={main ? "zq-main" : "zq-link zq-to-t3"} href={card.threadLink} target="_blank" rel="noreferrer">Go answer in T3<ExternalLink className="h-3.5 w-3.5" /></a>);
  const session = card.threadId && <button type="button" className="zq-link" onClick={onOpen}>See session</button>;

  if (said) return <p className="zq-context" role="status">{said}</p>;
  // Turned off or in trouble meanwhile: the answers go with it.
  if (review && ready) {
    return <>
      <ReviewView review={review} known={approvalParts(card).reason} />
      <p className="zq-context">Don't message this session until you've answered: a message cancels the request.</p>
      {(review.canAllow || review.canDeny) && <div className="zq-decide">
        {review.canDeny && <button type="button" className="zq-deny" disabled={Boolean(busy) || !armed} onClick={() => void answer("deny")}>{busy === "deny" ? "Denying…" : "Deny"}</button>}
        {review.canAllow && <button type="button" className="zq-main" disabled={Boolean(busy) || !armed} onClick={() => void answer("allow_once")}>{busy === "allow_once" ? "Allowing…" : "Allow once"}</button>}
      </div>}
      {note && <p role="alert" className="zq-note">{note}</p>}
      <div className="zq-foot">{toT3(!review.canAllow)}{session}</div>
    </>;
  }
  return <>
    {command}
    <p className="zq-context">{ready ? "Don't message this session until you've answered: a message cancels the request." : CANCEL_WARNING}</p>
    {note && <p role="alert" className="zq-note">{note}</p>}
    <div className="zq-foot">
      {ready && <button type="button" className="zq-main" disabled={Boolean(busy)} onClick={() => void look()}>{busy ? "Asking T3…" : "Review command"}</button>}
      {toT3(!ready)}
      {here && state === "trouble" && <button type="button" className="zq-link" disabled={Boolean(busy)} onClick={() => void look()}>{busy ? "Asking T3…" : "Try here again"}</button>}
      {session}
    </div>
    {approvals && !ready && !note && <p className="zq-hint" data-approvals-hint>
      {!here ? REMOTE_HINT : approvals.status.note}
      {here && <> <button type="button" className="zq-hint-link" onClick={approvals.openSettings}>Open Settings</button></>}
    </p>}
  </>;
};
