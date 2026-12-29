import { createContext } from "react";
import type { ApprovalReview, ApprovalsStatus } from "../../server/src/duet/approvals";
import { whereIs } from "../../server/src/t3/computerIds";
import type { DuetCard } from "../../server/src/types";

export type { ApprovalReview, ApprovalsStatus };

/** Whether approvals can be answered here. Without it, a card shows only the way to T3. */
export const ApprovalsContext = createContext<{ status: ApprovalsStatus; openSettings: () => void } | null>(null);

export const REMOTE_HINT = "This session runs on another computer, so it can only be answered in T3.";

/** True for a session on the computer Zeus runs on: the only ones that can be answered here. */
export const isHere = (card: DuetCard): boolean => Boolean(card.threadId) && !whereIs(card.threadId!).environmentId;

/** What the user reads after a tap that did not go as asked, and whether what was reviewed may still be used. */
export function afterFailure(err: unknown, answering: boolean): { note: string; keep: boolean } {
  const { code, status } = err as { code?: string; status?: number };
  // Nothing was heard from Zeus itself, so nothing is claimed.
  if (answering && (status === undefined || (status >= 502 && !code))) {
    return { note: "It isn't known yet whether your answer arrived. This card will say so once Zeus can be reached.", keep: false };
  }
  return { note: err instanceof Error ? err.message : String(err), keep: code === "busy" || status === 429 };
}
