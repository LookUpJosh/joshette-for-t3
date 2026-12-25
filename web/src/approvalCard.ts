import type { DuetCard } from "../../server/src/types";

export const GENERAL_SENTENCE = "This session wants to run a command.";
export const CANCEL_WARNING = "Allow or deny it in T3. Don't message this session until then: a message cancels the request.";

export interface ApprovalParts {
  /** One plain sentence: what the session wants to do. */
  says: string;
  /** What fixed rules found in the command: deleting, sending, scripts that aren't shown. */
  notes: string;
  /** Why T3 asked, when it said. */
  reason: string;
  /** Everything Zeus has of the command, line breaks kept. */
  command: string;
  /** Who left part of the command out, if anyone did. */
  cut: "t3" | "older" | null;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** What an approval card shows. Cards saved before the sentence existed have only a body: the command, cut at 300. */
export function approvalParts(card: DuetCard): ApprovalParts {
  const m = card.metadata ?? {};
  if (typeof m.says === "string") {
    return { says: m.says || GENERAL_SENTENCE, notes: text(m.notes), reason: text(m.reason), command: text(m.command), cut: m.cut === true ? "t3" : null };
  }
  const command = (card.body ?? "").split("\n\nAllow or deny it in T3.")[0].trimStart();
  return { says: GENERAL_SENTENCE, notes: "", reason: "", command, cut: command.length >= 300 ? "older" : null };
}

/** The same words everywhere an approval is named in one line: Tasks, the return summary, the toast. Never the command. */
export function approvalLine(card: DuetCard): string {
  const p = approvalParts(card);
  return [p.says, p.notes].filter(Boolean).join(" ");
}
