import type { DuetMessage } from "../../server/src/types";

/** From this many on, notices in a row are folded into one. */
export const FOLD_FROM = 3;
/** How many of the newest a folded run still names. */
export const NAMED = 3;

/** A plain "finished" notice. One that stopped, asks something or has a reaction keeps its own card. */
export const isFinishedNotice = (m: DuetMessage): boolean =>
  m.source === "proactive" && m.cards?.length === 1 && m.cards[0].kind === "session_event" && m.cards[0].status === "completed" && !m.reactions?.length;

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
