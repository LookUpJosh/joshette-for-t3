import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { stillFollowing } from "../web/src/followLatest.ts";
import { clearAway, frameHelper, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

test("only the reader moving up stops the chat from following", () => {
  const at = (top, height = 2000, view = 800) => ({ top, height, view });
  assert.equal(stillFollowing(true, at(1200), at(1100)), false, "reader scrolls up");
  assert.equal(stillFollowing(true, at(1200), at(1200, 2060)), true, "reply buttons arrive below");
  assert.equal(stillFollowing(true, at(1200), at(1140, 3700)), true, "box empties and a long reply lands");
  assert.equal(stillFollowing(true, at(1200), at(1200, 2000, 400)), true, "keyboard opens");
  assert.equal(stillFollowing(true, at(600), at(900)), true, "our own glide on its way down");
  assert.equal(stillFollowing(false, at(500), at(700)), false, "reader comes part of the way back");
  assert.equal(stillFollowing(false, at(1100), at(1180)), true, "reader returns to the end");
});

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));

// Runs inside the page, against the real hook.
const page = `
${frameHelper}
import React, { useRef } from "react";
import { createRoot } from "react-dom/client";
import { useFollowLatest } from "./followLatest";
let chat;
function Chat({ ready }) {
  const ref = useRef(null);
  chat = useFollowLatest(ref, "main");
  React.useEffect(() => { ready(); }, []);
  return <div ref={ref} id="list" onScroll={chat.onScroll} style={{ height: 600, overflowY: "auto" }}><div id="rows" /></div>;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
window.run = async () => {
  // A browser that just started draws nothing for a third of a second, longer on a busy computer, and without a frame nothing can scroll.
  await drawn(30);
  // Opened here, not with the page: a chat jumps to its end only in its first second, and a busy computer may ask later than that.
  await new Promise(ready => createRoot(document.getElementById("root")).render(<Chat ready={ready} />));
  const list = document.getElementById("list"), rows = document.getElementById("rows"), out = {};
  const add = h => { const d = document.createElement("div"); d.style.height = h + "px"; rows.append(d); return d; };
  const short = () => Math.round(list.scrollHeight - list.scrollTop - list.clientHeight);
  for (let i = 0; i < 6; i++) add(300);
  await wait(300); await drawn(2); out.opened = short();
  await wait(900);
  const reply = add(500); await wait(60); add(56); await wait(1500); out.buttonsMidGlide = short();
  reply.style.height = "900px"; await wait(1500); out.latePicture = short();
  list.style.height = "400px"; await wait(500); out.keyboard = short();
  const box = add(80); await wait(1200); box.remove(); void list.scrollTop; await new Promise(requestAnimationFrame); add(1700); await wait(1800); out.sendThenLongReply = short();
  list.scrollTop -= 300; await wait(200); const top = list.scrollTop; add(700); await wait(1200); out.pulledDown = Math.abs(list.scrollTop - top); out.arrow = chat.away;
  chat.follow(); await wait(1800); out.jumped = short();
  return out;
};`;

test("late buttons, pictures and the keyboard never hide the end, and a reader is left alone", { skip: !browser && "no Edge or Chrome", timeout: 60_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-follow-"));
  const js = (await build({ stdin: { contents: page, resolveDir: "web/src", loader: "tsx" }, bundle: true, write: false, format: "iife",
    define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
    "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 9, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise(r => setTimeout(r, 200));
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.endsWith("p.html"));
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const call = (id, method, params) => new Promise(resolve => {
    ws.addEventListener("message", e => { const m = JSON.parse(e.data); if (m.id === id) resolve(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call(3, "Emulation.setFocusEmulationEnabled", { enabled: true });
  await call(4, "Page.bringToFront");
  await call(1, "Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  const { result, exceptionDetails } = await call(2, "Runtime.evaluate", { expression: "run()", awaitPromise: true, returnByValue: true });
  assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
  const { arrow, ...gaps } = result.value;
  for (const [name, gap] of Object.entries(gaps)) assert.ok(gap <= 2, `${name}: ${gap}px`);
  assert.equal(arrow, true);
});
