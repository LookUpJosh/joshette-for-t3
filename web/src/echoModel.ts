/**
 * Talk-over detection without platform echo cancellation (needed on iOS, where an echo-cancelled
 * mic makes all playback crackle: https://bugs.webkit.org/show_bug.cgi?id=326286).
 *
 * Zeus knows exactly what it is playing, so the echo's spectrum is predictable. The model learns
 * the speaker-to-mic delay and the echo gain of each frequency band, then counts only energy the
 * reply cannot explain. Speech is sparse, so a second voice stands out in some bands even when the
 * loudspeaker is louder overall. Overall loudness alone cannot tell the two apart.
 */
/**
 * Samples per hop. Headsets and cars can run the page at 24 or 16 kHz. Everything below counts hops, so a hop
 * must last about as long at every rate (8 to 12 ms), or talk-over would take seconds to become ready.
 */
export const hopFor = (rate: number) => rate >= 32000 ? 512 : rate >= 20000 ? 256 : 128;
const BANDS = 18;
const LOW_HZ = 300;
const HIGH_HZ = 3800;
const FLOOR = 1e-10;

function tables(size: number) {
  return {
    hann: Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size)),
    cos: Float32Array.from({ length: size / 2 }, (_, i) => Math.cos(2 * Math.PI * i / size)),
    sin: Float32Array.from({ length: size / 2 }, (_, i) => Math.sin(2 * Math.PI * i / size)),
    reversed: Uint16Array.from({ length: size }, (_, i) => {
      let r = 0;
      for (let b = 1; b < size; b <<= 1) r = (r << 1) | (i & b ? 1 : 0);
      return r;
    }),
    re: new Float32Array(size), im: new Float32Array(size),
  };
}
const bySize = new Map<number, ReturnType<typeof tables>>();

/** Mean power in log-spaced speech bands for the two-hop frame starting at `offset`. */
export function bandPowers(pcm: Float32Array, offset: number, rate: number): Float32Array {
  const FFT = hopFor(rate) * 2;
  let table = bySize.get(FFT);
  if (!table) bySize.set(FFT, table = tables(FFT));
  const { hann, cos, sin, reversed, re, im } = table;
  for (let i = 0; i < FFT; i++) {
    re[reversed[i]] = (pcm[offset + i] ?? 0) * hann[i];
    im[i] = 0;
  }
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1, step = FFT / size;
    for (let i = 0; i < FFT; i += size) {
      for (let j = 0; j < half; j++) {
        const c = cos[j * step], s = sin[j * step], k = i + j, m = k + half;
        const x = re[m] * c + im[m] * s, y = im[m] * c - re[m] * s;
        re[m] = re[k] - x; im[m] = im[k] - y;
        re[k] += x; im[k] += y;
      }
    }
  }
  const out = new Float32Array(BANDS);
  const ratio = HIGH_HZ / LOW_HZ;
  for (let b = 0; b < BANDS; b++) {
    const from = Math.round(LOW_HZ * ratio ** (b / BANDS) * FFT / rate);
    const to = Math.max(from + 1, Math.round(LOW_HZ * ratio ** ((b + 1) / BANDS) * FFT / rate));
    let sum = 0;
    for (let k = from; k < to; k++) sum += re[k] * re[k] + im[k] * im[k];
    out[b] = sum / (to - from) / (FFT * FFT / 16) + FLOOR;
  }
  return out;
}

/** Band powers of a whole clip, one entry per hop. Entry i covers the frame ending at (i + 1) hops. */
export function analyseClip(pcm: Float32Array, rate: number): Float32Array[] {
  const out: Float32Array[] = [], hop = hopFor(rate);
  for (let end = hop; end - hop < pcm.length; end += hop) out.push(bandPowers(pcm, end - hop * 2, rate));
  return out;
}

/** What the loudspeaker was playing at a time on the mic's clock (seconds), or null for silence. */
export type ReferenceAt = (time: number) => Float32Array | null;

const db = (power: number) => 10 * Math.log10(power);
/** Hops, about 430 ms at every rate. */
const maxLagFor = (rate: number) => Math.round(0.43 * rate / hopFor(rate));
/** Swept against real speech over simulated phone echo; see scripts/echo-model.test.mjs. */
const TUNE = { learn: 0.06, margin: 5, bands: 4, over: 14, decay: 0.12, need: 160, boost: 2 };
/** Below this spread (dB) across bands, a rise is a volume change. */
const SPREAD = 3.5;
/** Hops of echo to learn from before a new path can interrupt, about 1.5 s. */
const WARM = 140;
/** Hops of Zeus's own speech to recalibrate on in every reply, about 0.75 s: volume and output change between replies. */
const ARM = 70;
const HISTORY = 190; // hops, 1.5 to 2.2 s

/** Learned echo path. Keep one per output path so later replies start calibrated. */
export class EchoPath {
  lag: number | null = null;
  gain = new Float32Array(BANDS).fill(-6);
  noise = new Float32Array(BANDS).fill(1e-7);
  heard = 0;

  /** Start over in place, so a detector already using this path follows a change of loudspeaker. */
  reset() {
    this.lag = null;
    this.heard = 0;
    this.gain.fill(-6);
    this.noise.fill(1e-7);
  }
}

export interface TalkFrame { triggered: boolean; speechMs: number; excessBands: number }

export class SpectralTalkDetector {
  private readonly refs: Float32Array[] = [];
  private readonly mics: Float32Array[] = [];
  private readonly refDb: Float32Array[] = [];
  private readonly micDb: Float32Array[] = [];
  private readonly tail = new Float32Array(BANDS).fill(FLOOR);
  private speechMs = 0;
  private frames = 0;
  private candidate = -1;
  private candidateHits = 0;
  private done = false;
  /** Frames since the mic opened: silence before Zeus speaks, and all. Used to measure this room now. */
  private quiet: Float32Array[] = [];
  private opening: Float32Array[] = [];
  private audible = 0;
  private maxLag = 40;
  private hopMs = 10.7;
  private peakMs = 0;
  private wasReady = false;

  private readonly path: EchoPath;

  constructor(path = new EchoPath()) { this.path = path; }

  /** Best delay by correlating level changes in every band. Null when the echo is not audible. */
  private findLag(): number | null {
    const MAX_LAG = this.maxLag, span = this.refs.length - MAX_LAG, n = Math.floor(span / 2);
    if (span < 60) return null;
    let best = 0.35, lag: number | null = null;
    for (let l = 0; l <= MAX_LAG; l++) {
      let score = 0, used = 0;
      for (let b = 1; b < BANDS; b += 2) {
        let x = 0, y = 0, xx = 0, yy = 0, xy = 0;
        for (let i = 0; i < n * 2; i += 2) {
          const a = this.refDb[MAX_LAG + i - l][b], m = this.micDb[MAX_LAG + i][b];
          x += a; y += m; xx += a * a; yy += m * m; xy += a * m;
        }
        const vx = xx - x * x / n, vy = yy - y * y / n;
        if (vx < 20 * n || vy <= 0) continue;
        used++;
        score += (xy - x * y / n) / Math.sqrt(vx * vy);
      }
      if (used > 3 && score / used > best) { best = score / used; lag = l; }
    }
    return lag;
  }

  /** `block` is the last two hops, ending at `time`. `hold` pauses judgement while the reference clock settles. */
  process(block: Float32Array, rate: number, time: number, referenceAt: ReferenceAt, hold = false): TalkFrame {
    const dt = hopFor(rate) / rate * 1000;
    this.maxLag = maxLagFor(rate);
    this.hopMs = dt;
    const mic = bandPowers(block, 0, rate);
    const ref = referenceAt(time) ?? new Float32Array(BANDS).fill(FLOOR);
    this.refs.push(ref);
    this.mics.push(mic);
    this.refDb.push(ref.map(v => Math.max(-75, db(v))));
    this.micDb.push(mic.map(v => Math.max(-85, db(v))));
    if (this.refs.length > HISTORY) for (const list of [this.refs, this.mics, this.refDb, this.micDb]) list.shift();
    const p = this.path;
    this.frames++;

    if (this.frames % 24 === 0 && this.speechMs === 0) {
      const lag = this.findLag();
      if (lag !== null) {
        this.candidateHits = Math.abs(lag - this.candidate) <= 1 ? this.candidateHits + 1 : 1;
        this.candidate = lag;
        // Confirm twice before moving an established delay; one noisy window must not break it.
        if (p.lag === null || (this.candidateHits >= 2 && Math.abs(lag - p.lag) > 1)) {
          p.lag = lag;
          p.heard = 0;
          this.relearn();
        }
      }
    }

    // Echo spectrum now: the delayed reference, tolerant of small timing error, plus room decay.
    const decay = Math.exp(-dt / 38);
    const last = this.refs.length - 1;
    // Until the delay is known, assume the loudest thing recently played could be the echo.
    const from = p.lag === null ? 0 : Math.max(0, p.lag - 2), to = p.lag === null ? this.maxLag : p.lag + 2;
    for (let b = 0; b < BANDS; b++) {
      let now = FLOOR;
      for (let l = from; l <= to && l <= last; l++) now = Math.max(now, this.refs[last - l][b]);
      this.tail[b] = Math.max(now, this.tail[b] * decay);
    }

    let excess = 0, active = 0, over = 0;
    for (let b = 0; b < BANDS; b++) if (this.tail[b] > 1e-6) active++;
    const playing = active >= 4;
    // The room can be louder than in the last reply. A remembered noise floor would then sound like
    // a voice for ever, so measure it on every opening and judge nothing until Zeus is being heard.
    const armed = this.audible >= ARM;
    if (!armed) {
      if (this.frames > 4) {
        this.opening.push(mic);
        if (!playing) this.quiet.push(mic);
      }
      if (playing) this.audible++;
      const enough = this.quiet.length >= 8, sample = enough ? this.quiet : this.opening;
      if (sample.length > 120) sample.shift();
      if (sample.length) for (let b = 0; b < BANDS; b++) {
        const sorted = sample.map(f => f[b]).sort((x, y) => x - y);
        p.noise[b] = sorted[Math.floor(sorted.length * (enough ? 0.5 : 0.15))];
      }
    }
    const learned = armed && p.heard > WARM;
    for (let b = 0; b < BANDS; b++) {
      const m = db(mic[b]);
      const echo = this.tail[b] * 10 ** ((p.gain[b] + TUNE.margin) / 10);
      const limit = echo + p.noise[b] * 12 + 2e-8;
      const above = m - db(limit);
      if (above > 0) { excess++; over += Math.min(12, above); }
    }
    // Turning the volume up lifts every playing band alike. A voice lifts some far more than others.
    const rise: number[] = [];
    for (let b = 0; b < BANDS; b++) if (this.tail[b] > 1e-6) rise.push(db(mic[b]) - db(this.tail[b]) - p.gain[b]);
    const mean = rise.reduce((a, v) => a + v, 0) / Math.max(1, rise.length);
    const spread = Math.sqrt(rise.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, rise.length));
    const louder = learned && rise.length >= 9 && mean > 0 && spread < SPREAD;
    if (louder) for (let b = 0; b < BANDS; b++) p.gain[b] = Math.min(35, p.gain[b] + Math.min(mean + 2, 12) * 0.5);
    const isSpeech = !louder && excess >= TUNE.bands && over >= TUNE.over;

    // Learn only while nothing unexplained is going on, so the user's voice is never taken for echo.
    if (!hold && (!isSpeech || !learned)) this.learn(mic, learned);
    if (playing) p.heard++;

    // Judge nothing until the echo delay is known, or enough was played to know none is audible.
    const ready = !hold && armed && ((p.lag !== null && learned) || p.heard > 190);
    this.speechMs = isSpeech && ready ? this.speechMs + dt * (1 + TUNE.boost * Math.min(1, over / 60)) : Math.max(0, this.speechMs - dt * TUNE.decay);
    this.peakMs = Math.max(this.peakMs, this.speechMs);
    if (ready) this.wasReady = true;
    const triggered = !this.done && this.speechMs >= TUNE.need;
    if (triggered) this.done = true;
    return { triggered, speechMs: this.speechMs, excessBands: excess };
  }

  /** Why a reply was or was not interrupted, for the voice log. Empty if Zeus was never heard. */
  summary() {
    if (!this.audible) return "";
    const { lag, gain, heard } = this.path;
    return `${this.wasReady ? "ready" : "never ready"} / peak ${Math.round(this.peakMs)} of ${TUNE.need} ms / lag ${lag ?? "none"} / ` +
      `echo ${Math.round(gain.reduce((a, b) => a + b, 0) / gain.length)} dB / heard ${heard}`;
  }

  /** Tracks the upper range of the mic-to-reference ratio, and the noise floor between words. */
  private learn(mic: Float32Array, learned: boolean) {
    const p = this.path, step = learned ? TUNE.learn : 2;
    for (let b = 0; b < BANDS; b++) {
      const tail = this.tail[b];
      if (tail > 1e-7 && mic[b] > p.noise[b] * 3) {
        const ratio = db(mic[b]) - db(tail);
        p.gain[b] = Math.max(-60, Math.min(35, p.gain[b] + (ratio > p.gain[b] ? step * 0.88 : -step * 0.12)));
      }
      // Follow the typical level, not the minimum: steady noise swings well above its quietest moment.
      if (mic[b] < p.noise[b]) p.noise[b] *= 0.97;
      else if (tail < 1e-7) p.noise[b] *= 1.025;
    }
  }

  /** A new delay invalidates the gains: rebuild them from the recent history. */
  private relearn() {
    const p = this.path, lag = p.lag ?? 0;
    for (let b = 0; b < BANDS; b++) {
      const ratios: number[] = [];
      let tail = FLOOR;
      for (let i = lag; i < this.refs.length; i++) {
        let now = FLOOR;
        for (let l = Math.max(0, lag - 2); l <= lag + 2 && l <= i; l++) now = Math.max(now, this.refs[i - l][b]);
        tail = Math.max(now, tail * Math.exp(-this.hopMs / 38));
        if (tail > 1e-7) ratios.push(db(this.mics[i][b]) - db(tail));
      }
      if (ratios.length > 20) p.gain[b] = ratios.sort((x, y) => x - y)[Math.floor(ratios.length * 0.88)];
    }
    p.heard = 46;
  }
}
