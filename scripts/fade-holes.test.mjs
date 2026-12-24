import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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

test("the top fade has the user's steps, and no mask that would be ignored", () => {
  const css = fs.readFileSync(new URL("../web/src/index.css", import.meta.url), "utf8");
  const paint = css.match(/\.duet-top-fade::after \{\s*background:[^}]*\}/)[0];
  assert.deepEqual([...paint.matchAll(/(\d+)%, transparent\) (\d+)%/g)].map((m) => [100 - m[1], +m[2]]), [[15, 37], [60, 61], [90, 85]]);
  // The cut-outs keep every layer off the controls. A mask on a clipped layer is ignored and leaves a hard line.
  const clipped = css.match(/([^{}]*)\{[^}]*clip-path: var\(--holes[^}]*\}/)[1];
  assert.ok(clipped.includes(".duet-top-fade::after") && clipped.includes(".duet-top-fade > i"));
  assert.ok(![...css.matchAll(/\.duet-top-fade[^{]*\{([^}]*)\}/g)].some((m) => m[1].includes("mask")));
});

test("the controls at the top start right below the clock, in the installed app too", () => {
  const read = (f) => fs.readFileSync(new URL(`../web/src/${f}`, import.meta.url), "utf8");
  const css = read("index.css");
  // One place for all of them, with no extra distance: the user turned down lower buttons (18.7).
  assert.deepEqual([...css.matchAll(/--bar-top:([^;]*);/g)].map((m) => m[1].trim()), ["max(0.75rem, env(safe-area-inset-top))", "0px"]);
  // An app added since 19.0 starts below the clock, so there the top edge of the page is that same spot.
  assert.match(css, /:root\[data-below-clock\] \{\s*--bar-top: 0px;\s*\}/);
  assert.match(css, /:root\[data-installed\] \.duet-top-fade \{\s*height: calc\(var\(--bar-top\) \+ 47px\)/, "100px on the user's phone");
  assert.match(read("App.tsx"), /style=\{\{ paddingTop: "var\(--bar-top\)" \}\}/);
  for (const f of ["App.tsx", "components/FeedView.tsx", "components/VoiceModeOverlay.tsx"]) {
    for (const [, extra] of read(f).matchAll(/calc\(var\(--bar-top\) \+ ([\d.]+)rem\)/g)) assert.ok(+extra === 4.25 || +extra === 4.75, `${f}: ${extra}`);
  }
});
