/** Finished work that Zeus will mention during a call, once there is a gap. */
export interface CallNotice { id: string; text: string }

/** The user has been quiet this long, with the mic open, before Zeus brings something up. */
export const GAP_MS = 3000;
/** Speech recognition lets go of the mic a moment after it is told to. */
export const BEFORE_NEWS_MS = 400;

export interface GapState {
  phase: string;
  /** Words heard but not sent yet. */
  pendingWords: string;
  sending: boolean;
  /** A reply was played in this call, so the loudspeaker is known to work. */
  replied: boolean;
  handsFree: boolean;
  hidden: boolean;
  settingsOpen: boolean;
  /** When listening began, and when anything was last heard. */
  listeningSince: number;
  lastSoundAt: number;
  /** When the mic went off by itself because nobody spoke. News is still said then; not when the user muted it. */
  restingSince?: number;
}

export function isGap(s: GapState, now: number): boolean {
  const since = s.phase === "listening" ? s.listeningSince : s.phase === "muted" ? s.restingSince ?? 0 : 0;
  return !s.pendingWords.trim() && !s.sending && s.replied && s.handsFree && !s.hidden && !s.settingsOpen &&
    since > 0 && now - Math.max(since, s.lastSoundAt) >= GAP_MS;
}

type Listener = (notice: CallNotice) => void;
const listeners = new Set<Listener>();
export const emitCallNotice = (notice: CallNotice) => { for (const fn of listeners) fn(notice); };
export function subscribeCallNotice(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
