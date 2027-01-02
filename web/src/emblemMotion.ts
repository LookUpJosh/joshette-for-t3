/** The drawing inside the Zeus button, in a 48 x 48 box. Pure, so a test can run it for minutes. */
export type EmblemState = "idle" | "thinking" | "active";

/** How fast the drawing runs, how far the peaks travel, and how much the blob breathes. */
export const EMBLEM_MOOD: Record<EmblemState, { pace: number; peaks: number; breath: number }> = {
  idle: { pace: 1, peaks: 0.17, breath: 0.025 },
  thinking: { pace: 2.6, peaks: 0.34, breath: 0.04 },
  active: { pace: 1.5, peaks: 0.24, breath: 0.05 },
};

/** Smooth back and forth, `seconds` long. Every part has its own length, so the whole never visibly repeats. */
const sway = (t: number, seconds: number, offset = 0) => Math.sin((t / seconds + offset) * Math.PI * 2);
const n = (v: number) => v.toFixed(2);

/** Uneven on purpose: how far each point of the outline sits from a true circle, and its loop in seconds. */
const OUTLINE = [[0.025, 6.1], [-0.02, 7.4], [0.03, 5.3], [-0.03, 6.7], [0.015, 7.9], [0.035, 5.7], [-0.025, 7.1]];

/** `pull` draws the blob out sideways, most at the two ends. Below 0 it is squeezed instead. */
export function blobPath(t: number, breath: number, pull = 0): string {
  const size = 11.6 * (1 + breath * sway(t, 5.9));
  const turn = 0.1 * sway(t, 7.7, 0.2);
  const p = OUTLINE.map(([rest, seconds], i) => {
    const a = turn + (i / OUTLINE.length) * Math.PI * 2;
    const r = size * (1 + rest + 0.028 * sway(t, seconds, i * 0.37));
    const x = Math.cos(a);
    return [24 + x * r * (1 + pull * (0.1 + 0.17 * x * x)), 24 + Math.sin(a) * r * (1 - 0.2 * pull)];
  });
  const at = (i: number) => p[(i + p.length) % p.length];
  // A closed curve through every point. The handle length is the one that makes a circle of seven points round.
  const k = 0.194;
  let d = `M${n(p[0][0])} ${n(p[0][1])}`;
  for (let i = 0; i < p.length; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${n(b[0] + (c[0] - a[0]) * k)} ${n(b[1] + (c[1] - a[1]) * k)} ${n(c[0] - (e[0] - b[0]) * k)} ${n(c[1] - (e[1] - b[1]) * k)} ${n(c[0])} ${n(c[1])}`;
  }
  return `${d}Z`;
}

/** The resistor: x, resting height above the middle, half the line's thickness, loop in seconds. */
const ZIGZAG = [
  [5, 0.2, 0.85, 0], [13.5, 0, 1.2, 0], [16, 6.3, 1.35, 5.1], [20, -6.7, 1.15, 6.3], [24, 6.8, 1.4, 4.7],
  [28, -6.4, 1.15, 5.8], [32, 6.5, 1.35, 6.9], [34.5, 0, 1.25, 0], [43, -0.2, 0.9, 0],
];

interface LinePoint { x: number; y: number; w: number }

/**
 * Peaks only rise and fall. Sideways they move only with `pull`, as anything else would make the corners jitter.
 * `open` is 0 in mid-blink. `pull` at 1 is the line drawn tight from both ends, below 0 it is bunched up.
 */
export function zigzagPoints(t: number, peaks: number, open = 1, pull = 0): LinePoint[] {
  return ZIGZAG.map(([x, h, w, seconds], i) => ({
    // The two ends have little room before the edge of the box; the zigzag between them opens like a spring.
    x: 24 + (x - 24) * (1 + pull * (i % (ZIGZAG.length - 1) ? 0.36 : 0.11)),
    y: 24 - h * open * (1 - 0.55 * pull) * (seconds ? 1 + peaks * sway(t, seconds, i * 0.19) : 1),
    w: w * (1 - 0.14 * pull) * (1 + 0.07 * sway(t, 7.3, i * 0.23)),
  }));
}

/** The line's thickness at any spot along it. */
const thickness = (line: LinePoint[], x: number): number => {
  const i = Math.max(1, line.findIndex((p) => p.x >= x)), [a, b] = [line[i - 1], line[i]];
  return a.w + (b.w - a.w) * ((x - a.x) / (b.x - a.x));
};

/** One heartbeat on a monitor: how far each corner is from the tall spike, and its height. */
const HEARTBEAT = [[-7.4, 0], [-5.7, 1.7], [-4, 0], [-2.5, 0], [-1.5, -1.9], [0, 11], [1.7, -5.2], [3, 0], [4.6, 0], [6.3, 2.2], [8, 0]];
/** Two beats, this far apart, run from left to right. */
const BEAT_GAP = 27;
const FROM = ZIGZAG[0][0], TO = ZIGZAG[ZIGZAG.length - 1][0];
const RUN = TO - FROM + 16 + BEAT_GAP;
/** Where the tall spike of each beat is. `trace` runs from 0 to 1, and at both ends the beats are off the line. */
export const beatSpots = (trace: number): number[] => [0, 1].map((i) => FROM - 8 + trace * RUN - i * BEAT_GAP);

/** The line as a heart monitor. It is as thick as the zigzag at every spot, so a flat zigzag can turn into it unseen. */
export function heartPoints(t: number, trace: number): LinePoint[] {
  const flat = zigzagPoints(t, 0, 0);
  const beats = beatSpots(trace).flatMap((spot) => HEARTBEAT.map(([dx, h]) => {
    const x = spot + dx;
    // A beat grows as it comes in and shrinks as it leaves, so it never pops up at an end.
    return { x, y: 24 - h * glide(Math.min(x - FROM, TO - x) / 7), w: thickness(flat, x) };
  }));
  return [...flat, ...beats.filter((p) => p.x > FROM + 0.01 && p.x < TO - 0.01)].sort((a, b) => a.x - b.x)
    // The flat line's own points would cut through a beat passing over them.
    .filter((p) => !flat.includes(p) || p === flat[0] || p === flat[flat.length - 1] ||
      !beatSpots(trace).some((spot) => p.x > spot + HEARTBEAT[0][0] && p.x < spot + HEARTBEAT[HEARTBEAT.length - 1][0]));
}

const LIP = 10;
/**
 * The line as two lips, the upper one running on to both ends. Shut, they lie on the flat zigzag, so it can turn
 * into them unseen. `round` draws the corners in, as in "oh".
 */
export function mouthLines(t: number, mouth: number, round: number): [LinePoint[], LinePoint[]] {
  const flat = zigzagPoints(t, 0, 0), half = 10.5 * (1 - 0.34 * round * mouth);
  const lip = (height: (u: number) => number) => Array.from({ length: LIP + 1 }, (_, i) => {
    const u = i / LIP, x = 24 - half + 2 * half * u;
    return { x, y: 24 - mouth * height(u), w: thickness(flat, x) };
  });
  // The dip in the middle of the upper lip makes it a mouth, not an eye.
  const upper = lip((u) => 5 * Math.sin(u * Math.PI) ** 0.8 - 1.7 * hump(u, 0.3, 0.7));
  return [[flat[0], ...upper, flat[flat.length - 1]], lip((u) => -7.6 * Math.sin(u * Math.PI) ** 0.8)];
}

/** What the line looks like in this pose: the zigzag, the heart monitor or the mouth. */
export function markLines(t: number, peaks: number, { open, pull, trace, mouth, round }: Pose = REST): LinePoint[][] {
  if (mouth > 0) return mouthLines(t, mouth, round);
  return [trace > 0 && trace < 1 ? heartPoints(t, trace) : zigzagPoints(t, peaks, open, pull)];
}

/** One rounded, tapering stroke per segment. Together they read as a pen line with round corners. */
export const zigzagPath = (t: number, peaks: number, pose: Pose = REST): string => markLines(t, peaks, pose).map(stroke).join("");

function stroke(p: LinePoint[]): string {
  let d = "";
  for (let i = 1; i < p.length; i++) {
    const [a, b] = [p[i - 1], p[i]];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const [nx, ny] = [(b.y - a.y) / len, -(b.x - a.x) / len];
    d += `M${n(a.x + nx * a.w)} ${n(a.y + ny * a.w)}L${n(b.x + nx * b.w)} ${n(b.y + ny * b.w)}` +
      `A${n(b.w)} ${n(b.w)} 0 0 1 ${n(b.x - nx * b.w)} ${n(b.y - ny * b.w)}` +
      `L${n(a.x - nx * a.w)} ${n(a.y - ny * a.w)}A${n(a.w)} ${n(a.w)} 0 0 1 ${n(a.x + nx * a.w)} ${n(a.y + ny * a.w)}Z`;
  }
  return d;
}

/** A slight turn and drift of the whole drawing. */
export const emblemTransform = (t: number): string =>
  `translate(${n(0.45 * sway(t, 7.9, 0.1))} ${n(0.45 * sway(t, 6.4))}) rotate(${n(2.6 * sway(t, 8, 0.35))} 24 24)`;

/** How much of the lighter purple shows, 0 to 1. */
export const emblemShine = (t: number): string => n(0.35 + 0.35 * sway(t, 7));

/** What a small move adds to the resting drawing. */
export interface Pose {
  across: number; up: number; turn: number; wide: number; tall: number; open: number;
  /** Drawn out from both ends (1), at rest (0) or bunched up (below 0). */
  pull: number;
  /** How far the heartbeats have run. Between 0 and 1 the line is a heart monitor instead of the zigzag. */
  trace: number;
  /** How far the mouth is open, 0 to 1. Above 0 the line is two lips. */
  mouth: number;
  /** How far its corners are drawn in, 0 to 1. */
  round: number;
}
export const REST: Pose = { across: 0, up: 0, turn: 0, wide: 1, tall: 1, open: 1, pull: 0, trace: 0, mouth: 0, round: 0 };

/** Rises and falls gently between `from` and `to`, and is 0 outside. */
const hump = (p: number, from = 0, to = 1) => p <= from || p >= to ? 0 : Math.sin(((p - from) / (to - from)) * Math.PI) ** 2;
/** 0 to 1, starting and stopping gently. */
const glide = (p: number) => { const x = Math.min(1, Math.max(0, p)); return x * x * x * (x * (x * 6 - 15) + 10); };
const blink = (p: number, from: number, to: number) => 1 - 0.94 * hump(p, from, to);

/** Two short phrases: when each syllable starts and how long it lasts, in seconds, how wide it opens, how round it is. */
const SYLLABLES = [
  [0.42, 0.31, 0.8, 0], [0.64, 0.27, 0.5, 0.3], [0.82, 0.4, 1, 0.9],
  [1.34, 0.28, 0.6, 0], [1.53, 0.32, 0.95, 0.2], [1.77, 0.25, 0.5, 0], [1.93, 0.4, 0.85, 1],
  [2.5, 0.42, 0.75, 0.1],
];

/** The mouth `s` seconds into those phrases. */
function speech(s: number): { mouth: number; round: number } {
  let mouth = 0, round = 0;
  for (const [from, long, wide, o] of SYLLABLES) {
    const h = wide * hump(s, from, from + long);
    mouth += h;
    round += h * o;
  }
  return { mouth: Math.min(1, mouth), round: mouth ? round / mouth : 0 };
}

/**
 * Little things the mark does now and then while idle. `p` runs from 0 to 1, `side` is 1 or -1 at random.
 * Each starts and ends at rest, so none of them can make the drawing jump.
 */
export const EMBLEM_MOVES: Record<string, { seconds: number; often: number; pose: (p: number, side: number) => Partial<Pose> }> = {
  // A small bow, then a shallower one.
  nod: { seconds: 1.6, often: 1, pose: (p) => {
    const dip = hump(p, 0, 0.56) + 0.55 * hump(p, 0.54, 1);
    return { up: -3 * dip, tall: 1 - 0.09 * dip };
  } },
  // Turn edge-on just a little, as if looking round a corner.
  peek: { seconds: 2, often: 1, pose: (p, side) => {
    const lean = glide(p / 0.36) - glide((p - 0.62) / 0.38);
    return { across: side * 3.6 * lean, wide: 1 - 0.09 * lean, turn: side * 10 * lean };
  } },
  // One lazy loop that tapers away at either end.
  loop: { seconds: 2.4, often: 1, pose: (p, side) => ({
    across: side * 2.6 * sway(p, 1) * hump(p), up: 3.2 * sway(p, 1, 0.25) * hump(p),
    turn: -side * 9 * sway(p, 1) * hump(p),
  }) },
  blink: { seconds: 0.5, often: 3, pose: (p) => ({ open: blink(p, 0, 1), tall: 1 - 0.05 * hump(p) }) },
  doubleBlink: { seconds: 1, often: 1, pose: (p) => ({ open: Math.min(blink(p, 0, 0.45), blink(p, 0.5, 1)) }) },
  wobble: { seconds: 1.8, often: 2, pose: (p, side) => ({ turn: side * 8 * Math.sin(p * Math.PI * 6) * hump(p) }) },
  // Like a head tilted in thought: over, a pause, and back.
  tilt: { seconds: 2.6, often: 2, pose: (p, side) => ({ turn: side * 14 * (glide(p / 0.3) - glide((p - 0.65) / 0.35)) }) },
  bounce: { seconds: 1.3, often: 2, pose: (p) => {
    const squash = hump(p, 0, 0.24) * 0.9 + hump(p, 0.5, 0.74) * 0.8 + hump(p, 0.82, 1) * 0.4;
    return { up: 3.4 * hump(p, 0.12, 0.6) + 1.3 * hump(p, 0.62, 0.92), wide: 1 + 0.06 * squash, tall: 1 - 0.08 * squash };
  } },
  stretch: { seconds: 1.9, often: 2, pose: (p) => {
    const s = Math.sin(p * Math.PI * 4) * hump(p);
    return { wide: 1 + 0.09 * s, tall: 1 - 0.09 * s };
  } },
  spin: { seconds: 3.8, often: 1, pose: (p, side) => ({ turn: side * 360 * glide(p) }) },
  // Two hands draw it out slowly, hold it trembling, and let go.
  pull: { seconds: 3, often: 2, pose: (p) => {
    const s = p * 3, free = s - 1.75;
    if (free <= 0) return { pull: glide(s / 1.25) + 0.025 * Math.sin(s * 50) * hump(s, 1.1, 1.75) };
    return { pull: Math.exp(-2.6 * free) * Math.cos(free * Math.PI * 2 * 2.8) * (1 - glide((free - 0.6) / 0.65)) };
  } },
  // The zigzag settles into a flat line, two heartbeats run across it, and the blob beats with them.
  heartbeat: { seconds: 3.8, often: 2, pose: (p) => {
    const trace = Math.min(1, Math.max(0, (p - 0.14) / 0.72));
    const beat = beatSpots(trace).reduce((sum, spot) => sum + hump(spot, 19, 31), 0);
    return { trace, open: 1 - glide(p / 0.14) + glide((p - 0.86) / 0.14), wide: 1 + 0.06 * beat, tall: 1 + 0.06 * beat };
  } },
  // The zigzag settles into a mouth and says something.
  talk: { seconds: 3.4, often: 2, pose: (p) => {
    const s = p * 3.4;
    const { mouth, round } = speech(s);
    return { mouth, round, open: 1 - glide(s / 0.42) + glide((s - 2.94) / 0.46), tall: 1 + 0.04 * mouth, wide: 1 - 0.02 * mouth };
  } },
};

/** Seconds of quiet between two moves. */
export const MOVE_GAP = [5, 13]; // For a quieter pace, change to [15, 35].

// Drop a move from automatic play by removing its line. Keep it available for preview.
const ORIGINAL_MOVES = [
  "blink",
  "doubleBlink",
  "wobble",
  "tilt",
  "bounce",
  "stretch",
  "spin",
  "pull",
  "heartbeat",
  "talk",
];
export const IDLE_MOVES = [
  ...ORIGINAL_MOVES,
  "nod",
  "peek",
  "loop",
];

/** Picks a move at random now and then, never the same one twice running. Interruptions count as a play. */
export class EmblemMoves {
  name: string | null = null;
  private last: string | null = null;
  private at = 0;
  private side = 1;
  private wait: number;
  private wasIdle = false;

  constructor(private random: () => number = Math.random, private location: "header" | "other" = "header") {
    this.wait = 2 + random() * 4;
  }

  private gap() { return MOVE_GAP[0] + this.random() * (MOVE_GAP[1] - MOVE_GAP[0]); }

  step(seconds: number, idle: boolean): Pose {
    if (!idle && this.wasIdle && !this.name) this.wait = this.gap();
    this.wasIdle = idle;
    if (this.name) {
      this.at += seconds;
      const move = EMBLEM_MOVES[this.name];
      if (idle && this.at < move.seconds) return { ...REST, ...move.pose(this.at / move.seconds, this.side) };
      this.last = this.name;
      this.name = null;
      this.wait = this.gap();
    } else if (idle && (this.wait -= seconds) <= 0) {
      const choices = (this.location === "header" ? IDLE_MOVES : ORIGINAL_MOVES).filter((name) => name !== this.last);
      if (!choices.length) return REST;
      let pick = this.random() * choices.reduce((sum, name) => sum + EMBLEM_MOVES[name].often, 0);
      this.name = choices.find((name) => (pick -= EMBLEM_MOVES[name].often) < 0) ?? choices[0];
      this.side = this.random() < 0.5 ? -1 : 1;
      this.at = 0;
    }
    return REST;
  }
}

/** The pose as a transform around the middle of the drawing. */
export const poseTransform = ({ across, up, turn, wide, tall }: Pose): string =>
  `translate(${n(24 + across)} ${n(24 - up)}) scale(${wide.toFixed(3)} ${tall.toFixed(3)}) rotate(${n(turn)}) translate(-24 -24)`;
