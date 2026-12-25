import type { DuetMessage } from "../../server/src/types";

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

/** A plain "finished" notice of a session. One about a pull request, or one that stopped, asks something, was not done or has a reaction keeps its own card. */
export const isFinishedNotice = (m: DuetMessage): boolean => {
  const card = m.cards?.[0];
  return m.source === "proactive" && m.cards?.length === 1 && card?.kind === "session_event" && card.status === "completed" &&
    card.title.startsWith("Finished: ") && !saysNotDone(card.body) && !m.reactions?.length;
};

export type FeedItem = { msg: DuetMessage; index: number } | { run: DuetMessage[] };

/**
 * The chat with long runs of finished notices put together. What was there at `before` is folded, and a notice that arrives
 * later joins a folded card it lands beside. Nothing the reader has in full shrinks. The "New" line parts a run.
 */
export function foldRuns(messages: DuetMessage[], before: string, lineId: string | null): FeedItem[] {
  const items: FeedItem[] = [];
  let run: { msg: DuetMessage; index: number }[] = [];
  const close = () => {
    if (run.length >= FOLD_FROM) items.push({ run: run.map((r) => r.msg) });
    else items.push(...run);
    run = [];
  };
  messages.forEach((msg, index) => {
    // One that arrives beside a folded card joins it, on either side of the "New" line. Beside cards shown in full it
    // shows in full too, so those don't fold up under the reader.
    const fits = isFinishedNotice(msg) && (msg.createdAt <= before || run.length >= FOLD_FROM);
    if (!fits || msg.id === lineId) close();
    if (fits) run.push({ msg, index });
    else items.push({ msg, index });
  });
  close();
  return items;
}

/** "Finished: Garden" says it twice under a tick. */
export const noticeTitle = (m: DuetMessage): string => (m.cards?.[0]?.title ?? "").replace(/^Finished:\s*/, "");
