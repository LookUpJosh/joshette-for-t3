import test from "node:test";
import assert from "node:assert/strict";
import { blobPath, emblemTransform, EMBLEM_MOOD, zigzagPath, zigzagPoints } from "../web/src/emblemMotion.ts";

const numbers = (s) => s.match(/-?\d+\.\d+/g).map(Number);
const FRAME = 1 / 30;

test("the drawing never jumps, however long it runs", () => {
  for (const { pace, peaks, breath } of Object.values(EMBLEM_MOOD)) {
    const parts = [(t) => blobPath(t, breath), (t) => zigzagPath(t, peaks), emblemTransform];
    const before = parts.map((f) => numbers(f(0)));
    for (let t = 0; t < 600; t += FRAME * pace) {
      parts.forEach((f, i) => {
        const now = numbers(f(t));
        assert.equal(now.length, before[i].length);
        now.forEach((v, k) => assert.ok(Math.abs(v - before[i][k]) < 0.45, `part ${i} moved ${v - before[i][k]} at ${t}s`));
        before[i] = now;
      });
    }
  }
});

test("it always reads as the resistor zigzag, sticking out of an uneven blob", () => {
  for (const { peaks, breath } of Object.values(EMBLEM_MOOD)) {
    const xs = zigzagPoints(0, peaks).map((p) => p.x);
    for (let t = 0; t < 300; t += 0.2) {
      const line = zigzagPoints(t, peaks);
      assert.deepEqual(line.map((p) => p.x), xs, "peaks stay put sideways");
      line.slice(2, 7).forEach((p, i) => assert.ok((24 - p.y) * (i % 2 ? -1 : 1) > 3.5, `peak ${i} went flat`));
      // Points of the outline: the start, then the end of each curve.
      const flat = numbers(blobPath(t, breath));
      const radii = [];
      for (let i = 0; i < flat.length; i += 6) radii.push(Math.hypot(flat[i] - 24, flat[i + 1] - 24));
      assert.ok(Math.max(...radii) < 14 && Math.min(...radii) > 9.5, "blob keeps its size");
      assert.ok(Math.max(...radii) - Math.min(...radii) > 0.2, "blob is never a perfect circle");
      assert.ok(24 - xs[0] > Math.max(...radii) + 4 && xs.at(-1) - 24 > Math.max(...radii) + 4, "line sticks out both sides");
    }
  }
});

test("thinking and active are livelier than idle", () => {
  const { idle, thinking, active } = EMBLEM_MOOD;
  assert.ok(active.pace > idle.pace && thinking.pace > active.pace);
  assert.ok(active.peaks > idle.peaks && thinking.peaks > active.peaks);
  assert.ok(thinking.breath > idle.breath && active.breath > idle.breath);
});
