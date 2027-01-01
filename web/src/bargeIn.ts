import { EchoPath, hopFor, SpectralTalkDetector, type ReferenceAt } from "./echoModel";

// Use platform echo cancellation plus a playback-relative detector. Desktop
// speech recognition also rejects transcripts that match recently spoken text.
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
  if (major === 26) return minor >= 2;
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
  /** Starting guess for mic level / TTS level; replaced by the measured echo within a second. */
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
  private readonly reference: Array<{ at: number; rms: number; mic: number }> = [];
  private echoFit: { lag: number; scale: number } | null = null;
  private lastFit = 0;
  private noiseFloor = 0.004;
  private effectiveEchoRatio: number;
  private speechMs = 0;
  private triggered = false;
  private heardOutput = false;

  constructor(opts: BargeInVadOptions = {}) {
    const isIOS = Boolean(opts.isIOS);
    this.graceMs = opts.graceMs ?? (isIOS ? 240 : 200);
    this.requiredSpeechMs = opts.requiredSpeechMs ?? 140;
    this.minSpeechRms = opts.minSpeechRms ?? 0.009;
    this.baseEchoBleedRatio = opts.echoBleedRatio ?? 0.16;
    this.effectiveEchoRatio = this.baseEchoBleedRatio;
  }

  reset(): void {
    this.startedAtMs = null;
    this.lastFrameMs = null;
    this.ttsEnvelope = 0;
    this.reference.length = 0;
    this.echoFit = null;
    this.lastFit = 0;
    this.noiseFloor = 0.004;
    this.effectiveEchoRatio = this.baseEchoBleedRatio;
    this.speechMs = 0;
    this.triggered = false;
    this.heardOutput = false;
  }

  getSpeechProgress(): number {
    return Math.min(1, this.speechMs / Math.max(1, this.requiredSpeechMs));
  }

  // Estimate the acoustic delay from recent envelopes, never from raw audio.
  // Use the fit only for a strong correlation and freeze during speech.
  private fitEcho() {
    let best = 0.72;
    this.echoFit = null;
    const frames = this.reference;
    for (let lag = 0; lag <= 12 && lag + 16 <= frames.length; lag++) {
      let x = 0, y = 0, xx = 0, xy = 0, yy = 0;
      const n = frames.length - lag;
      for (let i = 0; i < n; i++) {
        const a = frames[i].rms;
        const b = frames[i + lag].mic;
        x += a;
        y += b;
        xx += a * a;
        xy += a * b;
        yy += b * b;
      }
      const variance = xx - x * x / n;
      const covariance = xy - x * y / n;
      if (variance < 0.0002 * n || covariance <= 0) continue;
      const correlation = covariance / Math.sqrt(variance * (yy - y * y / n));
      if (correlation > best) {
        best = correlation;
        this.echoFit = { lag, scale: Math.min(0.5, covariance / variance) };
      }
    }
  }

  processFrame({ micRms, ttsRms, nowMs }: VadFrameInput): VadFrameResult {
    if (this.startedAtMs === null) {
      this.startedAtMs = nowMs;
      this.lastFrameMs = nowMs;
    }

    const rawDt = this.lastFrameMs !== null ? nowMs - this.lastFrameMs : 16;
    const dt = Math.max(0, Math.min(80, rawDt));
    this.lastFrameMs = nowMs;

    // Speaker-to-mic delay varies with the phone route. Hold the recent
    // playback peaks across that delay, then decay through room reflections.
    this.reference.push({ at: nowMs, rms: ttsRms, mic: micRms });
    while (this.reference.length > 80 || this.reference[0].at < nowMs - 900) this.reference.shift();
    this.ttsEnvelope *= Math.exp(-dt / 95);
    for (const frame of this.reference) {
      if (frame.at >= nowMs - 160) this.ttsEnvelope = Math.max(this.ttsEnvelope, frame.rms);
    }
    if (this.speechMs === 0 && nowMs - this.lastFit >= 100) {
      this.lastFit = nowMs;
      this.fitEcho();
    }

    // A native reply can spend seconds fetching while the mic is already open.
    // Calibrate at actual loudspeaker onset, once per reply.
    if (!this.heardOutput && ttsRms >= 0.02) {
      this.heardOutput = true;
      if (!this.speechMs) this.startedAtMs = nowMs;
    }
    const inGrace = nowMs - this.startedAtMs < this.graceMs;

    // Decide against the previous baseline. Updating the echo ratio first can
    // absorb a new voice in 60 ms, before it ever reaches the hold time.
    const noiseThreshold = this.noiseFloor * 2.2 + 0.003;
    const fit = this.echoFit;
    const reference = fit && this.reference.at(-1 - fit.lag);
    const echoThreshold = fit && reference
      ? reference.rms * fit.scale * 1.18 + 0.005
      : this.ttsEnvelope >= 0.02 ? this.ttsEnvelope * this.effectiveEchoRatio + 0.004 : 0;
    const threshold = Math.max(this.minSpeechRms, noiseThreshold, echoThreshold);
    const isSpeechFrame = !inGrace && micRms > threshold;

    if (!isSpeechFrame && this.speechMs === 0) {
      // Avoid learning sustained playback as room noise.
      if (this.ttsEnvelope < 0.02 || micRms < this.noiseFloor) {
        this.noiseFloor =
          micRms < this.noiseFloor
            ? Math.max(0.002, this.noiseFloor * 0.8 + micRms * 0.2)
            : Math.min(0.045, this.noiseFloor * (1 + dt / 1200));
      }

      // Learn how much TTS actually leaks into the mic after echo cancellation, instead of assuming the
      // worst case (which made ordinary talk-over inaudible to the detector). Frozen once speech starts
      // accumulating so the user's own voice is never learned as echo.
      if (this.ttsEnvelope > 0.05) {
        const target = Math.min(0.5, Math.max(0.02, (micRms / this.ttsEnvelope) * 1.6));
        const tau = target > this.effectiveEchoRatio ? 50 : 350;
        this.effectiveEchoRatio += (target - this.effectiveEchoRatio) * (1 - Math.exp(-dt / tau));
      }
    }

    // Decay slower than accumulation: speech has gaps between syllables, clicks and taps don't add up
    this.speechMs = isSpeechFrame ? this.speechMs + dt : Math.max(0, this.speechMs - dt * 0.6);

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
  "zeus",
  "seuss",
  "zues",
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
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") throw error;
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true },
      });
    } catch {
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    }
  }
}

// Never silently switch talk-over to an unprocessed track: the loudspeaker
// could then interrupt its own reply. Some browsers omit the settings field.
export async function requestPlaybackMic(softwareEcho = false, deviceId?: string): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Use stable capture gain for the level detector. The optional WebKit
    // workaround keeps the delayed echo model but bypasses OS voice processing.
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: softwareEcho ? { exact: false } : true,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });
  const track = stream.getAudioTracks()[0];
  const actual = track?.getSettings?.().echoCancellation;
  if (!track || (softwareEcho ? actual !== false : actual === false)) {
    for (const item of stream.getTracks()) item.stop();
    throw new Error("Echo cancellation unavailable.");
  }
  return stream;
}

export interface EchoReference {
  path: EchoPath;
  at: ReferenceAt;
  settling: (time: number) => boolean;
}

export interface EchoCancelledMonitorCallbacks {
  /** Required with the software echo filter: what Zeus is playing, on the audio context's clock. */
  getEchoReference?: () => EchoReference;
  getAudioContext: () => AudioContext | null;
  ensureContextRunning: () => void;
  getTtsLevel: () => number;
  onBargeIn: (info: { micRms: number; ttsRms: number; detail?: string }) => void;
  onCaptureEnded?: () => void;
  onFirstFrame?: () => void;
  onSpeechHint?: (elevated: boolean) => void;
}

const meterModules = new WeakMap<AudioContext, Promise<void>>();

export class EchoCancelledBargeInMonitor {
  private readonly detector: BargeInVadDetector;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highpassNode: BiquadFilterNode | null = null;
  private lowpassNode: BiquadFilterNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private zeroGainNode: GainNode | null = null;
  private rafId: number | null = null;
  private processor: AudioWorkletNode | null = null;
  private lastLevel = 0;
  private lastFrameAt = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private captureInfo = "Opening mic";
  private readonly softwareEcho: boolean;
  private readonly deviceId?: string;
  private spectral: SpectralTalkDetector | null = null;

  /** What the software filter saw in a reply nobody interrupted. */
  summary() { return this.spectral?.summary() ?? ""; }
  echo() { return this.spectral?.echo() ?? null; }

  diagnostics() {
    return this.captureInfo +
      (this.processor ? " / audio frames" : " / analyser") +
      " / " + Math.round(20 * Math.log10(Math.max(0.00001, this.lastLevel))) + " dBFS";
  }
  /** Why the mic did not open: the name of the error only. */
  failure = "";
  private runId = 0;
  private active = false;
  private elevated = false;

  constructor(opts: BargeInVadOptions & { softwareEcho?: boolean; deviceId?: string } = {}) {
    this.softwareEcho = !!opts.softwareEcho;
    this.deviceId = opts.deviceId;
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
      stream = await requestPlaybackMic(this.softwareEcho, this.deviceId);
    } catch (e) {
      this.failure = e instanceof Error ? e.name : "unknown";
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

      const settings = stream.getAudioTracks()[0].getSettings?.();
      const echo = this.softwareEcho ? "software echo" : settings?.echoCancellation ? "AEC on" : "AEC requested";
      const agc = settings?.autoGainControl;
      this.captureInfo = echo + " / mic AGC " + (agc == null ? "unknown" : agc ? "on" : "off");
      this.stream = stream;
      this.sourceNode = source;
      this.highpassNode = highpass;
      this.lowpassNode = lowpass;
      this.analyserNode = analyser;
      this.zeroGainNode = zeroGain;
      this.active = true;
      for (const track of stream.getAudioTracks()) {
        track.addEventListener("ended", () => {
          if (!this.active || this.runId !== myRunId) return;
          this.stop();
          cb.onCaptureEnded?.();
        }, { once: true });
      }

      this.lastFrameAt = performance.now();
      if (ctx.audioWorklet) {
        this.watchdog = setInterval(() => {
          if (!this.active || this.runId !== myRunId) return;
          if (ctx.state !== "running") cb.ensureContextRunning();
          if (performance.now() - this.lastFrameAt > 2000) {
            this.stop();
            cb.onCaptureEnded?.();
          }
        }, 750);
      }

      let first = true;
      const processLevel = (micRms: number, nowMs: number) => {
        if (!this.active || this.runId !== myRunId) return;
        this.lastFrameAt = performance.now();
        if (first) { first = false; cb.onFirstFrame?.(); }
        this.lastLevel = micRms;
        const ttsRms = cb.getTtsLevel();
        const res = this.detector.processFrame({
          micRms,
          ttsRms,
          nowMs,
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

      };

      // Prefer consecutive audio frames over display refresh. A busy React
      // render or a slow animation frame must not discard short utterances.
      if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        try {
          let module = meterModules.get(ctx);
          if (!module) {
            module = ctx.audioWorklet.addModule("/voice-meter.js?v=10");
            meterModules.set(ctx, module);
            module.catch(() => meterModules.delete(ctx));
          }
          await module;
          if (!this.active || this.runId !== myRunId) return false;
          const reference = this.softwareEcho ? cb.getEchoReference?.() : undefined;
          const hop = hopFor(ctx.sampleRate);
          const meter = new AudioWorkletNode(ctx, "zeus-voice-meter", { processorOptions: { hop: reference ? hop : 0 } });
          this.processor = meter;
          lowpass.disconnect(analyser);
          analyser.disconnect();
          if (reference) {
            // Without platform echo cancellation, loudness cannot separate the user from Zeus.
            const detector = this.spectral = new SpectralTalkDetector(reference.path);
            const window = new Float32Array(hop * 2);
            meter.port.onmessage = ({ data }) => {
              if (!this.active || this.runId !== myRunId) return;
              this.lastFrameAt = performance.now();
              if (first) { first = false; cb.onFirstFrame?.(); }
              const block = data.block as Float32Array;
              window.copyWithin(0, hop);
              window.set(block, hop);
              let energy = 0;
              for (let i = 0; i < hop; i++) energy += block[i] * block[i];
              this.lastLevel = Math.sqrt(energy / hop);
              const result = detector.process(window, ctx.sampleRate, data.time, reference.at, reference.settling(data.time));
              this.elevated = result.speechMs >= 70;
              if (!result.triggered) return;
              this.spectral = null;
              const { lag, gain, heard } = reference.path;
              const detail = `lag ${lag ?? "none"} / echo ${Math.round(gain.reduce((a, b) => a + b, 0) / gain.length)} dB / ` +
                `heard ${heard} / bands ${result.excessBands} / ${detector.stopped}`;
              const micRms = this.lastLevel;
              this.stop();
              cb.onBargeIn({ micRms, ttsRms: cb.getTtsLevel(), detail });
            };
            highpass.disconnect();
            source.disconnect();
            source.connect(meter);
            meter.connect(zeroGain);
            return true;
          }
          meter.port.onmessage = ({ data }) => processLevel(data.rms, data.ms);
          lowpass.connect(meter);
          meter.connect(zeroGain);
          return true;
        } catch {
          if (!this.active || this.runId !== myRunId) return false;
          // Older WebKit and restricted contexts can still use the analyser.
        }
      }
      if (this.softwareEcho) {
        // The loudness detector hears unprocessed echo as the user and would cut replies short.
        this.stop();
        return false;
      }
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
        processLevel(micRms, performance.now());
        if (this.active && this.runId === myRunId) this.rafId = requestAnimationFrame(tick);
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

    if (this.watchdog !== null) clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.processor) {
      this.processor.port.postMessage("stop");
      this.processor.port.onmessage = null;
      this.processor.port.close();
      this.processor.disconnect();
      this.processor = null;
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
