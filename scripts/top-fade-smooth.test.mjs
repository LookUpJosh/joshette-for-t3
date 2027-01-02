import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));
const css = fs.readFileSync(new URL("../web/src/index.css", import.meta.url), "utf8");
// The blur layers of the top fade as they are in index.css, without the colour layer: this test is about sharpness only.
const real = css.slice(css.indexOf(".duet-top-fade {"), css.indexOf(".duet-top-fade::after {"));
// The version before 19.2, kept to show that the check can see a hard edge.
const old = `.duet-top-fade { height: 47px; }
.duet-top-fade > i { position: absolute; inset: 0; bottom: 39%; backdrop-filter: blur(0.8px); }
.duet-top-fade > i:nth-child(2) { bottom: 52%; backdrop-filter: blur(1.8px); }
.duet-top-fade > i:nth-child(3) { bottom: 66%; backdrop-filter: blur(4px); }`;

const PAIRS = { "dark lines on the light page": ["#ffffff", "#000000"], "light lines on a purple bubble": ["#6d3fd0", "#ffffff"], "light lines on the dark page": ["#120e17", "#f1e9f8"], "dark lines on a grey picture": ["#8a8a8a", "#101010"] };

function html(fade, layers, [ground, ink]) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
:root{--bg-canvas:${ground};--bar-top:0px}html,body{margin:0;background:${ground}}
.page{position:absolute;inset:0;background:repeating-linear-gradient(to bottom, ${ink} 0 2px, ${ground} 2px 6px)}
.duet-top-fade{position:absolute;left:0;right:0;top:0;z-index:20}
.duet-top-fade > i,.duet-top-fade::after{content:"";position:absolute;inset:0}
${fade.replace(/:root\[data-installed\][^{]*\{[^}]*\}/g, "").replace(/\.duet-top-fade \{\s*height: 54px;\s*\}/, "")}
.duet-top-fade{height:47px}
</style><body><div class="page"></div><div class="duet-top-fade">${"<i></i>".repeat(layers)}</div>`;
}

async function shoot(t, markup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-fade-"));
  fs.writeFileSync(path.join(dir, "p.html"), markup);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run", "--force-device-scale-factor=3",
    "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise((r) => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
    proc.kill();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.url.endsWith("p.html"));
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let next = 1;
  const call = (method, params = {}) => new Promise((resolve) => {
    const id = next++;
    ws.addEventListener("message", function on(e) { const m = JSON.parse(e.data); if (m.id === id) { ws.removeEventListener("message", on); resolve(m.result); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 200, deviceScaleFactor: 3, mobile: true });
  await new Promise((r) => setTimeout(r, 600));
  const shots = [];
  // The lines move slowly through the zone: six steps of a pixel, so no row depends on where a line happens to fall.
  for (let shift = 0; shift < 6; shift++) {
    await call("Runtime.evaluate", { expression: `document.querySelector(".page").style.top="${-shift}px"` });
    await new Promise((r) => setTimeout(r, 250));
    shots.push(PNG.sync.read(Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64")));
  }
  return shots;
}

// Sharpness at each row: how far the lines stand out of the ground over one period of them (18 device pixels).
function profile(shots) {
  const { width, height } = shots[0], rows = [];
  const px = (img, x, y) => { const i = (y * width + x) * 4; return (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3; };
  for (let y = 0; y + 18 <= height; y++) {
    let total = 0;
    for (const img of shots) {
      const x = 40; let lo = 255, hi = 0;
      for (let k = 0; k < 18; k++) { const v = px(img, x, y + k); lo = Math.min(lo, v); hi = Math.max(hi, v); }
      total += hi - lo;
    }
    rows.push(total / shots.length);
  }
  return rows;
}

// How much one row's change of sharpness stands out from the change in the rows around it, as a part of the full
// sharpness below the zone. Fading steadily changes every row alike; a hard edge changes one row far more than its
// neighbours. Rows 8 to 141 are the zone (47px at 3x), kept clear of the page edge.
const jump = (rows) => {
  const full = rows.at(-1), d = rows.map((v, y) => (rows[y + 1] ?? v) - v);
  let worst = 0;
  for (let y = 16; y < 141; y++) {
    let around = 0, n = 0;
    for (let k = 7; k <= 12; k++) { around += d[y - k] + d[y + k]; n += 2; }
    worst = Math.max(worst, Math.abs(d[y] - around / n) / full);
  }
  return worst;
};

for (const [name, pair] of Object.entries(PAIRS)) {
  test(`the top blur grows gradually, with no edge: ${name}`, { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async (t) => {
    const layers = (real.match(/nth-child\(/g) || []).length;
    assert.ok(layers >= 8, "many thin layers");
    const pr = profile(await shoot(t, html(real, layers, pair))); if (process.env.FADE_DEBUG) console.log(pr.slice(0, 150).map((v) => Math.round(v)).join(" "));
    const smooth = jump(pr);
    assert.ok(smooth < 0.04, `largest step from one row to the next: ${(smooth * 100).toFixed(1)}% of full sharpness`);
    // The same check must see the hard edge of the old three layers.
    const edge = jump(profile(await shoot(t, html(old, 3, pair))));
    if (process.env.FADE_DEBUG) console.log("OLD", edge);
    assert.ok(edge > smooth * 2 && edge > 0.06, `the old edge ${(edge * 100).toFixed(1)}% against ${(smooth * 100).toFixed(1)}%`);
  });
}

test("the blur starts from nothing at the bottom of the zone and is strongest at the top", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async (t) => {
  const layers = (real.match(/nth-child\(/g) || []).length;
  const rows = profile(await shoot(t, html(real, layers, PAIRS["dark lines on the light page"])));
  assert.ok(rows[140] > 0.97 * rows.at(-1), "no loss of sharpness at the lower end");
  assert.ok(rows[8] < 0.6 * rows.at(-1), "clearly soft at the top");
});
