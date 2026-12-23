/**
 * Full-duplex echo-cancelled barge-in engine for Live Voice Mode.
 *
 * Combines two complementary layers so barge-in works cleanly on BOTH iPhone Safari and Desktop:
 * 1. Echo-cancelled acoustic double-talk VAD (`BargeInVadDetector` + `EchoCancelledBargeInMonitor`):
 *    - Requests `getUserMedia` with hardware `echoCancellation: true`, `noiseSuppression: true`,
 *      and `autoGainControl: true`.
 *    - Attaches to the already-unlocked Web Audio `AudioContext` (avoiding iOS Safari async
 *      suspended-context deadlocks) with a human-speech bandpass filter (260 Hz – 3400 Hz)
 *      and a zero-gain sink to `ctx.destination` (preventing iOS WebKit graph stalls).
 *    - Tracks the live TTS output envelope (with room-reverb decay), an adaptive ambient noise
 *      floor, and an onset echo-bleed calibration window (~380 ms on iOS) so Joshette's own
 *      voice does not false-trigger barge-in.
 *    - Requires sustained voice energy (~300 ms on iOS / ~240 ms on desktop) before interrupting.
 * 2. Transcript self-echo rejection (`evaluateTranscriptBargeIn` / `stripEchoFromTranscript`):
 *    - On desktop browsers where concurrent `SpeechRecognition` is supported alongside Web Audio,
 *      filters out echoed words from Joshette's recently spoken sentences and immediately detects
 *      genuine user speech or interrupt keywords ("wait", "stop", "actually", "hold on", etc.).
 */

/**
 * iOS 27.0/27.1 crackles ALL page audio, on every playback path, while an echo-cancelled mic
 * track is live (https://bugs.webkit.org/show_bug.cgi?id=326286, reported fixed in 27.2).
 * Safari reports the real version in `Version/`; home-screen apps and other iOS browsers can omit
 * it while the OS token stays frozen at 18_x, so an unidentifiable version counts as affected.
 */
export function micCracklesPlayback(userAgent: string, isIOS: boolean): boolean {
  if (!isIOS) return false;
  const safari = /Version\/(\d+)\.(\d+)/.exec(userAgent);
  const os = / OS (\d+)_(\d+)/.exec(userAgent);
  const match = safari ?? os;
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 27) return minor < 2;
  return !safari && major === 18 && minor >= 6;
}

export interface VadFrameInput {
  micRms: number;
  ttsRms: number;
  nowMs: number;
}

export interface VadFrameResult {
  triggered: boolean;
  isSpeechFrame: boolean;
  threshold: number;
  speechMs: number;
  ttsEnvelope: number;
  noiseFloor: number;
}

export interface BargeInVadOptions {
  isIOS?: boolean;
  /** Initial AEC convergence grace period after TTS starts (ms). */
  graceMs?: number;
  /** Sustained speech duration required to trigger barge-in (ms). */
  requiredSpeechMs?: number;
  /** Minimum absolute bandpass RMS to count as human speech. */
  minSpeechRms?: number;
  /** Multiplier applied to TTS output envelope to reject residual speaker bleed. */
  echoBleedRatio?: number;
}

export class BargeInVadDetector {
  private readonly graceMs: number;
  private readonly requiredSpeechMs: number;
  private readonly minSpeechRms: number;
  private readonly baseEchoBleedRatio: number;

  private startedAtMs: number | null = null;
  private lastFrameMs: number | null = null;
  private ttsEnvelope = 0;
  private noiseFloor = 0.008;
  private effectiveEchoRatio: number;
  private speechMs = 0;
  private triggered = false;

  constructor(opts: BargeInVadOptions = {}) {
    const isIOS = Boolean(opts.isIOS);
    this.graceMs = opts.graceMs ?? (isIOS ? 400 : 280);
    this.requiredSpeechMs = opts.requiredSpeechMs ?? (isIOS ? 300 : 230);
    this.minSpeechRms = opts.minSpeechRms ?? (isIOS ? 0.036 : 0.028);
    this.baseEchoBleedRatio = opts.echoBleedRatio ?? (isIOS ? 0.28 : 0.2);
    this.effectiveEchoRatio = this.baseEchoBleedRatio;
  }

  reset(): void {
    this.startedAtMs = null;
    this.lastFrameMs = null;
    this.ttsEnvelope = 0;
    this.noiseFloor = 0.008;
    this.effectiveEchoRatio = this.baseEchoBleedRatio;
    this.speechMs = 0;
    this.triggered = false;
  }

  getSpeechProgress(): number {
    return Math.min(1, this.speechMs / Math.max(1, this.requiredSpeechMs));
  }

  processFrame({ micRms, ttsRms, nowMs }: VadFrameInput): VadFrameResult {
    if (this.startedAtMs === null) {
      this.startedAtMs = nowMs;
      this.lastFrameMs = nowMs;
    }

    const rawDt = this.lastFrameMs !== null ? nowMs - this.lastFrameMs : 16;
    const dt = Math.max(0, Math.min(80, rawDt));
    this.lastFrameMs = nowMs;

    // Track TTS output with a ~200 ms exponential decay envelope to cover acoustic room echo delay
    const decay = Math.exp(-dt / 200);
    this.ttsEnvelope = Math.max(ttsRms, this.ttsEnvelope * decay);

    const elapsed = nowMs - this.startedAtMs;
    const inGrace = elapsed < this.graceMs;

    // During onset grace period, let hardware AEC converge & auto-calibrate residual bleed ratio
    if (inGrace) {
      if (this.ttsEnvelope < 0.025) {
        this.noiseFloor = Math.min(0.045, Math.max(0.004, this.noiseFloor * 0.85 + micRms * 0.15));
      } else if (this.ttsEnvelope > 0.05) {
        const observedRatio = micRms / this.ttsEnvelope;
        // Only adapt upward modestly for residual speaker echo (never mask loud direct user voice)
        if (observedRatio > this.effectiveEchoRatio && observedRatio < 0.55) {
          this.effectiveEchoRatio = Math.min(
            0.46,
            this.effectiveEchoRatio * 0.75 + (observedRatio + 0.05) * 0.25,
          );
        }
      }
      return {
        triggered: false,
        isSpeechFrame: false,
        threshold: this.minSpeechRms,
        speechMs: 0,
        ttsEnvelope: this.ttsEnvelope,
        noiseFloor: this.noiseFloor,
      };
    }

    const noiseThreshold = this.noiseFloor * 2.6 + (this.ttsEnvelope >= 0.02 ? 0.018 : 0.015);
    const echoThreshold =
      this.ttsEnvelope >= 0.02 ? this.ttsEnvelope * this.effectiveEchoRatio + 0.02 : 0;
    const threshold = Math.max(this.minSpeechRms, noiseThreshold, echoThreshold);

    const isSpeechFrame = micRms > threshold;

    if (isSpeechFrame) {
      this.speechMs += dt;
    } else {
      // Decay slightly faster than accumulation to reject brief clicks/taps
      this.speechMs = Math.max(0, this.speechMs - dt * 1.75);
      // Gently track quiet ambient room noise when TTS isn't blasting
      if (this.ttsEnvelope < 0.03 && micRms < this.noiseFloor * 1.8) {
        this.noiseFloor = Math.min(0.045, Math.max(0.004, this.noiseFloor * 0.96 + micRms * 0.04));
      }
    }

    if (!this.triggered && this.speechMs >= this.requiredSpeechMs) {
      this.triggered = true;
      return {
        triggered: true,
        isSpeechFrame,
        threshold,
        speechMs: this.speechMs,
        ttsEnvelope: this.ttsEnvelope,
        noiseFloor: this.noiseFloor,
      };
    }

    return {
      triggered: false,
      isSpeechFrame,
      threshold,
      speechMs: this.speechMs,
      ttsEnvelope: this.ttsEnvelope,
      noiseFloor: this.noiseFloor,
    };
  }
}

/* ============================================================================
 * Self-Echo Transcript Filtering (for concurrent desktop SpeechRecognition)
 * ========================================================================== */

const BARGE_IN_KEYWORDS = new Set([
  "stop",
  "wait",
  "hold",
  "cancel",
  "quiet",
  "pause",
  "actually",
  "no",
  "nope",
  "nah",
  "hang",
  "excuse",
  "joshette",
  "hey",
  "sorry",
]);

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function wordsSimilar(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4) {
    if (a.startsWith(b) || b.startsWith(a)) return true;
  }
  return false;
}

/**
 * Remove any leading words in `heardText` that echo a contiguous sequence from
 * Joshette's recently spoken sentences, returning both the stripped echo prefix
 * and the novel user utterance.
 */
export function stripEchoFromTranscript(
  heardText: string,
  recentSpokenChunks: string[],
): { cleanedUserText: string; strippedWordCount: number; overlapRatio: number } {
  const rawTokens = heardText.trim().split(/\s+/).filter(Boolean);
  const heardWords = normalizeWords(heardText);
  if (heardWords.length === 0) {
    return { cleanedUserText: "", strippedWordCount: 0, overlapRatio: 0 };
  }

  const spokenWords = normalizeWords(recentSpokenChunks.join(" "));
  if (spokenWords.length === 0) {
    return { cleanedUserText: heardText.trim(), strippedWordCount: 0, overlapRatio: 0 };
  }

  // Find longest leading prefix of `heardWords` that matches a contiguous slice of `spokenWords`
  let bestPrefixMatch = 0;
  for (let start = 0; start < spokenWords.length; start++) {
    let matched = 0;
    while (
      matched < heardWords.length &&
      start + matched < spokenWords.length &&
      wordsSimilar(heardWords[matched], spokenWords[start + matched])
    ) {
      matched += 1;
    }
    if (matched > bestPrefixMatch) {
      bestPrefixMatch = matched;
    }
  }

  // Only strip a single leading word if it matches the tail/recent text AND there are more words or full echo
  const stripCount =
    bestPrefixMatch >= 2 || (bestPrefixMatch === 1 && heardWords.length === 1) ? bestPrefixMatch : 0;

  // Measure overall token overlap against spoken words
  let matchedTotal = 0;
  for (const w of heardWords) {
    if (spokenWords.some((sw) => wordsSimilar(w, sw))) {
      matchedTotal += 1;
    }
  }
  const overlapRatio = matchedTotal / heardWords.length;

  const remainingTokens = rawTokens.slice(Math.min(stripCount, rawTokens.length));
  return {
    cleanedUserText: remainingTokens.join(" ").trim(),
    strippedWordCount: stripCount,
    overlapRatio,
  };
}

export interface TranscriptBargeInDecision {
  shouldBargeIn: boolean;
  cleanedUserText: string;
  echoPrefixToIgnore: string;
}

/**
 * Decide whether a live `SpeechRecognition` result heard while Joshette is speaking
 * represents genuine user barge-in versus speaker echo of Joshette's own voice.
 */
export function evaluateTranscriptBargeIn(
  heardText: string,
  recentSpokenChunks: string[],
  currentChunkText: string,
  vadElevated = false,
): TranscriptBargeInDecision {
  const trimmed = heardText.trim();
  if (!trimmed) {
    return { shouldBargeIn: false, cleanedUserText: "", echoPrefixToIgnore: "" };
  }

  const { cleanedUserText, strippedWordCount, overlapRatio } = stripEchoFromTranscript(
    trimmed,
    recentSpokenChunks,
  );

  const rawTokens = trimmed.split(/\s+/).filter(Boolean);
  const echoPrefixToIgnore =
    strippedWordCount > 0 ? rawTokens.slice(0, strippedWordCount).join(" ") : "";

  const novelWords = normalizeWords(cleanedUserText);
  if (novelWords.length === 0) {
    return { shouldBargeIn: false, cleanedUserText: "", echoPrefixToIgnore: trimmed };
  }

  // Check if user uttered a clear interrupt keyword that isn't part of the current spoken chunk
  const currentChunkWords = new Set(normalizeWords(currentChunkText));
  const hasNovelInterruptKeyword = novelWords.some(
    (w) => BARGE_IN_KEYWORDS.has(w) && !currentChunkWords.has(w),
  );
  if (hasNovelInterruptKeyword) {
    return { shouldBargeIn: true, cleanedUserText, echoPrefixToIgnore };
  }

  // Two or more clearly novel words (not matching Joshette's recent speech) -> immediate barge-in
  const recentWordSet = new Set(normalizeWords(recentSpokenChunks.join(" ")));
  const trulyNewWords = novelWords.filter((w) => !recentWordSet.has(w));
  if (trulyNewWords.length >= 2) {
    return { shouldBargeIn: true, cleanedUserText, echoPrefixToIgnore };
  }

  // Single substantial novel word when acoustic VAD is also elevated (confident double-talk)
  if (vadElevated && trulyNewWords.length >= 1 && trulyNewWords[0].length >= 4) {
    return { shouldBargeIn: true, cleanedUserText, echoPrefixToIgnore };
  }

  // Longer utterance with low overlap against Joshette's spoken text
  if (novelWords.length >= 3 && overlapRatio < 0.45) {
    return { shouldBargeIn: true, cleanedUserText, echoPrefixToIgnore };
  }

  return { shouldBargeIn: false, cleanedUserText: "", echoPrefixToIgnore };
}

/* ============================================================================
 * Live Hardware-AEC Microphone Barge-In Monitor
 * ========================================================================== */

export async function requestEchoCancelledMicStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone capture is unavailable in this browser.");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true },
      });
    } catch {
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    }
  }
}

export interface EchoCancelledMonitorCallbacks {
  getAudioContext: () => AudioContext | null;
  ensureContextRunning: () => void;
  getTtsLevel: () => number;
  onBargeIn: (info: { micRms: number; ttsRms: number }) => void;
  onSpeechHint?: (elevated: boolean) => void;
}

export class EchoCancelledBargeInMonitor {
  private readonly detector: BargeInVadDetector;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highpassNode: BiquadFilterNode | null = null;
  private lowpassNode: BiquadFilterNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private zeroGainNode: GainNode | null = null;
  private rafId: number | null = null;
  private runId = 0;
  private active = false;
  private elevated = false;

  constructor(opts: BargeInVadOptions = {}) {
    this.detector = new BargeInVadDetector(opts);
  }

  isRunning(): boolean {
    return this.active;
  }

  isElevated(): boolean {
    return this.elevated;
  }

  async start(cb: EchoCancelledMonitorCallbacks): Promise<boolean> {
    this.stop();
    const myRunId = ++this.runId;
    this.detector.reset();
    this.elevated = false;

    let stream: MediaStream;
    try {
      stream = await requestEchoCancelledMicStream();
    } catch {
      return false;
    }

    // If stopped while getUserMedia was pending, release tracks immediately
    if (this.runId !== myRunId) {
      for (const track of stream.getTracks()) track.stop();
      return false;
    }

    const ctx = cb.getAudioContext();
    if (!ctx || ctx.state === "closed") {
      for (const track of stream.getTracks()) track.stop();
      return false;
    }

    // On iOS Safari, activating getUserMedia can briefly pause AudioContext during route switch
    cb.ensureContextRunning();

    try {
      const source = ctx.createMediaStreamSource(stream);
      const highpass = ctx.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 260;
      highpass.Q.value = 0.7;

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = 3400;
      lowpass.Q.value = 0.7;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.25;

      // Zero-gain sink to ctx.destination ensures iOS WebKit continuously pulls PCM frames
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;

      source.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(analyser);
      analyser.connect(zeroGain);
      zeroGain.connect(ctx.destination);

      this.stream = stream;
      this.sourceNode = source;
      this.highpassNode = highpass;
      this.lowpassNode = lowpass;
      this.analyserNode = analyser;
      this.zeroGainNode = zeroGain;
      this.active = true;

      const samples = new Float32Array(analyser.fftSize);
      const byteSamples = new Uint8Array(analyser.fftSize);
      const hasFloatTimeDomain = typeof analyser.getFloatTimeDomainData === "function";

      const tick = () => {
        if (!this.active || this.runId !== myRunId || !this.analyserNode) return;

        let sumSq = 0;
        if (hasFloatTimeDomain) {
          this.analyserNode.getFloatTimeDomainData(samples);
          for (let i = 0; i < samples.length; i++) {
            const v = samples[i];
            sumSq += v * v;
          }
        } else {
          this.analyserNode.getByteTimeDomainData(byteSamples);
          for (let i = 0; i < byteSamples.length; i++) {
            const v = (byteSamples[i] - 128) / 128;
            sumSq += v * v;
          }
        }
        const micRms = Math.sqrt(sumSq / samples.length);
        const ttsRms = cb.getTtsLevel();
        const res = this.detector.processFrame({
          micRms,
          ttsRms,
          nowMs: performance.now(),
        });

        const nextElevated = res.speechMs >= 70;
        if (nextElevated !== this.elevated) {
          this.elevated = nextElevated;
          cb.onSpeechHint?.(nextElevated);
        }

        if (res.triggered) {
          this.stop();
          cb.onBargeIn({ micRms, ttsRms });
          return;
        }

        this.rafId = requestAnimationFrame(tick);
      };

      this.rafId = requestAnimationFrame(tick);
      return true;
    } catch {
      this.stop();
      for (const track of stream.getTracks()) track.stop();
      return false;
    }
  }

  stop(): void {
    this.runId += 1;
    this.active = false;
    this.elevated = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    for (const node of [
      this.sourceNode,
      this.highpassNode,
      this.lowpassNode,
      this.analyserNode,
      this.zeroGainNode,
    ]) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
    }
    this.sourceNode = null;
    this.highpassNode = null;
    this.lowpassNode = null;
    this.analyserNode = null;
    this.zeroGainNode = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.stream = null;
    }
  }
}
