/** Only what is needed to know that a recogniser has let go of the mic. */
type Recogniser = { onend: unknown };

/** The phone normally says so well within this. After it, go on without knowing. */
export const LET_GO_LIMIT_MS = 1000;

/**
 * Knows when a stopped speech recogniser has really closed the mic. Stopping one only asks: the phone closes the mic
 * later and then sends "end". Settling the loudspeaker before that does nothing, and the first reply is then quiet.
 */
export class MicRelease {
  private closed: Promise<void> = Promise.resolve();
  private over = new WeakSet<Recogniser>();

  /** `rec` ended by itself, so stopping it later will bring no second "end". */
  ended(rec: Recogniser): void {
    this.over.add(rec);
  }

  /** Call just before stopping `rec`, instead of clearing its end handler. */
  watch(rec: Recogniser): void {
    if (this.over.has(rec)) {
      rec.onend = null;
      return;
    }
    this.closed = new Promise((resolve) => { rec.onend = () => { this.ended(rec); resolve(); }; });
  }

  /** Resolves with whether the phone said the mic is closed. Never rejects. */
  done(limitMs = LET_GO_LIMIT_MS): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      this.closed.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), limitMs); }),
    ]).finally(() => clearTimeout(timer));
  }
}
