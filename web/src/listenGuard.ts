/**
 * Watches one microphone turn from "start" to the first words, and puts it right when iOS lets it down.
 *
 * iOS can leave a recogniser that never opens, one that opens and hears nothing, or one it cuts off for another
 * app. None of those report themselves, so each has a time limit here. The call screen does the actual restarting.
 */
export type MicState = "opening" | "permission" | "retrying" | "open" | "deaf";
export type MicPermission = "granted" | "prompt" | "unknown";

/** A healthy iPhone opens in about 1.2 s. */
export const OPEN_WITHIN_MS = { granted: 2600, unknown: 5000, prompt: 10_000 };
/**
 * At the start of a call no real mic opens this fast. Later on, and after an interruption, it can. In the iPhone log of 2026-12-24 every call that claimed to (0.0 s, four of four)
 * heard nothing, while the calls that worked took 0.4 s or more.
 */
export const TOO_FAST_MS = 150;
/** How long a new call may stay wordless before the mic is suspected. */
export const WORDS_WITHIN_MS = 7000;
const MAX_RETRIES = 2;
const RETRY_AFTER_MS = [160, 600];
/** The recogniser saying it could not work this time. Refused permission is not one of these. */
const PASSING = new Set(["audio-capture", "aborted", "network", "service-not-allowed"]);

export interface GuardActions {
  /** Drop the current recogniser and start a fresh one after this long. */
  retry(afterMs: number, why: string): void;
  show(state: MicState): void;
  /** Stop listening and say why. Never leave a dead mic looking alive. */
  giveUp(message: string, why: string): void;
}

export class ListenGuard {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private retrying = false;
  private heardInCall = false;
  private refreshed = false;
  private openedBefore = false;
  /** The mic has worked in this call, so a new turn or an interruption is trusted at once and shows no warning. */
  private openedInCall = false;
  private startedAt = 0;
  /** The app was left, and no word has come since. A mic iOS gives back then can look open and hear nothing. */
  private suspect = false;
  /** One of this turn's retries was for a mic that opened too fast, not for one that ended or failed. */
  private hurried = false;

  constructor(private act: GuardActions, private watchOpening: boolean) {}

  newCall() {
    this.clear();
    this.retries = 0;
    this.retrying = this.heardInCall = this.refreshed = this.openedInCall = this.suspect = false;
  }

  /** Back in the app: mics are doubted again until a word arrives. A quiet user is still not muted for it. */
  returned() {
    this.suspect = true;
    this.refreshed = false;
  }

  clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A recogniser was started: by the user, by the next turn, or by a retry. */
  start(permission: MicPermission) {
    this.clear();
    if (!this.retrying) this.retries = 0;
    if (!this.retrying) this.hurried = false;
    if (!this.retrying) this.act.show("opening");
    this.retrying = false;
    this.startedAt = Date.now();
    if (!this.watchOpening) return;
    // Once it has opened, permission is settled, whatever iOS says about it.
    const known = this.openedBefore ? "granted" : permission;
    if (known === "prompt") this.act.show("permission");
    this.timer = setTimeout(() => this.again("did not open",
      "The microphone didn't open. Tap the mic to try again."), OPEN_WITHIN_MS[known]);
  }

  /** False when the mic only claims to be open and is being restarted. */
  opened(): boolean {
    this.clear();
    if (this.watchOpening && (!this.openedInCall || this.suspect) && Date.now() - this.startedAt < TOO_FAST_MS && this.retries === 0) {
      this.hurried = true;
      this.again("opened too fast", "", 600);
      return false;
    }
    this.openedBefore = this.openedInCall = true;
    this.act.show("open");
    this.expectWords();
    return true;
  }

  /** Some sound arrived, so give the words time to follow. */
  sound() {
    if (this.timer && this.openedBefore) this.expectWords();
  }

  /** Later in a call silence is only someone thinking. At the start it may be a mic that hears nothing. */
  private expectWords() {
    this.clear();
    if ((this.heardInCall && !this.suspect) || !this.watchOpening) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.refreshed) return this.act.show("deaf");
      this.refreshed = true;
      this.again("open but no words", "");
    }, WORDS_WITHIN_MS);
  }

  heard() {
    this.clear();
    this.heardInCall = true;
    this.suspect = false;
    this.retries = 0;
    this.act.show("open");
  }

  /** It ended without a word. False means this turn is simply over. */
  endedEmpty(): boolean {
    this.clear();
    if (this.heardInCall && this.retries - Number(this.hurried) >= (this.watchOpening ? 1 : 2)) return false;
    this.again("ended, nothing heard", "", 420);
    // The mic works, the user is only quiet.
    if (this.heardInCall) this.act.show("open");
    return true;
  }

  /** True when this is being dealt with, so no error needs showing. */
  failed(code: string): boolean {
    if (!PASSING.has(code)) return false;
    this.again(`error ${code}`, code === "service-not-allowed"
      ? "Speech recognition is off. Check that Siri or Dictation is on in Settings, then tap the mic."
      : code === "network" ? "Speech recognition can't connect. Check your connection, then tap the mic."
        : "The microphone stopped. Another app may be using it. Tap the mic to try again.");
    return true;
  }

  private again(why: string, message: string, afterMs?: number) {
    this.clear();
    if (this.retries >= MAX_RETRIES) {
      this.retries = 0;
      return this.act.giveUp(message || "I couldn't hear anything. Tap the mic to try again.", why);
    }
    const wait = afterMs ?? RETRY_AFTER_MS[this.retries];
    this.retries++;
    this.retrying = true;
    // Words on screen only when a call has trouble starting.
    this.act.show(this.openedInCall || why === "opened too fast" ? "opening" : "retrying");
    this.act.retry(wait, why);
  }

  /** The user or the app started over, so earlier failures no longer count. */
  reset() {
    this.clear();
    this.retrying = false;
    this.retries = 0;
  }
}

/** What Safari knows about the mic. It never asks the user anything. */
export async function micPermission(): Promise<MicPermission> {
  try {
    const { state } = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return state === "granted" || state === "prompt" ? state : "unknown";
  } catch {
    return "unknown";
  }
}
