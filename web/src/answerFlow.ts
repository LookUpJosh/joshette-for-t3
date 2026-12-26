// What happens to a tapped answer between the phone and Zeus. Kept apart from the card so it can be tested without one.
//
// The rule: "Not sent" is only ever said when it is certain. A request that got no reply may still have arrived, so
// until Zeus itself says what became of the tap, by the tap's id, the phone says that it does not know yet.

/** What Zeus knows about one tap. "none": it never arrived, or was taken back before anything went out. */
export type AnswerState = "waiting" | "sending" | "sent" | "failed" | "unsure" | "undone" | "none";

export interface AnswerCalls {
  /** Hands the answer to Zeus. The same id again changes nothing. */
  post: () => Promise<{ waitMs: number }>;
  /** Asks Zeus what became of this tap. */
  status: () => Promise<{ state: AnswerState; waitMs: number; note?: string }>;
  /** Takes the tap back. After it, a copy of the tap that is still on its way is refused. */
  seal: () => Promise<{ undone: boolean }>;
}

export type AnswerOutcome =
  /** Zeus holds it for the time to undo. */
  | { kind: "held"; waitMs: number }
  /** It is on its way to the session, or there already. */
  | { kind: "arrived"; state: "sending" | "sent" | "unsure" }
  /** Certain: nothing went to the session. `refused` is Zeus's own reason, when it turned the tap down. */
  | { kind: "notSent"; refused?: string; note?: string }
  /** The card went away, or another tap took over. Nothing is said. */
  | { kind: "stopped" };

export interface AnswerOptions {
  /** Called when the phone starts trying again, and when it stops sending and only asks. */
  onPhase: (phase: "retrying" | "unknown") => void;
  stopped: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  retryMs?: number;
  giveUpMs?: number;
  checkMs?: number;
}

/** No reply at all, or a reply from something in between: Zeus was not reached, or its answer was lost. */
export const unreachable = (err: unknown) =>
  (err as { status?: number })?.status === undefined || [502, 503, 504].includes((err as { status: number }).status);
const said = (err: unknown) => (err instanceof Error ? err.message : String(err));
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sends a tap. While Zeus can't be reached it tries again with the same id; after `giveUpMs` it stops sending and only
 * asks what happened. It returns once that is certain, however long it takes.
 */
export async function deliver(calls: AnswerCalls, o: AnswerOptions): Promise<AnswerOutcome> {
  const sleep = o.sleep ?? pause, now = o.now ?? Date.now, started = now();
  for (;;) {
    try {
      const { waitMs } = await calls.post();
      // Taken back meanwhile: what became of it is the take-back's to say.
      return o.stopped() ? { kind: "stopped" } : { kind: "held", waitMs };
    } catch (err) {
      if (o.stopped()) return { kind: "stopped" };
      // Zeus answered and said no: that is certain.
      if (!unreachable(err)) return { kind: "notSent", refused: said(err) };
      if (now() - started > (o.giveUpMs ?? 45_000)) break;
      o.onPhase("retrying");
      await sleep(o.retryMs ?? 2000);
      if (o.stopped()) return { kind: "stopped" };
    }
  }
  o.onPhase("unknown");
  return findOut(calls, o);
}

/**
 * Asks Zeus what became of a tap until it answers. With `takeBack` the tap is taken back first, as Cancel and Undo
 * want; without it, a tap that never arrived is sealed, so a late copy of it cannot send anything after "Not sent".
 */
export async function findOut(calls: AnswerCalls, o: AnswerOptions, takeBack = false): Promise<AnswerOutcome> {
  const sleep = o.sleep ?? pause;
  for (;;) {
    if (o.stopped()) return { kind: "stopped" };
    try {
      if (takeBack && (await calls.seal()).undone) return { kind: "notSent" };
      const s = await calls.status();
      if (s.state === "waiting") return { kind: "held", waitMs: s.waitMs };
      if (s.state === "sending" || s.state === "sent" || s.state === "unsure") return { kind: "arrived", state: s.state };
      if (s.state === "undone" || s.state === "failed") return { kind: "notSent", note: s.note };
      // It never arrived. Sealed, so that it cannot arrive later either.
      if ((await calls.seal()).undone) return { kind: "notSent" };
    } catch (err) {
      // The question itself is gone or closed: the card will show how.
      if (!unreachable(err)) return { kind: "stopped" };
    }
    await sleep(o.checkMs ?? 3000);
  }
}
