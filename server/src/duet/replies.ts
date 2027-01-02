import type { DuetMessage, T3TimelineItem } from "../types.js";

/**
 * Which replies in a Zeus thread have reached the chat. Kept in state.json, together with the messages, so a restart,
 * a lost connection or a run Zeus did not start cannot lose a reply or bring one twice.
 */
export interface ReplyTurn {
  /** The id Zeus sent its message with. T3 keeps it in the message's own id. Empty when T3 takes none. */
  key: string;
  /** The last position in the thread before this turn. */
  base: number;
  runId?: string;
  channelId: string;
  /** The chat message that holds, or will hold, the reply. */
  messageId?: string;
  /** The message being answered. Undefined for a reply to a run T3 started by itself. */
  userMessageId?: string;
  source?: DuetMessage["source"];
  at: number;
  /** The reply is in the chat, or there will be none. */
  done?: boolean;
  /** The call's thread wrote it by itself, outside a turn. */
  call?: boolean;
  /** The morning brief, so that it is not written twice. */
  brief?: boolean;
  /** The end-of-day wrap-up, for its card. */
  wrap?: boolean;
  /** A scheduled check-in, which says nothing when it has no news. */
  quiet?: boolean;
  /** Nobody waits for it: an alert only when it leaves something to the user. */
  calm?: boolean;
  /** Something for Make: the title the user typed, or without one the request (its start), to name what Zeus makes. */
  make?: { title?: string; asked: string };
  /** Its actions have begun. After a crash they are offered again, never run again. */
  acting?: boolean;
  /** Its note blocks have been carried out, and never are again: whether any was saved, and what was refused, in words for the user. */
  notes?: { saved: boolean; refused: string[] };
  /** It was stopped or broke off, so it answers no session any more. */
  cut?: boolean;
  /** Commands this turn left running, whose end can start a run of its own. */
  background?: number;
}

export interface ReplyLedger {
  /** Everything up to here has been dealt with. */
  from: number;
  /** A run that was already going when the record began. Its reply is not Zeus's to post. */
  skip?: string;
  turns: ReplyTurn[];
}

export interface ReplyPart {
  /** A turn of Zeus's, "direct" for a run someone started in T3 by hand, or null for a run that started by itself. */
  owner: ReplyTurn | "direct" | null;
  runId?: string;
  texts: T3TimelineItem[];
  /** Its first and last place. Another run's part can lie in between, when a message was sent while this one ran. */
  start: number;
  end: number;
  /** The next message from Zeus went into the same run, so that turn has the rest. */
  continued?: boolean;
}

/** Marks what the user writes to a Zeus thread on its session screen. Like a message written in T3, it stays there. */
export const DIRECT_PREFIX = "zeusdirect_";
const KEEP_DONE = 30;

const idOf = (it: T3TimelineItem) => `${it.itemId ?? ""} ${(it.raw as { messageId?: string } | undefined)?.messageId ?? ""}`;
export const sentAs = (it: T3TimelineItem, key: string): boolean => Boolean(key) && idOf(it).includes(key);
const isUser = (it: T3TimelineItem) => it.role === "user" || (it.kind ?? "").includes("user_message");
export const isReply = (it: T3TimelineItem) => it.role === "assistant" && Boolean(it.text?.trim());

/** Written by the user in T3, or on the session screen in Zeus. Unknown senders count as that too. */
function byHand(it: T3TimelineItem): boolean {
  const raw = (it.raw ?? {}) as { createdBy?: string; creationSource?: string };
  return idOf(it).includes(DIRECT_PREFIX) || !(raw.createdBy === "agent" || raw.creationSource === "server");
}

/** Sorts new messages of a thread into parts, oldest first, each with the turn it answers. */
export function splitReplies(items: T3TimelineItem[], ledger: ReplyLedger): ReplyPart[] {
  const parts: ReplyPart[] = [];
  const claimed = new Set<ReplyTurn>();
  const open = (owner: ReplyPart["owner"], runId: string | undefined, end: number) => {
    if (owner && owner !== "direct") claimed.add(owner);
    parts.push({ owner, runId, texts: [], start: end, end });
  };
  const sorted = items.filter((it) => (it.position ?? -1) > ledger.from).sort((a, b) => a.position! - b.position!);
  for (const it of sorted) {
    const at = it.position!;
    // Runs can overlap: what belongs to an earlier one goes there, not into a part of its own.
    const last = it.runId === undefined ? parts.at(-1) : parts.findLast((p) => p.runId === it.runId);
    const starts = !last || last.runId !== it.runId;
    if (isUser(it)) {
      const ours = idOf(it).includes("duetreq_");
      const turn = ledger.turns.find((t) => sentAs(it, t.key)) ?? (ours ? undefined
        // T3 takes no id with files, so this goes by place.
        : ledger.turns.find((t) => !t.key && t.userMessageId !== undefined && !claimed.has(t) && at > t.base && (!t.runId || t.runId === it.runId)));
      if (turn) {
        if (!starts) last!.continued = true;
        open(turn, it.runId, at);
        continue;
      }
      // Only the start of a run says whose it is. Words added later do not take the reply away from the chat.
      if (starts) open(it.runId === ledger.skip || byHand(it) || ours ? "direct" : null, it.runId, at);
    } else if (starts) {
      const turn = ledger.turns.find((t) => t.runId !== undefined && t.runId === it.runId && t.userMessageId !== undefined && at > t.base);
      open(it.runId !== undefined && it.runId === ledger.skip ? "direct" : turn ?? null, it.runId, at);
    }
    const now = starts ? parts.at(-1)! : last!;
    now.end = at;
    if (isReply(it)) now.texts.push(it);
  }
  return parts;
}

/** Up to where a thread is dealt with: before the first part still open, and before any finished one that reaches past it. */
export function dealtWith(parts: ReplyPart[], open: Set<ReplyPart>, from: number): number {
  let edge = Math.min(...parts.filter((p) => open.has(p)).map((p) => p.start));
  if (edge === Infinity) return Math.max(from, ...parts.map((p) => p.end));
  for (let i = parts.length - 1; i >= 0; i--) if (parts[i].start < edge && parts[i].end >= edge) edge = parts[i].start;
  return Math.max(from, edge - 1);
}

/** Commands these steps left running in the background. */
export const startedInBackground = (items: T3TimelineItem[]): number =>
  items.filter((it) => it.type === "command_execution" && /running in background with ID|moved to the background \(ID/i.test(it.text ?? "")).length;

/** Where a reply nobody asked for just now belongs: with the turn that left something running, else the latest one. */
export function homeOf(ledger: ReplyLedger): string {
  const turn = ledger.turns.findLast((t) => t.background);
  if (turn) turn.background! -= 1;
  return (turn ?? ledger.turns.at(-1))?.channelId ?? "everything";
}

export function prune(ledger: ReplyLedger): void {
  const old = ledger.turns.filter((t) => t.done).slice(0, -KEEP_DONE);
  if (old.length) ledger.turns = ledger.turns.filter((t) => !old.includes(t));
}
