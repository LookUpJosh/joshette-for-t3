import { api } from "./api";

/**
 * Split replies sentence-by-sentence so sentence 1 starts playing almost
 * immediately while sentences 2, 3, ... synthesize and decode in parallel.
 */
export function splitIntoSpeechChunks(raw: string): string[] {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " I included the code in the chat. ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return [];

  const rawSentences = (cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [cleaned])
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawSentences.length <= 1) return rawSentences;

  // Keep sentence 1 crisp for fastest time-to-first-audio; only glue tiny interjections (< 20 chars)
  const chunks: string[] = [];
  for (const s of rawSentences) {
    const prev = chunks[chunks.length - 1];
    if (prev && prev.length < 20 && prev.length + 1 + s.length <= 140) {
      chunks[chunks.length - 1] = `${prev} ${s}`;
    } else if (s.length > 260) {
      // Break an unusually long run-on sentence on a comma/semicolon clause
      const clauses = s.match(/[^,;]+[,;]?/g) ?? [s];
      let cur = "";
      for (const c of clauses) {
        const ct = c.trim();
        if (!ct) continue;
        if (!cur) cur = ct;
        else if (cur.length + 1 + ct.length <= 180) cur = `${cur} ${ct}`;
        else {
          chunks.push(cur);
          cur = ct;
        }
      }
      if (cur) chunks.push(cur);
    } else {
      chunks.push(s);
    }
  }

  return chunks.slice(0, 16);
}

export interface VoiceSentenceEvent {
  messageId: string;
  channelId: string;
  seq: number;
  text: string;
  final: boolean;
}

type VoiceSentenceListener = (ev: VoiceSentenceEvent) => void;
const voiceSentenceListeners = new Set<VoiceSentenceListener>();

export function emitVoiceSentenceEvent(ev: VoiceSentenceEvent): void {
  for (const fn of voiceSentenceListeners) {
    try {
      fn(ev);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeVoiceSentence(fn: VoiceSentenceListener): () => void {
  voiceSentenceListeners.add(fn);
  return () => {
    voiceSentenceListeners.delete(fn);
  };
}

interface StreamSlot {
  text: string;
  decodedPromise: Promise<AudioBuffer> | null;
}

interface ActiveStreamSession {
  id: string;
  token: number;
  ctx: AudioContext;
  voiceId?: string;
  rate: number;
  signal: AbortSignal;
  slots: Map<number, StreamSlot>;
  orderedTexts: Map<number, string>;
  finalSeq: number | null;
  notify: (() => void) | null;
  opts: {
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (message: string) => void;
    onBlocked?: (fullTextSoFar: string) => void;
    onLevel?: (level: number) => void;
    onChunk?: (chunk: string) => void;
  };
}

/** Seconds of silence before speech begins, keeping 20ms of lead-in. */
function leadingSilence(buffer: AudioBuffer): number {
  const samples = buffer.getChannelData(0);
  const first = samples.findIndex((v) => Math.abs(v) > 0.003);
  return first < 0 ? 0 : Math.max(0, first / buffer.sampleRate - 0.02);
}

/** Fade applied to each chunk's edges so a non-zero first/last sample can't click. */
const EDGE_FADE_SEC = 0.006;
/** Fade applied to everything audible when playback is cut short (barge-in, mute, close). */
const STOP_FADE_SEC = 0.012;
/** Slack for scheduling calls to reach the audio thread before the time they refer to. */
const SCHEDULE_MARGIN_SEC = 0.02;

/**
 * Web Audio API neural voice player built specifically for rock-solid
 * iOS Safari & desktop playback:
 * - Single shared AudioContext unlocked synchronously on user gesture
 *   (survives across SpeechRecognition turns and long model waits!)
 * - True streaming sentence queue: prefetches & decodes sentences in parallel
 *   the instant each SSE `voice_sentence` arrives while preserving strict sequential order
 * - Real-time AnalyserNode amplitude feedback for organic orb pulsing
 * - Subtle synthesized earcon chimes for listening/sending transitions
 * - Zero silent hangs (never relies on broken async iOS speechSynthesis)
 */
export class ZeusVoicePlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  /** Per-session output gain: stays at 1 until stop() ramps it to 0. */
  private bus: GainNode | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  /** Context time at which the last scheduled chunk ends. */
  private nextStartTime = 0;
  private activeStream: ActiveStreamSession | null = null;
  private levelRaf: number | null = null;
  private abortCtrl: AbortController | null = null;
  private runToken = 0;
  private speaking = false;
  private latestOutputRms = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx || this.ctx.state === "closed") {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return null;
      // The default "interactive" hint uses the smallest hardware buffer, which underruns (crackles)
      // when the barge-in mic graph shares this context. Speech doesn't need that latency.
      this.ctx = new AudioCtx({ latencyHint: "playback" });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.72;
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /**
   * Expose the already-unlocked shared AudioContext so the echo-cancelled barge-in
   * mic monitor can attach without creating a second (iOS-suspended) context.
   */
  getAudioContext(): AudioContext | null {
    return this.ensureContext();
  }

  /**
   * Resume the AudioContext if iOS WebKit briefly suspended it during an audio-session transition.
   */
  ensureRunning(): void {
    const ctx = this.ctx;
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  }

  /**
   * Live raw TTS playback RMS amplitude (0..1) for acoustic double-talk echo suppression.
   */
  getOutputLevel(): number {
    return this.speaking ? this.latestOutputRms : 0;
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
    this.latestOutputRms = 0;
  }

  stop(): void {
    this.runToken += 1;
    this.speaking = false;
    this.latestOutputRms = 0;
    this.stopLevelPump();
    if (this.activeStream) {
      const wake = this.activeStream.notify;
      this.activeStream.notify = null;
      this.activeStream = null;
      wake?.();
    }
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
    this.fadeOutBus();
  }

  /**
   * Earliest time automation can safely start. `currentTime` lags the audio thread by up to one
   * hardware buffer, so a ramp anchored at `currentTime` could already be over: a hard cut.
   */
  private safeStartTime(ctx: AudioContext): number {
    return ctx.currentTime + (ctx.baseLatency || 0.01) + SCHEDULE_MARGIN_SEC;
  }

  private openBus(ctx: AudioContext): GainNode {
    const bus = ctx.createGain();
    bus.connect(this.analyser ?? ctx.destination);
    this.bus = bus;
    this.nextStartTime = 0;
    return bus;
  }

  /** Ramp the current session to silence, then stop every playing or queued chunk. */
  private fadeOutBus(): void {
    const { bus, ctx } = this;
    const sources = [...this.sources];
    this.bus = null;
    this.sources.clear();
    if (!bus || !ctx) return;
    const from = this.safeStartTime(ctx);
    const end = from + STOP_FADE_SEC;
    bus.gain.setValueAtTime(1, from);
    bus.gain.linearRampToValueAtTime(0, end);
    for (const source of sources) {
      try {
        source.stop(end);
      } catch {
        // ignore
      }
    }
    window.setTimeout(() => bus.disconnect(), (end - ctx.currentTime) * 1000 + 200);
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

  /** Report live output amplitude for the whole session (orb pulsing + barge-in echo rejection). */
  private startLevelPump(token: number, onLevel?: (level: number) => void): void {
    this.stopLevelPump();
    const analyser = this.analyser;
    if (!analyser) return;
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const pump = () => {
      if (this.runToken !== token) return;
      analyser.getByteTimeDomainData(bins);
      let sumSq = 0;
      for (let i = 0; i < bins.length; i++) {
        const v = (bins[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / bins.length);
      this.latestOutputRms = rms;
      onLevel?.(Math.min(1, rms * 3.8));
      this.levelRaf = requestAnimationFrame(pump);
    };
    this.levelRaf = requestAnimationFrame(pump);
  }

  /**
   * Queue a chunk directly after the previous one on the context timeline.
   * Resolves when the chunk finishes playing or is stopped.
   */
  private scheduleBuffer(ctx: AudioContext, bus: GainNode, audioBuffer: AudioBuffer): Promise<void> {
    return new Promise((resolve) => {
      const earliest = this.safeStartTime(ctx);
      const startAt = Math.max(this.nextStartTime, earliest);
      // Nothing is playing, so the user is waiting: skip the ~0.2s of silence TTS puts up front
      const offset = this.nextStartTime < earliest ? leadingSilence(audioBuffer) : 0;
      const duration = audioBuffer.duration - offset;
      const endAt = startAt + duration;
      const fade = Math.min(EDGE_FADE_SEC, duration / 2);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      const edge = ctx.createGain();
      edge.gain.setValueAtTime(0, startAt);
      edge.gain.linearRampToValueAtTime(1, startAt + fade);
      edge.gain.setValueAtTime(1, endAt - fade);
      edge.gain.linearRampToValueAtTime(0, endAt);
      source.connect(edge);
      edge.connect(bus);

      source.onended = () => {
        this.sources.delete(source);
        source.disconnect();
        edge.disconnect();
        resolve();
      };
      source.start(startAt, offset);
      this.sources.add(source);
      this.nextStartTime = endAt;
    });
  }

  /**
   * Gapless chunk queue for one playback session. Each chunk is scheduled while its predecessor is
   * still playing (one ahead, so prefetching stays bounded); `onAudible` fires when it is heard.
   */
  private createChunkQueue(ctx: AudioContext, token: number, onLevel?: (level: number) => void) {
    const bus = this.openBus(ctx);
    let lastStarted: Promise<void> = Promise.resolve();
    let lastEnded: Promise<void> = Promise.resolve();
    this.startLevelPump(token, onLevel);
    return {
      ready: () => lastStarted,
      drained: () => lastEnded,
      add: (audioBuffer: AudioBuffer, onAudible: () => void) => {
        lastStarted = lastEnded.then(() => {
          if (this.runToken === token) onAudible();
        });
        lastEnded = this.scheduleBuffer(ctx, bus, audioBuffer);
      },
    };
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
    const queue = this.createChunkQueue(ctx, token, opts?.onLevel);
    try {
      const PREFETCH_AHEAD = 3;
      const decodedPromises: Array<Promise<AudioBuffer> | undefined> = new Array(chunks.length);

      const enqueue = (idx: number) => {
        if (idx >= chunks.length || decodedPromises[idx]) return;
        const p = api
          .voiceSpeak(chunks[idx], {
            voiceId: opts?.voiceId,
            rate,
            signal,
          })
          .then((buf) => {
            if (this.runToken !== token) {
              throw new DOMException("Aborted", "AbortError");
            }
            return this.decodeAudio(ctx, buf);
          });
        // Prevent unhandled rejection warnings if a later prefetch fails after stop()
        p.catch(() => {});
        decodedPromises[idx] = p;
      };

      // Kick off sentence 1 immediately, plus prefetch sentences 2..3 in parallel
      for (let k = 0; k < Math.min(PREFETCH_AHEAD, chunks.length); k++) {
        enqueue(k);
      }

      let started = false;
      for (let i = 0; i < chunks.length; i++) {
        if (this.runToken !== token) break;

        // Keep pipeline full ahead of playback
        for (let k = i + 1; k < Math.min(i + PREFETCH_AHEAD + 1, chunks.length); k++) {
          enqueue(k);
        }

        const decoded = await decodedPromises[i]!;
        decodedPromises[i] = undefined;
        await queue.ready();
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
        queue.add(decoded, () => opts?.onChunk?.(chunks[i], i, chunks.length));
      }
      await queue.drained();
    } catch (err) {
      // Let the sentence that is already playing finish before reporting a later one's failure
      await queue.drained();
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

  /**
   * Start a true streaming TTS playback session for a live assistant reply.
   * Each sentence pushed via `pushStreamSentence` immediately starts fetching & decoding
   * TTS in parallel while playing strictly sequentially through the unlocked AudioContext.
   */
  beginStream(
    streamId: string,
    opts?: {
      voiceId?: string;
      rate?: number;
      onStart?: () => void;
      onEnd?: () => void;
      onError?: (message: string) => void;
      onBlocked?: (fullTextSoFar: string) => void;
      onLevel?: (level: number) => void;
      onChunk?: (chunk: string) => void;
    },
  ): boolean {
    this.stop();
    const ctx = this.ensureContext();
    if (!ctx) {
      opts?.onError?.("Audio playback is not available in this browser.");
      opts?.onEnd?.();
      return false;
    }

    const token = this.runToken;
    this.speaking = true;
    this.abortCtrl = new AbortController();
    const session: ActiveStreamSession = {
      id: streamId,
      token,
      ctx,
      voiceId: opts?.voiceId,
      rate: opts?.rate ?? 1.04,
      signal: this.abortCtrl.signal,
      slots: new Map(),
      orderedTexts: new Map(),
      finalSeq: null,
      notify: null,
      opts: {
        onStart: opts?.onStart,
        onEnd: opts?.onEnd,
        onError: opts?.onError,
        onBlocked: opts?.onBlocked,
        onLevel: opts?.onLevel,
        onChunk: opts?.onChunk,
      },
    };
    this.activeStream = session;
    void this.runStreamConsumer(session);
    return true;
  }

  pushStreamSentence(streamId: string, seq: number, text: string, isFinal: boolean): void {
    const session = this.activeStream;
    if (!session || session.id !== streamId || this.runToken !== session.token) return;

    const clean = text.trim();
    if (clean && !session.slots.has(seq)) {
      session.orderedTexts.set(seq, clean);
      // Immediately start fetching & decoding TTS in parallel (zero wait for prior sentence!)
      const decodedPromise = api
        .voiceSpeak(clean, {
          voiceId: session.voiceId,
          rate: session.rate,
          signal: session.signal,
        })
        .then((buf) => {
          if (this.runToken !== session.token) {
            throw new DOMException("Aborted", "AbortError");
          }
          return this.decodeAudio(session.ctx, buf);
        });
      decodedPromise.catch(() => {});
      session.slots.set(seq, { text: clean, decodedPromise });
    } else if (!session.slots.has(seq)) {
      session.slots.set(seq, { text: "", decodedPromise: null });
    }

    if (isFinal) {
      session.finalSeq = seq;
    }

    const wake = session.notify;
    session.notify = null;
    wake?.();
  }

  private async runStreamConsumer(session: ActiveStreamSession): Promise<void> {
    const { token, ctx, opts } = session;
    let nextSeq = 0;
    let started = false;
    let blocked = false;
    const queue = this.createChunkQueue(ctx, token, opts.onLevel);

    const waitForUpdate = () =>
      new Promise<void>((resolve) => {
        if (this.runToken !== token || this.activeStream !== session) {
          resolve();
          return;
        }
        session.notify = resolve;
      });

    const getOrderedFullText = () =>
      [...session.orderedTexts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, t]) => t)
        .join(" ")
        .trim();

    try {
      while (this.runToken === token && this.activeStream === session) {
        if (!session.slots.has(nextSeq)) {
          if (session.finalSeq !== null) {
            // Find next higher seq if any (handles non-contiguous terminal seq on errors)
            const remainingSeqs = [...session.slots.keys()].filter((k) => k >= nextSeq).sort((a, b) => a - b);
            if (remainingSeqs.length === 0 || nextSeq > session.finalSeq) {
              break;
            }
            nextSeq = remainingSeqs[0];
          } else {
            await waitForUpdate();
            continue;
          }
        }

        const slot = session.slots.get(nextSeq);
        session.slots.delete(nextSeq);
        nextSeq += 1;

        if (!slot || !slot.decodedPromise) {
          if (session.finalSeq !== null && nextSeq > session.finalSeq) break;
          continue;
        }

        const decoded = await slot.decodedPromise;
        await queue.ready();
        if (this.runToken !== token || this.activeStream !== session) break;

        if ((ctx.state as AudioContextState) !== "running") {
          await ctx.resume().catch(() => {});
        }
        if ((ctx.state as AudioContextState) !== "running") {
          blocked = true;
          opts.onBlocked?.(getOrderedFullText());
          return;
        }

        if (!started) {
          started = true;
          opts.onStart?.();
        }
        queue.add(decoded, () => opts.onChunk?.(slot.text));

        if (session.finalSeq !== null && nextSeq > session.finalSeq) {
          break;
        }
      }
      await queue.drained();
    } catch (err) {
      await queue.drained();
      if (this.runToken === token && !(err instanceof DOMException && err.name === "AbortError")) {
        opts.onError?.(err instanceof Error ? err.message : "Could not play voice audio.");
      }
    } finally {
      if (this.runToken === token) {
        if (this.activeStream === session) {
          this.activeStream = null;
        }
        this.speaking = false;
        this.stopLevelPump();
        opts.onLevel?.(0);
        if (!blocked) {
          opts.onEnd?.();
        }
      }
    }
  }
}

export const sharedVoicePlayer = new ZeusVoicePlayer();
