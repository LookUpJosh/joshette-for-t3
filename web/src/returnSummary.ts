import type { DuetCard, DuetMessage } from "../../server/src/types";
import { askingCard, inDoubt, isUnclear, overtaken, saysNotDone } from "./sessionRuns";

// What Zeus says first when the reader comes back to a chat with a lot in it. Every number is counted from the cards in
// the chat, and the time is how long ago the first unread one arrived. Nothing is said that the cards don't show: Zeus
// does not know where the reader was, or whether work that finished is any good.

/** Unread things older than this make a return worth a summary. */
export const AWAY_FROM_MS = 30 * 60_000;

export interface ReturnSummary {
  /** How long ago the first unread message arrived. */
  sinceMs: number;
  /** Cards that wait on the reader, oldest first: questions from sessions and things Zeus needs a yes for. */
  waiting: DuetCard[];
  /** Sessions that stopped, and pull request checks that failed. */
  stopped: DuetMessage[];
  checks: DuetMessage[];
  /** Sessions that ended saying outright that the work was not done. They are never counted as finished. */
  notDone: DuetMessage[];
  /** Sessions that finished with a sentence that may take it back. Not counted as finished either: shown in amber. */
  doubtful: DuetMessage[];
  /** Finished, and neither clearly clean nor clearly a problem: each keeps a plain card to read. */
  unclear: DuetMessage[];
  /** Messages shown here, so the history below does not show them a second time while this stands. */
  shown: Set<string>;
  /** Finished notices, oldest first, and how many different sessions they are. */
  finished: DuetMessage[];
  finishedSessions: number;
}

const card = (m: DuetMessage): DuetCard | undefined => m.cards?.find((c) => c.kind === "session_event");
const isFinished = (m: DuetMessage) => { const c = card(m); return Boolean(c && c.status === "completed" && /^Finished:/.test(c.title)); };
const needsReader = (c: DuetCard) => c.status === "pending" && (c.kind === "t3_question" || c.kind === "approval");

/**
 * The summary for a chat whose "New" line is before `lineId`, or null when there is nothing to lead with: no line, the
 * unread part is recent, or nothing in it finished, stopped or waits. Only what was there at `upTo` is counted, so the
 * summary does not change under the reader.
 */
export function returnSummary(messages: DuetMessage[], lineId: string | null, upTo: string, now = Date.now(), pending: readonly DuetCard[] = []): ReturnSummary | null {
  const from = lineId ? messages.findIndex((m) => m.id === lineId) : -1;
  if (from < 0) return null;
  const there = (m: DuetMessage) => m.createdAt <= upTo;
  const fresh = messages.slice(from).filter(there);
  const sinceMs = now - Date.parse(fresh[0]?.createdAt ?? "");
  if (!(sinceMs >= AWAY_FROM_MS)) return null;
  // One whose session went on and finished clean again is left to that later card.
  const gone = overtaken(fresh, pending);
  const ended = fresh.filter((m) => isFinished(m) && !gone.has(m.id));
  // A session that ended with a question still open waits on the reader. It is not finished, whichever channel this is.
  const asking = ended.filter((m) => askingCard(card(m), pending)), settled = ended.filter((m) => !asking.includes(m));
  const notDone = settled.filter((m) => saysNotDone(card(m)!.body)), doubtful = settled.filter((m) => !notDone.includes(m) && inDoubt(card(m)));
  const unclear = settled.filter((m) => !notDone.includes(m) && !doubtful.includes(m) && isUnclear(card(m)));
  const finished = settled.filter((m) => !notDone.includes(m) && !doubtful.includes(m) && !unclear.includes(m));
  const failed = fresh.filter((m) => card(m)?.status === "failed");
  const stopped = failed.filter((m) => !/^PR #\d+ checks failed$/.test(card(m)!.title)), checks = failed.filter((m) => !stopped.includes(m));
  // A question asked before the line still waits.
  const here = messages.filter(there).flatMap((m) => m.cards ?? []).filter(needsReader);
  const waiting = [...here, ...asking.map((m) => askingCard(card(m), pending)!).filter((c, i, all) => all.indexOf(c) === i && !here.some((h) => h.id === c.id))];
  if (!ended.length && !failed.length && !fresh.some((m) => m.cards?.some(needsReader))) return null;
  return { sinceMs, waiting, stopped, checks, notDone, doubtful, unclear, finished, finishedSessions: new Set(finished.map((m) => card(m)!.threadId ?? m.id)).size,
    shown: new Set([...ended, ...failed].map((m) => m.id)) };
}

/** "40 minutes", "6 hours", "2 days". */
export function spanWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return hours === 1 ? "hour" : `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

/** The sentence, as pieces: the ones marked strong are the numbers the eye should land on. */
export function summarySentence(s: ReturnSummary): { text: string; strong?: boolean }[] {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const parts: string[] = [];
  if (s.finishedSessions) parts.push(`${n(s.finishedSessions, "session", "sessions")} finished`);
  if (s.stopped.length) parts.push(s.finishedSessions ? `${s.stopped.length} stopped` : `${n(s.stopped.length, "session", "sessions")} stopped`);
  // Each part can stand first, so each can name what it counts.
  const some = (count: number) => (parts.length ? String(count) : n(count, "session", "sessions"));
  if (s.notDone.length) parts.push(`${some(s.notDone.length)} ${s.notDone.length === 1 ? "says" : "say"} the work was not done`);
  if (s.doubtful.length) parts.push(`${some(s.doubtful.length)} finished with a problem`);
  if (s.unclear.length) parts.push(`${some(s.unclear.length)} finished with a note to read`);
  if (s.checks.length) parts.push(`${n(s.checks.length, "pull request check", "pull request checks")} failed`);
  const w = s.waiting.length, questions = s.waiting.every((c) => c.kind === "t3_question");
  const waits = w ? `${w} ${parts.length && questions ? "" : questions ? (w === 1 ? "question " : "questions ") : (w === 1 ? "thing " : "things ")}${w === 1 ? "is" : "are"} waiting on you` : "";
  const span = spanWords(s.sinceMs), lead = [{ text: "In the last " }, { text: span, strong: true }, { text: ", " }];
  const list = (items: string[]) => items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
  if (!w) {
    // "Nothing is waiting" is only said when nothing stopped or failed either.
    return [...lead, { text: `${list(parts)}.${s.stopped.length || s.checks.length || s.notDone.length || s.doubtful.length ? "" : " Nothing is waiting on you."}` }];
  }
  if (!parts.length) return [...lead, { text: waits, strong: true }, { text: "." }];
  const before = parts.length < 2 ? `${parts[0]} and ` : `${parts.join(", ")}, and `;
  return [...lead, { text: before }, { text: waits, strong: true }, { text: "." }];
}

/** "Today", "Yesterday", "Monday", "Dec 3". */
function dayWords(at: Date, now: Date): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return at.toLocaleDateString(undefined, { weekday: "long" });
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** More than this between two messages gets a line with the time. */
const GAP_MS = 60 * 60_000;

/**
 * The line that goes above a message so the chat reads as a history: the day whenever it changes, with the time, and
 * the time alone after a long gap. Null between messages that belong together.
 */
export function timeLine(previous: string | undefined, at: string, now = new Date()): string | null {
  const t = new Date(at), p = previous ? new Date(previous) : null;
  if (Number.isNaN(t.getTime())) return null;
  const time = t.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const newDay = !p || Number.isNaN(p.getTime()) || p.toDateString() !== t.toDateString();
  if (newDay) return `${dayWords(t, now)} ${time}`;
  return t.getTime() - p!.getTime() > GAP_MS ? time : null;
}
