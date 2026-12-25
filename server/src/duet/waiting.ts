import type { DuetMessage } from "../types.js";
import { withQuotes } from "./quotes.js";

/** What one turn can carry. Anything beyond it goes with the turn after. */
const MAX_FILES = 8;
const MAX_CHARS = 64_000;

const isWaiting = (m: DuetMessage) => m.role === "user" && m.deliveryStatus === "waiting";

export const hasWaiting = (channels: Record<string, DuetMessage[]>): boolean => Object.values(channels).some((list) => list.some(isWaiting));

/** The messages sent while Zeus was busy that go out next: from the channel that has waited longest, in order. */
export function nextWaiting(channels: Record<string, DuetMessage[]>): { channelId: string; messages: DuetMessage[] } | null {
  let next: { channelId: string; messages: DuetMessage[] } | null = null;
  for (const [channelId, list] of Object.entries(channels)) {
    const messages = list.filter(isWaiting);
    if (messages.length && (!next || messages[0].createdAt < next.messages[0].createdAt)) next = { channelId, messages };
  }
  if (!next) return null;
  let files = 0, chars = 0;
  const fits = next.messages.findIndex((m, i) =>
    (files += m.attachments?.length ?? 0, chars += withQuotes(m.content, m.quotes).length, i > 0 && (files > MAX_FILES || chars > MAX_CHARS)));
  return fits < 0 ? next : { ...next, messages: next.messages.slice(0, fits) };
}

/** One message goes as it was written. Several are numbered, so that none is overlooked. `cited` adds what they quote. */
export function waitingText(messages: DuetMessage[], cited = false): string {
  const said = (m: DuetMessage) => (cited ? withQuotes(m.told ?? m.content, m.quotes) : m.content);
  if (messages.length === 1) return said(messages[0]);
  const lines = messages.map((m, i) => {
    const files = m.attachments?.map((a) => a.name).join(", ");
    return `${i + 1}. ${said(m) || "(no text)"}${files ? `\n(attached: ${files})` : ""}`;
  });
  return `I sent these ${messages.length} messages while you were busy. Answer them together in one reply. A later one may correct an earlier one.\n\n${lines.join("\n\n")}`;
}
