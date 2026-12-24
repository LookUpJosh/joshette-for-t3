import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Plus, SmilePlus, TextSelect } from "lucide-react";
import type { DuetReaction, ReactionAnswer } from "../../../server/src/types";
import { MORE, QUICK, badges, emojiName, pickerPlace, type Room } from "../reactions";

/** The badges that overlap a bubble's lower corner. They take up room, so nothing sits hidden under them. */
export const ReactionBadges: React.FC<{
  reactions: DuetReaction[];
  mine: boolean;
  onToggle: (emoji: string, on: boolean) => void;
}> = ({ reactions, mine, onToggle }) => {
  const list = badges(reactions);
  // Only a new badge pops, not every badge each time the chat opens.
  const [old] = useState(() => new Set(list.map((b) => b.emoji)));
  useEffect(() => {
    for (const e of old) if (!list.some((b) => b.emoji === e)) old.delete(e);
  });
  if (!list.length) return null;
  return (
    <div className={`duet-reactions ${mine ? "self-start" : "self-end"}`}>
      {list.map((b) => (
        <button
          key={b.emoji}
          type="button"
          onClick={(e) => { e.stopPropagation(); onToggle(b.emoji, !b.mine); }}
          className={`duet-reaction ${b.mine ? "duet-reaction-mine" : ""} ${old.has(b.emoji) ? "" : "duet-reaction-new"}`}
          aria-label={`${b.label}. ${b.mine ? "Remove yours" : "Add yours"}`}
        >
          <span aria-hidden>{b.emoji}</span>
          {b.count > 1 && <span aria-hidden className="duet-reaction-count">{b.count}</span>}
        </button>
      ))}
    </div>
  );
};

/** What became of a thumb that answers a question, or a short remark about a reaction. */
export const ReactionStatus: React.FC<{
  answer?: ReactionAnswer;
  remark?: string;
  mine: boolean;
  onUndo: (emoji: string) => void;
}> = ({ answer, remark, mine, onUndo }) => {
  const text = !answer ? "" : answer.state === "waiting" ? `Answering ${answer.answer}`
    : answer.state === "sending" ? `Sending ${answer.answer}…`
    : answer.state === "sent" ? `You answered ${answer.answer}`
    : answer.note ?? "Your answer was not sent.";
  const bad = answer?.state === "failed" || answer?.state === "unsure";
  return (
    <div role="status" className={`!mt-0 ${mine ? "self-end" : "self-start"}`}>
      {text && (
        <div className="duet-reaction-status" style={bad ? { color: "var(--err)" } : undefined}>
          <span>{text}</span>
          {answer!.state === "waiting" && (
            <button
              type="button"
              className="duet-undo"
              onClick={(e) => { e.stopPropagation(); onUndo(answer!.emoji); }}
              aria-label={`Undo, do not answer ${answer!.answer}`}
            >
              Undo
            </button>
          )}
        </div>
      )}
      {remark && <div className="duet-reaction-status">{remark}</div>}
    </div>
  );
};

/** Reacting without pressing and holding. Unseen until it is focused, unless `shown`. */
export const ReactButton: React.FC<{ shown: boolean; onOpen: (el: HTMLElement) => void }> = ({ shown, onOpen }) => (
  <button
    type="button"
    onClick={(e) => { e.stopPropagation(); onOpen(e.currentTarget); }}
    aria-label="React to this message"
    aria-haspopup="dialog"
    className={`${shown ? "" : "sr-only focus-visible:not-sr-only"} duet-hover-subtle inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-medium transition active:scale-95`}
    style={{ color: "var(--text-muted)" }}
  >
    <SmilePlus className="h-3.5 w-3.5" />
    <span>React</span>
  </button>
);

export interface PickerAnchor { top: number; left: number; right: number }

interface PickerProps {
  anchor: PickerAnchor;
  /** Opened with a button, so the keyboard focus moves in and back out again. */
  focus: boolean;
  mine: boolean;
  used: string[];
  room: () => Room;
  onPick: (emoji: string) => void;
  onCopy?: () => void;
  onSelectText?: () => void;
  onClose: () => void;
}

export const ReactionPicker: React.FC<PickerProps> = ({
  anchor, focus, mine, used, room, onPick, onCopy, onSelectText, onClose,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const put = () => {
      const el = ref.current;
      if (el) setPlace(pickerPlace(anchor, { width: el.offsetWidth, height: el.offsetHeight }, room(), mine));
    };
    put();
    // The keyboard and a turned phone change how much room there is.
    window.addEventListener("resize", put);
    window.visualViewport?.addEventListener("resize", put);
    return () => {
      window.removeEventListener("resize", put);
      window.visualViewport?.removeEventListener("resize", put);
    };
  }, [anchor, mine, more, room]);

  const placed = place !== null;
  useEffect(() => {
    if (!focus || !placed) return;
    const from = document.activeElement as HTMLElement | null;
    ref.current?.querySelector("button")?.focus({ preventScroll: true });
    return () => from?.focus?.({ preventScroll: true });
  }, [focus, placed]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close.current();
      }
      if (e.key !== "Tab" || !ref.current) return;
      const all = [...ref.current.querySelectorAll("button")];
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : at === all.length - 1 ? 0 : at + 1;
      e.preventDefault();
      all[next].focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const emojiButton = (e: string) => (
    <button
      key={e}
      type="button"
      onClick={() => onPick(e)}
      data-used={used.includes(e) || undefined}
      className="duet-pick"
      aria-label={used.includes(e) ? `Remove ${emojiName(e)}` : `React with ${emojiName(e)}`}
    >
      <span aria-hidden>{e}</span>
    </button>
  );

  return createPortal(
    <div className="fixed inset-0 z-50" onClick={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="React to this message"
        className="duet-picker"
        style={{ top: place?.top ?? 0, left: place?.left ?? 0, visibility: placed ? "visible" : "hidden" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center">
          {QUICK.map(emojiButton)}
          <button
            type="button"
            className="duet-pick duet-pick-more"
            aria-expanded={more}
            aria-label="More emoji"
            onClick={() => setMore((v) => !v)}
          >
            <Plus className="h-5 w-5" style={{ rotate: more ? "45deg" : "0deg" }} />
          </button>
        </div>
        {more && <div className="duet-pick-grid">{MORE.map(emojiButton)}</div>}
        {(onCopy || onSelectText) && (
          <div className="duet-pick-tools">
            {onCopy && <button type="button" onClick={onCopy}><Copy className="h-4 w-4" />Copy</button>}
            {onSelectText && <button type="button" onClick={onSelectText}><TextSelect className="h-4 w-4" />Select text</button>}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
};
