/**
 * The sound that says a call is ready. It plays once per call, the moment the mic opens, and nothing waits for it.
 *
 * It goes straight to the output, never through the reply path, so it cannot change the speaker or car routing and
 * the talk-over echo filter never learns from it. That mic is closed while listening anyway.
 *
 * The sound itself is the user's own file, `.duet-data/sounds/call-start.mp3`. Without one the short listening tone stays.
 */
export const CHIME_SECONDS = 0.8;
/** Speech-loud as recorded, so this leaves it well under Zeus's voice. */
export const CHIME_LEVEL = 0.4;
const FADE_FROM = 0.5;
/** The longest a recogniser takes to report what it made of the sound. */
const HEARD_WITHIN_MS = 2500;

const SOUND_WORDS = /^(?:[\s.,!?[\]()*♪♫-]|\b(?:a?ding|dong|bing|bong|ping|pong|boop|beep|bell|gong|chimes?|music)\b)+$/i;

type Ctx = Pick<AudioContext, "state" | "currentTime" | "destination" | "createGain" | "createBufferSource" | "resume">;

export class CallChime {
  private sound: AudioBuffer | null = null;
  private loading: Promise<void> | null = null;
  private armed = false;
  private playing: { gain: GainNode; source: AudioBufferSourceNode; ctx: Ctx } | null = null;
  private playedAt = -Infinity;

  constructor(private fetchSound: () => Promise<AudioBuffer | null>, private now = () => performance.now()) {}

  /** Called ahead of any call, so the sound never has to be waited for. */
  load(): Promise<void> {
    if (this.sound) return Promise.resolve();
    return this.loading ??= this.fetchSound().then((s) => { this.sound = s; }, () => {}).finally(() => { this.loading = null; });
  }

  /** A call is opening. False means there is no sound to play, so the caller keeps its own tone. */
  arm(): boolean {
    this.stop();
    this.armed = this.sound !== null;
    if (!this.armed) void this.load();
    return this.armed;
  }

  /** The mic is open. Plays the first time in each call; true when it did. */
  ready(ctx: Ctx | null): boolean {
    if (!this.armed) return false;
    this.armed = false;
    // Never queue it for later: a chime over the user's first words is worse than none.
    if (!ctx || !this.sound || ctx.state !== "running") return false;
    try {
      const at = ctx.currentTime;
      const gain = ctx.createGain();
      const source = ctx.createBufferSource();
      gain.gain.setValueAtTime(CHIME_LEVEL, at);
      gain.gain.setValueAtTime(CHIME_LEVEL, at + FADE_FROM);
      gain.gain.linearRampToValueAtTime(0, at + CHIME_SECONDS);
      source.buffer = this.sound;
      source.connect(gain);
      gain.connect(ctx.destination);
      const playing = { gain, source, ctx };
      source.onended = () => {
        gain.disconnect();
        if (this.playing === playing) this.playing = null;
      };
      source.start(at);
      source.stop(at + CHIME_SECONDS);
      this.playing = playing;
      this.playedAt = this.now();
      return true;
    } catch {
      return false;
    }
  }

  /** True when all the recogniser has is its guess at the chime. Real words that follow still count. */
  heardAsWords(text: string): boolean {
    return this.now() - this.playedAt < HEARD_WITHIN_MS && SOUND_WORDS.test(text);
  }

  /** The user is talking, or the call ended: get out of the way. */
  stop(): void {
    this.armed = false;
    const p = this.playing;
    this.playing = null;
    if (!p) return;
    try {
      const at = p.ctx.currentTime;
      p.gain.gain.cancelScheduledValues(at);
      p.gain.gain.setTargetAtTime(0, at, 0.02);
      p.source.stop(at + 0.12);
    } catch { /* already over */ }
  }
}

export const callChime = new CallChime(async () => {
  const res = await fetch("/api/voice/start-sound");
  if (res.status !== 200) return null;
  // An offline context decodes without waking the phone's audio.
  return new OfflineAudioContext(2, 1, 48000).decodeAudioData(await res.arrayBuffer());
});
