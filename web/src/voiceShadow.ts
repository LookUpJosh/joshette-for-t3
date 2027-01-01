/**
 * Shadow test of a faster call reply (docs/voice-shadow.md). It watches a call and asks the server what a directly
 * asked Claude would say at each pause. It never changes the call: nothing it learns is spoken, shown or sent on.
 */
import { saidMore } from "./turnPause";

/** Quiet after the last new word before the server is asked. */
export const SHADOW_ASK_AFTER_MS = 300;
/** Quiet before the fast route would speak: when the user sounds finished, and when they sound mid-thought. */
export const SHADOW_DONE_MS = 1200;
export const SHADOW_WAIT_MS = 2500;
/** One long, halting turn must not turn into a stream of questions. */
const MAX_ASKS_PER_TURN = 12;
/** Words the call never sent, as when the user typed instead. */
const STALE_MS = 90_000;

export interface ShadowAnswer {
  model: string;
  verdict: "done" | "wait" | null;
  sentence: string;
  handoff: boolean;
  /** From the server's start on the question to the verdict, and to the end of the first sentence. */
  verdictMs: number | null;
  sentenceMs: number | null;
  error?: string;
}

export interface ShadowAttempt {
  n: number;
  text: string;
  /** When the last new word came. All times are the phone's `performance.now()`. */
  wordsAt: number;
  askedAt: number;
  /** When the answer reached the phone, and how long the server spent on all of it. */
  repliedAt: number | null;
  serverMs: number;
  answers: ShadowAnswer[];
  /** The user went on: when the next new word came. */
  resumedAt: number | null;
}

/** When this model's first sentence would have been in the phone's hands. The server waits for the slowest model, so its own share is taken back out. */
const readyAt = (a: ShadowAttempt, s: ShadowAnswer) =>
  a.repliedAt === null || s.sentenceMs === null ? Infinity : a.repliedAt - a.serverMs + s.sentenceMs;

/** When Zeus would have started to speak after this pause: once it was quiet for long enough and the voice was ready. */
export function wouldSpeakAt(a: ShadowAttempt, s: ShadowAnswer, voiceMs: number): number {
  return Math.max(a.wordsAt + (s.verdict === "done" ? SHADOW_DONE_MS : SHADOW_WAIT_MS), readyAt(a, s) + voiceMs);
}

export interface ShadowTurn {
  model: string;
  /** From the user's last word to the first sound the fast route would have made. Null: it had no answer. */
  afterSpokeMs: number | null;
  verdict: "done" | "wait" | null;
  /** From the last word to the first sentence being ready as text. */
  textMs: number | null;
  /** Pauses in this turn where it would have started to speak before the user went on. */
  cutIns: number;
  handoff: boolean;
}

/** One turn, per model. `voiceMs` is what turning a first sentence into sound cost the real reply of this turn. */
export function shadowTurn(attempts: ShadowAttempt[], sent: string, voiceMs: number): ShadowTurn[] {
  const final = [...attempts].reverse().find((a) => !saidMore(a.text, sent)) ?? null;
  const models = [...new Set(attempts.flatMap((a) => a.answers.map((s) => s.model)))];
  return models.map((model) => {
    const of = (a: ShadowAttempt) => a.answers.find((s) => s.model === model);
    const cutIns = attempts.filter((a) => {
      const s = of(a);
      return a !== final && s !== undefined && a.resumedAt !== null && wouldSpeakAt(a, s, voiceMs) < a.resumedAt;
    }).length;
    const s = final ? of(final) : undefined;
    const at = final && s ? wouldSpeakAt(final, s, voiceMs) : Infinity;
    return {
      model,
      afterSpokeMs: final && Number.isFinite(at) ? Math.round(at - final.wordsAt) : null,
      verdict: s?.verdict ?? null,
      textMs: final && s && Number.isFinite(readyAt(final, s)) ? Math.round(readyAt(final, s) - final.wordsAt) : null,
      cutIns,
      handoff: Boolean(s?.handoff),
    };
  });
}

const secs = (ms: number) => (ms / 1000).toFixed(1);

/** The line for the voice log: numbers only, never words. */
export function shadowLine(turns: ShadowTurn[], liveMs: number | null, asked: number): string {
  const parts = turns.map((t) => {
    const name = t.model.replace(/^claude-/, "").replace(/[^\x21-\x7e]/g, "").slice(0, 24);
    if (t.afterSpokeMs === null) return `${name} no answer cut ${t.cutIns}`;
    return `${name} ${secs(t.afterSpokeMs)}s ${t.verdict ?? "unsure"} text ${secs(t.textMs ?? 0)}s cut ${t.cutIns}${t.handoff ? " handoff" : ""}`;
  });
  return [...(parts.length ? parts : ["no answer"]), liveMs === null ? "live -" : `live ${secs(liveMs)}s`, `asked ${asked}`].join(" / ");
}

interface Deps {
  ask: (body: { said: string; channelId: string; n: number }, signal: AbortSignal) => Promise<{ replies: ShadowAnswer[]; ms: number; busy?: boolean }>;
  channelId: () => string;
  now?: () => number;
}

export class VoiceShadow {
  private attempts: ShadowAttempt[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private heard: { text: string; wordsAt: number } | null = null;
  private asking: AbortController | null = null;
  private sent: string | null = null;
  private n = 0;

  constructor(private deps: Deps) {}

  private now(): number { return this.deps.now ? this.deps.now() : performance.now(); }

  /** New words were heard. */
  words(text: string): void {
    const now = this.now();
    if (this.sent !== null || (this.attempts.length && now - this.attempts[0].askedAt > STALE_MS)) this.reset();
    // The user went on, so an answer to what came before is of no use. A question still on its way is dropped.
    for (const a of this.attempts) if (a.resumedAt === null) a.resumedAt = now;
    this.asking?.abort();
    this.asking = null;
    this.heard = { text, wordsAt: now };
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.ask(), SHADOW_ASK_AFTER_MS);
  }

  private async ask(): Promise<void> {
    this.timer = null;
    const heard = this.heard;
    this.heard = null;
    if (!heard || this.attempts.length >= MAX_ASKS_PER_TURN) return;
    const attempt: ShadowAttempt = { n: ++this.n, text: heard.text, wordsAt: heard.wordsAt, askedAt: this.now(), repliedAt: null, serverMs: 0, answers: [], resumedAt: null };
    this.attempts.push(attempt);
    const asking = (this.asking = new AbortController());
    try {
      const res = await this.deps.ask({ said: heard.text, channelId: this.deps.channelId(), n: attempt.n }, asking.signal);
      attempt.repliedAt = this.now();
      attempt.serverMs = Number(res.ms) || 0;
      attempt.answers = Array.isArray(res.replies) ? res.replies : [];
    } catch {
      // Dropped, switched off or out of reach: this pause has no answer.
    } finally {
      if (this.asking === asking) this.asking = null;
    }
  }

  /** The call sent the turn to Zeus, as it always does. */
  turnSent(text: string): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.heard = null;
    this.sent = text;
  }

  /** The real reply's first sound. Gives the line for the voice log, or null when the shadow saw nothing of this turn. */
  spoke(liveMs: number | null, voiceMs: number): string | null {
    if (this.sent === null || !this.attempts.length) return null;
    const line = shadowLine(shadowTurn(this.attempts, this.sent, voiceMs), liveMs, this.attempts.length);
    this.reset();
    return line;
  }

  /** The turn is over, or the call is. */
  reset(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.asking?.abort();
    this.asking = null;
    this.attempts = [];
    this.heard = null;
    this.sent = null;
  }
}
