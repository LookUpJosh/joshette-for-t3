import { currentOutput, loadVoiceToggle, selectVoiceOutput, type OutputMode } from "./voiceOutput";
import { api } from "./api";
import { analyseClip, EchoPath, hopFor } from "./echoModel";
import type { EchoReference } from "./bargeIn";
import { TAIL_SEC, tailFor } from "./speechRhythm";
import { pointInside } from "../../server/src/duet/sentences";
import { spokenWords } from "../../server/src/duet/spoken";

/**
 * Split replies sentence-by-sentence so sentence 1 starts playing almost
 * immediately while sentences 2, 3, ... synthesize and decode in parallel.
 */
export function splitIntoSpeechChunks(raw: string): string[] {
  const cleaned = spokenWords(raw);

  if (!cleaned) return [];

  const rawSentences: string[] = [];
  let from = 0;
  for (const end of cleaned.matchAll(/[.!?]+["')\]]*(?=\s|$)/g)) {
    if (end[0][0] === "." && end.index + 1 < cleaned.length && pointInside(cleaned, end.index)) continue;
    rawSentences.push(cleaned.slice(from, end.index + end[0].length).trim());
    from = end.index + end[0].length;
  }
  if (cleaned.slice(from).trim()) rawSentences.push(cleaned.slice(from).trim());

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

  return chunks;
}

export const END_MISSING = "The voice stopped, so the end of this reply is only in the chat.";
export const PART_MISSING = "Part of this reply could not be spoken. All of it is in the chat.";
/** Some of it was heard. */
export const heardSome = (why: string): boolean => why === END_MISSING || why === PART_MISSING;

export interface VoiceSentenceEvent {
  messageId: string;
  channelId: string;
  seq: number;
  text: string;
  final: boolean;
  /** Sent before, and now again because this phone had lost the line. */
  again?: boolean;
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

interface NativeClip { raw: ArrayBuffer; reference: AudioBuffer | null; bands: Float32Array[] | null }

/** Zeus's own audio on the context clock. Native clips estimate their start from the media clock. */
interface EchoClip { start: number; rate: number; bands: Float32Array[]; clock?: number[] }

export const nativePreferred = () => loadVoiceToggle("native");

interface StreamSlot {
  text: string;
  decodedPromise: Promise<AudioBuffer | NativeClip> | null;
  times?: { textAt: number; readyAt: number };
}

interface ActiveStreamSession {
  id: string;
  token: number;
  ctx: AudioContext;
  voiceId?: string;
  rate: number;
  signal: AbortSignal;
  native: boolean;
  slots: Map<number, StreamSlot>;
  lanes: Promise<void>[];
  orderedTexts: Map<number, string>;
  finalSeq: number | null;
  /** The rest of the reply did not come. */
  cut?: boolean;
  notify: (() => void) | null;
  opts: {
    monitorMic?: boolean;
    routeReady?: Promise<void>;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (message: string) => void;
    onBlocked?: (fullTextSoFar: string) => void;
    onLevel?: (level: number) => void;
    onChunk?: (chunk: string) => void;
  };
}

// Apply the envelope directly to the private decoded PCM. This makes both
// endpoints exactly silent even when the audio thread starts a source late.
const EDGE_FADE_SEC = 0.012;
export function prepareSpeechBuffer(buffer: AudioBuffer, trimLead: boolean, tailSec = TAIL_SEC) {
  const rate = buffer.sampleRate;
  const first = trimLead ? buffer.getChannelData(0).findIndex(v => Math.abs(v) > 0.003) : 0;
  const offset = Math.max(0, first - Math.round(rate * 0.02));
  let last = -1;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const pcm = buffer.getChannelData(c);
    let i = pcm.length - 1;
    while (i > last && Math.abs(pcm[i]) <= 0.003) i--;
    last = Math.max(last, i);
  }
  const end = last < 0 ? buffer.length : Math.min(buffer.length, last + 1 + Math.round(rate * tailSec));
  const frames = end - offset;
  const fade = Math.min(Math.round(rate * EDGE_FADE_SEC), Math.floor(frames / 2));
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const pcm = buffer.getChannelData(c);
    for (let i = 0; i < fade; i++) {
      // Complementary raised cosines have zero slope at each end.
      const gain = 0.5 - 0.5 * Math.cos(Math.PI * i / Math.max(1, fade - 1));
      pcm[offset + i] *= gain;
      pcm[end - 1 - i] *= gain;
    }
    pcm.fill(0, end);
    for (let i = offset; i < end; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  }
  // Leave headroom for intersample peaks. Never boost quiet sentences.
  if (peak > 0.89) {
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const pcm = buffer.getChannelData(c);
      for (let i = offset; i < pcm.length; i++) pcm[i] *= 0.89 / peak;
    }
  }
  return { offset, frames, fade, sound: last < 0 ? frames : Math.min(end, last + 1) - offset };
}

function underruns(ctx: AudioContext | null) {
  return (ctx as (AudioContext & { playbackStats?: { underrunEvents?: number } }) | null)
    ?.playbackStats?.underrunEvents;
}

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
/** Sample rate from an MPEG Layer III frame, before browser resampling. */
export function mp3Rate(data: ArrayBuffer): number | null {
  const b = new Uint8Array(data);
  for (let i = 0; i + 3 < Math.min(b.length, 8192); i++) {
    if (b[i] !== 255 || (b[i+1] & 0xe6) !== 0xe2) continue;
    const version = (b[i+1] >> 3) & 3;
    const rate = [44100, 48000, 32000][(b[i+2] >> 2) & 3];
    if (version !== 1 && rate && (b[i+2] >> 4) !== 15) {
      return rate / (version === 3 ? 1 : version === 2 ? 2 : 4);
    }
  }
  return null;
}

/** How long the loudspeaker plays while the mic is closed, and the most a call may wait for it to start. */
export const WARM_MS = 250;
export const WARM_LIMIT_MS = 700;
/** Between the inaudible moment and the chime, so iOS sees one end and another begin. */
export const WARM_GAP_MS = 100;

/**
 * An echo this weak means the reply came from the earpiece. In the voice log the loudspeaker read about -8 to +11 dB
 * and the earpiece -27 to -38, also while iOS named the speaker.
 */
export const EARPIECE_ECHO_DB = -22;

/** After the last sound, how long to let its fade and tail finish before the phone's audio is given up. */
export const RELEASE_MS = 300;
/** After a tap got audio ready, how long the call or reply it was for may take to begin. */
const UNUSED_MS = 2000;
/** iOS may never answer a request to wake the audio. After this a reply counts as blocked, and a tap tries again. */
const WAKE_LIMIT_MS = 3000;

/**
 * Empty a media element. iOS counts a page as "playing" for as long as an element that has ever played
 * keeps its sound, even when paused, and then stops other apps when the page comes back.
 */
export function emptyAudio(audio: HTMLAudioElement | null | undefined): void {
  if (!audio) return;
  audio.onplaying = audio.onerror = audio.onended = null;
  try {
    audio.pause();
    audio.srcObject = null;
    audio.removeAttribute("src");
    audio.load();
  } catch { /* nothing left to empty */ }
}

export class ZeusVoicePlayer {
  /** A call is on screen. It keeps the audio between replies; anything else gives it up when it ends. */
  inCall = false;
  /** speak() is waiting for the audio to wake. */
  private starting = false;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Give the phone's audio back once nothing needs it, so opening Zeus never stops another app's sound.
   * Does nothing during a call. Every start and end of playback comes through here.
   */
  private settle(ms = RELEASE_MS): void {
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      this.release();
    }, ms);
  }

  /** Bluetooth and AirPlay play well behind the clock, so the last word needs longer to come out. */
  private settleAfterSpeech(): void {
    this.settle(RELEASE_MS + Math.min(2500, 1000 * (this.ctx?.outputLatency || 0)));
  }

  /** Close everything that holds the phone's audio. The next tap builds it afresh, as after a launch. */
  private release(): boolean {
    if (this.inCall || this.speaking || this.starting || this.warming) return false;
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    if (this.speakerPause) clearTimeout(this.speakerPause);
    this.releaseTimer = this.speakerPause = null;
    const speaker = this.speakerOut?.audio, native = this.native;
    this.moveOnTap = null;
    this.rebuildAudio();
    this.native = null;
    emptyAudio(speaker);
    emptyAudio(native);
    // A type left over from playback would keep the claim, and iOS never lets go while one is set.
    const session = typeof navigator === "undefined" ? undefined
      : (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    this.held = false;
    try { if (session && session.type !== "auto") session.type = "auto"; } catch { /* only a hint */ }
    return true;
  }

  /**
   * The app is going to the background. Outside a call, stop and let go at once: timers may not run again until the
   * user is back, and a reply cut off by leaving must not start again over another app then.
   */
  leaveApp(): void {
    if (this.inCall) return;
    this.stop();
    this.release();
  }

  /** What holds the phone's audio, for the voice log. Looks without creating anything. */
  audioHeld(): string {
    const session = (navigator as Navigator & { audioSession?: { type: string; state?: string } }).audioSession;
    const el = (audio?: HTMLAudioElement | null) => !audio ? "none" : audio.paused ? "paused" : "playing";
    return `context ${this.contextState()}, speaker ${el(this.speakerOut?.audio)}, native ${el(this.native)}, session ${
      session?.type ?? "unsupported"} ${session?.state ?? ""}`.trim() + (this.inCall ? ", in call" : "");
  }

  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  /** Per-session output gain: stays at 1 until stop() ramps it to 0. */
  private bus: GainNode | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  /** Context time at which the last scheduled chunk ends. */
  private endFrame = 0;
  /** Where the last sound of what is queued ends, and whether the whole reply is queued. */
  private soundEndFrame = 0;
  private allQueued = false;
  /** Every word of the reply has been heard; only its closing silence is still playing. */
  inClosingSilence(): boolean {
    return this.speaking && this.route !== "Native" && this.allQueued && !!this.ctx && this.ctx.currentTime * this.ctx.sampleRate >= this.soundEndFrame;
  }
  private lastFade = 0;
  private underrunBaseline?: number;
  private chunkCount = 0;
  /** When each sentence of this reply sounds, in frames of the context clock. */
  private played: Array<{ from: number; to: number }> = [];
  private activeStream: ActiveStreamSession | null = null;
  private levelRaf: number | null = null;
  private abortCtrl: AbortController | null = null;
  private runToken = 0;
  private speaking = false;
  private latestOutputRms = 0;
  private native: HTMLAudioElement | null = null;
  private nativeReference: AudioBuffer | null = null;
  private pcm = false;
  private inputHz: number | null = null;
  private decodedHz = 0;
  private maxGap = 0;
  /** When the sentence being queued arrived as words and when its voice was ready. */
  private incoming: { seq: number; textAt: number; readyAt: number } | null = null;
  /** What the longest silence of a second or more was spent on, for the voice log. */
  private longWait = "";
  private route = "Idle";
  /** Analyse outgoing speech so the software echo filter can recognise it in the mic. */
  trackEcho = false;
  /** Playback diagnostics: how each reply ended. */
  onEvent: ((event: string, detail: string) => void) | null = null;
  private startedAt = 0;
  /** Where the wait before the first word went, in ms from the first sentence. */
  private waits = { speech: 0, server: 0, mic: 0 };
  firstWait() { return `voice ${this.waits.speech} ms (server ${this.waits.server}), mic ${this.waits.mic} ms`; }
  private lastOutputs = "";
  /**
   * iOS sends page audio to the earpiece while an unprocessed mic is open, except audio rendered
   * from a media stream, which stays on the loudspeaker (confirmed on an iPhone, Safari 27.0).
   */
  streamToSpeaker = false;
  private speakerOut: { ctx: AudioContext; node: MediaStreamAudioDestinationNode; audio: HTMLAudioElement } | null = null;
  private speakerOn = false;
  private speakerPause: ReturnType<typeof setTimeout> | null = null;

  private speakerElement(ctx: AudioContext) {
    if (this.speakerOut?.ctx !== ctx) {
      const node = ctx.createMediaStreamDestination(), audio = new Audio();
      audio.srcObject = node.stream;
      // A route change can pause the element mid-reply. Resume it, or fall back rather than go silent.
      audio.addEventListener("pause", () => {
        // Away, iOS may refuse. Giving the element up then would leave the reply on the earpiece: resumeSpeaker tries again.
        if (this.speakerOn) void audio.play().catch(() => { if (typeof document === "undefined" || !document.hidden) this.useDirectOutput("paused"); });
      });
      this.speakerOut = { ctx, node, audio };
    }
    return this.speakerOut!;
  }

  /** Back in the app: start the reply element again if iOS paused it. */
  resumeSpeaker(): void {
    // With talk-over off, or in handset mode, the reply is on the plain media element.
    const plain = this.nativeNow;
    if (plain?.paused && !plain.ended) void plain.play().catch(() => {});
    const audio = this.speakerOut?.audio;
    if (!this.speakerOn || this.speakerPause || !audio?.paused) return;
    void audio.play().catch(() => this.useDirectOutput("paused"));
  }

  private warming: Promise<string> | null = null;

  /**
   * Settle the iPhone on the loudspeaker. Call it only while the mic is closed.
   *
   * The first mic a page opens moves iOS to the earpiece, and it stays there until something has played after that
   * mic closed. So this runs twice in a call: before the mic opens, with the chime as `sound`, and again while Zeus
   * thinks about the first turn, so the first reply is loud too.
   *
   * The first thing played may itself still come from the earpiece (18.6, the chime). So with a `sound`, an inaudible
   * moment plays and stops first, and the sound follows as the second.
   *
   * `beforeReply` allows it while a reply is being fetched. The caller must hold that reply's mic until this is done.
   *
   * `micOpen` plays as a reply does, for the rehearsal in micRehearsal.ts: a session set to playback would cut its mic.
   *
   * Plays through the reply element: `sound`, which returns how many ms it needs, or else an inaudible moment.
   * Null when there is nothing to do. Never rejects, and gives up after WARM_LIMIT_MS if the element will not start.
   */
  warmSpeaker(sound?: (out: AudioNode, ctx: AudioContext) => Promise<number>, beforeReply = false, micOpen = false): Promise<string> | null {
    if (!this.streamToSpeaker || this.speakerOn || (this.speaking && !beforeReply)) return null;
    return this.warming ??= this.playWarmup(sound, beforeReply, micOpen).finally(() => { this.warming = null; this.settle(); });
  }

  private async playWarmup(sound?: (out: AudioNode, ctx: AudioContext) => Promise<number>, beforeReply = false, micOpen = false): Promise<string> {
    const began = performance.now();
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    const before = session?.type;
    let tone: OscillatorNode | null = null, level: GainNode | null = null, audio: HTMLAudioElement | null = null;
    let result = "timed out";
    try {
      const ctx = this.ensureContext();
      if (!ctx) return "no audio";
      try { if (session && !micOpen) session.type = "playback"; } catch { /* only a hint */ }
      const out = this.speakerElement(ctx);
      audio = out.audio;
      tone = ctx.createOscillator();
      level = ctx.createGain();
      tone.frequency.value = 60;
      level.gain.value = 0.0004;
      tone.connect(level).connect(out.node);
      tone.start();
      const start = () => Promise.race([
        Promise.all([out.audio.play(), ctx.state === "running" ? null : ctx.resume()]).then(() => "", (e) =>
          "refused " + (e instanceof Error ? e.name : "")),
        pause(WARM_LIMIT_MS).then(() => "timed out"),
      ]);
      let failed = await start();
      if (!failed && sound) {
        await pause(WARM_MS);
        audio.pause();
        await pause(WARM_GAP_MS);
        failed = await start();
      }
      if (failed) result = failed;
      else {
        await pause(Math.max(WARM_MS, (await sound?.(out.node, ctx)) ?? 0));
        result = "ready";
      }
    } catch (e) {
      result = "failed " + (e instanceof Error ? e.name : "");
    } finally {
      try { tone?.stop(); } catch { /* never started */ }
      tone?.disconnect();
      level?.disconnect();
      if (!this.speaking || (beforeReply && !this.speakerOn)) audio?.pause();
      try { if (!this.held && session && before && session.type === "playback") session.type = before; } catch { /* only a hint */ }
    }
    return `${result} in ${Math.round(performance.now() - began)} ms`;
  }

  /** Loudspeaker and earpiece echo differ by some 25 dB: never carry one over to the other. */
  private speakerPath(loud: boolean) {
    if (this.echoIsLoud !== null && this.echoIsLoud !== loud) this.echoPaths.web.reset();
    this.echoIsLoud = loud;
  }
  private echoIsLoud: boolean | null = null;

  /** The element runs slightly behind the context. Closing the mic too soon would clip the last word. */
  private speakerTail() {
    return this.speakerOn ? new Promise<void>(resolve => setTimeout(resolve, 180)) : Promise.resolve();
  }

  private useDirectOutput(reason: string) {
    if (!this.speakerOn || !this.ctx || !this.analyser) return;
    this.speakerOn = false;
    this.analyser.disconnect();
    this.analyser.connect(this.ctx.destination);
    if (reason) this.speakerPath(false);
    if (reason) this.onEvent?.("output", "media stream " + reason + ", using direct output");
  }

  /** Call once the mic is live, just before the first sentence. */
  private async startSpeaker(token: number, monitorMic?: boolean) {
    const ctx = this.ctx, analyser = this.analyser;
    if (!this.streamToSpeaker || !monitorMic || !ctx || !analyser || this.runToken !== token) return;
    if (this.speakerPause) clearTimeout(this.speakerPause);
    this.speakerPause = null;
    try {
      const { node, audio } = this.speakerElement(ctx);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([audio.play(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timeout")), 1000); })]);
      } finally { clearTimeout(timer); }
      if (this.runToken !== token) { if (!this.speaking) audio.pause(); return; }
      analyser.disconnect();
      analyser.connect(node);
      this.speakerOn = true;
      this.speakerPath(true);
    } catch (e) {
      this.speakerOut?.audio.pause();
      this.speakerPath(false);
      this.onEvent?.("output", "media stream refused " + (e instanceof Error ? e.name : "") + ", using direct output");
    }
  }

  /** The output iOS would only move the reply to during a tap, until one comes. */
  private moveOnTap: string | null = null;
  /** True while a tap is needed to get the reply off the earpiece. */
  onEarpiece: ((needsTap: boolean) => void) | null = null;

  private offerMove(id: string | null) {
    this.moveOnTap = id;
    this.onEarpiece?.(!!id);
  }

  /** The speaker to move to, from the last route check. Null with headphones or a car, or when iOS names none. */
  private phoneSpeaker: string | null = null;
  /** The echo said earpiece while iOS said otherwise. */
  private soundsQuiet = false;

  /** The devices changed, so the refused choice may be wrong now. The next reply looks again. */
  forgetMove() {
    this.phoneSpeaker = null;
    this.soundsQuiet = false;
    this.offerMove(null);
  }

  /**
   * What the talk-over mic measured of a reply. iOS can name the speaker while it plays on the earpiece, so the
   * echo is the better witness. Only a tap can move the reply then.
   */
  noteEcho(db: number | null): void {
    if (db === null || !this.streamToSpeaker || this.route === "Native") return;
    if (db > EARPIECE_ECHO_DB) {
      if (this.soundsQuiet) { this.soundsQuiet = false; this.offerMove(null); }
      return;
    }
    const audio = this.speakerOut?.audio as (HTMLAudioElement & { sinkId?: string; setSinkId?: unknown }) | undefined;
    const id = this.phoneSpeaker;
    // Once the speaker was chosen there is nothing further to offer.
    if (this.soundsQuiet || id === null || !audio?.setSinkId || audio.sinkId === id) return;
    this.soundsQuiet = true;
    this.offerMove(id);
    this.onEvent?.("route", `echo ${db} dB sounds like the earpiece / tap offered`);
  }

  /**
   * Make the move iOS refused. Call it straight from a tap, with nothing awaited before it.
   * Resolves with whether the phone accepted. Never rejects.
   */
  moveToSpeaker(): Promise<boolean> | null {
    const id = this.moveOnTap;
    const audio = this.speakerOut?.audio as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | undefined;
    if (id === null || !this.streamToSpeaker || !audio?.setSinkId) return null;
    this.moveOnTap = null;
    const to = id ? "speaker" : "system";
    return audio.setSinkId(id).then(() => {
      this.onEvent?.("route", "tap / moved to " + to);
      this.soundsQuiet = false;
      // A different speaker has a different echo.
      this.resetEcho();
      this.offerMove(null);
      return true;
    }, (e) => {
      this.onEvent?.("route", "tap / move refused " + (e instanceof Error ? e.name : ""));
      // Any other refusal would only come back after every tap.
      if (!(e instanceof Error && e.name === "NotAllowedError")) this.soundsQuiet = false;
      this.offerMove(e instanceof Error && e.name === "NotAllowedError" ? id : null);
      return false;
    });
  }

  /** Report where a loudspeaker reply is really going, and move it if iOS picked the earpiece. */
  async checkRoute() {
    if (!this.speakerOn || !this.speakerOut) return;
    const audio = this.speakerOut.audio as HTMLAudioElement & { sinkId?: string; setSinkId?: (id: string) => Promise<void> };
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    try {
      const { kind, external, speakerId } = await currentOutput();
      let action = "";
      const wanted = !external && kind === "earpiece" && speakerId ? speakerId : external ? "" : null;
      let refused = false;
      if (wanted !== null && audio.setSinkId && (audio.sinkId ?? "") !== wanted) {
        action = await audio.setSinkId(wanted).then(() => " / moved to " + (wanted ? "speaker" : "system"),
          (e) => {
            refused = e instanceof Error && e.name === "NotAllowedError";
            return " / move refused " + (e instanceof Error ? e.name : "");
          });
      }
      this.phoneSpeaker = external ? null : speakerId;
      if (external) this.soundsQuiet = false;
      // iOS saying "speaker" does not take back what the echo showed.
      if (refused || !this.soundsQuiet) this.offerMove(refused ? wanted : null);
      this.onEvent?.("route", `system ${kind}${external ? " / headphones" : ""} / session ${session?.type ?? "unsupported"} / context ${this.ctx?.sampleRate}${action}`);
    } catch { /* diagnostics only */ }
  }

  /** Let the element play out its own buffer, then release it so listening gets a clean session. */
  private stopSpeaker() {
    if (!this.speakerOn || this.speakerPause) return;
    this.speakerPause = setTimeout(() => {
      this.speakerPause = null;
      this.useDirectOutput("");
      this.speakerOut?.audio.pause();
    }, 200);
  }

  private report(event: string) {
    this.onEvent?.(event, `after ${((performance.now() - this.startedAt) / 1000).toFixed(1)}s / ${this.diagnostics()}`);
  }

  private echoClips: EchoClip[] = [];
  private echoSettledAt = 0;
  private echoPaths = { native: new EchoPath(), web: new EchoPath() };

  /** Forget the learned echo after the audio route changes. */
  resetEcho() {
    // In place, so a mic that is already open follows the change.
    this.echoPaths.native.reset();
    this.echoPaths.web.reset();
  }

  echoReference(): EchoReference {
    return {
      path: this.route === "Native" ? this.echoPaths.native : this.echoPaths.web,
      settling: (time) => time < this.echoSettledAt,
      at: (time) => {
        this.syncNativeClock();
        let found: Float32Array | null = null;
        for (const clip of this.echoClips) {
          const bands = clip.bands[Math.round((time - clip.start) * clip.rate / hopFor(clip.rate)) - 1];
          if (!bands) continue;
          found = found ? found.map((v, i) => Math.max(v, bands[i])) : bands;
        }
        return found;
      },
    };
  }

  /** The media element has its own start latency. The median offset is steady to a few ms. */
  private syncNativeClock() {
    const clip = this.echoClips.at(-1), audio = this.native, ctx = this.ctx;
    if (!clip?.clock || !audio || !ctx || audio.paused || audio.currentTime < 0.03) return;
    clip.clock.push(ctx.currentTime - audio.currentTime);
    if (clip.clock.length > 41) clip.clock.shift();
    clip.start = [...clip.clock].sort((a, b) => a - b)[clip.clock.length >> 1];
    // Echo of audio placed by the rough estimate must die away before judging.
    if (clip.clock.length === 6) this.echoSettledAt = ctx.currentTime + 0.35;
  }

  /** Where in the reply playback is now, for the voice log: a false stop is one that follows a gap or sits in a pause. */
  place(): string {
    const ctx = this.ctx;
    if (!ctx || !this.played.length) return "";
    const now = ctx.currentTime * ctx.sampleRate, sec = (frames: number) => (frames / ctx.sampleRate).toFixed(1);
    const i = this.played.findLastIndex(s => s.from <= now);
    if (i < 0) return "before the first sentence";
    const { from, to } = this.played[i], gap = i ? Math.max(0, from - this.played[i - 1].to) : 0;
    return `sentence ${i + 1}, ${sec(now - from)} of ${sec(to - from)} s` + (now > to ? ", waiting for the next" : "") +
      (gap ? `, ${sec(gap)} s gap before it` : "");
  }

  diagnostics() {
    const rate = this.inputHz ? this.inputHz + " Hz" : "unknown";
    if (this.route === "Native") return "Native MP3 " + rate + " / system output / max gap " + this.maxGap + " ms" + this.longWait;
    const count = underruns(this.ctx);
    const glitches = count == null || this.underrunBaseline == null ? "unavailable" : count - this.underrunBaseline;
    return this.route + (this.speakerOn ? " loudspeaker" : "") + (this.pcm ? " PCM " : " MP3 ") + rate + " / decoded " + (this.decodedHz || "-") +
      " / context " + (this.ctx?.sampleRate ?? "-") + " Hz / chunks " + this.chunkCount + " / max gap " + this.maxGap + " ms / underruns " + glitches + this.longWait;
  }

  async selectOutput(mode: OutputMode, native: boolean) {
    const output = native ? (this.native ??= new Audio()) : this.ensureContext();
    const sink = output as Parameters<typeof selectVoiceOutput>[1];
    const before = sink?.sinkId ?? "";
    const result = await selectVoiceOutput(mode, sink, (summary) => {
      if (summary !== this.lastOutputs) this.onEvent?.("output", summary);
      this.lastOutputs = summary;
    });
    // A different speaker has a different echo.
    if ((sink?.sinkId ?? "") !== before) this.resetEcho();
    return result;
  }

  primeNative() {
    if (this.speaking || (this.native && !this.native.paused)) return;
    const audio = this.native ??= new Audio();
    // Unlock the same HTML media element on the initiating phone tap.
    audio.src = "data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACAgA==";
    void audio.play().catch(() => {});
  }

  async speakNative(text: string, opts: NonNullable<Parameters<ZeusVoicePlayer["speak"]>[1]>) {
    this.stop();
    const token = this.runToken;
    const audio = this.native ??= new Audio();
    const controller = this.abortCtrl = new AbortController();
    const { signal } = controller;
    this.speaking = true;
    this.startedAt = performance.now();
    this.route = "Native";
    this.inputHz = null;
    let blocked = false;
    try {
      // Native playback still needs the Web Audio mic graph for interruption.
      if (opts.monitorMic) {
        this.ensureContext();
        this.ensureRunning();
      }
      else this.restContext();
      const parts = text.match(/[\s\S]{1,2000}(?:\s|$)|[\s\S]{1,2000}/g) ?? [];
      for (const [i, part] of parts.entries()) {
        if (signal.aborted) return;
        const raw = await api.voiceSpeak(part, { voiceId: opts.voiceId, rate: opts.rate, signal });
        if (signal.aborted) return;
        const clip = await this.prepareNativeClip(raw, opts.monitorMic);
        if (signal.aborted) return;
        if (i === 0 && opts.routeReady) await opts.routeReady;
        if (signal.aborted) return;
        await this.playNativeClip(clip, signal, () => {
          opts.onStart?.();
          opts.onChunk?.(part, i, parts.length);
        });
      }
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof DOMException && e.name === "NotAllowedError") {
        blocked = true;
        opts.onBlocked?.();
      } else opts.onError?.(e instanceof Error ? e.message : "Playback failed");
    } finally {
      if (this.runToken === token) {
        this.report(blocked ? "blocked" : "finished");
        this.speaking = false;
        this.nativeReference = null;
        audio.onplaying = audio.onerror = audio.onended = null;
        if (!opts.monitorMic) this.ensureRunning();
        this.settleAfterSpeech();
        if (!blocked) opts.onEnd?.();
      }
    }
  }

  /**
   * Inspect a copy for echo comparison without routing the native player
   * through a MediaElementSource or changing the playback sample rate.
   */
  private async prepareNativeClip(raw: ArrayBuffer, monitorMic?: boolean): Promise<NativeClip> {
    const reference = monitorMic && this.ctx ? await this.decodeAudio(this.ctx, raw).catch(() => null) : null;
    this.inputHz = mp3Rate(raw);
    return { raw, reference,
      bands: reference && this.trackEcho ? analyseClip(reference.getChannelData(0), reference.sampleRate) : null };
  }

  /** Resolves when the clip ends or playback is stopped. */
  private async playNativeClip(clip: NativeClip, signal: AbortSignal, onAudible: () => void) {
    if (signal.aborted) return;
    const audio = this.native ??= new Audio();
    this.nativeReference = clip.reference;
    const url = URL.createObjectURL(new Blob([clip.raw], { type: "audio/mpeg" }));
    try {
      audio.src = url;
      await new Promise<void>((resolve, reject) => {
        const done = () => resolve();
        signal.addEventListener("abort", done, { once: true });
        audio.onended = done;
        audio.onerror = () => reject(new Error("Native MP3 playback failed"));
        let audible = false;
        audio.onplaying = () => {
          if (signal.aborted || audible) return; // Fires again after a stall.
          audible = true;
          if (clip.bands && clip.reference && this.ctx) {
            this.echoClips = this.echoClips.slice(-2);
            this.echoClips.push({ start: this.ctx.currentTime, rate: clip.reference.sampleRate, bands: clip.bands, clock: [] });
            this.echoSettledAt = Infinity;
          }
          onAudible();
        };
        this.nativeNow = audio;
        const play = () => void audio.play().catch((e) => {
          if (signal.aborted || !this.outOfSight()) return reject(e);
          setTimeout(() => { if (!signal.aborted) play(); }, 400);
        });
        play();
      });
    } finally {
      // A clip that was cut off or has ended must never be started again.
      if (this.nativeNow === audio) {
        this.nativePlayed += audio.currentTime || 0;
        this.nativeNow = null;
      }
      URL.revokeObjectURL(url);
    }
  }

  /** Native counterpart of createChunkQueue: sentences play back to back on one media element. */
  private createNativeQueue(signal: AbortSignal, monitorMic?: boolean) {
    this.route = "Native";
    this.inputHz = null;
    this.maxGap = 0;
    this.incoming = null;
    this.longWait = "";
    /** When the clip before ran out, or 0 before the first one. */
    let ranOut = 0;
    if (monitorMic) this.ensureRunning();
    else this.restContext();
    let last: Promise<void> = Promise.resolve();
    const pending: Promise<void>[] = [];
    return {
      ready: () => pending.length >= 2 ? pending.shift()! : Promise.resolve(),
      drained: () => last,
      add: (clip: NativeClip, onAudible: () => void) => {
        const next = this.incoming;
        last = last.then(async () => {
          await this.playNativeClip(clip, signal, () => {
            if (ranOut) this.noteGap(Math.round(performance.now() - ranOut), ranOut, next);
            onAudible();
          });
          ranOut = performance.now();
        });
        last.catch(() => {});
        pending.push(last);
      },
    };
  }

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
      // Whoever asked may never use it, for example when the call has just closed.
      this.settle(UNUSED_MS);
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

  private audioDead = false;

  /** A new context, for when the old one stays silent whatever it is told. */
  private rebuildAudio(): void {
    this.audioDead = false;
    const old = this.ctx;
    this.speakerOn = false;
    this.speakerOut?.audio.pause();
    this.speakerOut = null;
    this.ctx = null;
    this.analyser = null;
    this.bus = null;
    this.sources.clear();
    this.resetEcho();
    if (old && old.state !== "closed") void old.close().catch(() => {});
  }

  /**
   * Check that sound can come out: the context runs and its clock moves. Wakes it, or replaces it, when not.
   * Says what it had to do, or "" when all was well. Leaves a reply that is playing alone.
   */
  async checkAlive(): Promise<string> {
    const ctx = this.ctx;
    if (!ctx || this.speaking) return "";
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const moves = async () => {
      const from = ctx.currentTime;
      await pause(350);
      return ctx.state === "running" && ctx.currentTime > from;
    };
    if (await moves()) return "";
    const was = ctx.state;
    await Promise.race([ctx.resume().catch(() => {}), pause(500)]);
    if (await moves()) return `woken from ${was}`;
    if (this.ctx !== ctx || this.speaking) return "";
    this.rebuildAudio();
    const fresh = this.ensureContext();
    if (fresh && fresh.state !== "running") await Promise.race([fresh.resume().catch(() => {}), pause(500)]);
    // Without a tap iOS may refuse. The next tap then starts from a clean one again.
    this.audioDead = fresh?.state !== "running";
    return `rebuilt from ${was}, now ${fresh?.state ?? "none"}`;
  }

  private wakeAudio(ctx: AudioContext): Promise<unknown> {
    return Promise.race([ctx.resume().catch(() => {}), new Promise((resolve) => setTimeout(resolve, WAKE_LIMIT_MS))]);
  }

  private returnedAt = -Infinity;
  private gone = false;
  /** The plain element while it has a clip that is still being waited on, and how much it has played before it. */
  private nativeNow: HTMLAudioElement | null = null;
  private nativePlayed = 0;
  /** Holds the "playback" session type for a reply the app was left in. */
  private held = false;

  /** Back in the app: iOS may refuse to wake its audio for a moment. */
  returned() { this.gone = false; this.returnedAt = performance.now(); }
  left() { this.gone = true; }
  /** A new call is opened in sight, whatever the last one was left in. */
  inSight() { this.gone = false; }

  /** In a call that was left, or only just come back to: iOS refusing audio now is not the user's to fix. */
  private outOfSight() {
    return this.inCall && (this.gone || (typeof document !== "undefined" && document.hidden) || performance.now() - this.returnedAt < 8000);
  }

  /**
   * A reply on the plain element needs no context. Told to rest whatever its state says: just back in the app it can
   * still read "suspended" while it is waking, and would then run through the whole reply.
   */
  private restContext() {
    if (this.ctx && this.ctx.state !== "closed") void this.ctx.suspend().catch(() => {});
  }

  /** While a frozen reply is being woken. A reply on the plain element leaves the context resting. */
  wakeReply() {
    if (this.route !== "Native") this.ensureRunning();
    this.resumeSpeaker();
  }

  /** Ask iOS to let a reply carry on out of sight, or give that claim up. Never over a type someone else chose. */
  holdPlayback(on: boolean) {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (!on && !this.held) return;
    try {
      if (on && (session?.type === "auto" || session?.type === "playback")) { session.type = "playback"; this.held = true; }
      if (!on) { this.held = false; if (session?.type === "playback") session.type = "auto"; }
    } catch { /* only a hint */ }
  }

  /**
   * How far the voice has got, read from what is playing it: a stopped element does not advance. Null when no reply
   * is sounding, so that nothing else is mistaken for one.
   */
  voiceClock(): (() => number) | null {
    if (!this.speaking) return null;
    if (this.route === "Native") return this.nativeNow ? () => this.nativePlayed + (this.nativeNow?.currentTime ?? 0) : null;
    const el = this.speakerOn ? this.speakerOut?.audio : null;
    return el ? () => el.currentTime : null;
  }

  /** Wake frozen audio. A lock is not a refusal: keep trying while away, and for a while after. */
  private async awake(ctx: AudioContext, token: number) {
    await this.wakeAudio(ctx);
    while (this.runToken === token && (ctx.state as AudioContextState) !== "running" && this.outOfSight()) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await this.wakeAudio(ctx);
    }
  }

  /** For the voice log. Looks without creating anything. */
  contextState(): string { return this.ctx?.state ?? "none"; }

  /**
   * Resume the AudioContext if iOS WebKit briefly suspended it during an audio-session transition.
   * Only for a call or a reply: waking it at any other time would stop another app's sound.
   */
  ensureRunning(): void {
    if (!this.inCall && !this.speaking) return;
    const ctx = this.ctx;
    if (ctx && ctx.state !== "running" && ctx.state !== "closed") {
      void ctx.resume().catch(() => {});
    }
  }

  /**
   * Live raw TTS playback RMS amplitude (0..1) for acoustic double-talk echo suppression.
   */
  getOutputLevel(): number {
    if (!this.speaking) return 0;
    if (this.route === "Native" && this.nativeReference && this.native && !this.native.paused) {
      const data = this.nativeReference.getChannelData(0);
      const end = Math.min(data.length, Math.floor(this.native.currentTime * this.nativeReference.sampleRate));
      const start = Math.max(0, end - Math.round(this.nativeReference.sampleRate * 0.04));
      let power = 0;
      for (let i = start; i < end; i++) power += data[i] * data[i];
      return Math.sqrt(power / Math.max(1, end - start));
    }
    return this.latestOutputRms;
  }

  /**
   * Call synchronously inside any click/tap handler (opening Voice Mode, tapping orb,
   * tapping Listen) to permanently unlock iOS Safari's Web Audio playback pipeline.
   */
  unlock(): void {
    // The call's circle and mic button come through here, so they too make a move iOS refused without a tap.
    void this.moveToSpeaker();
    this.settle(UNUSED_MS);
    if (nativePreferred()) this.primeNative();
    if (this.audioDead && !this.speaking) this.rebuildAudio();
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.streamToSpeaker && this.speakerOut?.ctx !== ctx) {
      // Later replies start without a tap, so allow this element during one.
      try {
        const { audio } = this.speakerElement(ctx);
        void audio.play().then(() => { if (!this.speaking && !this.warming) audio.pause(); }).catch(() => {});
      } catch { this.speakerOut = null; }
    }
    try {
      // iOS also has "interrupted", after a lock, a phone call or another app.
      if (ctx.state !== "running") {
        void ctx.resume().catch(() => {});
      }
      // Play a 1-sample silent buffer synchronously to unlock iOS WebKit audio hardware
      const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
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
  playEarcon(kind: "listen" | "send" | "end"): void {
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== "running") return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      if (kind === "end") {
        // Two falling notes: the call is over.
        osc.frequency.setValueAtTime(560, now);
        osc.frequency.setValueAtTime(400, now + 0.16);
        gain.gain.setValueAtTime(0.0001, now);
        for (const at of [0, 0.16]) {
          gain.gain.exponentialRampToValueAtTime(0.05, now + at + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.15);
        }
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.33);
        return;
      }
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
    if (this.speaking) this.report("stopped");
    this.runToken += 1;
    this.starting = false;
    this.nativeReference = null;
    this.echoClips = [];
    this.echoSettledAt = 0;
    if (this.native && this.route === "Native") {
      this.native.onplaying = this.native.onerror = this.native.onended = null;
      this.native.pause();
    }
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
    this.stopSpeaker();
    this.settle();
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
    this.endFrame = 0;
    this.lastFade = 0;
    this.chunkCount = 0;
    this.played = [];
    this.underrunBaseline = underruns(ctx);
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
    const header = new DataView(raw);
    const magic = raw.byteLength > 12 ? header.getUint32(0) : 0, compact = magic === 0x5a503136;
    this.pcm = compact || magic === 0x5a50434d;
    if (this.pcm) {
      this.inputHz = header.getUint32(4, true);
      const rate = header.getUint32(8, true);
      if (rate !== ctx.sampleRate || raw.byteLength % (compact ? 2 : 4)) return Promise.reject(Error("Invalid speech PCM"));
      const samples = compact ? Float32Array.from(new Int16Array(raw, 12), v => v / 16384) : new Float32Array(raw, 12);
      const buffer = ctx.createBuffer(1, samples.length, rate);
      buffer.copyToChannel(samples, 0);
      return Promise.resolve(buffer);
    }
    // Copy slice because decodeAudioData detaches the buffer
    this.inputHz = mp3Rate(raw);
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
    let lastUi = -Infinity;
    const pump = (now: number) => {
      if (this.runToken !== token) return;
      analyser.getByteTimeDomainData(bins);
      let sumSq = 0;
      for (let i = 0; i < bins.length; i++) {
        const v = (bins[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / bins.length);
      this.latestOutputRms = rms;
      if (now - lastUi >= 40) {
        onLevel?.(Math.min(1, rms * 3.8));
        lastUi = now;
      }
      this.levelRaf = requestAnimationFrame(pump);
    };
    this.levelRaf = requestAnimationFrame(pump);
  }

  /** Keeps the longest silence of the reply. One of a second or more is split into what it was waiting for. */
  private noteGap(gap: number, ranOut: number, next: ZeusVoicePlayer["incoming"]) {
    if (gap <= this.maxGap) return;
    this.maxGap = gap;
    this.longWait = gap >= 1000 && next ? this.describeWait(gap, ranOut, next) : "";
  }

  /** Splits a silence that began at `ranOut` into waiting for the words, then for their voice, and the rest. */
  private describeWait(gap: number, ranOut: number, next: NonNullable<ZeusVoicePlayer["incoming"]>): string {
    const within = (ms: number, most: number) => Math.min(most, Math.max(0, ms)), s = (ms: number) => (ms / 1000).toFixed(1);
    const words = within(next.textAt - ranOut, gap);
    const voice = within(next.readyAt - Math.max(next.textAt, ranOut), gap - words);
    return ` / longest wait before sentence ${next.seq + 1}: words ${s(words)} s, voice ${s(voice)} s, other ${s(gap - words - voice)} s`;
  }

  /**
   * Queue a chunk directly after the previous one on the context timeline.
   * Resolves when the chunk finishes playing or is stopped.
   */
  private scheduleBuffer(ctx: AudioContext, bus: GainNode, audioBuffer: AudioBuffer, tailSec?: number): Promise<void> {
    return new Promise((resolve) => {
      // Server PCM and the MP3 fallback both match the hardware-selected rate.
      // Accumulate whole frames, never rounded milliseconds or callback times.
      const rate = ctx.sampleRate;
      this.decodedHz = audioBuffer.sampleRate;
      // With a pause chosen for the words, the silence in front goes too: the pause is then exactly that.
      const chunk = prepareSpeechBuffer(audioBuffer, tailSec !== undefined || !this.endFrame || ctx.currentTime * rate >= this.endFrame, tailSec);
      const earliest = Math.ceil(this.safeStartTime(ctx) * rate);
      const start = this.endFrame
        ? Math.max(earliest, this.endFrame - Math.min(this.lastFade, chunk.fade))
        : earliest + Math.round(rate * 0.065);
      const gap = this.endFrame ? Math.round(1000 * (start - this.endFrame) / rate) : 0;
      if (gap > 0) this.noteGap(gap, performance.now() - 1000 * (ctx.currentTime * rate - this.endFrame) / rate, this.incoming);
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(bus);

      source.onended = () => {
        this.sources.delete(source);
        source.disconnect();
        resolve();
      };
      source.start(start / rate, chunk.offset / rate, chunk.frames / rate);
      this.played.push({ from: start, to: start + chunk.frames });
      if (this.trackEcho) {
        this.echoClips = this.echoClips.slice(-3);
        this.echoClips.push({ start: (start - chunk.offset) / rate, rate, bands: analyseClip(audioBuffer.getChannelData(0), rate) });
      }
      this.sources.add(source);
      this.endFrame = start + chunk.frames;
      this.soundEndFrame = start + chunk.sound;
      this.lastFade = chunk.fade;
      this.chunkCount++;
    });
  }

  /**
   * Gapless chunk queue for one playback session. Each chunk is scheduled while its predecessor is
   * still playing (two ahead, so prefetching stays bounded); `onAudible` fires when it is heard.
   */
  private createChunkQueue(ctx: AudioContext, token: number, onLevel?: (level: number) => void) {
    this.route = this.activeStream ? "Stream" : "Web Audio";
    this.maxGap = 0;
    this.incoming = null;
    this.longWait = "";
    this.allQueued = false;
    this.decodedHz = 0;
    const bus = this.openBus(ctx);
    const scheduled: Promise<void>[] = [];
    let lastEnded: Promise<void> = Promise.resolve();
    this.startLevelPump(token, onLevel);
    return {
      ready: () => scheduled.length >= 3 ? scheduled.shift()! : Promise.resolve(),
      drained: () => lastEnded,
      add: (audioBuffer: AudioBuffer, onAudible: () => void, tailSec?: number) => {
        if (this.runToken !== token) return;
        void lastEnded.then(() => {
          if (this.runToken === token) onAudible();
        });
        lastEnded = this.scheduleBuffer(ctx, bus, audioBuffer, tailSec);
        scheduled.push(lastEnded);
      },
    };
  }

  async speak(
    text: string,
    opts?: {
      monitorMic?: boolean;
      routeReady?: Promise<void>;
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

    // Not only "suspended": iOS says "interrupted" after a phone call, Siri or a lock.
    if (ctx.state !== "running") {
      this.starting = true;
      await this.awake(ctx, this.runToken);
    }
    if (this.runToken !== token) return;
    this.starting = false;
    if (ctx.state !== "running") {
      this.settle();
      opts?.onBlocked?.();
      return;
    }

    this.speaking = true;
    this.startedAt = performance.now();
    this.abortCtrl = new AbortController();
    const signal = this.abortCtrl.signal;
    const rate = opts?.rate ?? 1.04;

    let blocked = false;
    let skipped = 0;
    /** Nothing after this could be voiced. */
    let endMissing = false;
    let lastFailure = "Could not play voice audio.";
    const queue = this.createChunkQueue(ctx, token, opts?.onLevel);
    try {
      const PREFETCH_AHEAD = 3;
      const decodedPromises: Array<Promise<AudioBuffer> | undefined> = new Array(chunks.length);

      const enqueue = (idx: number) => {
        if (idx >= chunks.length || decodedPromises[idx]) return;
        const p = api
          .voiceSpeak(chunks[idx], {
            playbackHz: ctx.sampleRate,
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

        // One sentence the voice could not make is left out; the rest of the reply still plays.
        let decoded: AudioBuffer;
        try {
          decoded = await decodedPromises[i]!;
        } catch (err) {
          if (this.runToken !== token || (err instanceof DOMException && err.name === "AbortError")) throw err;
          decodedPromises[i] = undefined;
          skipped += 1;
          endMissing = true;
          lastFailure = err instanceof Error ? err.message : "Could not play voice audio.";
          continue;
        }
        decodedPromises[i] = undefined;
        endMissing = false;
        await queue.ready();
        if (!started && opts?.routeReady) await opts.routeReady;
        if (!started) await this.startSpeaker(token, opts?.monitorMic);
        if (this.runToken !== token) break;

        if ((ctx.state as AudioContextState) !== "running") {
          await this.awake(ctx, this.runToken);
          if (this.runToken !== token) return;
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
      this.allQueued = true;
      await queue.drained();
      await this.speakerTail();
      if (skipped && this.runToken === token) opts?.onError?.(!started ? lastFailure : endMissing ? END_MISSING : PART_MISSING);
    } catch (err) {
      // Let the sentence that is already playing finish before reporting a later one's failure
      await queue.drained();
      if (this.runToken === token && !(err instanceof DOMException && err.name === "AbortError")) {
        opts?.onError?.(err instanceof Error ? err.message : "Could not play voice audio.");
      }
    } finally {
      if (this.runToken === token) {
        this.report(blocked ? "blocked" : "finished");
        this.speaking = false;
        this.stopSpeaker();
        this.settleAfterSpeech();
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
      native?: boolean;
      monitorMic?: boolean;
      routeReady?: Promise<void>;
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
    this.startedAt = performance.now();
    this.abortCtrl = new AbortController();
    const session: ActiveStreamSession = {
      id: streamId,
      token,
      ctx,
      voiceId: opts?.voiceId,
      rate: opts?.rate ?? 1.04,
      signal: this.abortCtrl.signal,
      native: !!opts?.native,
      slots: new Map(),
      lanes: Array.from({ length: 3 }, () => Promise.resolve()),
      orderedTexts: new Map(),
      finalSeq: null,
      notify: null,
      opts: {
        monitorMic: opts?.monitorMic,
        routeReady: opts?.routeReady,
        onStart: opts?.onStart,
        onEnd: opts?.onEnd,
        onError: opts?.onError,
        onBlocked: opts?.onBlocked,
        onLevel: opts?.onLevel,
        onChunk: opts?.onChunk,
      },
    };
    this.activeStream = session;
    this.waits = { speech: 0, server: 0, mic: 0 };
    void opts?.routeReady?.then(() => {
      if (this.activeStream === session) this.waits.mic = Math.round(performance.now() - this.startedAt);
    });
    void this.runStreamConsumer(session);
    return true;
  }

  /** Ends a reply whose last sentences will not come any more. What is already here is still played. */
  endStream(streamId: string): void {
    const session = this.activeStream;
    if (!session || session.id !== streamId || session.finalSeq !== null) return;
    session.finalSeq = Math.max(-1, ...session.orderedTexts.keys());
    session.cut = true;
    const wake = session.notify;
    session.notify = null;
    wake?.();
  }

  pushStreamSentence(streamId: string, seq: number, text: string, isFinal: boolean): void {
    const session = this.activeStream;
    if (!session || session.id !== streamId || this.runToken !== session.token) return;

    const clean = text.trim();
    if (clean && !session.slots.has(seq) && !session.orderedTexts.has(seq)) {
      session.orderedTexts.set(seq, clean);
      // A model can flush an entire reply at once. Bound concurrent downloads
      // and decodes instead of starving the audio thread on a long reply.
      const times = { textAt: performance.now(), readyAt: 0 };
      const lane = Math.abs(seq) % session.lanes.length;
      const decodedPromise = session.lanes[lane].then(async () => {
        session.signal.throwIfAborted();
        const buf = await api.voiceSpeak(clean, {
          playbackHz: session.native ? undefined : session.ctx.sampleRate,
          voiceId: session.voiceId, rate: session.rate, signal: session.signal,
          onServerMs: (ms) => { if (seq === 0) this.waits.server = ms; },
        });
        session.signal.throwIfAborted();
        if (seq === 0) this.waits.speech = Math.round(performance.now() - this.startedAt);
        const audio = await (session.native ? this.prepareNativeClip(buf, session.opts.monitorMic) : this.decodeAudio(session.ctx, buf));
        // Ready to play: "voice" is the whole way here from the words, waiting its turn and decoding included.
        times.readyAt = performance.now();
        return audio;
      });
      session.lanes[lane] = decodedPromise.then(() => {}, () => {});
      session.slots.set(seq, { text: clean, decodedPromise, times });
    } else if (!session.slots.has(seq) && !session.orderedTexts.has(seq)) {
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
    let skipped = 0;
    /** Nothing after this could be voiced. */
    let endMissing = false;
    let lastFailure = "Could not play voice audio.";
    const queue = session.native ? this.createNativeQueue(session.signal, opts.monitorMic)
      : this.createChunkQueue(ctx, token, opts.onLevel);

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

        // One sentence the voice could not make (or made empty) is left out; the rest of the reply still plays.
        let decoded: AudioBuffer | NativeClip;
        try {
          decoded = await slot.decodedPromise;
        } catch (err) {
          if (this.runToken !== token || this.activeStream !== session || (err instanceof DOMException && err.name === "AbortError")) throw err;
          skipped += 1;
          endMissing = true;
          lastFailure = err instanceof Error ? err.message : "Could not play voice audio.";
          continue;
        }
        endMissing = false;
        await queue.ready();
        if (!started && opts.routeReady) await opts.routeReady;
        if (!started && !session.native) await this.startSpeaker(token, opts.monitorMic);
        if (this.runToken !== token || this.activeStream !== session) break;

        if (!session.native && (ctx.state as AudioContextState) !== "running") {
          await this.awake(ctx, this.runToken);
          if (this.runToken !== token) return;
        }
        if (!session.native && (ctx.state as AudioContextState) !== "running") {
          blocked = true;
          opts.onBlocked?.(getOrderedFullText());
          return;
        }

        if (!started) {
          started = true;
          opts.onStart?.();
        }
        // The queue and the decoded slot are both native or both Web Audio for the whole session.
        // Only a piece with words already waiting behind it gets the shorter pause that fits its own words.
        const more = [...session.slots].some(([seq, later]) => seq >= nextSeq && later.text);
        this.incoming = slot.times ? { seq: nextSeq - 1, ...slot.times } : null;
        (queue.add as (audio: unknown, onAudible: () => void, tailSec?: number) => void)(decoded, () => opts.onChunk?.(slot.text), tailFor(slot.text, more));

        if (session.finalSeq !== null && nextSeq > session.finalSeq) {
          break;
        }
      }
      if (this.runToken === token) this.allQueued = true;
      await queue.drained();
      await this.speakerTail();
      if ((skipped || (started && session.cut)) && this.runToken === token) opts.onError?.(!started ? lastFailure : endMissing || session.cut ? END_MISSING : PART_MISSING);
    } catch (err) {
      await queue.drained().catch(() => {});
      if (this.runToken === token && session.native && err instanceof DOMException && err.name === "NotAllowedError") {
        blocked = true;
        opts.onBlocked?.(getOrderedFullText());
      } else if (this.runToken === token && !(err instanceof DOMException && err.name === "AbortError")) {
        opts.onError?.(err instanceof Error ? err.message : "Could not play voice audio.");
      }
    } finally {
      if (this.runToken === token) {
        this.report(blocked ? "blocked" : "finished");
        if (this.activeStream === session) {
          this.activeStream = null;
        }
        this.speaking = false;
        if (session.native && !opts.monitorMic) this.ensureRunning();
        this.stopSpeaker();
        this.settleAfterSpeech();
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
