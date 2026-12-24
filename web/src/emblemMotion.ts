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

export function blobPath(t: number, breath: number): string {
  const size = 11.6 * (1 + breath * sway(t, 5.9));
  const turn = 0.1 * sway(t, 7.7, 0.2);
  const p = OUTLINE.map(([rest, seconds], i) => {
    const a = turn + (i / OUTLINE.length) * Math.PI * 2;
    const r = size * (1 + rest + 0.028 * sway(t, seconds, i * 0.37));
    return [24 + Math.cos(a) * r, 24 + Math.sin(a) * r];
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

/** Peaks only rise and fall. They never move sideways, which would make the corners jitter. `open` is 0 in mid-blink. */
export function zigzagPoints(t: number, peaks: number, open = 1): { x: number; y: number; w: number }[] {
  return ZIGZAG.map(([x, h, w, seconds], i) => ({
    x,
    y: 24 - h * open * (seconds ? 1 + peaks * sway(t, seconds, i * 0.19) : 1),
    w: w * (1 + 0.07 * sway(t, 7.3, i * 0.23)),
  }));
}

/** One rounded, tapering stroke per segment. Together they read as a pen line with round corners. */
export function zigzagPath(t: number, peaks: number, open = 1): string {
  const p = zigzagPoints(t, peaks, open);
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
export interface Pose { up: number; turn: number; wide: number; tall: number; open: number }
export const REST: Pose = { up: 0, turn: 0, wide: 1, tall: 1, open: 1 };

/** Rises and falls gently between `from` and `to`, and is 0 outside. */
const hump = (p: number, from = 0, to = 1) => p <= from || p >= to ? 0 : Math.sin(((p - from) / (to - from)) * Math.PI) ** 2;
/** 0 to 1, starting and stopping gently. */
const glide = (p: number) => { const x = Math.min(1, Math.max(0, p)); return x * x * x * (x * (x * 6 - 15) + 10); };
const blink = (p: number, from: number, to: number) => 1 - 0.94 * hump(p, from, to);

/**
 * Little things the mark does now and then while idle. `p` runs from 0 to 1, `side` is 1 or -1 at random.
 * Each starts and ends at rest, so none of them can make the drawing jump.
 */
export const EMBLEM_MOVES: Record<string, { seconds: number; often: number; pose: (p: number, side: number) => Partial<Pose> }> = {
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
};

/** Seconds of quiet between two moves. */
export const MOVE_GAP = [5, 13];

/** Picks a move at random now and then, never the same one twice running. Only idle starts one; one begun always ends. */
export class EmblemMoves {
  name: string | null = null;
  private last: string | null = null;
  private at = 0;
  private side = 1;
  private wait: number;

  constructor(private random: () => number = Math.random) { this.wait = 2 + random() * 4; }

  step(seconds: number, idle: boolean): Pose {
    if (this.name) {
      this.at += seconds;
      const move = EMBLEM_MOVES[this.name];
      if (this.at < move.seconds) return { ...REST, ...move.pose(this.at / move.seconds, this.side) };
      this.last = this.name;
      this.name = null;
      this.wait = MOVE_GAP[0] + this.random() * (MOVE_GAP[1] - MOVE_GAP[0]);
    } else if (idle && (this.wait -= seconds) <= 0) {
      const choices = Object.entries(EMBLEM_MOVES).filter(([name]) => name !== this.last);
      let pick = this.random() * choices.reduce((sum, [, m]) => sum + m.often, 0);
      this.name = (choices.find(([, m]) => (pick -= m.often) < 0) ?? choices[0])[0];
      this.side = this.random() < 0.5 ? -1 : 1;
      this.at = 0;
    }
    return REST;
  }
}

/** The pose as a transform around the middle of the drawing. */
export const poseTransform = ({ up, turn, wide, tall }: Pose): string =>
  `translate(24 ${n(24 - up)}) scale(${wide.toFixed(3)} ${tall.toFixed(3)}) rotate(${n(turn)}) translate(-24 -24)`;
