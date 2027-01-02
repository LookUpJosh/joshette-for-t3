import test from "node:test";
import assert from "node:assert/strict";
import { beatSpots, blobPath, EMBLEM_MOVES, IDLE_MOVES, EmblemMoves, emblemTransform, EMBLEM_MOOD, heartPoints, markLines, mouthLines, MOVE_GAP, REST, zigzagPath, zigzagPoints } from "../web/src/emblemMotion.ts";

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
  const most = { across: 0.8, up: 0.8, turn: 7, wide: 0.03, tall: 0.03, open: 0.35, pull: 0.5, trace: 0.02, mouth: 0.5 };
  for (const [name, { seconds, pose }] of Object.entries(EMBLEM_MOVES)) for (const side of [1, -1]) {
    let before = REST;
    for (let t = 0; t <= seconds + FRAME; t += FRAME) {
      const now = { ...REST, ...pose(Math.min(1, t / seconds), side) };
      for (const k of Object.keys(most)) assert.ok(Math.abs(now[k] - before[k]) <= most[k], `${name} ${k} jumped ${now[k] - before[k]}`);
      assert.ok(Math.abs(now.up) < 4 && Math.abs(now.wide - 1) < 0.1 && Math.abs(now.tall - 1) < 0.1, `${name} is too big`);
      if (name !== "spin") assert.ok(Math.abs(now.turn) < 15, `${name} turns too far`);
      before = now;
    }
    assert.ok(Math.abs(before.turn % 360) < 1e-6 && Math.abs(before.across) < 1e-6 && Math.abs(before.up) < 1e-6 && Math.abs(before.open - 1) < 1e-6 && Math.abs(before.wide - 1) < 1e-6 && Math.abs(before.tall - 1) < 1e-6 && Math.abs(before.pull) < 1e-6 && before.mouth === 0);
    assert.ok(before.trace === 0 || before.trace === 1, `${name} leaves the heart monitor on`);
  }
});

test("no move leaves the 48 x 48 box, at any moment of the drift", () => {
  for (const [name, { seconds, pose }] of Object.entries(EMBLEM_MOVES)) for (const side of [1, -1]) for (let start = 0; start < 60; start += 2.3) {
    for (let t = 0; t <= seconds; t += FRAME) {
      const now = { ...REST, ...pose(t / seconds, side) }, T = start + t;
      const [dx, dy, drift] = numbers(emblemTransform(T));
      const line = markLines(T, EMBLEM_MOOD.idle.peaks, now).flat();
      const blob = numbers(blobPath(T, EMBLEM_MOOD.idle.breath, now.pull));
      const spots = [...line, ...blob.flatMap((x, i) => (i % 2 ? [] : [{ x, y: blob[i + 1], w: 0 }]))];
      const spin = (x, y, deg) => { const a = deg * Math.PI / 180; return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]; };
      for (const { x, y, w } of spots) {
        const [ax, ay] = spin(x - 24, y - 24, drift), [bx, by] = spin(ax + dx, ay + dy, now.turn);
        const far = Math.max(Math.abs(bx * now.wide + now.across), Math.abs(by * now.tall - now.up)) + w * Math.max(now.wide, now.tall);
        assert.ok(far <= 24, `${name} reaches ${far} at ${t}s`);
      }
    }
  }
});

test("the pull is slow, holds, then springs back in shrinking wobbles", () => {
  const { seconds, pose } = EMBLEM_MOVES.pull, all = [];
  for (let t = 0; t <= seconds; t += 0.005) all.push([t, pose(t / seconds, 1).pull]);
  const tight = all.filter(([, v]) => v > 0.95);
  assert.ok(tight[0][0] > 0.7 && tight.at(-1)[0] - tight[0][0] > 0.6, "drawn out slowly and held");
  const after = all.filter(([t]) => t > tight.at(-1)[0]);
  const turns = after.filter(([, v], i) => i && i < after.length - 1 && Math.abs(v) > 0.02 && (v - after[i - 1][1]) * (after[i + 1][1] - v) < 0).map(([, v]) => v);
  assert.ok(turns.length >= 3 && turns[0] < -0.4, `wobbles: ${turns}`);
  turns.forEach((v, i) => i && assert.ok(Math.abs(v) < Math.abs(turns[i - 1]) && v * turns[i - 1] < 0, "each smaller, the other way"));
  const ends = (pull) => { const p = zigzagPoints(0, 0, 1, pull); return [p[0].x, p.at(-1).x, 24 - p[4].y]; };
  const [l0, r0, h0] = ends(0), [l1, r1, h1] = ends(1);
  assert.ok(l1 < l0 - 2 && r1 > r0 + 2 && Math.abs(h1) < Math.abs(h0) * 0.6, "both ends go out and the zigzag straightens");
});

test("two heartbeats run across a flat line, which meets the zigzag without a step", () => {
  const { seconds, pose } = EMBLEM_MOVES.heartbeat;
  let was = 0;
  for (let t = 0; t <= seconds; t += FRAME) {
    const now = pose(t / seconds, 1), on = now.trace > 0 && now.trace < 1;
    if (on) assert.ok(now.open < 1e-9, "the zigzag is flat whenever the monitor shows");
    assert.ok(now.trace >= was, "always left to right"); was = now.trace;
  }
  for (const trace of [0.0001, 0.9999]) {
    const flat = zigzagPoints(3, 0.17, 0), heart = heartPoints(3, trace);
    for (const p of heart) assert.ok(Math.abs(p.y - 24) < 0.05, "flat when it begins and ends");
    assert.deepEqual([heart[0].x, heart.at(-1).x], [flat[0].x, flat.at(-1).x]);
    const at = heart.filter((p) => flat.some((f) => f.x === p.x));
    for (const p of at) assert.ok(Math.abs(p.w - flat.find((f) => f.x === p.x).w) < 1e-9, "same thickness");
  }
  const tops = [];
  for (let trace = 0.001; trace < 1; trace += 0.001) {
    const p = heartPoints(3, trace);
    p.forEach((q, i) => i && assert.ok(q.x > p[i - 1].x && Number.isFinite(q.w), "the line never doubles back"));
    if (beatSpots(trace).some((s) => Math.abs(s - 24) < 0.05)) tops.push(Math.max(...p.map((q) => 24 - q.y)));
  }
  assert.ok(tops.length >= 2 && tops.every((h) => h > 9), "a tall spike each time");
});

test("talking has uneven syllables, short pauses and a mouth that grows out of the flat line", () => {
  const { seconds, pose } = EMBLEM_MOVES.talk, all = [];
  for (let t = 0; t <= seconds; t += 0.005) all.push([t, pose(t / seconds, 1)]);
  for (const [t, now] of all) if (now.mouth > 0) assert.ok(now.open < 1e-9, `the zigzag is not flat at ${t}s`);
  const m = all.map(([, now]) => now.mouth);
  const tops = m.filter((v, i) => i && i < m.length - 1 && v > m[i - 1] && v >= m[i + 1]);
  assert.ok(tops.length >= 6 && Math.max(...tops) - Math.min(...tops) > 0.3, `syllables: ${tops}`);
  const first = m.findIndex((v) => v > 0), last = m.findLastIndex((v) => v > 0);
  const pauses = m.slice(first, last).join(" ").match(/(?:\b0 ){20,}/g) ?? [];
  assert.equal(pauses.length, 2, "it shuts for a moment twice");
  assert.ok((last - first) * 0.005 > 2, "a couple of seconds");
  const flat = zigzagPoints(3, 0.17, 0);
  for (const line of mouthLines(3, 0.0001, 0.5)) for (const p of line) assert.ok(Math.abs(p.y - 24) < 0.05 && p.x >= flat[0].x && p.x <= flat.at(-1).x);
  const [upper, lower] = mouthLines(3, 1, 0);
  assert.ok(Math.max(...lower.map((p) => p.y)) - Math.min(...upper.map((p) => p.y)) > 10, "wide open is easy to see");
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
  assert.deepEqual(new Set(seen), new Set(IDLE_MOVES), "all of them turn up");
  assert.ok(busy / 3600 < 0.25, "mostly it just breathes");
  const working = new EmblemMoves(() => 0.5);
  for (let t = 0; t < 60; t += FRAME) assert.equal(working.step(FRAME, false), REST);
});

test("an interruption clears the pose immediately and rules out a repeat after the quiet gap", () => {
  const moves = new EmblemMoves(() => 0);
  moves.step(MOVE_GAP[0], true);
  const first = moves.name;
  assert.ok(first);
  assert.notEqual(moves.step(0.2, true), REST);
  assert.equal(moves.step(0, false), REST);
  assert.equal(moves.name, null);
  moves.step(120, false);
  moves.step(MOVE_GAP[0] - 1, true);
  assert.equal(moves.name, null);
  moves.step(1, true);
  assert.ok(moves.name && moves.name !== first);
});

test("new gestures move only the group, leaving both paths alone", () => {
  for (const name of ["nod", "peek", "loop"]) {
    const { seconds, pose } = EMBLEM_MOVES[name];
    assert.ok(seconds <= 2.5);
    let moved = false;
    for (let t = 0; t < seconds; t += FRAME) {
      const now = { ...REST, ...pose(t / seconds, 1) };
      assert.equal(blobPath(t, 0.025, now.pull), blobPath(t, 0.025));
      assert.equal(zigzagPath(t, 0.17, now), zigzagPath(t, 0.17));
      moved ||= Math.abs(now.across) + Math.abs(now.up) > 1;
    }
    assert.ok(moved, name);
  }
});

test("a status change during the quiet gap requires a full new gap", () => {
  const moves = new EmblemMoves(() => 0);
  moves.step(2, true);
  assert.ok(moves.name);
  moves.step(EMBLEM_MOVES[moves.name].seconds, true);
  assert.equal(moves.name, null);
  moves.step(MOVE_GAP[0] - 0.01, true);
  assert.equal(moves.name, null);
  moves.step(0, false);
  moves.step(MOVE_GAP[0] - 1, true);
  assert.equal(moves.name, null);
  moves.step(1, true);
  assert.ok(moves.name);
});

test("only the header gains moves, all marks keep the original initial wait", () => {
  for (const location of ["header", "other"]) {
    for (const fraction of [0, 0.5, 0.999]) {
      const moves = new EmblemMoves(() => fraction, location);
      moves.step(2 + fraction * 4 - 0.01, true);
      assert.equal(moves.name, null);
      moves.step(0.02, true);
      assert.ok(moves.name);
    }
  }
  const original = new Set(["blink", "doubleBlink", "wobble", "tilt", "bounce", "stretch", "spin", "pull", "heartbeat", "talk"]);
  const seen = new Set();
  for (let n = 0; n < 100; n++) {
    const moves = new EmblemMoves(() => n / 100, "other");
    moves.step(6, true);
    seen.add(moves.name);
  }
  assert.deepEqual(seen, original);
});
