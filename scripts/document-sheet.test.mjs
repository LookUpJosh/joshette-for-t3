import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { findBlock } from "../web/src/docPlace.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

test("the same block is found again after the text changed", () => {
  const blocks = (...t) => t.map((text) => ({ text, tag: "P" }));
  assert.equal(findBlock(blocks("a", "b", "c"), { text: "b", tag: "P", index: 5 }), 1);
  assert.equal(findBlock(blocks("x", "b", "a", "b"), { text: "b", tag: "P", index: 3 }), 3, "the nearer of two equal blocks");
  assert.equal(findBlock(blocks("x", "y"), { text: "b", tag: "P", index: 0 }), -1);
  assert.equal(findBlock([{ text: "b", tag: "H2" }], { text: "b", tag: "P", index: 0 }), -1, "a different kind of block is not it");
});

test("a document reads as formatted text, and raw HTML in it never runs", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-docmd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const entry = `
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { DocMarkdown } from "./components/DocMarkdown";
    export const render = (text) => renderToStaticMarkup(<DocMarkdown text={text} />);`;
  const out = await build({ stdin: { contents: entry, resolveDir: path.resolve("web/src"), loader: "tsx" }, bundle: true, write: false, format: "cjs",
    platform: "node", define: { "process.env.NODE_ENV": '"production"' }, nodePaths: [path.resolve("node_modules")] });
  const file = path.join(dir, "render.cjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  const { render } = await import(pathToFileURL(file).href);

  const nice = render("# Big heading\n\nSome **bold** and *slanted* words, a [link](https://example.com).\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  assert.match(nice, /<h1>Big heading<\/h1>/);
  assert.match(nice, /<strong>bold<\/strong>/);
  assert.match(nice, /<li>one<\/li>/);
  assert.match(nice, /<table>/);
  assert.doesNotMatch(nice, /#|\*\*/, "no Markdown symbols show");
  assert.match(nice, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">link<\/a>/);

  const hostile = render([
    "<script>alert(1)</script>",
    "",
    '<img src=x onerror="alert(2)">',
    "",
    '<iframe src="https://evil.example"></iframe>',
    "",
    "<div onclick=\"alert(3)\">click</div>",
    "",
    "[bad](javascript:alert(4))",
    "",
    "![pic](javascript:alert(5))",
    "",
    '<a href="javascript:alert(6)">raw link</a>',
    "",
    "`<script>` stays text in code",
  ].join("\n"));
  // Shown as text (escaped), never as elements: no tag opens, and no link or picture keeps a javascript: address.
  assert.doesNotMatch(hostile, /<(script|iframe|div|img|a)\b[^>]*(onerror|onclick|javascript:)/i);
  assert.doesNotMatch(hostile, /<(script|iframe|div)\b/i);
  assert.doesNotMatch(hostile, /(href|src)="javascript:/i);
  assert.match(hostile, /<p><span>bad<\/span><\/p>/, "the link stays as words, without an address");
  assert.match(hostile, /alert\(1\)/, "shown as text, not dropped silently");
  assert.match(render("![fine](/api/uploads/att_ab12/a.png)"), /<img src="\/api\/uploads\/att_ab12\/a.png" alt="fine" loading="lazy"/);
  assert.match(render("![fine](https://example.com/a.png)"), /“fine” not shown/, "the page may not load pictures from elsewhere, so words stand there");
});

const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));

// The real sheet in a real browser, over a chat that is scrolled somewhere.
const page = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { DocumentSheet } from "./components/DocumentSheet";
import { RightPanel } from "./components/RightPanel";
import { rememberDocument } from "./documentText";
const calls = [], restored = [], saved = [];
let closed = 0, set;
window.fetch = async (url) => {
  calls.push(String(url));
  const rows = String(url).endsWith("/versions") ? { versions: [{ id: "v1", title: "Plan", at: "2026-12-23T10:00:00Z", by: "zeus", chars: 120, preview: "First draft of it" }] } : {};
  return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
};
const body = (from, to, extra = "") => Array.from({ length: to - from }, (_, i) => "Paragraph " + (from + i) + " " + "word ".repeat(40) + extra).join("\\n\\n");
const art = (content, updatedAt, more = {}) => ({ id: "art1", title: "Plan", type: "doc", content, pinnedToSidebar: false, createdAt: "2026-12-20T10:00:00Z", updatedAt, versionCount: 1, ...more });
function App() {
  const [s, setS] = useState({ open: true, art: art(body(0, 60), "2026-12-24T10:00:00Z") });
  set = setS;
  if (s.panel) return <RightPanel selectedArtifactId={s.selected} snapshot={{
    artifacts: [s.panel], pendingCards: [], settings: {}, t3: { pendingRequests: [], threads: [], projects: [] }
  }} />;
  return <div>
    <div id="chat" style={{ height: 400, overflow: "auto" }}><div style={{ height: 3000 }}>chat</div></div>
    {s.open && <DocumentSheet artifact={s.art} listedVersion={s.listedVersion} onClose={() => { closed++; setS((x) => ({ ...x, open: false })); }}
      onSave={async (id, patch) => { saved.push([id, patch]); }} onRestore={async (id, v) => { restored.push([id, v]); }} />}
  </div>;
}
createRoot(document.getElementById("root")).render(<App />);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => document.querySelector(s);
const click = (el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
const byLabel = (l) => q('[aria-label="' + l + '"]');
const byText = (tag, t) => [...document.querySelectorAll(tag)].find((e) => e.textContent.trim().startsWith(t));
window.run = async () => {
  const out = {};
  await wait(300);
  document.getElementById("chat").scrollTop = 700;
  await wait(400);
  const sheet = q(".duet-doc-sheet"), r = sheet.getBoundingClientRect(), cs = getComputedStyle(sheet);
  out.sheet = { top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), radius: cs.borderTopLeftRadius + "/" + cs.borderTopRightRadius, bottomRadius: cs.borderBottomLeftRadius };
  out.title = q("h1").textContent;
  out.headings = document.querySelectorAll(".duet-doc-body p").length;
  out.symbols = /\\*\\*|^#/m.test(q(".duet-doc-body").textContent);
  out.hasX = !!byLabel("Close document");
  out.focus = document.activeElement === byLabel("Close document");
  out.labelled = q('[role="dialog"]').getAttribute("aria-label");
  // The reader is part way down. Zeus rewrites the document with new paragraphs above and a change below.
  const scroller = q(".duet-doc-sheet .overflow-y-auto");
  scroller.scrollTop = 2400; await wait(200);
  const paragraphs = () => [...document.querySelectorAll(".duet-doc-body p")];
  const first = paragraphs().find((p) => p.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top + 4);
  const keep = first.textContent, was = first.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  set({ open: true, art: art(body(100, 112) + "\\n\\n" + body(0, 60, "!") .replace(/!/g, "") + "\\n\\nA new ending.", "2026-12-24T11:00:00Z") });
  await wait(300);
  const again = paragraphs().find((p) => p.textContent === keep);
  out.sameLine = !!again;
  out.moved = again ? Math.round(again.getBoundingClientRect().top - scroller.getBoundingClientRect().top - was) : null;
  out.grew = scroller.scrollTop > 2400;
  out.notice = q('[role="status"]') && q('[role="status"]').textContent;
  // Earlier versions.
  click(byLabel("Earlier versions")); await wait(300);
  out.fetched = calls.some((c) => c.endsWith("/api/artifacts/art1/versions"));
  out.history = q('section[aria-label="Earlier versions"]').textContent;
  click(byText("button", "Restore")); await wait(100);
  out.confirm = !!byText("button", "Put this back");
  click(byText("button", "Put this back")); await wait(200);
  out.restored = JSON.stringify(restored);
  out.backToRead = !!q(".duet-doc-body");
  // Editing: a change from outside does not eat the draft.
  click(byLabel("Edit")); await wait(100);
  const area = q("textarea");
  out.draftStart = area.value.startsWith("Paragraph 100");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  setter.call(area, "my own words"); area.dispatchEvent(new Event("input", { bubbles: true })); await wait(50);
  set({ open: true, art: art("Zeus wrote this meanwhile", "2026-12-24T12:00:00Z") }); await wait(200);
  out.draftKept = q("textarea").value;
  out.warning = !!q('[role="alert"]');
  click(byText("button", "Save")); await wait(200);
  out.saved = JSON.stringify(saved);
  // Closing: the chat is where it was.
  click(byLabel("Close document")); await wait(100);
  out.closed = closed; out.sheetGone = !q(".duet-doc-sheet"); out.chatTop = document.getElementById("chat").scrollTop;
  const posted = [];
  const version = "2026-12-25T10:00:00Z";
  const showPage = async (html, at = version) => {
    set({ open: true, listedVersion: version, art: art(html, at, { type: "html" }) });
    await wait(200);
  };
  await showPage("<p>Garden</p>");
  out.legacy = q("iframe")?.getAttribute("sandbox");
  set({ open: false }); await wait(200);
  window.webkit = { messageHandlers: { zeusPage: { postMessage: html => posted.push(html) } } };
  await showPage("<p>Old</p>", "2026-12-24T10:00:00Z");
  await showPage("<p>Current</p>");
  out.noFrame = !q("iframe");
  await showPage("<p>Revised</p>");
  click(byLabel("Earlier versions")); await wait(200);
  click(byLabel("Back to the document")); await wait(200);
  click(byText("button", "Open live page"));
  out.posted = posted.slice();
  const panel = async (id, selected = null) => {
    const doc = art("<p>" + id + "</p>", version, { type: "html", id });
    rememberDocument(doc);
    set({ panel: doc, selected }); await wait(200);
  };
  await panel("Basil");
  click(byText("button", "Document")); await wait(200);
  await panel("Mint");
  out.panelBeforeTap = posted.length;
  click(byText("button", "Open live page"));
  await panel("Thyme", "Thyme");
  out.panelPages = posted.slice(out.panelBeforeTap);
  return out;
};`;

test("the sheet covers the chat, keeps the reader's line when the text changes, offers earlier versions and closes back to the chat", { skip: !browser && "no Edge or Chrome", timeout: 90_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-sheet-"));
  const js = (await build({ stdin: { contents: page, resolveDir: path.resolve("web/src"), loader: "tsx" }, bundle: true, write: false, format: "iife", outdir: dir,
    loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' } })).outputFiles.find((f) => f.path.endsWith(".js")).text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=400"><style>:root{--bar-top:0px}html,body{margin:0}
    /* The Tailwind utilities the sheet uses, with their usual meaning. */
    .fixed{position:fixed}.absolute{position:absolute}.inset-0{inset:0}.inset-x-0{left:0;right:0}.bottom-0{bottom:0}
    .flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1 1 0%}.min-h-0{min-height:0}.overflow-hidden{overflow:hidden}.overflow-y-auto{overflow-y:auto}</style><body><div id="root"></div><script>window.onerror = (m, s, l, c, e) => { window.__err = String(e && e.stack || m); };</script><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run", "--window-size=400,800",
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
  const call = (id, method, params) => new Promise((resolve) => {
    ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id === id) resolve(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  for (let i = 0; i < 150; i++) {
    const { result: loaded } = await call(100 + i, "Runtime.evaluate", { expression: "typeof run", returnByValue: true });
    if (loaded.value === "function") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const { result, exceptionDetails } = await call(2, "Runtime.evaluate", { expression: "run()", awaitPromise: true, returnByValue: true });
  const failed = (await call(3, "Runtime.evaluate", { expression: "window.__err", returnByValue: true })).result.value;
  assert.ok(!exceptionDetails, JSON.stringify(exceptionDetails?.exception?.description ?? exceptionDetails) + " " + failed);
  const r = result.value;
  assert.equal(r.sheet.top, 10, "just below the top, over the whole chat");
  assert.ok(r.sheet.bottom >= 700, `reaches the bottom: ${r.sheet.bottom}`);
  assert.equal(r.sheet.radius, "28px/28px");
  assert.equal(r.sheet.bottomRadius, "0px");
  assert.equal(r.title, "Plan");
  assert.equal(r.hasX, true);
  assert.equal(r.focus, true);
  assert.equal(r.labelled, "Plan");
  assert.equal(r.sameLine, true);
  assert.ok(Math.abs(r.moved) <= 2, `the line being read moved ${r.moved}px`);
  assert.equal(r.grew, true, "text above was added, so the reader was carried down with it");
  assert.equal(r.notice, "Updated");
  assert.equal(r.fetched, true);
  assert.match(r.history, /replaced by Zeus/);
  assert.match(r.history, /First draft of it/);
  assert.equal(r.confirm, true, "restoring asks first");
  assert.equal(r.restored, '[["art1","v1"]]');
  assert.equal(r.backToRead, true);
  assert.equal(r.draftStart, true);
  assert.equal(r.draftKept, "my own words");
  assert.equal(r.warning, true);
  assert.equal(r.saved, '[["art1",{"title":"Plan","content":"my own words"}]]');
  assert.equal(r.closed, 1);
  assert.equal(r.sheetGone, true);
  assert.equal(r.chatTop, 700, "the chat is where it was");
  assert.equal(r.legacy, "allow-scripts");
  assert.equal(r.noFrame, true);
  assert.deepEqual(r.posted, ["<p>Current</p>", "<p>Revised</p>"], "once on open, latest text on retry");
  assert.equal(r.panelBeforeTap, 2, "a change of first document cannot open a viewer");
  assert.deepEqual(r.panelPages, ["<p>Mint</p>", "<p>Thyme</p>"]);
});
