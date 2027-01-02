import type { T3Thread } from "../../server/src/types";

type State = Pick<T3Thread, "status" | "hasPendingRequest" | "background">;

const REPLYING = new Set(["running", "working", "in_progress", "streaming"]);

/** A reply is being written. */
export const isReplying = (t: Pick<T3Thread, "status">): boolean => REPLYING.has(t.status.toLowerCase());

const hasFailed = (t: Pick<T3Thread, "status">): boolean => ["failed", "error"].includes(t.status.toLowerCase());

/** What a session's dot says. See docs/background-dot.md. */
export function dotOf(t: State): "needs-you" | "working" | "failed" | "resting" {
  if (t.hasPendingRequest) return "needs-you";
  if (isReplying(t)) return "working";
  if (hasFailed(t)) return "failed";
  return t.background ? "working" : "resting";
}

export const DOT_COLOR = { "needs-you": "var(--warn)", working: "var(--ok)", failed: "var(--err)", resting: "var(--border-strong)" } as const;

/** The reply has ended, and work it started goes on. Then the session says so in words. */
export const inBackground = (t: State): boolean => Boolean(t.background) && !isReplying(t) && dotOf(t) === "working";

export function quietLabel(t: State & Pick<T3Thread, "updatedAt" | "outOfDate" | "openRequests" | "waitingFor">, now: number, connected: boolean): string | null {
  return connected && isReplying(t) && !t.background && !t.outOfDate && !t.hasPendingRequest && !t.openRequests && !t.waitingFor &&
    now - Date.parse(t.updatedAt ?? "") >= 10 * 60_000 ? "No recent activity" : null;
}

export const BACKGROUND_WORK = "Background work";
