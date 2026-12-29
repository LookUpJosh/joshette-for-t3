import type { T3TimelineItem } from "../types.js";
import { isUsageCap } from "./recovery.js";

const SUCCESS = new Set(["completed", "idle"]);
/** Whether T3's status for a run says that it came to its end. */
export const endedWell = (status: string | null): boolean => status !== null && SUCCESS.has(status);
const STOPPED = new Set(["interrupted", "cancelled", "rolled_back"]);

export interface TurnEnd {
  /** T3's status for the run, or null when Zeus gave up waiting. */
  status: string | null;
  /** The thread's status when Zeus gave up waiting. */
  threadStatus?: string;
  items: T3TimelineItem[];
  /** The reply contained text, cards, a reaction or a saved change. */
  hasReply: boolean;
  provider: string;
  voice: boolean;
}

export const findTurnError = (items: T3TimelineItem[]) =>
  items.findLast(i => (i.type ?? i.kind) === "error" && (i.text?.trim() || i.title));

/** "try again at 3:51 PM." -> "at 3:51 PM"; "resets 3pm (UTC)" -> "at 3pm (UTC)". */
function retryTime(text: string): string | null {
  const hit = text.match(/\b(?:try again|resets?)\s+(?:(at|in|on|after)\s+)?([^\n]*?\d[^\n]*?)(?:\.(?=\s|$)|\n|$)/i);
  return hit ? `${(hit[1] ?? "at").toLowerCase()} ${hit[2].trim()}` : null;
}

/** Why a turn did not succeed, in words fit for the chat and for speech. Null when it did. */
export function describeTurnProblem(end: TurnEnd): string | null {
  const { status, hasReply, provider, voice } = end;
  if (status && SUCCESS.has(status) && hasReply) return null;

  if (status === null) {
    const partial = hasReply ? "This reply may be incomplete." : "I don't have a reply yet.";
    return end.threadStatus === "waiting"
      ? `**${partial}** The turn is waiting for an answer or approval in T3 Code. Open the Zeus thread there to respond. The rest will appear ${voice ? "in our chat" : "here"} when it is done.`
      : `**${hasReply ? "I'm not finished with this yet." : "I'm still working on this."}** It is taking longer than 5 minutes. The full reply will appear ${voice ? "in our chat" : "here"} when it is done, so there is no need to ask again.`;
  }

  const error = findTurnError(end.items);
  const text = error?.text?.trim() ?? "";
  if (error && (error.title === "Usage limit reached" || isUsageCap(text))) {
    const retry = retryTime(text);
    return `**${provider} has reached its usage limit, so I couldn't ${hasReply ? "finish" : "answer"}.** ` +
      (retry ? `It says to try again ${retry}. ` : "It didn't say when the limit resets. ") +
      (voice ? "To continue now, choose a model from another provider in voice settings."
        : "To continue now, choose a model from another provider in Settings, under Zeus's model.");
  }
  if (STOPPED.has(status)) {
    return `**That turn was stopped before it finished.** ${hasReply ? "The reply above may be incomplete." : "There is no reply."} Send your message again if you still need an answer.`;
  }
  const reason = [error?.title, text].filter(Boolean).join(": ").slice(0, 600);
  if (SUCCESS.has(status)) {
    return "**The turn ended without a reply.** " +
      (reason ? `T3 reported: ${reason}` : "T3 gave no reason, so I can't confirm that anything was done. Please try again.");
  }
  return `**That turn failed${hasReply ? " before it finished" : ""}.** ` +
    (reason ? `${provider} reported: ${reason}` : `T3 gave no reason. Open the Zeus thread in T3 Code for details.`);
}
