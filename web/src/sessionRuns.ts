import type { DuetCard, DuetMessage } from "../../server/src/types";
import { sessionCardWords } from "../../server/src/duet/outcome";

/** From this many on, notices in a row are folded into one. */
export const FOLD_FROM = 3;
/** How many of the newest a folded run still names. */
export const NAMED = 3;

/**
 * A summary that says outright that the work was not done. T3 calls such a session finished too. Only clear words count:
 * one missed here is folded like before, and one too many only keeps its own card.
 */
const NOT_DONE = /(?:^|[.!?:]\s+)(?:sorry,? (?:but )?)?(?:(?:i|we)(?:'m| am|'re| are| was| were|'ve| have)?\s+(?:(?:still )?(?:could ?n[o']t|couldn't|cannot|can't|can not|unable to|not able to|wasn't able to|weren't able to|haven't been able to|failed to|blocked)|(?:did ?n[o']t|didn't|did not|have not|haven't|not) (?:finish|complete|do |start|manage|get to))|(?:could not|couldn't|cannot|can't|unable to|not able to|failed to|failed(?=:)|blocked|not done|not finished|not completed|incomplete|nothing was (?:done|changed)))\b/i;
export const saysNotDone = (summary: string | undefined): boolean => NOT_DONE.test((summary ?? "").replace(/[\u2018\u2019]/g, "'").replace(/\nNext:[\s\S]*$/, ""));

/**
 * The open question a finished session ended with, if it still waits. Such a session waits on the reader: it is not
 * counted as finished anywhere. `pending` is every card that waits, in any channel.
 */
export function askingCard(card: DuetCard | undefined, pending: readonly DuetCard[]): DuetCard | undefined {
  if (!card || card.kind !== "session_event" || card.status !== "completed" || !card.threadId || !pending.length) return undefined;
  const asks = card.metadata?.asks, at = Date.parse(card.createdAt);
  return pending.find((p) => p.kind === "t3_question" && p.wait === "reply" && p.status === "pending" && p.threadId === card.threadId &&
    // A card from before the question's id was kept goes by the time: the two are written together.
    (typeof asks === "string" ? p.requestId === asks : Math.abs(Date.parse(p.createdAt) - at) < 120_000));
}

/** A finished session whose own words say something is not right: it is amber and keeps its own card. */
export const inDoubt = (card: DuetCard | undefined): boolean =>
  Boolean(card && card.kind === "session_event" && card.status === "completed" && (saysNotDone(card.body) || sessionCardWords(card).doubt));

/** A finished session that cannot be called clean or a problem: a plain card of its own, neither green nor amber. */
export const isUnclear = (card: DuetCard | undefined): boolean =>
  Boolean(card && card.kind === "session_event" && card.status === "completed" && !inDoubt(card) && sessionCardWords(card).sort !== "clean");

/** A plain "finished" notice of a session. One about a pull request, or one that stopped, asks something, may not have done the work or has a reaction keeps its own card. */
export const isFinishedNotice = (m: DuetMessage, pending: readonly DuetCard[] = []): boolean => {
  const card = m.cards?.[0];
  return m.source === "proactive" && m.cards?.length === 1 && card?.kind === "session_event" && card.status === "completed" &&
    card.title.startsWith("Finished: ") && !inDoubt(card) && !isUnclear(card) && !m.reactions?.length && !askingCard(card, pending);
};

const runKey = (c: DuetCard, run: unknown) => `${c.threadId}\n${String(run)}`;

/**
 * Finished notices whose session went on by itself after a command of its own ended, and finished clean again: the later
 * card says it all. Both must be plain. While the later one is not judged clean, whatever the reason, both stay.
 */
export function overtaken(messages: readonly DuetMessage[], pending: readonly DuetCard[] = []): Set<string> {
  const later = new Map<string, number>(), gone = new Set<string>();
  messages.forEach((m, i) => {
    const c = m.cards?.[0];
    // A reaction on the later card does not bring the earlier one back.
    if (c?.metadata?.follows && isFinishedNotice({ ...m, reactions: undefined }, pending)) later.set(runKey(c, c.metadata.follows), i);
  });
  if (later.size) messages.forEach((m, i) => {
    const c = m.cards?.[0], meta = c?.metadata;
    if (!c || !meta?.resultRun || !((later.get(runKey(c, meta.resultRun)) ?? -1) > i)) return;
    // One that was handed to Zeus, asks something or names a next step stays.
    const asks = c.handed || meta.next || "asks" in meta || (Array.isArray(meta.open) && meta.open.length > 0);
    if (!asks && isFinishedNotice(m, pending)) gone.add(m.id);
  });
  return gone;
}

/** `line`: the "New" line stands here, and the message it was on is left out: the summary above or a later card shows it. */
export type FeedItem = { msg: DuetMessage; index: number } | { run: DuetMessage[] } | { line: string };

/**
 * The chat with long runs of finished notices put together. What was there at `before` is folded, and a notice that arrives
 * later joins a folded card it lands beside. Live grouping is opt-in. The "New" line parts a run.
 */
export function foldRuns(messages: DuetMessage[], before: string, lineId: string | null, pending: readonly DuetCard[] = [],
  /** Messages the summary above the history already shows. They are left out here, so nothing is there twice. */
  shownAbove: ReadonlySet<string> = new Set(), live = false,
  /** Messages the reader went to or opened. A later card does not take their place. */
  keep: ReadonlySet<string> = new Set()): FeedItem[] {
  const gone = overtaken(messages, pending);
  const items: FeedItem[] = [];
  let run: { msg: DuetMessage; index: number }[] = [];
  const close = () => {
    if (run.length >= FOLD_FROM) items.push({ run: run.map((r) => r.msg) });
    else items.push(...run);
    run = [];
  };
  messages.forEach((msg, index) => {
    if (shownAbove.has(msg.id) || (gone.has(msg.id) && !keep.has(msg.id))) {
      if (msg.id === lineId) { close(); items.push({ line: msg.id }); }
      return;
    }
    // Existing groups still grow. Only Everything forms new groups during live updates.
    const fits = isFinishedNotice(msg, pending) && (live || msg.createdAt <= before || run.length >= FOLD_FROM);
    // Slide past isolated notices so the next three can still form a live group.
    if (fits && live && msg.createdAt > before) {
      while (run.length && run.length < FOLD_FROM && Date.parse(msg.createdAt) - Date.parse(run[0].msg.createdAt) > 120_000) {
        items.push(run.shift()!);
      }
    }
    if (!fits || msg.id === lineId) close();
    if (fits) run.push({ msg, index });
    else items.push({ msg, index });
  });
  close();
  return items;
}

/** "Finished: Garden" says it twice under a tick. */
export const noticeTitle = (m: DuetMessage): string => (m.cards?.[0]?.title ?? "").replace(/^Finished:\s*/, "");
