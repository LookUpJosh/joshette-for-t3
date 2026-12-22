import { api } from "./api";

/**
 * Split longer replies into natural sentence chunks so sentence 1 starts
 * speaking almost immediately while sentence 2 pre-fetches in the background.
 */
export function splitIntoSpeechChunks(raw: string, maxChars = 280): string[] {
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
  return chunks.slice(0, 12);
}

/**
 * Web Audio API neural voice player built specifically for rock-solid
 * iOS Safari & desktop playback:
 * - Single shared AudioContext unlocked synchronously on user gesture
 *   (survives across SpeechRecognition turns and long model waits!)
 * - Real-time AnalyserNode amplitude feedback for organic orb pulsing
 * - Pipelined sentence pre-fetching for gapless speech
 * - Subtle synthesized earcon chimes for listening/sending transitions
 * - Zero silent hangs (never relies on broken async iOS speechSynthesis)
 */
export class JoshetteVoicePlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private levelRaf: number | null = null;
  private abortCtrl: AbortController | null = null;
  private runToken = 0;
  private speaking = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx || this.ctx.state === "closed") {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.72;
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /**
   * Call synchronously inside any click/tap handler (opening Voice Mode, tapping orb,
   * tapping Listen) to permanently unlock iOS Safari's Web Audio playback pipeline.
   */
  unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      // Play a 1-sample silent buffer synchronously to unlock iOS WebKit audio hardware
      const buffer = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore
    }
  }

  /**
   * Play a gentle, tactile 70ms earcon tone so voice mode feels responsive even eyes-free.
   */
  playEarcon(kind: "listen" | "send"): void {
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== "running") return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      if (kind === "listen") {
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(680, now + 0.08);
      } else {
        osc.frequency.setValueAtTime(640, now);
        osc.frequency.exponentialRampToValueAtTime(480, now + 0.08);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.045, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.1);
    } catch {
      // ignore
    }
  }

  isSpeaking(): boolean {
    return this.speaking;
  }

  private stopLevelPump(): void {
    if (this.levelRaf !== null) {
      cancelAnimationFrame(this.levelRaf);
      this.levelRaf = null;
    }
  }

  stop(): void {
    this.runToken += 1;
    this.speaking = false;
    this.stopLevelPump();
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // ignore
      }
      this.activeSource = null;
    }
  }

  private decodeAudio(ctx: AudioContext, raw: ArrayBuffer): Promise<AudioBuffer> {
    // Copy slice because decodeAudioData detaches the buffer
    const copy = raw.slice(0);
    return new Promise((resolve, reject) => {
      try {
        const res = ctx.decodeAudioData(
          copy,
          (decoded) => resolve(decoded),
          (err) => reject(err || new Error("Failed to decode audio")),
        );
        if (res && typeof (res as Promise<AudioBuffer>).then === "function") {
          (res as Promise<AudioBuffer>).then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  private playBuffer(
    ctx: AudioContext,
    audioBuffer: AudioBuffer,
    token: number,
    onLevel?: (level: number) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.runToken !== token) {
        resolve();
        return;
      }
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      const target = this.analyser ?? ctx.destination;
      source.connect(target);
      this.activeSource = source;

      if (onLevel && this.analyser) {
        const analyser = this.analyser;
        const bins = new Uint8Array(analyser.frequencyBinCount);
        const pump = () => {
          if (this.runToken !== token || this.activeSource !== source) return;
          analyser.getByteTimeDomainData(bins);
          let sumSq = 0;
          for (let i = 0; i < bins.length; i++) {
            const v = (bins[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / bins.length);
          onLevel(Math.min(1, rms * 3.8));
          this.levelRaf = requestAnimationFrame(pump);
        };
        this.stopLevelPump();
        this.levelRaf = requestAnimationFrame(pump);
      }

      source.onended = () => {
        if (this.activeSource === source) {
          this.activeSource = null;
        }
        this.stopLevelPump();
        onLevel?.(0);
        try {
          source.disconnect();
        } catch {
          // ignore
        }
        resolve();
      };

      try {
        source.start(0);
      } catch (err) {
        this.activeSource = null;
        this.stopLevelPump();
        onLevel?.(0);
        reject(err);
      }
    });
  }

  async speak(
    text: string,
    opts?: {
      voiceId?: string;
      rate?: number;
      onStart?: () => void;
      onEnd?: () => void;
      onError?: (message: string) => void;
      onBlocked?: () => void;
      onLevel?: (level: number) => void;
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

    const ctx = this.ensureContext();
    if (!ctx) {
      opts?.onError?.("Audio playback is not available in this browser.");
      opts?.onEnd?.();
      return;
    }

    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // handled below
      }
    }
    if (ctx.state !== "running") {
      opts?.onBlocked?.();
      return;
    }

    this.speaking = true;
    this.abortCtrl = new AbortController();
    const signal = this.abortCtrl.signal;
    const rate = opts?.rate ?? 1.04;

    let blocked = false;
    try {
      let nextBufPromise: Promise<ArrayBuffer> | null = api.voiceSpeak(chunks[0], {
        voiceId: opts?.voiceId,
        rate,
        signal,
      });

      let started = false;
      for (let i = 0; i < chunks.length; i++) {
        if (this.runToken !== token) break;

        const currentPromise = nextBufPromise!;
        nextBufPromise =
          i + 1 < chunks.length
            ? api.voiceSpeak(chunks[i + 1], {
                voiceId: opts?.voiceId,
                rate,
                signal,
              })
            : null;

        const rawArrayBuf = await currentPromise;
        if (this.runToken !== token) break;

        const decoded = await this.decodeAudio(ctx, rawArrayBuf);
        if (this.runToken !== token) break;

        if ((ctx.state as AudioContextState) !== "running") {
          await ctx.resume().catch(() => {});
        }
        if ((ctx.state as AudioContextState) !== "running") {
          blocked = true;
          opts?.onBlocked?.();
          return;
        }

        if (!started) {
          started = true;
          opts?.onStart?.();
        }
        opts?.onChunk?.(chunks[i], i, chunks.length);
        await this.playBuffer(ctx, decoded, token, opts?.onLevel);
      }
    } catch (err) {
      if (this.runToken === token && !(err instanceof DOMException && err.name === "AbortError")) {
        opts?.onError?.(err instanceof Error ? err.message : "Could not play voice audio.");
      }
    } finally {
      if (this.runToken === token) {
        this.speaking = false;
        this.stopLevelPump();
        opts?.onLevel?.(0);
        if (!blocked) {
          opts?.onEnd?.();
        }
      }
    }
  }
}

export const sharedVoicePlayer = new JoshetteVoicePlayer();
