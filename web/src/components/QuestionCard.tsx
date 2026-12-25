import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, CornerDownLeft, ExternalLink, KeyRound, ShieldCheck } from "lucide-react";
import type { DuetCard, T3PendingQuestion } from "../../../server/src/types";
import { composeAnswers, type QuestionSplit } from "../../../server/src/duet/questionParts";
import { readQuestion } from "../../../server/src/duet/reactions";
import { api } from "../api";
import { Markdown } from "./Markdown";
import { tableComponents } from "./MarkdownTable";

/** One thing to answer at a time. */
interface Step {
  id: string;
  question: string;
  context?: string;
  options: { value: string; label: string; description?: string }[];
  multi: boolean;
  optional: boolean;
  /** The user may write their own answer. */
  free: boolean;
}

const YES_NO = [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }];

/** The split a card was saved with. Cards from before it have none, and show the session's words as they were kept. */
const askedOf = (card: DuetCard): QuestionSplit | null => {
  const a = card.metadata?.asked as QuestionSplit | undefined;
  return a && typeof a.words === "string" ? a : null;
};

export function stepsOf(card: DuetCard): Step[] {
  if (card.wait === "reply") {
    return (askedOf(card)?.parts ?? []).map((p, i) => ({
      id: `reply${i}`, question: p.question, context: p.context, multi: false, optional: false, free: true,
      // A plain yes or no only where a bare word answers it, and never for pushing, deleting, paying and the like.
      options: readQuestion(p.question)?.clear ? YES_NO : [],
    }));
  }
  return (card.questions ?? []).map((q: T3PendingQuestion) => ({
    id: q.id, question: q.question, multi: Boolean(q.multiSelect), optional: q.required === false, free: q.allowCustomAnswer !== false,
    options: (q.options ?? []).map((o) => ({ value: o.value ?? o.label, label: o.label, description: o.description || undefined })),
  }));
}

/** The question a card asks, for a one-line row. */
export function questionLine(card: DuetCard): string {
  if (card.wait === "secret" || card.wait === "approval") return card.title;
  const steps = stepsOf(card);
  if (steps.length) return steps.length > 1 ? `${steps[0].question} (and ${steps.length - 1} more)` : steps[0].question;
  return askedOf(card)?.words.split("\n").find((l) => l.trim())?.trim() || card.questions?.[0]?.question || card.title;
}

const newId = () => `ans-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const offline = (err: unknown) => (err as { status?: number })?.status === undefined || [502, 503, 504].includes((err as { status: number }).status);
const UNDO_MS = 5000, RETRY_MS = 2000, GIVE_UP_MS = 45_000;
const kept = (cardId: string) => `zeus-answer:${cardId}`;
const forget = (cardId: string) => { try { localStorage.removeItem(kept(cardId)); } catch { /* private mode */ } };

interface Props {
  card: DuetCard;
  onOpenSession: (threadId: string) => void;
  /** Shown as one line that leads to the full card elsewhere on the screen. */
  onShow?: () => void;
}

export const QuestionCard: React.FC<Props> = ({ card, onOpenSession, onShow }) => {
  const steps = useMemo(() => stepsOf(card), [card.questions, card.metadata?.asked, card.wait]);
  const asked = askedOf(card);
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [text, setText] = useState<Record<string, string>>({});
  const [typing, setTyping] = useState(false);
  const [note, setNote] = useState("");
  /** An answer this phone has sent off and the server has not shown back yet. */
  const [mine, setMine] = useState<{ id: string; label: string; phase: "posting" | "retrying" | "held"; until?: number } | null>(null);
  const mineRef = useRef(mine);
  mineRef.current = mine;
  /** An answer taken back here, until the server shows the card without it. */
  const [undoneId, setUndoneId] = useState("");
  const [, tick] = useState(0);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // An answer from before a reload that never reached Zeus is said, not dropped.
  useEffect(() => {
    try {
      const left = JSON.parse(localStorage.getItem(kept(card.id)) ?? "null") as { id: string; label: string } | null;
      if (left && card.answer?.id !== left.id) setNote(`Your answer “${left.label}” did not reach Zeus, so nothing was sent.`);
      forget(card.id);
    } catch { /* nothing kept */ }
  }, [card.id]);

  const answer = card.answer && card.answer.id !== undoneId ? card.answer : undefined;
  const pending = card.status === "pending";
  const holding = pending && (answer?.state === "waiting" || answer?.state === "sending");
  const known = mine && answer?.id === mine.id;
  // The countdown runs from when this phone heard back, so a wrong clock cannot stretch or cut it.
  const until = known && mine?.until ? mine.until : answer ? Math.min(Date.parse(answer.sendAt), Date.now() + UNDO_MS) : 0;
  const untilRef = useRef(0);
  if (holding && !untilRef.current) untilRef.current = until;
  if (!holding) untilRef.current = 0;
  const left = holding && answer?.state === "waiting" ? Math.max(0, untilRef.current - Date.now()) : 0;
  useEffect(() => {
    if (!holding && mine?.phase !== "retrying") return;
    const timer = window.setInterval(() => tick((n) => n + 1), 200);
    return () => window.clearInterval(timer);
  }, [holding, mine?.phase]);
  useEffect(() => { if (known && mine?.phase !== "held") setMine((m) => m && { ...m, phase: "held" }); }, [known]);

  const eyebrow = [card.projectTitle, card.subtitle?.split(" · ").at(-1)].filter((x, i, all) => x && all.indexOf(x) === i).join(" · ");
  const open = () => card.threadId && onOpenSession(card.threadId);

  const send = async (answers: Record<string, unknown>, label: string) => {
    const id = newId(), started = Date.now();
    setNote("");
    setMine({ id, label, phase: "posting" });
    try { localStorage.setItem(kept(card.id), JSON.stringify({ id, label })); } catch { /* private mode */ }
    navigator.vibrate?.(10);
    for (;;) {
      try {
        const res = await api.answerCard(card.id, id, answers, label);
        forget(card.id);
        if (alive.current) setMine((m) => (m?.id === id ? { ...m, phase: "held", until: Date.now() + res.waitMs } : m));
        return;
      } catch (err) {
        if (!alive.current) return;
        if (mineRef.current?.id !== id) return;
        if (!offline(err) || Date.now() - started > GIVE_UP_MS) {
          forget(card.id);
          setMine(null);
          setNote(offline(err) ? "Not sent. Zeus can't be reached right now. Try again when you're back online."
            : `Not sent. ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
        // The same id again: if the first try did arrive, this one changes nothing.
        setMine((m) => (m?.id === id ? { ...m, phase: "retrying" } : m));
        await new Promise((r) => window.setTimeout(r, RETRY_MS));
      }
    }
  };

  const undo = async () => {
    const id = answer?.id ?? mine?.id;
    if (!id) return;
    const wasMine = mine;
    // Stops a tap that is still trying to get through.
    setMine(null);
    forget(card.id);
    try {
      const res = await api.undoCardAnswer(card.id, id);
      if (!alive.current) return;
      if (res.undone) setUndoneId(id);
      setNote(res.undone ? "" : "Too late to undo: the answer had already gone to the session.");
    } catch {
      if (!alive.current) return;
      if (wasMine?.phase === "retrying" || wasMine?.phase === "posting") return setNote("Not sent.");
      setNote("Undo did not reach Zeus, so the answer goes out when the time is up.");
    }
  };

  const later = (on: boolean) => void api.setCardLater(card.id, on).catch((err) => setNote(err instanceof Error ? err.message : String(err)));
  const shell = (children: React.ReactNode, tone: "ask" | "quiet" = "ask") => (
    <div className={`zq ${tone === "ask" ? "zq-ask" : "zq-quiet"}`} data-question={card.id}>{children}</div>
  );

  // Closed: one line that says how.
  if (!pending) {
    const sent = answer?.state === "sent";
    return shell(
      <button type="button" className="zq-row" onClick={open} disabled={!card.threadId}>
        <span className="zq-tick"><Check className="h-3.5 w-3.5" strokeWidth={2.6} /></span>
        <span className="min-w-0 flex-1">
          <span className="zq-row-main">{sent ? (answer.label === "Your reply" ? "Reply sent" : `Sent: ${answer.label}`) : card.body || "Closed."}</span>
          {eyebrow && <span className="zq-row-sub">{eyebrow}</span>}
        </span>
        {card.threadId && <ChevronRight className="h-4 w-4 shrink-0 opacity-60" />}
      </button>, "quiet");
  }

  // Secrets and approvals are answered on the computer, in full view, never with a tap here.
  if (card.wait === "secret" || card.wait === "approval" || !card.questions?.length) {
    return shell(<>
      <div className="zq-eyebrow">{card.wait === "secret" ? <KeyRound className="h-3.5 w-3.5" /> : card.wait === "approval" ? <ShieldCheck className="h-3.5 w-3.5" /> : null}
        <span>{eyebrow || "Session"}</span></div>
      <h3 className="zq-headline">{card.title}</h3>
      {card.body && <p className="zq-context whitespace-pre-line">{card.body}</p>}
      <div className="zq-foot">
        {card.threadLink && <a className="zq-main" href={card.threadLink} target="_blank" rel="noreferrer">Go answer in T3<ExternalLink className="h-3.5 w-3.5" /></a>}
        {card.threadId && <button type="button" className="zq-link" onClick={open}>See session</button>}
      </div>
    </>);
  }

  // On its way: nothing has gone to the session until the bar runs out.
  if (holding || mine) {
    // This phone knows what was typed; the server only keeps the name of a chosen option.
    const label = mine?.label ?? answer!.label;
    const waiting = holding && answer!.state === "waiting";
    return shell(<>
      <div className="zq-eyebrow"><span>{eyebrow || "Session"}</span></div>
      <p className="zq-sending" role="status">
        {mine?.phase === "retrying" ? "Can't reach Zeus. Still trying…" : waiting ? "Sending in a moment" : "Sending…"}
      </p>
      <p className="zq-chosen">{label}</p>
      {waiting && <div className="zq-bar" aria-hidden><i style={{ width: `${(left / UNDO_MS) * 100}%` }} /></div>}
      <div className="zq-foot">
        {(waiting || (mine && !holding)) && <button type="button" className="zq-undo" onClick={() => void undo()}>
          <CornerDownLeft className="h-4 w-4" />{holding ? "Undo" : "Cancel"}</button>}
        {waiting && <span className="zq-hint">Nothing is sent until this runs out.</span>}
      </div>
      {note && <p role="alert" className="zq-note">{note}</p>}
    </>);
  }

  // T3 never confirmed it: offering the buttons again could answer twice.
  if (answer?.state === "unsure") {
    return shell(<>
      <div className="zq-eyebrow"><span>{eyebrow || "Session"}</span></div>
      <h3 className="zq-headline">Your answer may not have arrived</h3>
      <p className="zq-context">{answer.label === "Your reply" ? "" : `You chose \u201c${answer.label}\u201d. `}{answer.note || "The session did not confirm it."}</p>
      <div className="zq-foot">
        <button type="button" className="zq-main" onClick={open}>See session</button>
        <button type="button" className="zq-link" onClick={() => void api.undoCardAnswer(card.id, answer.id, true).catch(() => setNote("Zeus can't be reached right now."))}>Answer again</button>
      </div>
      {note && <p role="alert" className="zq-note">{note}</p>}
    </>);
  }

  const problem = note || (answer?.state === "failed" ? answer.note || "Not sent." : "");

  // Put aside, or standing in for the full card shown further up.
  if (onShow || card.metadata?.later) {
    return shell(
      <button type="button" className="zq-row" onClick={() => (onShow ? onShow() : later(false))}>
        <span className="zq-dot" />
        <span className="min-w-0 flex-1">
          <span className="zq-row-main">{questionLine(card)}</span>
          <span className="zq-row-sub">{[eyebrow, onShow ? "Waiting on you" : "Put aside · still waiting on you"].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="zq-row-act">Answer</span>
      </button>);
  }

  const foot = (extra?: React.ReactNode) => (
    <div className="zq-foot zq-foot-links">
      <button type="button" className="zq-link" onClick={() => later(true)} title="Folds this card. It stays under Needs you in Tasks.">Not now</button>
      {extra}
      {card.threadId && <button type="button" className="zq-link" onClick={open}>See session</button>}
    </div>
  );

  // The session's own words, when its questions could not be told apart.
  if (!steps.length) {
    const words = asked?.words ?? card.questions[0].question, value = text.reply ?? "";
    return shell(<>
      <div className="zq-eyebrow"><span>{eyebrow || "Session"}</span></div>
      <div className="zq-words duet-prose"><Markdown components={tableComponents}>{words.replace(/\n(?!\n)/g, "  \n")}</Markdown></div>
      {asked?.cut && <p className="zq-context">There is more. See the session for the rest.</p>}
      <label className="zq-label" htmlFor={`zq-${card.id}`}>Reply to the session</label>
      <textarea id={`zq-${card.id}`} rows={2} autoComplete="off" className="zq-box" value={value}
        onChange={(e) => setText({ reply: e.target.value })} />
      {value.trim() && <button type="button" className="zq-main zq-send" onClick={() => void send({ reply: value.trim() }, value.trim())}>Send</button>}
      {problem && <p role="alert" className="zq-note">{problem}</p>}
      {foot()}
    </>);
  }

  const step = steps[Math.min(at, steps.length - 1)], last = at >= steps.length - 1;
  const chosen = picked[step.id] ?? [], typed = (text[step.id] ?? "").trim();
  const boxOpen = step.free && (typing || !step.options.length || Boolean(typed));

  const valueOf = (s: Step, picks: Record<string, string[]>, texts: Record<string, string>) =>
    [...(picks[s.id] ?? []), ...((texts[s.id] ?? "").trim() ? [(texts[s.id] ?? "").trim()] : [])];
  const labelOf = (s: Step, v: string) => s.options.find((o) => o.value === v)?.label ?? v;

  /** Moves on with this step answered, and sends once the last one is. */
  const settle = (picks: Record<string, string[]>, texts: Record<string, string>) => {
    setPicked(picks);
    setText(texts);
    setTyping(false);
    if (!last) return setAt(at + 1);
    const said = steps.map((s) => valueOf(s, picks, texts));
    const labels = steps.map((s, i) => said[i].map((v) => labelOf(s, v)).join(", ") || "(skipped)");
    const label = steps.length > 1 ? labels.join(" · ") : labels[0];
    if (card.wait === "reply") {
      return void send({ reply: composeAnswers(asked?.parts ?? [], labels.map((l) => (l === "(skipped)" ? "" : l))) }, label);
    }
    const answers: Record<string, unknown> = {};
    steps.forEach((s, i) => { if (said[i].length) answers[s.id] = s.multi ? said[i] : said[i][0]; });
    void send(answers, label);
  };

  const pick = (value: string) => {
    if (step.multi) return setPicked({ ...picked, [step.id]: chosen.includes(value) ? chosen.filter((v) => v !== value) : [...chosen, value] });
    settle({ ...picked, [step.id]: [value] }, { ...text, [step.id]: "" });
  };
  const ready = step.multi ? chosen.length + (typed ? 1 : 0) > 0 : Boolean(typed);

  return shell(<>
    <div className="zq-eyebrow">
      {at > 0 && <button type="button" className="zq-back" aria-label="Previous question" onClick={() => { setAt(at - 1); setTyping(false); }}><ChevronLeft className="h-4 w-4" /></button>}
      <span>{eyebrow || "Session"}</span>
      {steps.length > 1 && <span className="zq-count">{at + 1} of {steps.length}</span>}
    </div>
    {steps.length > 1 && <div className="zq-steps" aria-hidden>{steps.map((s, i) => <i key={s.id} className={i <= at ? "on" : ""} />)}</div>}
    {step.context && <p className="zq-context">{step.context}</p>}
    <h3 className="zq-headline">{step.question}</h3>
    {step.multi && <p className="zq-context">Choose all that apply.</p>}
    {step.options.length > 0 && (
      <div className="zq-options" role="group" aria-label={step.question}>
        {step.options.map((o) => {
          const on = chosen.includes(o.value);
          return (
            <button key={o.value} type="button" className={`zq-option ${on ? "on" : ""}`} aria-pressed={step.multi ? on : undefined} onClick={() => pick(o.value)}>
              {step.multi && <span className="zq-check">{on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}</span>}
              <span className="min-w-0 flex-1"><span className="block">{o.label}</span>{o.description && <span className="zq-option-sub">{o.description}</span>}</span>
            </button>
          );
        })}
      </div>
    )}
    {boxOpen && <>
      <textarea rows={2} autoComplete="off" autoFocus={typing} aria-label={step.options.length ? "Your own answer" : step.question} placeholder={step.options.length ? "Your own answer" : "Your answer"}
        className="zq-box" value={text[step.id] ?? ""} onChange={(e) => {
          setText({ ...text, [step.id]: e.target.value });
          if (!step.multi && e.target.value.trim()) setPicked({ ...picked, [step.id]: [] });
        }} />
    </>}
    {ready && <button type="button" className="zq-main zq-send" onClick={() => settle(picked, text)}>{last ? "Send" : "Next"}</button>}
    {problem && <p role="alert" className="zq-note">{problem}</p>}
    {foot(<>
      {step.free && step.options.length > 0 && !boxOpen && <button type="button" className="zq-link" onClick={() => setTyping(true)}>Type it</button>}
      {step.optional && !ready && <button type="button" className="zq-link" onClick={() => settle({ ...picked, [step.id]: [] }, { ...text, [step.id]: "" })}>Skip</button>}
    </>)}
  </>);
};
