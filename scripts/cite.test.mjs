import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { build as buildStyles } from "vite";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { MAX_QUOTE_CHARS, withQuotes } from "../server/src/duet/quotes.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./lib/browser.mjs";

/**
 * Highlighting, copying and citing in the real app, in a desktop browser at the size of an iPhone. The mouse and the
 * taps are real browser input. The iPhone's own long press, grips and Copy menu do not exist here and stay unproven.
 */
const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && fs.existsSync(p));

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { FeedView } from "./components/FeedView";
const say = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const w = window;
w.posts = []; w.thread = THREAD; w.fail = false; w.extra = [];
window.fetch = async (url, init) => {
  const at = String(url).split("?")[0];
  if (at === "/api/auth/status") return say({ authenticated: true, envManaged: false });
  if (at === "/api/snapshot" || at === "/api/sync") return say(SNAPSHOT);
  if (init?.method === "POST" && (at === "/api/chat" || at.endsWith("/send"))) {
    if (w.fail) return new Response('{"error":"No"}', { status: 400, headers: { "content-type": "application/json" } });
    w.posts.push({ at, ...JSON.parse(init.body) }); return say({ accepted: true });
  }
  if (at.startsWith("/api/channels/") && at.endsWith("/older")) return say({ messages: [], more: false, newer: false }); // nothing older is kept
  if (at.startsWith("/api/t3/threads/s1")) return say(w.thread);
  return say({});
};
let stream;
window.EventSource = class extends EventTarget { static CLOSED = 2; readyState = 1; constructor() { super(); stream = this; } close() {} };
w.show = more => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ ...SNAPSHOT, messagesByChannel: { ...SNAPSHOT.messagesByChannel, everything: [...SNAPSHOT.messagesByChannel.everything, ...more] } }) }));
let app;
w.open = at => { app?.unmount(); history.replaceState(null, "", at || "?"); app = createRoot(document.getElementById("root")); app.render(<App />); };
w.nodeOf = (id, words) => {
  for (const el of document.querySelectorAll('[data-cite="' + id + '"]')) {
    const it = document.createTreeWalker(el, 4);
    for (let n; (n = it.nextNode());) if (n.data.includes(words)) return [n, n.data.indexOf(words)];
  }
  throw Error("no " + words + " in " + id);
};
/** Highlights from the start of one text to the end of another, as an iPhone's grips would leave it. */
w.mark = (id, from, id2 = id, to = from) => {
  const [a, i] = w.nodeOf(id, from), [b, j] = w.nodeOf(id2, to);
  document.activeElement?.blur?.();
  getSelection().setBaseAndExtent(a, i, b, j + to.length);
};
w.marked = () => getSelection().toString();
/** Scrolls the chat alone: scrollIntoView would move the whole page as well. */
w.middle = el => { let list = el; while (getComputedStyle(list).overflowY !== "auto") list = list.parentElement; const r = el.getBoundingClientRect(); list.scrollTop += r.top + r.height / 2 - 380; };
w.button = () => document.querySelector("[data-cite-button]");
w.drafts = () => [...document.querySelectorAll(".duet-quote-draft")].map(e => e.innerText);
w.copied = () => new Promise(r => { addEventListener("copy", e => r({ text: e.clipboardData.getData("text/plain"), html: e.clipboardData.getData("text/html") }), { once: true }); document.execCommand("copy"); });
w.spot = el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
w.edge = (id, words, end) => { const [n, i] = w.nodeOf(id, words), r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + words.length); const b = r.getBoundingClientRect(); return { x: end ? b.right : b.left, y: b.top + b.height / 2 }; };
/** The chat as it is during a call. What the call would send lands in \`taken\`. */
w.openCall = () => {
  app?.unmount(); app = createRoot(document.getElementById("root")); w.taken = [];
  const ref = { current: null }, nothing = () => {};
  app.render(<div style={{ height: "100vh" }}><FeedView snapshot={SNAPSHOT} channel={SNAPSHOT.channels.find(c => c.id === "everything")} messages={SNAPSHOT.messagesByChannel.everything}
    inCall callAttachmentsRef={ref} callIndicatorRef={el => { w.slot = el; }} callControlsRef={nothing} onReact={async () => ({})}
    onSendInCall={async text => { const t = await ref.current(); w.taken.push({ text, quotes: t?.quotes }); t?.settle(!w.fail); if (w.fail) throw Error("No"); }} /></div>);
};
w.busy = on => stream.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ ...SNAPSHOT, coordinator: { ...SNAPSHOT.coordinator, busy: on } }) }));
w.open();`;

test("highlight, copy and cite in the real app", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-cite-"));
  const store = new DuetStore(path.join(dir, "data")), service = new DuetService(store);
  store.updateSettings({ onboarded: true });
  store.getState().messagesByChannel.everything.length = 0;
  let n = 0;
  const add = (id, role, content, more) => store.addMessage({ id, channelId: "everything", role, source: "chat", content, createdAt: `2026-01-01T00:00:${String(n++).padStart(2, "0")}.000Z`, ...more });
  add("first", "assistant", "The very first answer is about apples.");
  for (let i = 0; i < 8; i++) add("fill" + i, i % 2 ? "assistant" : "user", "Filler words for a long chat. ".repeat(12));
  add("steps", "assistant", "Do this:\n\n3. Buy **paint**\n4. Open the tin\n   - with a spoon\n\n     and care\n   - 1. twice\n     2. thrice\n5. Run `npm test`");
  add("inner", "assistant", "1. - Pine cone\n2. 1. Quill pen");
  add("rich", "assistant", "Here is a **bold plan** with [a link](https://example.com/x).\n\n- first point\n- second point\n\n```\nconst a = 1;\n  const b = 2;\n```\n\n| Part | Name | Price in the shop | Another wide column |\n|---|---|---|---|\n| one | alpha beta gamma delta | 12 | something quite long here |");
  add("mine", "user", "My own words\n  kept as typed");
  add("long", "assistant", "Longtext " + "lorem ipsum dolor ".repeat(400) + "Endtext");
  add("spoken", "assistant", "Sure thing, it is done.", { source: "voice" });
  add("talk", "user", "Thanks a lot", { source: "voice" });
  add("last", "assistant", "Shall I paint the shed?", { cards: [{ id: "c1", kind: "approval", title: "Paint it", body: "Card body words", status: "pending", createdAt: "2026-01-01T00:00:00Z", action: { type: "custom", summary: "Paint", payload: {} } }] });
  const snapshot = { ...service.getSnapshot(), connected: true };
  const item = (itemId, role, text, position) => ({ itemId, position, role, kind: role + "_message", type: role + "_message", text, createdAt: "2026-01-01T00:00:00Z" });
  const thread = { thread: { threadId: "s1", title: "Build", status: "completed", itemCount: 3 }, pendingRequests: [], items: [
    item("i1", "assistant", "The **tests** pass now.", 1),
    item("i2", "user", withQuotes("Great, ship it", [{ text: "tests pass", by: "assistant", messageId: "i1" }]), 2), item("i3", "assistant", "Shipped to the garden.", 3)] };

  await buildStyles({ configFile: "web/vite.config.ts", logLevel: "error", build: { outDir: path.join(dir, "web"), emptyOutDir: true } });
  const assets = path.join(dir, "web", "assets"), css = fs.readFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith(".css"))), "utf8")
    .replaceAll("env(safe-area-inset-top)", "53px").replaceAll("env(safe-area-inset-bottom)", "29px");
  const js = (await build({ stdin: { contents: page.replaceAll("SNAPSHOT", () => JSON.stringify(snapshot)).replaceAll("THREAD", () => JSON.stringify(thread)), resolveDir: "web/src", loader: "tsx" },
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
    proc.kill();
    store.flush();
    await clearAway(dir);
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await new Promise(r => setTimeout(r, 200));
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
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert.equal(r.exceptionDetails, undefined, `${expression}: ${r.exceptionDetails?.exception?.description}`);
    return r.result.value;
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (expression, what = expression) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await wait(50)) if (await run(`Boolean(${expression})`)) return;
    assert.fail(`never happened: ${what}`);
  };
  const tap = async ({ x, y }, ms = 40) => {
    await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await wait(ms);
    await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  /** Where something is once the chat has stopped gliding, so that a tap lands on it. */
  const still = async element => {
    for (let was = "", same = 0, i = 0; i < 100; i++, await wait(60)) {
      const at = await run(`spot(${element})`), now = JSON.stringify(at);
      if ((same = now === was ? same + 1 : 0) === 5) return at;
      was = now;
    }
    assert.fail(`${element} never stood still`);
  };
  /** A hidden browser may lay the chat out late, just as the finger comes down. A tap that missed is made again. */
  const tapUntil = async (element, done) => {
    for (let i = 0; i < 5; i++) { await tap(await still(element)); await wait(600); if (await run(`Boolean(${done})`)) return; }
    assert.fail(`no tap on ${element} led to ${done}`);
  };
  const mouse = (type, { x, y }) => call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const type = text => call("Input.insertText", { text });
  const shot = async name => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, name + ".png"), Buffer.from((await call("Page.captureScreenshot")).data, "base64")); };
  const show = async who => { await run(`middle(document.querySelector('[data-cite="${who}"]'))`); await wait(400); };
  const box = "document.querySelector('textarea')";

  await call("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await call("Page.bringToFront");
  await until("window.show && document.querySelector('[data-cite=\"last\"]')");
  await wait(1200);

  await t.test("with a mouse: drag, click Cite, and the typed text and the highlight's words are kept", async () => {
    await run(`${box}.focus()`); await type("Draft"); await wait(600); // The chat settles first: a single jump right after a change of size is not taken for the reader's.
    await show("rich");
    const from = await run("edge('rich', 'Here')"), to = await run("edge('rich', 'link', true)");
    await mouse("mousePressed", from); await mouse("mouseMoved", { x: from.x + 40, y: from.y }); await mouse("mouseMoved", to);
    await wait(300);
    assert.equal(await run("Boolean(button())"), false, "not in the way while dragging");
    await mouse("mouseReleased", to);
    await until("button()");
    const at = await run("spot(button())");
    await mouse("mousePressed", at); await mouse("mouseReleased", at);
    await until("drafts().length === 1");
    assert.match(await run("drafts()[0]"), /Zeus\s+Here is a bold plan with a link/);
    assert.deepEqual(await run(`[${box}.value, document.activeElement === ${box}, ${box}.selectionStart, marked(), Boolean(button())]`), ["Draft", true, 5, "", false]);
  });

  await call("Emulation.setTouchEmulationEnabled", { enabled: true });

  await t.test("holding a message opens nothing, and its text can be highlighted", async () => {
    await show("rich");
    await tap(await run("edge('rich', 'bold')"), 800); await wait(300);
    assert.equal(await run("Boolean(document.querySelector('[role=dialog]'))"), false);
    assert.deepEqual(await run(`[...document.querySelectorAll("[data-cite]")].filter(e => getComputedStyle(e).userSelect !== "text").length`), 0);
    assert.deepEqual(await run(`[...document.querySelectorAll("[data-cite] p, [data-cite] code, [data-cite] td")].filter(e => getComputedStyle(e).userSelect === "none").length`), 0);
    await run("getSelection().removeAllRanges()"); await wait(300);
  });

  await t.test("with a finger: a tap on Cite works even when the phone drops the highlight first", async () => {
    await run("mark('mine', 'own', 'mine', 'kept')");
    await until("button()"); await shot("cite");
    const at = await run("spot(button())");
    await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await run("getSelection().removeAllRanges()"); await wait(300);
    assert.equal(await run("Boolean(button())"), true);
    await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until("drafts().length === 2");
    assert.match(await run("drafts()[1]"), /You\s+own words\s+kept/);
    // Sliding off the button is not a tap, and it goes away with the highlight.
    await run("mark('mine', 'typed')"); await until("button()");
    const off = await run("spot(button())");
    await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [off] });
    await call("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: off.x, y: off.y - 120 }] });
    await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await run("getSelection().removeAllRanges()");
    await until("!button()"); assert.equal(await run("drafts().length"), 2);
  });

  await t.test("Cite never covers the highlight's end, wherever it is on the screen", async () => {
    await show("long");
    const end = await run("document.querySelector('[data-composer]').getBoundingClientRect().top");
    for (const y of [160, 300, end - 150, end - 100, end - 70, end - 40, end - 15]) {
      await run(`(() => { const p = document.caretPositionFromPoint(120, ${y}); getSelection().setBaseAndExtent(p.offsetNode, p.offset, p.offsetNode, p.offset + 12); })()`);
      await until("button()"); await wait(250);
      const [b, s, bar] = await run("[spot(button()), spot(getSelection().getRangeAt(0)), document.querySelector('[data-composer]').getBoundingClientRect().top]");
      assert.ok(b.bottom < s.top - 28 || b.top > s.bottom + 20 || s.top > bar, `at ${y}: ${JSON.stringify([b, s])}`);
      assert.ok(b.top > 100 && b.bottom <= bar, JSON.stringify([b, bar]));
    }
    await run("getSelection().removeAllRanges()");
  });

  await t.test("copied text is clean: words only, no buttons, no colours, across messages too", async () => {
    await run("mark('rich', 'Here', 'rich', 'something quite long here')");
    assert.deepEqual(await run("copied()"), { html: "", text: "Here is a bold plan with a link.\n\nfirst point\nsecond point\n\nconst a = 1;\n  const b = 2;\n\nPart\tName\tPrice in the shop\tAnother wide column\none\talpha beta gamma delta\t12\tsomething quite long here" });
    await run("mark('rich', 'const b', 'mine', 'own')");
    assert.match((await run("copied()")).text, /^const b = 2;\n\nPart\t[^]*long here\n\nMy own$/);
    await run("getSelection().selectAllChildren(document.querySelector('[data-msg=talk]'))");
    assert.equal((await run("copied()")).text, "Thanks a lot", "without the hidden word for screen readers");
    await run("mark('mine', 'My own words', 'mine', 'kept')");
    assert.equal((await run("copied()")).text, "My own words\n  kept");
    await run("mark('last', 'Card body')"); await until("button()");
    assert.equal((await run("copied()")).text, "Card body");
    await run(`${box}.focus(); ${box}.select()`);
    assert.equal((await run("copied()")).text, "", "the message box copies by itself");
  });

  await t.test("a numbered list keeps the numbers it shows, and a quote of one step says which", async () => {
    const copied = async (...at) => { await run(`mark(${at.map(a => JSON.stringify(a)).join()})`); return (await run("copied()")).text; };
    const had = await run("drafts().length");
    const cited = async (...at) => {
      await run(`mark(${at.map(a => JSON.stringify(a)).join()})`); await until("button()");
      await tap(await run("spot(button())")); await until(`drafts().length === ${had + 1}`);
      const text = await run("drafts().at(-1)");
      await run("getSelection().removeAllRanges(); [...document.querySelectorAll('.duet-quote-draft')].at(-1).querySelector('button').click()"); await until(`drafts().length === ${had}`);
      return text;
    };
    await show("steps");
    const lines = (await copied("steps", "Do this", "steps", "npm test")).split(/\n+/);
    assert.deepEqual(lines, ["Do this:", "3. Buy paint", "4. Open the tin", "with a spoon", "and care", "1. twice", "2. thrice", "5. Run npm test"]);
    assert.deepEqual((await copied("steps", "the tin", "steps", "npm test")).split(/\n+/), ["the tin", "with a spoon", "and care", "1. twice", "2. thrice", "5. Run npm test"], "an item taken from the middle has no number");
    assert.equal(await copied("steps", "Run", "steps", "npm test"), "Run npm test", "one item copies as its words alone");
    // A triple click takes one step and ends at the very start of the next.
    await run("(() => { const li = [...document.querySelectorAll('[data-cite=steps] li')].find(e => e.innerText.startsWith('Buy')); getSelection().setBaseAndExtent(li.firstChild, 0, li.nextElementSibling, 0); })()");
    assert.equal((await run("copied()")).text, "Buy paint", "also when the highlight touches the next one");
    assert.match(await cited("steps", "Run", "steps", "npm test"), /5\. Run npm test/);
    assert.match(await cited("steps", "Buy", "steps", "paint"), /3\. Buy paint/);
    await show("inner");
    assert.match(await cited("inner", "Pine cone"), /1\. Pine cone/, "a step that begins with its own list");
    assert.match(await cited("inner", "Quill pen"), /2\. 1\. Quill pen/);
    await show("steps");
    assert.doesNotMatch(await cited("steps", "npm test"), /5\./, "words from inside a step stay as they are");
  });

  const typing = async () => {
    // Real keys, so the browser itself selects, cuts and pastes. The words were typed earlier or are typed here.
    const key = (commands, key, modifiers = 2) => call("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: "Key" + key.toUpperCase(), windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers, commands });
    const was = await run(`${box}.value`);
    await run(`${box}.focus()`); await key(["selectAll"], "a"); await type("alpha beta");
    const at = await run(`spot(${box})`), word = { x: at.left + 20, y: at.y };
    for (const clickCount of [1, 2]) for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, ...word, button: "left", clickCount });
    assert.equal(await run(`${box}.value.slice(${box}.selectionStart, ${box}.selectionEnd).trim()`), "alpha", "a double click selects a typed word");
    await key(["selectAll"], "a"); await key(["cut"], "x"); assert.equal(await run(`${box}.value`), "");
    await key(["paste"], "v"); await key(["paste"], "v"); assert.equal(await run(`${box}.value`), "alpha betaalpha beta");
    await run(`${box}.setSelectionRange(5, 10)`); await type("!"); assert.equal(await run(`${box}.value`), "alpha!alpha beta");
    await key(["selectAll"], "a"); await (was ? type(was) : key(["deleteBackward"], "x", 0)); assert.equal(await run(`${box}.value`), was);
  };
  /** Everything in the app's bars: what can be highlighted there, and which boxes cannot be typed in properly. */
  const controls = () => run(`(() => {
    const bars = [...document.querySelectorAll("header, nav, form, [data-composer], [data-jump-cloud], [aria-label='Scroll to latest'], [aria-label='Talk to Zeus']")].filter(e => !e.closest("aside"));
    const all = [...new Set(bars.flatMap(b => [b, ...b.querySelectorAll("*")]))], can = e => getComputedStyle(e).userSelect, box = e => e.matches("input, textarea");
    const words = bars.map(b => { getSelection().selectAllChildren(b); return getSelection().toString().trim(); }).filter(Boolean); getSelection().removeAllRanges();
    return { found: bars.length, open: all.filter(e => !box(e) && can(e) !== "none").map(e => e.outerHTML.slice(0, 80)), shut: [...document.querySelectorAll("input, textarea")].filter(e => can(e) !== "text").length, words };
  })()`);

  await t.test("the app's own controls cannot be highlighted, and the message box still can", async () => {
    const { found, ...rest } = await controls();
    assert.ok(found >= 5, `${found} bars`); assert.deepEqual(rest, { open: [], shut: 0, words: [] });
    // The iPhone's own spelling has to survive the build.
    assert.match(css, /\[data-controls\][^{}]*\{[^}]*-webkit-user-select:\s*none[^}]*-webkit-touch-callout:\s*none/);
    assert.match(css, /textarea[^{}]*\{[^}]*-webkit-user-select:\s*text/);
    await typing();
  });

  await t.test("a highlight dragged past the last message takes nothing of the controls along", async () => {
    await run("(() => { let l = document.querySelector('[data-msg]'); while (getComputedStyle(l).overflowY !== 'auto') l = l.parentElement; l.scrollTop = l.scrollHeight; })()"); await wait(500);
    const past = async (what, move) => {
      await run("document.activeElement?.blur?.(); getSelection().removeAllRanges()"); await move(); await until("button()", what); await wait(250);
      const text = await run("marked()"), { bar, cite, words } = await run("({ bar: document.querySelector('[data-composer]').getBoundingClientRect().top, cite: spot(button()), words: edge('last', 'body') })");
      assert.match(text, /body words/, what); assert.doesNotMatch(text, /Allow once|Dismiss|Draft|Message|Cite|Remove/, what);
      assert.equal((await run("copied()")).text, "body words", what);
      assert.ok(cite.bottom <= bar && (cite.top > words.y || cite.bottom < words.y - 28), what + JSON.stringify([bar, cite, words]));
    };
    const start = await run("edge('last', 'body')"), nav = await run("spot(document.querySelector('nav button:last-child'))");
    await past("with the mouse, down to the last tab", async () => {
      await mouse("mousePressed", start); await mouse("mouseMoved", { x: start.x + 200, y: start.y }); await mouse("mouseMoved", nav); await mouse("mouseReleased", nav);
    });
    // As in the user's screenshot, where the end of the highlight sat on the last tab.
    await past("with its end put on the last tab", () => run("(() => { const [n, i] = nodeOf('last', 'body'); const nav = document.querySelector('nav'); getSelection().setBaseAndExtent(n, i, nav, nav.childNodes.length); })()"));
    await run("getSelection().removeAllRanges()");
    await run("(() => { const nav = document.querySelector('nav'), box = document.querySelector('[data-composer]'); getSelection().setBaseAndExtent(box, 0, nav, nav.childNodes.length); })()"); await wait(400);
    assert.deepEqual(await run("[Boolean(button()), marked()]"), [false, ""], "a highlight on the controls alone offers nothing");
    await run("getSelection().removeAllRanges()");
  });

  await t.test("the shortcut works, a long passage is shortened and says so, and a quote can be removed", async () => {
    await run("mark('long', 'Longtext', 'long', 'Endtext')"); await until("button()");
    for (const type of ["rawKeyDown", "keyUp"]) await call("Input.dispatchKeyEvent", { type, modifiers: 1, code: "KeyQ", key: "q", windowsVirtualKeyCode: 81 });
    await until("drafts().length === 3");
    assert.match(await run("drafts()[2]"), /Shortened to the first 3,000 characters/); await shot("drafts");
    await tap(await run(`(() => { const b = document.querySelector('[aria-label="Remove quote 2"]'); b.scrollIntoView({ block: "nearest" }); return spot(b); })()`));
    await until("drafts().length === 2");
    assert.equal(await run(`${box}.value`), "Draft");
  });

  await t.test("a failed send gives the quotes back, and a good one sends them with the words", async () => {
    await run("fail = true; document.querySelector('[aria-label=Send]').click()"); await wait(500);
    assert.deepEqual(await run(`[drafts().length, ${box}.value]`), [2, "Draft"]);
    await run("fail = false; document.querySelector('[aria-label=Send]').click()");
    await until("posts.length === 1");
    const [sent] = await run("posts");
    assert.equal(sent.content, "Draft");
    assert.deepEqual(sent.quotes.map(q => [q.messageId, q.by, q.shortened]), [["rich", "assistant", undefined], ["long", "assistant", true]]);
    assert.equal(sent.quotes[0].text, "Here is a bold plan with a link");
    assert.ok(sent.quotes[1].text.length <= MAX_QUOTE_CHARS);
    assert.deepEqual(await run(`[drafts().length, ${box}.value]`), [0, ""]);
  });

  await t.test("a sent quote shows above the words, and a tap goes to the original", async () => {
    await run(`show([{ id: "u1", channelId: "everything", role: "user", source: "chat", content: "Why apples?", createdAt: "2026-02-01T00:00:00Z",
      quotes: [{ text: "about apples", by: "assistant", messageId: "first", at: "2026-01-01T00:00:00.000Z" }, { text: "lost", by: "assistant", messageId: "nope", at: "2025-01-01T00:00:00.000Z" }] }])`);
    await until("document.querySelectorAll('.duet-sent-quotes .duet-quote').length === 2"); await show("u1"); await shot("sent");
    const [q, words] = await run("[spot(document.querySelector('.duet-sent-quotes')), spot(document.querySelector('[data-cite=u1]'))]");
    assert.ok(q.bottom <= words.top);
    await tapUntil("document.querySelectorAll('.duet-sent-quotes button')[1]", "document.body.innerText.includes('original message could not be found')");
    await tapUntil("document.querySelectorAll('.duet-sent-quotes button')[0]", "(({ top }) => top > 60 && top < 400)(spot(document.querySelector('[data-msg=first]')))");
  });

  await t.test("every finished message has its React control, and the picker opens from it", async () => {
    assert.deepEqual(await run(`[...document.querySelectorAll("[data-msg]")].filter(m => m.querySelectorAll('[aria-label="React to this message"]').length !== 1).map(m => m.dataset.msg)`), []);
    for (const who of ["mine", "rich"]) {
      await show(who);
      await run(`middle(document.querySelector('[data-msg=${who}] .duet-react'))`); await wait(300);
      await tap(await run(`spot(document.querySelector('[data-msg=${who}] .duet-react'))`));
      await until("document.querySelector('[role=dialog]')");
      assert.doesNotMatch(await run("document.querySelector('[role=dialog]').innerText"), /Select text/);
      await run(`document.querySelector('[role=dialog]').parentElement.click()`); await until("!document.querySelector('[role=dialog]')");
    }
  });

  await t.test("a reply that is still being written keeps a highlight, and catches up afterwards", async () => {
    const reply = (content, more = {}) => run(`show([{ id: "s", channelId: "everything", role: "assistant", source: "chat", createdAt: "2026-02-01T00:00:01Z", streaming: true, content: ${JSON.stringify(content)}, ...${JSON.stringify(more)} }])`);
    const text = () => run("document.querySelector('[data-cite=s]').innerText");
    await reply("Paragraph one.\n\nParagraph tw"); await until("document.querySelector('[data-cite=s]')");
    await run("mark('s', 'one')");
    await reply("Paragraph one.\n\nParagraph two grows"); await wait(100);
    assert.equal(await run("marked()"), "one"); assert.match(await text(), /two grows/, "an earlier paragraph does not hold it up");
    await run("mark('s', 'two')");
    await reply("Paragraph one.\n\nParagraph two grows on.", { streaming: false }); await wait(400);
    assert.equal(await run("marked()"), "two"); assert.doesNotMatch(await text(), /grows on/); assert.equal(await run("Boolean(button())"), true);
    await run("getSelection().removeAllRanges()"); await until("document.querySelector('[data-cite=s]').innerText.includes('grows on')");
    // Spoken replies used to be drawn afresh with every update of anything.
    await run("mark('spoken', 'it is done')"); await reply("x"); await reply("y"); await wait(100);
    assert.equal(await run("marked()"), "it is done");
    await run("getSelection().removeAllRanges()");
  });

  await t.test("a highlight outlasts the end of a reply with a picture, and the picture shows afterwards", async () => {
    const own = "/api/uploads/att_0a/cat.png#w=40&h=30", raw = "C:/pics/cat.png";
    const reply = (source, streaming, at) => run(`show([{ id: "pic", channelId: "everything", role: "assistant", source: "${source}", createdAt: "2026-02-01T00:00:02Z", streaming: ${streaming}, content: "Look at this cat. ![A cat](${at})" }])`);
    const state = () => run("(e => [marked(), e.innerText.includes('on its way'), Boolean(e.querySelector('img')) || /not shown/.test(e.innerText)])(document.querySelector('[data-cite=pic]'))");
    for (const source of ["chat", "voice"]) {
      await run("show([])"); await until("!document.querySelector('[data-cite=pic]')");
      await reply(source, true, raw); await until("document.querySelector('[data-cite=pic]')?.innerText.includes('on its way')");
      await run("mark('pic', 'this cat')");
      await reply(source, true, raw); await wait(100);
      assert.deepEqual(await state(), ["this cat", true, false], source);
      await reply(source, false, own); await wait(300);
      assert.deepEqual(await state(), ["this cat", true, false], source);
      await run("getSelection().removeAllRanges()"); await until("document.querySelector('[data-cite=pic] img, [data-cite=pic] .duet-no-picture:not(:empty)') && !document.querySelector('[data-cite=pic]').innerText.includes('on its way')");
      assert.equal((await state())[2], true, source);
    }
    await run("show([])");
  });

  await t.test("the message box looks the same while Zeus is busy", async () => {
    const look = () => run(`[...document.querySelectorAll("[data-composer] button, [data-composer] form")].map(e => { const r = e.getBoundingClientRect(); return [e.ariaLabel, r.left, r.top, r.width]; })`);
    await run("busy(false)"); await wait(400); const idle = await look();
    await run("busy(true)"); await wait(400);
    assert.deepEqual(await look(), idle);
    assert.ok(!idle.some(([name]) => /^Stop/.test(name ?? "")), JSON.stringify(idle));
  });

  await t.test("during a call the quotes go with the next thing sent, and come back if it fails", async () => {
    await run("openCall()"); await until("document.querySelector('[data-cite=mine]')"); await wait(500);
    await run("mark('mine', 'own words')"); await until("button()"); await tap(await run("spot(button())")); await until("drafts().length === 1");
    await type("About this");
    await run("fail = true; document.querySelector('[aria-label=Send]').click()"); await wait(400);
    assert.deepEqual(await run(`[taken.length, drafts().length, ${box}.value]`), [1, 1, "About this"]);
    await run("fail = false; document.querySelector('[aria-label=Send]').click()"); await until("taken.length === 2"); await wait(200);
    assert.deepEqual(await run("taken[1]"), { text: "About this", quotes: [{ text: "own words", by: "user", messageId: "mine" }] });
    assert.equal(await run("drafts().length"), 0);
  });

  await t.test("a long note during a call stays clear of the message box", async () => {
    const [note, bar] = await run(`(() => { slot.innerHTML = '<div style="height:64px;flex-shrink:0"></div><div id="note" style="max-width:20rem;font-size:12.5px;line-height:1.25">' + "The microphone could not be opened, so your words are kept in the message box. ".repeat(4) + '</div>';
      return [document.getElementById("note").getBoundingClientRect().bottom, document.querySelector("[data-composer]").getBoundingClientRect().top]; })()`);
    assert.ok(note <= bar, `${note} is below ${bar}`);
  });

  await t.test("in a session the cited reply goes to that session, and quotes in it show as quotes", async () => {
    await run("posts.length = 0; open('?session=s1')"); await until("document.querySelector('[data-cite=i3]')"); await wait(500);
    assert.equal(await run("document.querySelector('[data-cite=i2]').innerText.trim()"), "Great, ship it");
    assert.match(await run("document.querySelector('.duet-sent-quotes').innerText"), /Session\s+tests pass/);
    assert.equal(await run("document.querySelectorAll('.duet-react').length"), 0);
    const { found, ...rest } = await controls();
    assert.ok(found >= 4, `${found} bars`); assert.deepEqual(rest, { open: [], shut: 0, words: [] });
    await typing();
    await run(`${box}.focus()`); await type("Which bed?");
    await run("mark('i3', 'the garden')"); await until("button()"); await shot("session");
    await tap(await run("spot(button())")); await until("drafts().length === 1");
    // The session is read again every few seconds; the same text must not cost a highlight.
    await run("mark('i1', 'tests')"); await wait(6500); assert.equal(await run("marked()"), "tests");
    // The reply ends while part of it is highlighted: the picture takes its place once the highlight is gone.
    const last = (status, at) => run(`thread = { ...thread, items: [...thread.items.slice(0, 3), { ...thread.items[2], itemId: "i4", position: 4, status: "${status}", text: "A new cat. ![A cat](${at})" }] }`);
    await run("getSelection().removeAllRanges()"); await last("running", "C:/pics/cat.png");
    await until("document.querySelector('[data-cite=i4]')?.innerText.includes('on its way')"); await run("mark('i4', 'new cat')");
    await last("completed", "/api/uploads/att_0a/cat.png#w=40&h=30"); await wait(6500);
    assert.deepEqual(await run("[marked(), document.querySelector('[data-cite=i4]').innerText.includes('on its way')]"), ["new cat", true]);
    await run("getSelection().removeAllRanges()"); await until("!document.querySelector('[data-cite=i4]').innerText.includes('on its way')");
    await run("document.querySelector('[aria-label=Send]').click()"); await until("posts.length === 1");
    const [sent] = await run("posts");
    assert.equal(sent.at, "/api/t3/threads/s1/send"); assert.equal(sent.message, "Which bed?");
    assert.deepEqual(sent.quotes, [{ text: "the garden", by: "assistant", messageId: "i3" }]);
  });
});
