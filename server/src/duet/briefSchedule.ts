/**
 * When the scheduled morning brief starts. It is due from the set time and stays due for a while, so a brief that
 * finds Zeus busy waits for it to be free instead of being skipped for the day, and one that fails is tried again,
 * a few times, but not in a tight loop.
 */
export const BRIEF_GRACE_MIN = 180;
export const BRIEF_MAX_ATTEMPTS = 3;
export const BRIEF_RETRY_GAP_MS = 5 * 60_000;

export interface BriefClock {
  enabled: boolean;
  /** "HH:MM", 24 hours. */
  time: string;
  /** The day a brief last went out, as YYYY-MM-DD. */
  lastDate: string | null;
  today: string;
  nowMin: number;
  nowMs: number;
  /** Zeus is in the middle of another turn. */
  busy: boolean;
  /** A brief is being prepared now. */
  running: boolean;
  attemptsToday: number;
  lastAttemptMs: number;
}

/**
 * "start": go now. "wait": it is due and will go as soon as Zeus is free. "missed": it was due, and the time to
 * start it has passed. "none": nothing to do today, or not yet.
 */
export function morningBriefAction(c: BriefClock): "start" | "wait" | "missed" | "none" {
  if (!c.enabled || !c.time || c.lastDate === c.today || c.running) return "none";
  const [hh, mm] = c.time.split(":").map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return "none";
  const target = hh * 60 + mm;
  if (c.nowMin < target) return "none";
  if (c.nowMin > target + BRIEF_GRACE_MIN) return c.attemptsToday < BRIEF_MAX_ATTEMPTS ? "missed" : "none";
  if (c.attemptsToday >= BRIEF_MAX_ATTEMPTS) return "none";
  if (c.busy || c.nowMs - c.lastAttemptMs < BRIEF_RETRY_GAP_MS) return "wait";
  return "start";
}
