import type { DuetMessage } from "../types.js";

/** Put this in a T3 thread title to keep the thread out of Zeus's feed and announcements. */
export const INTERNAL_THREAD_MARKER = "[zeus-internal]";

export function isInternalThreadTitle(title: string | null | undefined): boolean {
  const t = (title ?? "").trim().toLowerCase();
  return t.startsWith(INTERNAL_THREAD_MARKER) ||
    /^(?:zeus|joshette|duet) (?:voice )?latency benchmark(?: \(temporary\))?(?: #\d+)?$/.test(t) ||
    /^(?:zeus|joshette|duet) .*\b(?:benchmark|test|check|probe)\b.*\(temporary\)(?: #\d+)?$/.test(t);
}

/**
 * True for an automatic session-event post about an internal thread. Approval and question cards
 * never match: a blocked session needs the user, whatever it is called.
 */
export function isInternalSessionEvent(msg: DuetMessage): boolean {
  if (msg.source !== "proactive" || !msg.cards?.length) return false;
  return msg.cards.every(
    (c) =>
      c.kind === "session_event" &&
      isInternalThreadTitle(c.title.replace(/^Finished: /, "").replace(/^Attention: (.*) stopped \(.*\)$/, "$1")),
  );
}
