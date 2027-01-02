import React, { useEffect, useRef, useState } from "react";
import { Check, CornerDownLeft, Loader2, Sparkles } from "lucide-react";
import type { DuetCard } from "../../../server/src/types";
import { canTakeOver, HAND_PREFIX, notForZeus, questionsOf } from "../../../server/src/duet/handOver";
import { api } from "../api";
import { deliver, findOut, type AnswerCalls, type AnswerOutcome } from "../answerFlow";

/** What a card says about a question that was handed to Zeus. Null when there is nothing to say. */
export function handedLine(card: DuetCard): string | null {
  const h = card.handed;
  if (!h) return null;
  if (h.note === "The session has moved on.") return "The session has moved on since it asked.";
  switch (h.state) {
    case "queued": return "Zeus looks at this once it is free. You can answer it first.";
    case "with": return h.auto ? "Zeus is looking at this. You can answer it first." : "With Zeus. It answers the session, or comes back to you in the chat.";
    case "sending": return "Zeus is answering the session.";
    case "answered": return "Zeus answered this.";
    case "unsure": return "Zeus's answer may not have arrived. Look in the session before you answer.";
    case "back": return h.auto ? (h.ask ? `Zeus leaves this one to you: ${h.ask}` : "Zeus leaves this one to you.")
      : card.kind === "session_event" ? "Zeus came back to you in the chat." : "Zeus came back to you in the chat. Answer there or here.";
    case "failed": return "Zeus did not get to this. The session has not been answered.";
  }
}

/** Zeus has the question, so the card does not ask the user for anything. */
export const isWithZeus = (card: DuetCard): boolean => card.handed?.state === "with" || card.handed?.state === "sending";

/** Whether the button belongs on this card. A question Zeus did not get to can be handed over again. */
export const canHand = (card: DuetCard): boolean => !notForZeus(card) && !card.metadata?.unsure && (!card.handed || canTakeOver(card.handed));

const calls = (cardId: string, id: string): AnswerCalls => ({
  post: async () => { await api.handToZeus(cardId, id); return { waitMs: 0 }; },
  status: () => api.handState(cardId, id),
  seal: () => api.sealHand(cardId, id),
});

/** One tap hands the question to Zeus. It says "not sent" only once that is certain, like the user's own answers. */
export const ZeusAnswer: React.FC<{ card: DuetCard; className?: string }> = ({ card, className = "" }) => {
  const [mine, setMine] = useState<{ id: string; phase: "posting" | "retrying" | "unknown" | "back" | "arrived" } | null>(null);
  const [note, setNote] = useState("");
  const flow = useRef<object | null>(null);
  // Set before the screen has drawn the tap, so a double tap is one.
  const busy = useRef(false);
  useEffect(() => () => { flow.current = null; }, []);

  const follow = (id: string) => {
    const token = {};
    flow.current = token;
    return {
      stopped: () => flow.current !== token,
      onPhase: (phase: "retrying" | "unknown") => setMine((m) => (m?.id === id && m.phase !== "back" ? { id, phase } : m)),
    };
  };
  const settle = (id: string, out: AnswerOutcome, cancelled = false) => {
    if (out.kind === "stopped") return;
    if (out.kind === "notSent") {
      busy.current = false;
      setMine(null);
      return setNote(out.refused ?? (cancelled ? "" : "Not sent. Zeus did not get this question. Try again."));
    }
    // The card itself says so as soon as Zeus's next update is here.
    setMine({ id, phase: "arrived" });
    if (cancelled) setNote("Too late to take back: Zeus already has it.");
  };
  const tap = async () => {
    if (busy.current) return;
    busy.current = true;
    const id = `${HAND_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    setNote("");
    setMine({ id, phase: "posting" });
    navigator.vibrate?.(10);
    settle(id, await deliver(calls(card.id, id), follow(id)));
  };
  const cancel = async () => {
    if (!mine) return;
    const { id } = mine;
    setMine({ id, phase: "back" });
    settle(id, await findOut(calls(card.id, id), follow(id), true), true);
  };

  const questions = questionsOf(card), many = questions.length > 1;
  const said = !mine ? "" : mine.phase === "posting" ? "Handing it to Zeus…" : mine.phase === "arrived" ? "With Zeus."
    : mine.phase === "back" ? "Taking it back. It isn't known yet whether Zeus has it."
    : mine.phase === "retrying" ? "Can't reach Zeus. It isn't known yet whether it has this. Still trying…"
    : "It isn't known yet whether Zeus has this. Asked again as soon as it can be reached.";
  return (
    <div className={`za ${className}`} data-zeus-answer={mine?.phase ?? "ready"}>
      {mine ? (
        <div className="za-busy">
          {mine.phase === "arrived" ? <Check aria-hidden className="h-4 w-4 shrink-0" /> : <Loader2 aria-hidden className="za-spin h-4 w-4 shrink-0" />}
          <span className="min-w-0 flex-1">{said}</span>
          {(mine.phase === "retrying" || mine.phase === "unknown") && <button type="button" className="zq-undo" onClick={() => void cancel()}><CornerDownLeft aria-hidden className="h-4 w-4" />Cancel</button>}
        </div>
      ) : (
        <button type="button" className="za-btn" onClick={() => void tap()}
          // A screen reader hears which question this is about: a chat can have several of these.
          aria-label={`${many ? `Zeus, answer all ${questions.length}` : "Zeus, answer"}: ${questions[0]?.replace(/\s+/g, " ").slice(0, 160)}`}>
          <Sparkles aria-hidden className="h-[18px] w-[18px] shrink-0" />{many ? `Zeus, answer all ${questions.length}` : "Zeus, answer"}
        </button>
      )}
      <span className="sr-only" role="status">{said}</span>
      {note && <p role="alert" className="za-note">{note}</p>}
    </div>
  );
};

/** One line on where a handed-over question stands. */
export const HandedStatus: React.FC<{ card: DuetCard }> = ({ card }) => {
  const line = handedLine(card);
  if (!line) return null;
  const state = card.handed!.state;
  return (
    <p className={`za-line ${state === "failed" || state === "unsure" ? "za-line-warn" : ""}`} role="status" data-handed={state}>
      {state === "answered" ? <Check aria-hidden className="h-4 w-4 shrink-0" /> : <Sparkles aria-hidden className="h-4 w-4 shrink-0" />}<span>{line}</span>
    </p>
  );
};
