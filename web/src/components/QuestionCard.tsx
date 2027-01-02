import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, CornerDownLeft, ExternalLink, KeyRound, ShieldCheck } from "lucide-react";
import type { DuetCard, T3PendingQuestion } from "../../../server/src/types";
import { bareOption, composeAnswers, type QuestionSplit } from "../../../server/src/duet/questionParts";
import { readQuestion } from "../../../server/src/duet/reactions";
import { api } from "../api";
import { deliver, findOut, unreachable, type AnswerCalls, type AnswerOutcome } from "../answerFlow";
import { cardComputer } from "../cardComputer";
import { approvalLine, approvalParts } from "../approvalCard";
import { ApprovalAnswer } from "./ApprovalAnswer";
import { Markdown } from "./Markdown";
import { useKept } from "../drafts";
import { useTypedAnswer } from "./QuestionForm";
import { tableComponents } from "./MarkdownTable";
import { canHand, HandedStatus, isWithZeus, ZeusAnswer } from "./ZeusAnswer";

/** Bold, italic and code in a choice, drawn. Anything else in it is plain text. */
function rich(text: string): React.ReactNode {
  const out: React.ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|(?<![\w*])\*([^*\s][^*]*)\*(?![\w*])/g;
  let from = 0;
  for (let m; (m = re.exec(text)); from = m.index + m[0].length) {
    if (m.index > from) out.push(text.slice(from, m.index));
    out.push(m[1] ?? m[2] ? <strong key={m.index}>{m[1] ?? m[2]}</strong> : m[3] ? <code key={m.index}>{m[3]}</code> : <em key={m.index}>{m[4]}</em>);
  }
  if (from < text.length) out.push(text.slice(from));
  return out.length ? out : text;
}
/** A question longer than this is shown by its start, so the choices stay in reach. */
const LONG_QUESTION = 160;

/** One thing to answer at a time. */
interface Step {
  id: string;
  question: string;
  context?: string;
  /** What the session said after the question. */
  after?: string;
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
      id: `reply${i}`, question: p.question, context: p.context, after: p.after, multi: false, optional: false, free: true,
      // The session's own choices. Without any, a plain yes or no only where a bare word answers it, and never for
      // pushing, deleting, paying and the like.
      options: p.options?.length ? p.options.map((o) => ({ value: o, label: o })) : readQuestion(p.question)?.clear ? YES_NO : [],
    }));
  }
  return (card.questions ?? []).map((q: T3PendingQuestion) => ({
    id: q.id, question: q.question, multi: Boolean(q.multiSelect), optional: q.required === false, free: q.allowCustomAnswer !== false,
    options: (q.options ?? []).map((o) => ({ value: o.value ?? o.label, label: o.label, description: o.description || undefined })),
  }));
}

/** The question a card asks, for a one-line row. */
export function questionLine(card: DuetCard): string {
  if (card.wait === "approval") return approvalLine(card);
  if (card.wait === "secret") return card.title;
  const steps = stepsOf(card);
  if (steps.length) return steps.length > 1 ? `${steps[0].question} (and ${steps.length - 1} more)` : steps[0].question;
  return askedOf(card)?.words.split("\n").find((l) => l.trim())?.trim() || card.questions?.[0]?.question || card.title;
}

const typedOf = (text: Record<string, string>) => Object.values(text).filter((x) => x.trim()).join("\n");
const newId = () => `ans-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const UNDO_MS = 5000;
const kept = (cardId: string) => `zeus-answer:${cardId}`;
const forget = (cardId: string) => { try { localStorage.removeItem(kept(cardId)); } catch { /* private mode */ } };

interface Props {
  card: DuetCard;
  onOpenSession: (threadId: string) => void;
  /** Shown as one line that leads to the full card elsewhere on the screen. */
  onShow?: () => void;
  /** Puts away a question asked in plain text without answering it: Zeus may have taken a sentence for a question. */
  onDismiss?: () => void | Promise<void>;
}

/** What the card says while it can't tell whether a tap arrived. Never "Not sent": that is only said once it is certain. */
export const UNKNOWN_WORDS = {
  retrying: "Can't reach Zeus. It isn't known yet whether your answer arrived. Still trying…",
  unknown: "It isn't known yet whether your answer arrived. Zeus is asked again as soon as it can be reached.",
  back: "Taking it back. It isn't known yet whether your answer arrived. Zeus is asked as soon as it can be reached.",
  /** Shown where the Cancel button was, so the tap on it is seen to have counted. */
  cancelTaken: "Cancel taken",
};

export const QuestionCard: React.FC<Props> = ({ card, onOpenSession, onShow, onDismiss }) => {
  const steps = useMemo(() => stepsOf(card), [card.questions, card.metadata?.asked, card.wait]);
  const asked = askedOf(card);
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  // What is typed is kept while the card is away, and still shown if the question is answered somewhere else meanwhile.
  const [text, setText] = useTypedAnswer(card.id);
  /** What was typed when an answer last went off. */
  const [tried, setTried] = useKept(`tried:${card.id}`, "");
  /** An answer that certainly did not go, for when the card closes meanwhile. */
  const [lost, setLost] = useKept(`lost:${card.id}`, "");
  const [typing, setTyping] = useState(false);
  /** The user answers after all, although Zeus has the question. */
  const [own, setOwn] = useState(false);
  /** A long question opened to its end. */
  const [whole, setWhole] = useState(false);
  const [note, setNote] = useState("");
  /** An answer this phone has sent off and the server has not shown back yet. */
  const [mine, setMine] = useState<{ id: string; label: string; phase: "posting" | "retrying" | "unknown" | "back" | "held" | "arrived"; until?: number } | null>(null);
  /** The tap being followed. Another tap, a Cancel or the card going away ends the one before. */
  const flow = useRef<object | null>(null);
  /** An answer taken back here, until the server shows the card without it. */
  const [undoneId, setUndoneId] = useState("");
  const [, tick] = useState(0);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const calls = (id: string, answers?: Record<string, unknown>, label?: string): AnswerCalls => ({
    post: () => api.answerCard(card.id, id, answers ?? {}, label ?? ""),
    status: () => api.cardAnswerState(card.id, id),
    seal: () => api.undoCardAnswer(card.id, id),
  });
  const follow = (id: string) => {
    const token = {};
    flow.current = token;
    return {
      stopped: () => !alive.current || flow.current !== token,
      onPhase: (phase: "retrying" | "unknown") => setMine((m) => (m?.id === id && (m.phase === "posting" || m.phase === "retrying") ? { ...m, phase } : m)),
    };
  };
  /** Shows what Zeus said became of a tap. Only here is "Not sent" ever said. */
  const settleTap = (id: string, label: string, out: AnswerOutcome, cancelled = false) => {
    if (out.kind === "stopped") return;
    forget(card.id);
    if (out.kind === "held") return setMine((m) => (m?.id === id ? { ...m, phase: "held", until: Date.now() + out.waitMs } : m));
    if (out.kind === "arrived") {
      setMine((m) => (m?.id === id ? { ...m, phase: "arrived" } : m));
      if (cancelled) setNote("Too late to take back: the answer had already gone to the session.");
      return;
    }
    setMine((m) => (m?.id === id ? null : m));
    setUndoneId(id);
    if (!cancelled) setLost(label);
    setNote(out.refused ? `Not sent. ${out.refused}` : cancelled ? "" : out.note || `Not sent. Your answer “${label}” did not reach Zeus.`);
  };

  // A tap from before a reload that the card does not show: it may have arrived all the same, so Zeus is asked.
  useEffect(() => {
    if (onShow) return;
    let left: { id: string; label: string } | null = null;
    try { left = JSON.parse(localStorage.getItem(kept(card.id)) ?? "null"); } catch { /* nothing kept */ }
    if (!left?.id) return;
    if (card.answer?.id === left.id || card.status !== "pending") return forget(card.id);
    const { id, label } = left;
    setMine({ id, label, phase: "unknown" });
    void findOut(calls(id), follow(id)).then((out) => settleTap(id, label, out));
  }, [card.id]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (!holding) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 200);
    return () => window.clearInterval(timer);
  }, [holding, mine?.phase]);
  // Once the card itself shows the tap, the card is what counts.
  const shown = known ? answer!.state : "";
  useEffect(() => {
    if (!shown) return;
    if (shown === "waiting" || shown === "sending") { forget(card.id); setMine((m) => (m && m.phase !== "held" && m.phase !== "back" ? { ...m, phase: "held" } : m)); }
    else { flow.current = null; forget(card.id); setMine(null); }
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps

  // Two computers can have a project and a session with the same names.
  const eyebrow = [cardComputer(card), card.projectTitle, card.subtitle?.split(" · ").at(-1)].filter((x, i, all) => x && all.indexOf(x) === i).join(" · ");
  const open = () => card.threadId && onOpenSession(card.threadId);

  const send = async (answers: Record<string, unknown>, label: string) => {
    const id = newId();
    setNote("");
    setLost("");
    setUndoneId("");
    setMine({ id, label, phase: "posting" });
    // Kept until Zeus has said what became of it, so a reload in between asks instead of guessing.
    try { localStorage.setItem(kept(card.id), JSON.stringify({ id, label })); } catch { /* private mode */ }
    navigator.vibrate?.(10);
    settleTap(id, label, await deliver(calls(id, answers, label), follow(id)));
  };

  const undo = async () => {
    const id = answer?.id ?? mine?.id;
    if (!id) return;
    const label = mine?.label ?? answer?.label ?? "";
    // Ends a tap that is still trying to get through; from here on it is only taken back and asked about.
    const o = follow(id);
    try {
      const res = await api.undoCardAnswer(card.id, id);
      if (o.stopped()) return;
      forget(card.id);
      setMine(null);
      if (res.undone) setUndoneId(id);
      setNote(res.undone ? "" : "Too late to undo: the answer had already gone to the session.");
    } catch (err) {
      if (o.stopped()) return;
      if (!unreachable(err)) { setMine(null); return setNote(err instanceof Error ? err.message : String(err)); }
      // The undo itself may or may not have arrived. Nothing is claimed until Zeus says.
      setMine({ id, label, phase: "back" });
      settleTap(id, label, await findOut(calls(id), o, true), true);
    }
  };

  const later = (on: boolean) => void api.setCardLater(card.id, on).catch((err) => setNote(err instanceof Error ? err.message : String(err)));
  const shell = (children: React.ReactNode, tone: "ask" | "quiet" | "calm" = "ask") => (
    <div className={`zq zq-${tone}`} data-question={card.id}>{children}</div>
  );

  // Closed: one line that says how.
  if (!pending) {
    // An answer T3 did not confirm can turn out to have arrived. What was typed after it did not.
    const words = typedOf(text), arrived = Boolean(card.metadata?.arrived), other = Boolean(card.metadata?.other);
    const sent = answer?.state === "sent" || (arrived && !other && answer?.state === "unsure");
    const newer = arrived && (other || Boolean(tried && words !== tried));
    const mineLeft = (words !== tried && words) || lost || words;
    const unsent = newer ? mineLeft || (other && answer && answer.label !== "Your reply" ? answer.label : "") : sent || arrived ? "" : mineLeft;
    const maybe = !arrived && (answer?.state === "unsure" || Boolean(card.metadata?.unsure));
    return shell(<>
      <button type="button" className="zq-row" onClick={open} disabled={!card.threadId}>
        <span className="zq-tick"><Check className="h-3.5 w-3.5" strokeWidth={2.6} /></span>
        <span className="min-w-0 flex-1">
          <span className="zq-row-main">{sent ? (answer.label === "Your reply" ? "Reply sent" : `Sent: ${answer.label}`) : card.handed?.state === "answered" ? `Zeus answered: ${card.body?.split("\n").find((l) => l.trim()) ?? card.title}` : card.body || "Closed."}</span>
          {eyebrow && <span className="zq-row-sub">{eyebrow}</span>}
        </span>
        {card.threadId && <ChevronRight className="h-4 w-4 shrink-0 opacity-60" />}
      </button>
      {unsent && <p className="zq-unsent">{maybe ? "Your answer may not have arrived. Look in the session: " : "Your answer was not sent: "}{unsent}</p>}
    </>, "quiet");
  }

  // An approval says what is asked in a sentence. The command itself is one tap away and never in the way.
  if (card.wait === "approval") {
    const a = approvalParts(card);
    return shell(<>
      <div className="zq-eyebrow"><ShieldCheck className="h-3.5 w-3.5" /><span>{eyebrow || "Session"}</span></div>
      <p className="zq-kind">{card.title}</p>
      <h3 className="zq-headline zq-says">{a.says}</h3>
      {a.notes && <p className="zq-context">{a.notes}</p>}
      {a.reason && <p className="zq-context"><span className="zq-why">Why it asks: </span>{a.reason}</p>}
      <ApprovalAnswer card={card} onOpen={open} command={a.command && <details className="zq-command">
        <summary>Show command</summary>
        <pre tabIndex={0} role="region" aria-label="The command, exactly as the session wrote it">{a.command}</pre>
        {a.cut && <p className="zq-cut">{a.cut === "t3"
          ? "T3 gave Zeus only part of this command. Open the session to see all of it."
          : "This card was saved by an older Zeus, which kept only the first 300 characters. Open the session to see all of it."}</p>}
      </details>} />
    </>);
  }

  // Secrets are answered on the computer, in full view, never with a tap here.
  if (card.wait === "secret" || !card.questions?.length) {
    return shell(<>
      <div className="zq-eyebrow">{card.wait === "secret" ? <KeyRound className="h-3.5 w-3.5" /> : null}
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
    const back = mine?.phase === "back", waiting = holding && answer!.state === "waiting" && !back;
    const unknown = !holding && mine && (mine.phase === "retrying" || mine.phase === "unknown" || mine.phase === "back") ? mine.phase : back ? "back" : null;
    return shell(<>
      <div className="zq-eyebrow"><span>{eyebrow || "Session"}</span></div>
      <p className={`zq-sending ${unknown ? "zq-unknown" : ""}`} role="status">
        {unknown ? UNKNOWN_WORDS[unknown as keyof typeof UNKNOWN_WORDS] : waiting ? "Sending in a moment" : mine?.phase === "arrived" && !holding ? "Your answer reached Zeus." : "Sending…"}
      </p>
      <p className="zq-chosen">{label}</p>
      {waiting && <div className="zq-bar" aria-hidden><i style={{ width: `${(left / UNDO_MS) * 100}%` }} /></div>}
      <div className="zq-foot">
        {(waiting || (mine && !holding && mine.phase !== "back" && mine.phase !== "arrived")) && <button type="button" className="zq-undo" onClick={() => void undo()}>
          <CornerDownLeft className="h-4 w-4" />{holding ? "Undo" : "Cancel"}</button>}
        {unknown === "back" && <span className="zq-taken" data-cancel-taken><Check className="h-4 w-4" strokeWidth={2.4} />{UNKNOWN_WORDS.cancelTaken}</span>}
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
          <span className="zq-row-sub">{[eyebrow, onShow ? (isWithZeus(card) ? "With Zeus" : "Waiting on you") : "Put aside · still waiting on you"].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="zq-row-act">Answer</span>
      </button>);
  }

  // Zeus has it: nothing is asked of the user, who can still step in.
  if (isWithZeus(card) && !own && !typedOf(text)) {
    return shell(<>
      <div className="zq-eyebrow zq-eyebrow-calm"><span>{eyebrow || "Session"}</span></div>
      <p className="zq-held">{questionLine(card)}</p>
      <HandedStatus card={card} />
      {problem && <p role="alert" className="zq-note">{problem}</p>}
      <div className="zq-foot zq-foot-links">
        {card.handed!.state === "with" && <button type="button" className="zq-link" onClick={() => setOwn(true)}>Answer it myself</button>}
        {card.threadId && <button type="button" className="zq-link" onClick={open}>See session</button>}
      </div>
    </>, "calm");
  }
  // Not beside words the user is typing: then the one thing to tap is Send.
  const zeus = <>
    <HandedStatus card={card} />
    {canHand(card) && !typedOf(text) && <ZeusAnswer card={card} />}
  </>;

  const foot = (extra?: React.ReactNode) => (
    <div className="zq-foot zq-foot-links">
      <button type="button" className="zq-link" onClick={() => later(true)} title="Folds this card. It stays under Needs you in Tasks.">Not now</button>
      {extra}
      {card.wait === "reply" && onDismiss && <button type="button" className="zq-link" onClick={() => void Promise.resolve(onDismiss()).catch((err) => setNote(err instanceof Error ? err.message : String(err)))}
        title="Closes this card without answering. Nothing is sent to the session.">Dismiss</button>}
      {card.threadId && <button type="button" className="zq-link" onClick={open}>See session</button>}
    </div>
  );

  // Asked and answered before. It may still be needed, so the card stays, but it is no news.
  const before = typeof card.metadata?.before === "string" && card.metadata.before
    ? <p className="zq-context" data-asked-before><span className="zq-why">You answered this before</span>, on {new Date(card.metadata.before).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.</p> : null;

  // The session's own words, when its questions could not be told apart.
  if (!steps.length) {
    const words = asked?.words ?? card.questions[0].question, value = text.reply ?? "";
    return shell(<>
      <div className="zq-eyebrow"><span>{eyebrow || "Session"}</span></div>
      <div className="zq-words duet-prose"><Markdown components={tableComponents}>{words.replace(/\n(?!\n)/g, "  \n")}</Markdown></div>
      {before}
      {asked?.cut && <p className="zq-context">There is more. See the session for the rest.</p>}
      <label className="zq-label" htmlFor={`zq-${card.id}`}>Reply to the session</label>
      <textarea id={`zq-${card.id}`} rows={2} autoComplete="off" className="zq-box" value={value}
        onChange={(e) => setText({ reply: e.target.value })} />
      {value.trim() && <button type="button" className="zq-main zq-send" onClick={() => { setTried(typedOf(text)); void send({ reply: value.trim() }, value.trim()); }}>Send</button>}
      {problem && <p role="alert" className="zq-note">{problem}</p>}
      {zeus}
      {foot()}
    </>);
  }

  const step = steps[Math.min(at, steps.length - 1)], last = at >= steps.length - 1;
  const chosen = picked[step.id] ?? [], typed = (text[step.id] ?? "").trim();
  const long = step.question.length > LONG_QUESTION;
  const boxOpen = step.free && (typing || !step.options.length || Boolean(typed));

  const valueOf = (s: Step, picks: Record<string, string[]>, texts: Record<string, string>) =>
    [...(picks[s.id] ?? []), ...((texts[s.id] ?? "").trim() ? [(texts[s.id] ?? "").trim()] : [])];
  // What is said back and shown as the answer has no Markdown marks in it.
  const labelOf = (s: Step, v: string) => bareOption(s.options.find((o) => o.value === v)?.label ?? v);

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
      setTried(typedOf(texts));
      return void send({ reply: composeAnswers(asked?.parts ?? [], labels.map((l) => (l === "(skipped)" ? "" : l))) }, label);
    }
    const answers: Record<string, unknown> = {};
    steps.forEach((s, i) => { if (said[i].length) answers[s.id] = s.multi ? said[i] : said[i][0]; });
    setTried(typedOf(texts));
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
    {before}
    <h3 className={`zq-headline ${long ? "zq-headline-long" : ""} ${long && !whole ? "zq-clamp" : ""}`}>{step.question}</h3>
    {long && <button type="button" className="zq-link zq-more" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? "Show less" : "Show all of the question"}</button>}
    {step.multi && <p className="zq-context">Choose all that apply.</p>}
    {step.options.length > 0 && (
      <div className="zq-options" role="group" aria-label={step.question}>
        {step.options.map((o) => {
          const on = chosen.includes(o.value);
          return (
            <button key={o.value} type="button" className={`zq-option ${on ? "on" : ""}`} aria-pressed={step.multi ? on : undefined} onClick={() => pick(o.value)}>
              {step.multi && <span className="zq-check">{on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}</span>}
              <span className="min-w-0 flex-1"><span className="block">{rich(o.label)}</span>{o.description && <span className="zq-option-sub">{o.description}</span>}</span>
            </button>
          );
        })}
      </div>
    )}
    {step.after && <p className="zq-context zq-after whitespace-pre-line">{step.after}</p>}
    {boxOpen && <>
      <textarea rows={2} autoComplete="off" autoFocus={typing} aria-label={step.options.length ? "Your own answer" : step.question} placeholder={step.options.length ? "Your own answer" : "Your answer"}
        className="zq-box" value={text[step.id] ?? ""} onChange={(e) => {
          setText({ ...text, [step.id]: e.target.value });
          if (!step.multi && e.target.value.trim()) setPicked({ ...picked, [step.id]: [] });
        }} />
    </>}
    {ready && <button type="button" className="zq-main zq-send" onClick={() => settle(picked, text)}>{last ? "Send" : "Next"}</button>}
    {problem && <p role="alert" className="zq-note">{problem}</p>}
    {zeus}
    {foot(<>
      {step.free && step.options.length > 0 && !boxOpen && <button type="button" className="zq-link" onClick={() => setTyping(true)}>Type it</button>}
      {step.optional && !ready && <button type="button" className="zq-link" onClick={() => settle({ ...picked, [step.id]: [] }, { ...text, [step.id]: "" })}>Skip</button>}
    </>)}
  </>);
};
