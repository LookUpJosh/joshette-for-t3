import { onComputer } from "../t3/computerIds.js";
import type { T3TimelineItem } from "../types.js";

/**
 * Short spoken signs of life while Zeus works during a call, and which T3 sessions a call set going.
 * Everything here rests on T3's record of the turn: no tool call on record, nothing said.
 */

/** Work must have been going this long before a line is added. Quick answers and quick lookups never get one. */
export const FIRST_AFTER_MS = 2500;
/** Silence before each further line. After the last one Zeus stays quiet until it is done. */
export const QUIET_MS = [20_000, 45_000, 90_000];
const STILL = ["Still working on it.", "Still going.", "It's taking a while, but I'm still on it."];

const kindOf = (it: T3TimelineItem) => (it.kind || it.type || "").toLowerCase();
/** A tool call, a command, a search or a file change. Thinking and checkpoints are not work the user waits for. */
export const isWork = (it: T3TimelineItem) => /tool|command|file_change|search/.test(kindOf(it));

export class CheckIns {
  private workSince = 0;
  private said = 0;

  /** The line to say now, if any. `quietSince` is when Zeus's last words end, or 0 when it has said nothing yet. */
  next(items: T3TimelineItem[], quietSince: number, now: number): string | null {
    if (!items.some(isWork)) return null;
    this.workSince ||= now;
    if (!quietSince) return now - this.workSince >= FIRST_AFTER_MS ? "On it." : null;
    const wait = QUIET_MS[this.said];
    if (wait === undefined || now - Math.max(quietSince, this.workSince) < wait) return null;
    return STILL[this.said++];
  }
}

const HANDS_ON = /"toolName":\s*"[^"]*(?:t3_thread_launch|create_threads|t3_thread_send)"/;
/** A finished tool call that gave work to other sessions. Their ids can sit past the part of the text T3 sent. */
export const handedOn = (it: T3TimelineItem) => isWork(it) && it.status === "completed" && HANDS_ON.test((it.text ?? "").slice(0, 200));
/** The sessions it went to: the one a message was sent to, or those the answer says were started. */
export function threadIdsIn(text: string): string[] {
  let call: { toolName?: string; input?: { threadId?: unknown; environmentId?: unknown }; output?: unknown };
  try { call = JSON.parse(text); } catch { return []; }
  const computer = typeof call.input?.environmentId === "string" ? call.input.environmentId : undefined;
  if (/t3_thread_send$/.test(call.toolName ?? "")) return typeof call.input?.threadId === "string" ? [onComputer(computer, call.input.threadId)] : [];
  // The answer may be an object or JSON kept as text.
  return [...new Set([...JSON.stringify(call.output ?? "").matchAll(/"threadId\\*":\s*\\*"([^"\\]{8,200})/g)].map((m) => onComputer(computer, m[1])))];
}

const firstSentence = (text: string) => text.replace(/\s+/g, " ").trim().match(/^.{8,170}?[.!?](?=\s|$)/)?.[0] ?? "";

/** What Zeus says in a call when work it started there has ended. The full post is in the chat. */
export function finishedLine(title: string, how: "done" | "failed" | "asks", summary: string | null): string {
  const name = title.replace(/\s+/g, " ").trim().slice(0, 80);
  if (how === "failed") return `Quick update. ${name} stopped with a problem. The details are in the chat.`;
  if (how === "asks") return `Quick update. ${name} has a question for you. It's in the chat.`;
  return `Quick update. ${name} is done. ${firstSentence(summary ?? "") || "The details are in the chat."}`;
}
