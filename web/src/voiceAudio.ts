import { api } from "./api";

// Tiny 44-byte silent WAV data URI used to unlock iOS Safari audio playback inside a user gesture
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

/**
 * Split longer replies into natural sentence chunks so sentence 1 plays
 * almost immediately while sentence 2 pre-fetches in the background.
 */
export function splitIntoSpeechChunks(raw: string, maxChars = 320): string[] {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " I included the code in the chat. ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const sentences = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [cleaned];
  const chunks: string[] = [];
  let current = "";

  for (const rawSentence of sentences) {
    const s = rawSentence.trim();
    if (!s) continue;
    if (!current) {
      current = s;
    } else if (current.length + 1 + s.length <= maxChars) {
      current = `${current} ${s}`;
    } else {
      chunks.push(current);
      current = s;
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, 10);
}

/**
 * Shared iOS-Safari-safe neural audio player with sentence pipelining,
 * instant barge-in cancellation, and fallback to local SpeechSynthesis.
 */
export class JoshetteVoicePlayer {
  private audioEl: HTMLAudioElement | null = null;
  private activeUrl: string | null = null;
  private abortCtrl: AbortController | null = null;
  private runToken = 0;
  private speaking = false;

  /**
   * Call synchronously inside a click/tap handler (e.g. opening Voice Mode or tapping Listen)
   * so iOS Safari permits asynchronous audio.play() after the model finishes thinking.
   */
  unlock(): void {
    if (typeof window === "undefined") return;
    if (!this.audioEl) {
      const el = new Audio();
      el.preload = "auto";
      (el as any).playsInline = true;
      this.audioEl = el;
    }
    try {
      this.audioEl.src = SILENT_WAV_DATA_URI;
      const p = this.audioEl.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          if (this.audioEl && this.audioEl.src === SILENT_WAV_DATA_URI) {
            this.audioEl.pause();
          }
        }).catch(() => {
          // ignore unlock rejection on strict desktop autoplay before gesture
        });
      }
    } catch {
      // ignore
    }
  }

  isSpeaking(): boolean {
    return this.speaking;
  }

  stop(): void {
    this.runToken += 1;
    this.speaking = false;
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {
        // ignore
      }
    }
    if (this.activeUrl) {
      URL.revokeObjectURL(this.activeUrl);
      this.activeUrl = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  private playBlob(blob: Blob, token: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.runToken !== token) {
        resolve();
        return;
      }
      if (!this.audioEl) {
        const el = new Audio();
        (el as any).playsInline = true;
        this.audioEl = el;
      }
      if (this.activeUrl) {
        URL.revokeObjectURL(this.activeUrl);
        this.activeUrl = null;
      }
      const url = URL.createObjectURL(blob);
      this.activeUrl = url;
      const el = this.audioEl;

      const cleanup = () => {
        el.onended = null;
        el.onerror = null;
      };

      el.onended = () => {
        cleanup();
        resolve();
      };
      el.onerror = () => {
        cleanup();
        reject(new Error("Audio playback failed"));
      };

      el.src = url;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch((err) => {
          cleanup();
          reject(err);
        });
      }
    });
  }

  private speakFallbackBrowser(text: string, rate: number, token: number): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window) || this.runToken !== token) {
        resolve();
        return;
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = Math.min(1.4, Math.max(0.8, rate));
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        voices.find((v) => /samantha|ava|zoe|allison|google us english|natural|aria|jenny/i.test(v.name)) ||
        voices.find((v) => v.lang.toLowerCase().startsWith("en-us")) ||
        voices[0];
      if (preferred) utter.voice = preferred;
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }

  async speak(
    text: string,
    opts?: {
      voiceId?: string;
      rate?: number;
      onStart?: () => void;
      onEnd?: () => void;
      onChunk?: (chunk: string, index: number, total: number) => void;
    },
  ): Promise<void> {
    this.stop();
    const token = this.runToken;
    const chunks = splitIntoSpeechChunks(text);
    if (chunks.length === 0) {
      opts?.onEnd?.();
      return;
    }

    this.speaking = true;
    this.abortCtrl = new AbortController();
    const signal = this.abortCtrl.signal;
    const rate = opts?.rate ?? 1.04;

    try {
      // Pipeline sentence fetches: start fetching chunk i+1 while chunk i plays
      let nextBlobPromise: Promise<Blob> | null = api.voiceSpeak(chunks[0], {
        voiceId: opts?.voiceId,
        rate,
        signal,
      });

      let started = false;
      for (let i = 0; i < chunks.length; i++) {
        if (this.runToken !== token) break;

        const currentPromise = nextBlobPromise!;
        nextBlobPromise =
          i + 1 < chunks.length
            ? api.voiceSpeak(chunks[i + 1], {
                voiceId: opts?.voiceId,
                rate,
                signal,
              })
            : null;

        try {
          const blob = await currentPromise;
          if (this.runToken !== token) break;
          if (!started) {
            started = true;
            opts?.onStart?.();
          }
          opts?.onChunk?.(chunks[i], i, chunks.length);
          await this.playBlob(blob, token);
        } catch (err) {
          if (this.runToken !== token || (err instanceof DOMException && err.name === "AbortError")) {
            break;
          }
          // Fallback cleanly to local browser voice if neural TTS is unreachable
          if (!started) {
            started = true;
            opts?.onStart?.();
          }
          opts?.onChunk?.(chunks[i], i, chunks.length);
          await this.speakFallbackBrowser(chunks[i], rate, token);
        }
      }
    } finally {
      if (this.runToken === token) {
        this.speaking = false;
        opts?.onEnd?.();
      }
    }
  }
}

export const sharedVoicePlayer = new JoshetteVoicePlayer();
