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

/** Peaks only rise and fall. They never move sideways, which would make the corners jitter. */
export function zigzagPoints(t: number, peaks: number): { x: number; y: number; w: number }[] {
  return ZIGZAG.map(([x, h, w, seconds], i) => ({
    x,
    y: 24 - h * (seconds ? 1 + peaks * sway(t, seconds, i * 0.19) : 1),
    w: w * (1 + 0.07 * sway(t, 7.3, i * 0.23)),
  }));
}

/** One rounded, tapering stroke per segment. Together they read as a pen line with round corners. */
export function zigzagPath(t: number, peaks: number): string {
  const p = zigzagPoints(t, peaks);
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
