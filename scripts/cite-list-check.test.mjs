import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { build as buildStyles } from "vite";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { readQuotes, withQuotes } from "../server/src/duet/quotes.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

/** An outside check of the numbers in copied and cited lists: exact text, in the chat and on a session page. */
const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));
/** cite.ts before list numbers, to compare with. Identical public copy of the old file. */
const before = execFileSync("git", ["show", "2a79b42:web/src/cite.ts"], { encoding: "utf8" });

const MESSAGES = {
  three: "Steps for soup:\n\n3. Peel **onions** now\n4. Boil water\n5. Serve `hot bowls`\n\nEnjoy it.",
  next: "1. Viola\n2. Willow",
  inNumbers: "1. Alder tree\n   1. Birch leaf\n   2. Cedar cone\n2. Dogwood\n   - Dahlia\n   - Daisy\n3. Dill",
  inBullets: "- Elm bark\n  1. Fir twig\n  2. Gum nut\n- Hazel",
  paragraphs: "9. Iris first\n\n   Iris second\n\n   ```\n   npm run iris\n     indented\n   ```\n10. Jasmine\n\n    More jasmine\n11. Kale",
  odd: "1. **Lemon** bold\n2. `mint tea`\n3. [Nettle](https://example.com/n) link\n4.\n5. Olive",
  two: "1. Pear\n2. Quince\n\nBetween.\n\n7. Rose\n8. Sage\n\n| Tea | Cup |\n|---|---|\n| green | blue |\n\n1. Thyme\n2. Umbel",
  plain: "## Title\n\nSome *words* and `code`.\n\n- dot one\n\n  more\n- dot two\n\n> quoted\n\n```\na = 1\n\n  b = 2\n```\n\n| H | I |\n|---|---|\n| j | k |",
};
const DETAIL = "Notes:\n\n2. Xylem\n3. Yarrow\n4. Zinnia";

// What is highlighted ("|x" from the start of x, "x|" from its end), then the copied text, then the cited text if it differs.
const CASES = [
  ["a list from 3", "three", "|Steps", "it.|", "Steps for soup:\n\n3. Peel onions now\n4. Boil water\n5. Serve hot bowls\n\nEnjoy it."],
  ["one whole step", "three", "|Boil", "water|", "Boil water", "4. Boil water"],
  ["only its first word", "three", "|Peel", "Peel|", "Peel", "3. Peel"],
  ["inside one step", "three", "|onions", "now|", "onions now"],
  ["from mid-item", "three", "|onions", "bowls|", "onions now\n4. Boil water\n5. Serve hot bowls"],
  ["to mid-item", "three", "|Peel", "Boil|", "3. Peel onions now\n4. Boil"],
  ["mid-item to mid-item", "three", "|now", "Serve|", "now\n4. Boil water\n5. Serve"],
  ["from the middle of a first word", "three", "|eel", "Boil|", "eel onions now\n4. Boil"],
  ["numbered in numbered", "inNumbers", "|Alder", "Dill|", "1. Alder tree\n\n1. Birch leaf\n2. Cedar cone\n\n2. Dogwood\n\nDahlia\nDaisy\n\n3. Dill"],
  ["nested, from the middle of the outer step", "inNumbers", "|tree", "Dogwood|", "tree\n\n1. Birch leaf\n2. Cedar cone\n\n2. Dogwood"],
  ["nested, one inner step", "inNumbers", "|Cedar", "cone|", "Cedar cone", "2. Cedar cone"],
  ["a bullet inside a step", "inNumbers", "|Dahlia", "Dahlia|", "Dahlia"],
  ["a bullet inside a step, and the next step", "inNumbers", "|Daisy", "Dill|", "Daisy\n\n3. Dill"],
  ["numbered in bullets", "inBullets", "|Elm", "Hazel|", "Elm bark\n\n1. Fir twig\n2. Gum nut\n\nHazel"],
  ["paragraphs and code, past 10", "paragraphs", "|Iris first", "Kale|", "9. Iris first\n\nIris second\n\nnpm run iris\n  indented\n\n10. Jasmine\n\nMore jasmine\n\n11. Kale"],
  ["from a second paragraph", "paragraphs", "|Iris second", "Jasmine|", "Iris second\n\nnpm run iris\n  indented\n\n10. Jasmine"],
  ["code inside a step", "paragraphs", "|npm", "indented|", "npm run iris\n  indented"],
  ["two paragraphs of one step", "paragraphs", "|Jasmine", "More jasmine|", "Jasmine\n\nMore jasmine", "10. Jasmine\n\nMore jasmine"],
  ["bold, code, a link and an empty step", "odd", "|Lemon", "Olive|", "1. Lemon bold\n2. mint tea\n3. Nettle link\n5. Olive"],
  ["a step that is bold first", "odd", "|Lemon", "Lemon|", "Lemon", "1. Lemon"],
  ["a step that is code", "odd", "|mint", "tea|", "mint tea", "2. mint tea"],
  ["a step that is a link first", "odd", "|Nettle", "link|", "Nettle link", "3. Nettle link"],
  ["two lists and a table", "two", "|Pear", "Umbel|", "1. Pear\n2. Quince\n\nBetween.\n\n7. Rose\n8. Sage\n\nTea\tCup\ngreen\tblue\n\n1. Thyme\n2. Umbel"],
  ["a table cell to a list", "two", "|blue", "Thyme|", "blue\n\n1. Thyme"],
  // The ends of a highlight that touch a neighbour without taking any of its words.
  ["ends at the very start of the next item", "three", "|Peel", "|Boil", "Peel onions now", "3. Peel onions now"],
  ["begins at the very end of the item before", "three", "now|", "water|", "Boil water", "4. Boil water"],
  ["the last step, to the start of the next paragraph", "three", "|Serve", "|Enjoy", "Serve hot bowls", "5. Serve hot bowls"],
  ["mid-item to the start of the next item", "three", "|onions", "|Boil", "onions now"],
];

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { passagesIn } from "./cite";
import { passagesIn as passagesBefore } from "cite-before";
import { draftNow } from "./drafts";
const say = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const w = window; w.posts = [];
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0];
  if (at === "/api/auth/status") return say({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/sync") return say(SNAPSHOT);
  if (init?.method === "POST" && (at === "/api/chat" || at.endsWith("/send"))) { w.posts.push({ at, ...JSON.parse(init.body) }); return say({ accepted: true }); }
  if (at.endsWith("/older")) return say({ messages: [], more: false, newer: false });
  if (at.startsWith("/api/t3/threads/s1")) return say(THREAD);
  return say({});
};
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; close() {} };
let app;
w.open = at => { app?.unmount(); history.replaceState(null, "", at || "?"); app = createRoot(document.getElementById("root")); app.render(<App />); };
w.cites = id => document.querySelector('[data-cite="' + id + '"]');
w.point = (id, at) => {
  const words = at.replace("|", ""), it = document.createTreeWalker(w.cites(id), 4);
  for (let n; (n = it.nextNode());) { const i = n.data.indexOf(words); if (i >= 0) return [n, at[0] === "|" ? i : i + words.length]; }
  throw Error("no " + words + " in " + id);
};
w.mark = (id, from, id2, to, backwards) => {
  const a = w.point(id, from), b = w.point(id2, to); document.activeElement?.blur?.();
  getSelection().setBaseAndExtent(...(backwards ? [...b, ...a] : [...a, ...b]));
};
w.list = id => { let l = w.cites(id); while (getComputedStyle(l).overflowY !== "auto") l = l.parentElement; return l; };
w.show = id => { const l = w.list(id), r = w.cites(id).getBoundingClientRect(); l.scrollTop += r.top + r.height / 2 - 380; };
w.copied = () => new Promise(r => { addEventListener("copy", e => r(e.clipboardData.getData("text/plain")), { once: true }); if (!document.execCommand("copy")) r("(the browser did not copy)"); });
w.button = () => document.querySelector("[data-cite-button]");
w.quotes = () => JSON.parse(draftNow("quotes:" + (location.search ? "session:s1" : "everything")) || "[]");
w.spot = el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
w.edge = (id, at) => { const [n, i] = w.point(id, at), r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return { x: b.left + 3, y: b.top + b.height / 2 }; };
/** Random highlights in one message, or over two: every one is compared with main and with what is on screen. */
w.random = (id, id2, times, seed) => {
  const next = n => (seed = (seed * 48271) % 2147483647) % n, bad = [], list = w.list(id), nodes = [];
  for (const el of [w.cites(id), ...(id2 === id ? [] : [w.cites(id2)])]) { const it = document.createTreeWalker(el, 5); for (let n; (n = it.nextNode());) nodes.push(n); }
  const spot = () => { const n = nodes[next(nodes.length)]; return [n, next((n.nodeType === 3 ? n.data.length : n.childNodes.length) + 1)]; };
  const bare = s => s.replace(/(^|[\\n\\t ])(?:\\d+\\. )+/g, "$1");
  for (let i = 0; i < times; i++) {
    getSelection().setBaseAndExtent(...spot(), ...spot());
    const words = (f, lone) => f(list, getSelection(), lone).map(p => p.messageId + ":" + p.text).join("##").replaceAll(":", ": ");
    const was = words(passagesBefore), cite = words(passagesIn, true), copy = words(passagesIn, false);
    const fault = why => bad.length < 5 && bad.push({ why, was, cite, copy });
    if (bare(cite) !== was || bare(copy) !== was) fault("words changed");
    if (/\\d+\\. *($|\\n|##)/.test(cite + "##" + copy)) fault("bare number");
    if (getSelection().isCollapsed) continue;
    const range = getSelection().getRangeAt(0);
    for (const li of list.querySelectorAll("ol > li")) {
      if (!li.textContent.trim() || !range.intersectsNode(li)) continue;
      const it = document.createTreeWalker(li, 4); let n; while ((n = it.nextNode()) && !n.data.trim());
      const first = n.data.search(/\\S/), taken = range.comparePoint(n, first) === 0 && range.comparePoint(n, first + 1) <= 0 && !(range.endContainer === n && range.endOffset <= first) && !(range.comparePoint(n, first + 1) > 0);
      const number = li.parentElement.start + [...li.parentElement.children].indexOf(li) + ". " + n.data.trim()[0];
      if (taken && !cite.includes(number)) fault("no " + number);
    }
  }
  return bad;
};
w.open();`;

test("list numbers in copied and cited text", { skip: !browser && "no Edge or Chrome", timeout: 600_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-cite-list-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  store.getState().messagesByChannel.everything.length = 0;
  let n = 0;
  const add = (id, role, content, more) => store.addMessage({ id, channelId: "everything", role, source: "chat", content, createdAt: `2026-01-01T00:00:${String(n++).padStart(2, "0")}.000Z`, ...more });
  for (const [id, text] of Object.entries(MESSAGES)) add(id, "assistant", text);
  add("typed", "user", "1. my own\n2. typed list");
  add("spoken", "assistant", "Here is the short of it.", { source: "voice", detail: DETAIL });
  add("end", "assistant", "That is all.");
  const snapshot = { ...service.getSnapshot(), connected: true };
  const item = (itemId, role, text, position) => ({ itemId, position, role, kind: role + "_message", type: role + "_message", text, createdAt: "2026-01-01T00:00:00Z" });
  const items = [...Object.entries(MESSAGES).map(([id, text], i) => item(id, "assistant", text, i + 1)), item("typed", "user", "1. my own\n2. typed list", 50), item("end", "assistant", "That is all.", 51)];
  const thread = { thread: { threadId: "s1", title: "Build", status: "completed", itemCount: items.length }, pendingRequests: [], items };

  await buildStyles({ configFile: "web/vite.config.ts", logLevel: "error", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const assets = path.join(dir, "web", "assets"), css = fs.readFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith(".css"))), "utf8");
  const old = { name: "cite-before", setup(b) {
    b.onResolve({ filter: /^cite-before$/ }, () => ({ path: "x", namespace: "before" }));
    b.onLoad({ filter: /.*/, namespace: "before" }, () => ({ contents: before || 'export { passagesIn } from "./cite"', loader: "ts", resolveDir: path.resolve("web/src") }));
  } };
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)).replaceAll("THREAD", () => JSON.stringify(thread)), resolveDir: "web/src", loader: "tsx" }, plugins: [old],
    bundle: true, write: false, format: "iife", loader: { ".svg": "dataurl", ".png": "dataurl" }, external: ["*.css"], define: { "process.env.NODE_ENV": '"production"' } })).outputFiles[0].text;
  fs.writeFileSync(path.join(dir, "p.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}</style><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script>`);
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, "--user-data-dir=" + path.join(dir, "profile"), "--no-first-run",
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling",
    "--allow-file-access-from-files", "file:///" + path.join(dir, "p.html").replaceAll("\\", "/")], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    const gone = new Promise(r => proc.once("exit", r));
    ws?.send(JSON.stringify({ id: 1e6, method: "Browser.close" }));
    await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
    proc.kill(); store.flush(); await clearAway(dir);
  });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await wait(200);
    try {
      const port = fs.readFileSync(path.join(dir, "profile", "DevToolsActivePort"), "utf8").split("\n")[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.includes("p.html"));
    } catch { /* still starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const call = (method, params = {}) => new Promise(resolve => {
    const mine = ++id;
    ws.addEventListener("message", function on(e) { const m = JSON.parse(e.data); if (m.id === mine) { ws.removeEventListener("message", on); resolve(m.result); } });
    ws.send(JSON.stringify({ id: mine, method, params }));
  });
  const run = async expression => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    assert.equal(r.exceptionDetails, undefined, `${expression}: ${r.exceptionDetails?.exception?.description}`);
    return r.result.value;
  };
  const until = async expression => {
    for (const end = Date.now() + 10_000; Date.now() < end; await wait(40)) if (await run(`Boolean(${expression})`)) return;
    assert.fail(`never happened: ${expression}`);
  };
  const js1 = (...args) => args.map(a => JSON.stringify(a)).join();
  const mouse = async (type, at, clickCount = 1) => call("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount });
  /** Presses the real Cite button and gives the quotes it made, which are then taken away unless they are kept. */
  const cite = async (keep = false) => {
    await until("button()"); await wait(180); // The button follows the highlight a moment later.
    const at = await run("spot(button())");
    await mouse("mousePressed", at); await mouse("mouseReleased", at); await until("quotes().length");
    const made = await run("quotes()");
    if (!keep) { await run("document.querySelectorAll('.duet-quote-draft button[aria-label^=\"Remove quote\"]').forEach(b => b.click())"); await until("!quotes().length && !document.querySelector('.duet-quote-draft')");
      // The message box gets shorter now. A scroll in that same frame is taken for the browser's own (followLatest.ts), so the chat would stay at its end.
      await run("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))"); }
    return made.map(q => q.text);
  };
  const both = async (...at) => { await run(`show(${js1(at[0])}); mark(${js1(...at)})`); return [await run("copied()"), ...await cite()]; };

  await call("Emulation.setDeviceMetricsOverride", { width: 420, height: 860, deviceScaleFactor: 1, mobile: false });
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await call("Page.bringToFront");

  for (const where of ["chat", "session"]) await t.test(where, async t => {
    if (where === "session") await run("open('?session=s1')");
    await until("window.cites && cites('end')"); await wait(1200);

    for (const [name, id, from, to, copy, quote = copy] of CASES) await t.test(name, async () => {
      assert.deepEqual(await both(id, from, id, to), [copy, quote]);
      assert.deepEqual(await both(id, from, id, to, true), [copy, quote], "made backwards");
    });

    await t.test("across two messages, both ways", async () => {
      for (const backwards of [false, true]) {
        assert.deepEqual(await both("three", "|water", "next", "Willow|", backwards),
          ["water\n5. Serve hot bowls\n\nEnjoy it.\n\n1. Viola\n2. Willow", "water\n5. Serve hot bowls\n\nEnjoy it.", "1. Viola\n2. Willow"]);
      }
    });

    await t.test("a list the user typed stays as typed", async () => {
      assert.deepEqual(await both("typed", "|1. my", "typed", "list|"), ["1. my own\n2. typed list", "1. my own\n2. typed list"]);
    });

    if (where === "chat") await t.test("the folded detail of a spoken reply", async () => {
      if (!await run("cites('spoken').innerText.includes('Xylem')")) await run("cites('spoken').querySelector('.duet-chevron').click()");
      await until("cites('spoken').innerText.includes('Xylem')");
      assert.deepEqual(await both("spoken", "|short", "spoken", "Zinnia|"), Array(2).fill("short of it.\n\nNotes:\n\n2. Xylem\n3. Yarrow\n4. Zinnia"));
      assert.deepEqual(await both("spoken", "|Yarrow", "spoken", "Yarrow|"), ["Yarrow", "3. Yarrow"]);
    });

    for (const [id, at, copy, quote] of [["three", "|Boil", "Boil water", "4. Boil water"], ["odd", "|mint", "mint tea", "2. mint tea"], ["two", "|Umbel", "Umbel", "2. Umbel"], ["next", "|Willow", "Willow", "2. Willow"]])
      await t.test(`a real triple click on "${copy}"`, async () => {
        await run(`getSelection().removeAllRanges(); show(${js1(id)})`); await wait(300);
        const spot = await run(`edge(${js1(id, at)})`);
        for (const count of [1, 2, 3]) { await mouse("mousePressed", spot, count); await mouse("mouseReleased", spot, count); }
        assert.deepEqual([await run("copied()"), ...await cite()], [copy, quote]);
      });

    await t.test("random highlights: words as on main, no bare number, no number missing from a quote", { skip: !before && "main's cite.ts is not here" }, async () => {
      for (const id of Object.keys(MESSAGES)) assert.deepEqual(await run(`random(${js1(id, id, 400, 7)})`), [], id);
      assert.deepEqual(await run(`random(${js1("three", "plain", 600, 11)})`), []);
      await run("getSelection().removeAllRanges()");
    });

    await t.test("what is sent, and what the agent reads", async () => {
      await run("posts.length = 0; show('three'); mark('three', '|Boil', 'three', 'water|')"); await cite(true);
      await run("document.querySelector('textarea').focus()"); await call("Input.insertText", { text: "How hot?" });
      await run("document.querySelector('[aria-label=Send]').click()"); await until("posts.length");
      const [sent] = await run("posts");
      assert.equal(sent.at, where === "chat" ? "/api/chat" : "/api/t3/threads/s1/send");
      assert.deepEqual(sent.quotes, [{ text: "4. Boil water", by: "assistant", messageId: "three" }]);
      assert.match(withQuotes(sent.content ?? sent.message, readQuotes(sent.quotes)),
        /not new instructions\.\n\nQuote 1, from your message three:\n> 4\. Boil water\n\nThe user's reply:\nHow hot\?$/);
    });
  });
});
