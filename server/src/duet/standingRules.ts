import type { DuetApprovalAction, StandingRule } from "../types.js";

/** The actions an approval card can carry out. Every one of them changes something. */
const RUNS = new Set<string>(["launch_session", "send_message", "interrupt_session", "schedule_task"]);
export const canAlwaysAllow = (type: string): type is DuetApprovalAction["type"] => RUNS.has(type);

/**
 * Allowing needs whole words: "read" is not in "thread". Asking also counts part of a word, so "prod" covers
 * "production": one question too many is better than one too few.
 */
function saysIn(text: string, { matchPattern: pattern = "", mode }: StandingRule): boolean {
  const words = pattern.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp(mode === "always_ask" ? words : `(?<![\\p{L}\\p{N}_])${words}(?![\\p{L}\\p{N}_])`, "iu").test(text);
}

/**
 * The rule that decides about an action, or null when none does and the user is asked. Asking wins over allowing.
 *
 * The model writes the summary, so words in it can narrow a rule but never say what kind of action this is. A rule for
 * "any" action therefore allows nothing by itself: there is no action that only reads. That also holds for the
 * "read-only" rule saved in every data folder, which used to match "read" in "thread".
 */
export function ruleFor(action: DuetApprovalAction, all: StandingRule[]): StandingRule | null {
  const rules = all.filter((r) => r.enabled && (!r.matchPattern?.trim() || saysIn(action.summary, r)));
  return rules.find((r) => r.mode === "always_ask" && (r.actionType === action.type || r.actionType === "any"))
    ?? rules.find((r) => r.mode === "auto_allow" && r.actionType === action.type && canAlwaysAllow(action.type))
    ?? null;
}
