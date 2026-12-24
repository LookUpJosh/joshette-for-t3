import test from "node:test";
import assert from "node:assert/strict";
import { blobPath, EMBLEM_MOVES, EmblemMoves, emblemTransform, EMBLEM_MOOD, MOVE_GAP, REST, zigzagPath, zigzagPoints } from "../web/src/emblemMotion.ts";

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

test("every little move starts and ends at rest, stays small and never jumps", () => {
  // The most each part may change in one drawing.
  const most = { up: 0.8, turn: 7, wide: 0.03, tall: 0.03, open: 0.35 };
  for (const [name, { seconds, pose }] of Object.entries(EMBLEM_MOVES)) for (const side of [1, -1]) {
    let before = REST;
    for (let t = 0; t <= seconds + FRAME; t += FRAME) {
      const now = { ...REST, ...pose(Math.min(1, t / seconds), side) };
      for (const k of Object.keys(most)) assert.ok(Math.abs(now[k] - before[k]) <= most[k], `${name} ${k} jumped ${now[k] - before[k]}`);
      assert.ok(Math.abs(now.up) < 4 && Math.abs(now.wide - 1) < 0.1 && Math.abs(now.tall - 1) < 0.1, `${name} is too big`);
      if (name !== "spin") assert.ok(Math.abs(now.turn) < 15, `${name} turns too far`);
      before = now;
    }
    assert.ok(Math.abs(before.turn % 360) < 1e-6 && Math.abs(before.up) < 1e-6 && Math.abs(before.open - 1) < 1e-6 && Math.abs(before.wide - 1) < 1e-6);
  }
});

test("moves are varied and spaced out, and only idle starts one", () => {
  let seed = 7;
  const moves = new EmblemMoves(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
  const seen = [];
  let quiet = 0, busy = 0, was = null;
  for (let t = 0; t < 3600; t += FRAME) {
    moves.step(FRAME, true);
    if (moves.name) busy += FRAME;
    if (moves.name && !was) {
      if (seen.length) assert.ok(quiet > MOVE_GAP[0] - 0.1 && quiet < MOVE_GAP[1] + 0.1, `waited ${quiet}s`);
      assert.notEqual(moves.name, seen.at(-1), "never the same twice running");
      seen.push(moves.name);
    }
    quiet = moves.name ? 0 : quiet + FRAME;
    was = moves.name;
  }
  assert.equal(new Set(seen).size, Object.keys(EMBLEM_MOVES).length, "all of them turn up");
  assert.ok(busy / 3600 < 0.25, "mostly it just breathes");
  const working = new EmblemMoves(() => 0.5);
  for (let t = 0; t < 60; t += FRAME) assert.equal(working.step(FRAME, false), REST);
});
