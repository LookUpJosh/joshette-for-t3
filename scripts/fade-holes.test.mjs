import test from "node:test";
import assert from "node:assert/strict";
import { holesPath } from "../web/src/fadeHoles.ts";

test("the fade leaves out the controls inside it, and only those", () => {
  const round = { x: 16, y: 10, w: 48, h: 48, r: 9999 };
  const path = holesPath(375, 100, [round, { ...round, y: 200 }, { ...round, w: 0 }]);
  assert.equal(path.match(/M/g).length, 2, "the area and one button");
  assert.match(path, /^path\(evenodd, "M0 0H375V100H0Z/);
  assert.ok(path.includes("A24 24 "), "a huge corner radius means fully round");
  assert.ok(!/NaN|undefined/.test(path));
  assert.equal(holesPath(10, 10, []), 'path(evenodd, "M0 0H10V10H0Z")');
});
