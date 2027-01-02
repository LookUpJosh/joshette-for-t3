import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { hiddenEdges } from "../web/src/components/MarkdownTable.tsx";
import { clearAway, frameHelper, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

test("a box that slides sideways has fades only at the edges with more behind them", () => {
  assert.deepEqual(hiddenEdges(0, 300, 300), { left: false, right: false }, "fits: nothing");
  assert.deepEqual(hiddenEdges(0, 300, 301), { left: false, right: false }, "less than a pixel is not more");
  assert.deepEqual(hiddenEdges(0, 300, 520), { left: false, right: true });
  assert.deepEqual(hiddenEdges(100, 300, 520), { left: true, right: true });
  assert.deepEqual(hiddenEdges(220, 300, 520), { left: true, right: false }, "at the far end");
  assert.deepEqual(hiddenEdges(219.6, 300, 520), { left: true, right: false }, "fractional positions on a phone");
});

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));

const css = fs.readFileSync("web/src/index.css", "utf8");
const prose = css.slice(css.indexOf("/* Editorial Markdown Prose */"), css.indexOf("@keyframes pulse-soft"));
const bubble = [...css.matchAll(/\.duet-(?:prose\.)?bubble \{[^}]*\}/g)].map((m) => m[0]).join("\n");
const real = fs.readFileSync("web/src/components/mdTable.css", "utf8");
// The Tailwind utilities the bubble and chat use, with their usual meaning, and the colours in both schemes.
const styles = `
:root{--text-primary:#1e1426;--text-secondary:#4a3d57;--border-subtle:#e4dcea;--border-strong:#c9bdd6;--bg-subtle:#f5f1f8;--bg-assistant-card:#fff;--accent:#6b2ca6;--code-inline-bg:#efe8f5;--font-serif:Georgia,serif;--font-mono:monospace}
@media (prefers-color-scheme: dark){:root{--text-primary:#f1e9f8;--text-secondary:#cbbfd8;--border-subtle:#3a2f47;--border-strong:#55466a;--bg-subtle:#241c2d;--bg-assistant-card:#1b1523;--accent:#a864f0;--code-inline-bg:#2d2338}}
html,body{margin:0;font-family:system-ui,sans-serif;background:var(--bg-assistant-card);color:var(--text-primary)}
*{box-sizing:border-box}.flex{display:flex}.flex-col{flex-direction:column}.w-fit{width:fit-content}.max-w-full{max-width:100%}
#chat,#older{height:600px;overflow-x:hidden;overflow-y:auto;padding:0 16px;box-sizing:border-box}
#col{max-width:672px;margin:0 auto}#col>*{margin-bottom:18px}
${prose}
${bubble}
${real}`;

const WIDE = [
  "| Session | Status | Notes |",
  "|---|---|---|",
  "| [Harbor: build pipeline](https://example.com/a) | Running | Waiting on the compiler cache to warm up before the integration suite can start in earnest |",
  "| [Garden: irrigation schedule](https://example.com/b) | Done | https://example.com/a/very/long/path/with/no/spaces/at/all/that/keeps/going/and/going/and/going/forever?x=1 |",
  "| [Lantern: release notes](https://example.com/c) | Blocked | Needs a review |",
].join("\n");
const SMALL = "| Name | Count |\n|---|---|\n| apples | 3 |\n| pears | 12 |";

const page = `
${frameHelper}
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { tableComponents } from "./components/MarkdownTable";
import { useFollowLatest } from "./followLatest";
import { useOlderMessages } from "./olderMessages";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
Object.defineProperty(document, "hidden", { get: () => false });
const WIDE = ${JSON.stringify(WIDE)}, SMALL = ${JSON.stringify(SMALL)};
const Md = ({ text }) => <ReactMarkdown remarkPlugins={[remarkGfm]} components={tableComponents}>{text}</ReactMarkdown>;
const Bubble = ({ text }) => <div className="flex w-fit max-w-full flex-col"><div className="duet-prose duet-bubble w-fit max-w-full" data-cite="m"><Md text={text} /></div></div>;
let setText, follow;
function Chat() {
  const box = React.useRef(null);
  const [text, set] = React.useState(WIDE);
  setText = set;
  follow = useFollowLatest(box, "main");
  return <div ref={box} id="chat" onScroll={follow.onScroll}><div id="col">
    <div style={{ height: 500 }}>earlier messages</div>
    <Bubble text={"Here is the list.\\n\\n" + text} />
    <Bubble text={"And a small one:\\n\\n" + SMALL} />
    <div style={{ height: 900 }}>later messages</div>
  </div></div>;
}

// Older messages, with tables in them, arriving above while the reader holds a line.
const at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString();
const msg = (i) => ({ id: "m" + i, channelId: "c", role: "assistant", content: i % 3 ? "plain " + i : "Row " + i + "\\n\\n" + WIDE, createdAt: at(i) });
const range = (a, b) => Array.from({ length: b - a }, (_, i) => msg(a + i));
window.fetch = async (url) => {
  const before = new URL(url, "http://x").searchParams.get("before"), end = before ? +before.slice(1) : 1000, start = Math.max(0, end - 40);
  await wait(30);
  return new Response(JSON.stringify({ messages: range(start, end), more: start > 0 }), { status: 200, headers: { "content-type": "application/json" } });
};
const Older = () => {
  const box = React.useRef(null), [live] = React.useState(() => range(1000, 1250));
  const f = useFollowLatest(box, "c"), h = useOlderMessages(box, "c", live, f.followingRef);
  return <div ref={box} id="older" onScroll={() => { f.onScroll(); h.onScroll(); }}><div id="col">{h.messages.map((m) => <div key={m.id} data-msg={m.id}><Bubble text={m.content} /></div>)}</div></div>;
};
window.mountOlder = () => { document.getElementById("chat").style.display = "none"; const d = document.createElement("div"); document.body.append(d); createRoot(d).render(<Older />); };

const q = (s, root = document) => root.querySelector(s);
const wide = () => q(".duet-table-scroll");
window.chain = () => { const out = []; for (let e = wide(); e && e.id !== "chat"; e = e.parentElement) out.push(e.tagName + "." + e.className.slice(0, 30) + " w=" + Math.round(e.getBoundingClientRect().width) + " l=" + Math.round(e.getBoundingClientRect().left)); return out; };
window.overflowers = () => { const c = q("#chat"), r = c.getBoundingClientRect(); return [...c.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > r.right - 16 + 0.5 && !e.closest(".duet-table-scroll")).map((e) => e.tagName + "." + e.className + " " + Math.round(e.getBoundingClientRect().right) + "/" + Math.round(r.right)).slice(0, 6); };
window.setText = (t) => flushSync(() => setText(t));
window.linkCheck = () => {
  const w = wide(), a = w.querySelector("a"); w.scrollLeft = 0; a.scrollIntoView({ block: "center", inline: "nearest" });
  const r = a.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return t === a || a.contains(t);
};
window.measure = () => {
  const out = {}, w = wide(), chat = q("#chat"), tables = [...document.querySelectorAll(".duet-table-scroll")], small = tables[1];
  const bubbleBox = w.closest(".duet-bubble").getBoundingClientRect();
  out.page = [document.documentElement.scrollWidth, document.documentElement.clientWidth];
  out.chatSideways = chat.scrollWidth - chat.clientWidth;
  out.scroll = [w.scrollWidth, w.clientWidth, Math.round(w.scrollLeft)];
  out.scrollerInsideBubble = w.getBoundingClientRect().right <= bubbleBox.right + 0.5 && w.getBoundingClientRect().left >= bubbleBox.left - 0.5;
  out.attrs = [w.parentElement.hasAttribute("data-more-left"), w.parentElement.hasAttribute("data-more-right")];
  out.fades = [getComputedStyle(w).getPropertyValue("--fade-left").trim(), getComputedStyle(w).getPropertyValue("--fade-right").trim()];
  out.mask = (getComputedStyle(w).maskImage || getComputedStyle(w).webkitMaskImage || "").slice(0, 40);
  out.focusable = [w.tabIndex, w.getAttribute("role"), w.getAttribute("aria-label")];
  // Words that were cut in the middle: a word whose pieces sit on more than one line.
  const broken = [], cells = [...w.querySelectorAll("th,td")];
  for (const cell of cells) {
    if (cell.dataset.long) continue;
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      for (const m of n.textContent.matchAll(/\\S+/g)) {
        const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
        const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
        if (tops.size > 1) broken.push(m[0]);
      }
    }
  }
  out.broken = broken;
  const cellBox = [...w.querySelectorAll(".duet-cell")].map((c) => Math.round(c.getBoundingClientRect().width));
  out.widest = Math.max(...cellBox);
  const urlCell = [...w.querySelectorAll("td")].find((c) => c.textContent.startsWith("https://"));
  const lineHeight = parseFloat(getComputedStyle(urlCell).lineHeight) || 20;
  out.urlLines = Math.round(urlCell.getBoundingClientRect().height / lineHeight);
  out.headerOneLine = [...w.querySelectorAll("th")].map((c) => Math.round(c.getBoundingClientRect().height));
  out.small = { scroll: [small.scrollWidth, small.clientWidth], tabIndex: small.tabIndex, role: small.getAttribute("role"), attrs: [small.parentElement.hasAttribute("data-more-left"), small.parentElement.hasAttribute("data-more-right")],
    mask: getComputedStyle(small).getPropertyValue("--fade-left").trim() + "/" + getComputedStyle(small).getPropertyValue("--fade-right").trim(),
    narrowerThanBubble: small.querySelector("table").getBoundingClientRect().width < small.closest(".duet-bubble").getBoundingClientRect().width - 20 };
  const a = w.querySelector("a"); const r = a.getBoundingClientRect();
  out.linkOnTop = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === a || a.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  out.linkHref = a.getAttribute("href");
  out.rect = (() => { const t = w.getBoundingClientRect(); return [t.left, t.top, t.width, t.height]; })();
  out.chatTop = Math.round(chat.scrollTop);
  return out;
};
window.chatGap = () => { const c = q("#chat"); return Math.round(c.scrollHeight - c.scrollTop - c.clientHeight); };
window.run = async () => {
  await drawn(30);
  createRoot(document.getElementById("root")).render(<Chat />);
  await wait(300); await drawn();
  return true;
};
window.scrollChat = (y) => { q("#chat").scrollTop = y; };
window.scrollTable = (x) => { wide().scrollLeft = x; };
window.focusTable = () => { wide().focus(); return document.activeElement === wide(); };
window.streamRows = async () => {
  // A reply arrives row by row at the end of the chat.
  const out = [], rows = WIDE.split("\\n");
  follow.follow();
  for (let n = 2; n <= rows.length; n++) {
    window.setText(rows.slice(0, n).join("\\n")); await wait(150); await drawn();
    const w = wide();
    out.push({ n, gap: window.chatGap(), right: w.parentElement.hasAttribute("data-more-right"), over: w.scrollWidth > w.clientWidth + 1 });
  }
  return out;
};
window.olderCheck = async () => {
  window.mountOlder(); for (let i = 0; i < 60 && document.querySelectorAll("#older [data-msg]").length < 250; i++) await wait(50); await wait(200); await drawn();
  const box = document.getElementById("older"), ids = () => [...box.querySelectorAll("[data-msg]")].map((e) => +e.dataset.msg.slice(1));
  const place = () => { const e = [...box.querySelectorAll("[data-msg]")].find((e) => e.getBoundingClientRect().bottom > 0); return e.dataset.msg + "@" + Math.round(e.getBoundingClientRect().top); };
  const out = { sideways: 0 };
  box.scrollTop = 1500; await wait(30); const was = place();
  for (let i = 0; i < 100 && ids()[0] !== 960; i++) await wait(50);
  await wait(200);
  out.first = ids()[0]; const pn = (x) => [x.split("@")[0], +x.split("@")[1]]; const [wi, wt] = pn(was), [ni, nt] = pn(place()); out.held = (wi === ni && Math.abs(wt - nt) <= 2) || [was, place()];
  out.sideways = Math.max(box.scrollWidth - box.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth);
  out.tables = box.querySelectorAll(".duet-table-scroll").length;
  return out;
};
`;

async function drive(t, scheme, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-mdtable-"));
  const js = (await build({ stdin: { contents: page, resolveDir: path.resolve("web/src"), loader: "tsx" }, bundle: true, write: false, format: "iife", outdir: dir,
    loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' } })).outputFiles.find((f) => f.path.endsWith(".js")).text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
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
  const ev = async (expression) => {
    const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert.ok(!exceptionDetails, JSON.stringify(exceptionDetails?.exception?.description ?? exceptionDetails));
    return result.value;
  };
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await call("Page.bringToFront");
  // An iPhone: 375 wide, touch, two pixels to a point.
  await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 700, deviceScaleFactor: 2, mobile: true });
  await call("Emulation.setTouchEmulationEnabled", { enabled: true });
  await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "no-preference" }] });
  for (let i = 0; i < 150 && (await ev("typeof run")) !== "function"; i++) await new Promise((r) => setTimeout(r, 100));
  await ev("run()");
  return body({ call, ev });
}

for (const scheme of ["light", "dark"]) {
  test(`a wide table in a reply at iPhone width, ${scheme}: whole words, only the table slides, the fade shows what is hidden`, { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
    await drive(t, scheme, async ({ call, ev }) => {
      await ev("document.querySelector('.duet-table-scroll td:nth-child(3)') && [...document.querySelectorAll('.duet-table-scroll td')].filter(c => c.textContent.startsWith('https://')).forEach(c => c.dataset.long = '1')");
      const m = await ev("measure()");
      assert.deepEqual(m.broken, [], "no word is cut in the middle");
      assert.ok(m.widest <= 17 * 16 + 1, `a cell is at most 17rem wide: ${m.widest}`);
      assert.ok(m.urlLines >= 2, `a very long address wraps: ${m.urlLines} lines`);
      assert.ok(m.headerOneLine.every((h) => h < 50), `headers stay on one line: ${m.headerOneLine}`);
      assert.ok(m.scroll[0] > m.scroll[1], `wider than the bubble: ${m.scroll}`);
      assert.equal(m.scrollerInsideBubble, true);
      assert.ok(m.page[0] <= m.page[1], `the page never slides sideways: ${m.page}`);
      assert.equal(m.chatSideways, 0, "nor does the chat: " + JSON.stringify(await ev("overflowers()")) + JSON.stringify(await ev("chain()")));
      assert.deepEqual(m.attrs, [false, true], "more to the right only");
      assert.deepEqual(m.fades, ["0px", "28px"]);
      assert.match(m.mask, /linear-gradient/);
      assert.deepEqual([m.focusable[0], m.focusable[1]], [0, "region"], "the keyboard can reach a table that slides");
      assert.match(m.focusable[2], /Scrolls sideways/);
      assert.equal(m.small.tabIndex, -1, "a table that fits is not a keyboard stop");
      assert.equal(m.small.role, null);
      assert.deepEqual(m.small.scroll[0], m.small.scroll[1], "a table that fits has no slider");
      assert.deepEqual(m.small.attrs, [false, false]);
      assert.equal(m.small.mask, "0px/0px");
      assert.equal(m.small.narrowerThanBubble, true, "and looks as it did: as wide as its words");
      assert.equal(await ev("linkCheck()"), true, "links in cells stay tappable");
      assert.equal(m.linkHref, "https://example.com/a");

      // Slide with a finger: only the table moves.
      await ev("scrollChat(300)");
      const before = await ev("measure()");
      const [x, y, w, h] = before.rect;
      await call("Input.synthesizeScrollGesture", { x: x + w - 20, y: y + h / 2, xDistance: -180, yDistance: 0, gestureSourceType: "mouse", speed: 600 });
      await new Promise((r) => setTimeout(r, 400));
      const slid = await ev("measure()");
      assert.ok(slid.scroll[2] > 60, `the table slid: ${slid.scroll[2]}`);
      assert.equal(slid.chatTop, before.chatTop, "the chat did not move");
      assert.ok(slid.page[0] <= slid.page[1] && slid.chatSideways === 0, "nothing else slid");
      assert.deepEqual(slid.attrs, [true, true], "hidden on both sides in the middle");

      // The far end: the fade there is gone.
      await ev("scrollTable(100000)");
      await new Promise((r) => setTimeout(r, 200));
      const end = await ev("measure()");
      assert.deepEqual(end.attrs, [true, false]);
      assert.deepEqual(end.fades, ["28px", "0px"]);
      await ev("scrollTable(0)");
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual((await ev("measure()")).attrs, [false, true]);

      // Up and down from the table is the chat's.
      const top = await ev("measure()");
      await call("Input.synthesizeScrollGesture", { x: top.rect[0] + 60, y: top.rect[1] + top.rect[3] / 2, xDistance: 0, yDistance: -120, gestureSourceType: "mouse", speed: 600 });
      await new Promise((r) => setTimeout(r, 400));
      const down = await ev("measure()");
      assert.ok(down.chatTop > top.chatTop + 40, `a vertical move that began on the table scrolled the chat: ${top.chatTop} -> ${down.chatTop}`);
      assert.equal(down.scroll[2], 0, "and not the table");

      // The keyboard.
      assert.equal(await ev("focusTable()"), true);
      for (const type of ["rawKeyDown", "keyUp"]) await call("Input.dispatchKeyEvent", { type, key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
      await new Promise((r) => setTimeout(r, 400));
      assert.ok((await ev("measure()")).scroll[2] > 0, "arrow keys slide the table");
    });
  });
}

test("a table that streams in row by row keeps the chat at its end, and its fade follows", { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
  await drive(t, "light", async ({ ev }) => {
    await ev("scrollChat(100000)");
    await new Promise((r) => setTimeout(r, 300));
    const rows = await ev("streamRows()");
    for (const r of rows) assert.ok(r.gap <= 2, `row ${r.n}: ${r.gap}px short of the end`);
    const last = rows.at(-1);
    assert.equal(last.over, true);
    assert.equal(last.right, true, "the fade appears once a row is wider than the bubble");
    assert.equal(rows[0].over, false, "the header alone fits");
    assert.equal(rows[0].right, false);
  });
});

test("older messages with tables arrive above without moving the line being read, and nothing slides sideways", { skip: !browser && "no Edge or Chrome", timeout: 120_000 }, async (t) => {
  await drive(t, "light", async ({ ev }) => {
    const r = await ev("olderCheck()");
    assert.equal(r.first, 960, "a page of older messages arrived");
    assert.equal(r.held, true);
    assert.equal(r.sideways, 0);
    assert.ok(r.tables > 5, "with tables in them");
  });
});
