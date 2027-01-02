import type { T3Thread, T3TimelineItem } from "../types.js";
import { isWork } from "./checkIns.js";

/**
 * When Zeus says nothing: an automatic check-in with no news, and a session that only paused until its own background
 * work is done.
 */

/** The whole last message of a scheduled check-in that has nothing for the user. */
export const QUIET = "NO_UPDATE";

/** Goes at the end of a scheduled check-in's prompt. Never in the morning brief, the evening summary or a run the user asked for. */
export const QUIET_RULE = `If nothing needs the user and nothing important changed since the last check-in, your last message must be exactly ${QUIET} and nothing else: no greeting, no summary, no formatting. Nobody is then told anything. If there is real news, a blocker, a failure or a decision for the user, write that instead and leave ${QUIET} out.`;

/** What a run the user started themselves says in place of the marker, so they see that it ran. */
export const NOTHING_NEW = "I checked just now. Nothing needs you.";

const MARKER = new RegExp(`^[\\s*_\`"'.]*${QUIET}[\\s*_\`"'.]*$`, "i");
const BLOCK = /```duet-[\s\S]*?```/g;

/** True only when the marker is all this message says. Beside other words it counts for nothing. */
export const isQuiet = (lastMessage: string | null | undefined): boolean => MARKER.test((lastMessage ?? "").replace(BLOCK, ""));

/** The words to show when there is something to show, or when the user is waiting for some. */
export function withoutMarker(text: string): string {
  const lines = text.split("\n");
  if (!lines.some((l) => MARKER.test(l))) return text;
  return lines.filter((l) => !MARKER.test(l)).join("\n").trim();
}

/** Only join runs when the prior answer and the notification that followed it
 * are both visible. A user message anywhere in between starts separate work. */
export function wakeAfter(items: T3TimelineItem[], run: string): string | undefined {
  const previous = items.findLastIndex(i => i.runId && i.runId !== run &&
    (i.role === "assistant" || (i.kind || i.type) === "assistant_message"));
  if (previous < 0) return;
  const tail = items.slice(previous + 1);
  if (tail.some(i => i.role === "user" || (i.kind || i.type) === "user_message")) return;
  const notice = (i: T3TimelineItem) => (i.kind || i.type) === "notification";
  const first = tail.find(i => i.runId === run || notice(i));
  if (first && notice(first) && (!first.runId || first.runId === run)
    // Any other notification in it, such as a scheduled check, makes it work of its own.
    && tail.every(i => !notice(i) || /^Command "[^\n]+" finished[.]?$/i.test(i.text?.trim() ?? ""))
    && tail.every(i => !i.runId || i.runId === run || i.runId === items[previous].runId)
    && tail.some(i => i.runId === run)) return items[previous].runId;
}

const WAIT = /t3_background_wait"?$/;
/**
 * Only a tool call can be the wait. A message, a command's output or a file may quote one word for word. An item without
 * a kind counts when T3 names its tool.
 */
const isToolCall = (it: T3TimelineItem) => { const kind = (it.type || it.kind || "").toLowerCase(); return kind ? /tool|mcp/.test(kind) : Boolean(it.toolName); };
const nameOf = (it: T3TimelineItem) => it.toolName ?? (it.text ?? "").slice(0, 300).match(/"toolName":\s*"([^"]+)"/)?.[1] ?? it.title ?? "";

/** How to read the last steps of a session that has just ended: the wait is among them, or it was not the reason to stop. */
export const lastStepsOf = (t: Pick<T3Thread, "itemCount">) =>
  ({ view: "activity", afterPosition: Math.max(0, (t.itemCount ?? 0) - 40), pageLimit: 100, maxCharsPerItem: 4000 }) as const;

/**
 * Whether this run ended only to wait for its own background commands: T3 starts another run when they are done.
 * T3 keeps no record of a command that ends while the run still goes on, so once a run has done other work after its
 * last wait, it counts as finished. A notice too many is better than an end nobody hears of.
 */
export function isParked(items: T3TimelineItem[], runId: string): boolean {
  const waiting = new Set<string>();
  for (const it of items) {
    if (it.runId !== undefined && it.runId !== runId) continue;
    if (!isToolCall(it) || !WAIT.test(nameOf(it))) {
      if (isWork(it)) waiting.clear();
      continue;
    }
    const text = it.text ?? "", answer = text.slice(Math.max(0, text.indexOf('"output"')));
    // The answer may be an object or JSON kept as text, and T3 can cut it short.
    const matched = [...(answer.match(/"matched\\*":\s*\[([^\]]*)/)?.[1] ?? "").matchAll(/"([^"\\]+)\\*"/g)].map((m) => m[1]);
    const cleared = /"waiting":\s*false/.test(text);
    for (const id of matched) if (cleared) waiting.delete(id); else waiting.add(id);
  }
  return waiting.size > 0;
}
