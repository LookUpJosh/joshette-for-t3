// The independent check of the Make bubble: what a user does around it while it is open. The keyboard is pretend.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nameFromRequest, usableName } from "../server/src/duet/makeName.ts";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const LONG = "I want a page for our garden club with what to plant each month, a photo for every plant and notes about sun. ".repeat(6).trim();
const shots = process.env.MAKE_SHOTS;

test("around the Make bubble", { skip: !browser && "no Edge or Chrome", timeout: 600_000 }, async (t) => {
  const z = await zeus(t, (store) => {
    for (const title of ["Trip plan", "Shopping", "Paint colours", "Reading list", "Old one", "Older one", "Oldest"]) store.createArtifact({ title, type: "doc", content: "Leave at nine.", summary: "", pinnedToSidebar: false });
  });
  const p = await phone(z), { cdp, js, until } = p;
  const log = (...a) => process.env.CHECK_LOG && console.log("   ", ...a.map((x) => typeof x === "string" ? x : JSON.stringify(x)));
  const key = async (name, code, modifiers = 0, text) => { for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers, ...(type === "keyDown" && text ? { text } : {}) }); await wait(80); };
  const type = async (text) => { await cdp("Input.insertText", { text }); await wait(80); };
  const at = (sel) => js(`(() => { const r = (${sel.startsWith("(") ? sel : `document.querySelector(${JSON.stringify(sel)})`}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; })()`);
  let touch = true, result;
  const tapAt = async (x, y, after = 700, clickCount = 1) => {
    if (touch) { await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
    else for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount });
    await wait(after);
  };
  const tap = async (sel, after) => { const { x, y } = await at(sel); await tapAt(x, y, after); };
  const shot = async (name) => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); };
  const isOpen = () => js(`document.querySelector(".make-composer-form")?.hasAttribute("data-open")`);
  const value = () => js(`document.querySelector(".make-prompt")?.value`);
  const focus = () => js(`(() => { const a = document.activeElement; return a === document.body ? "BODY" : a.ariaLabel || a.innerText || a.placeholder || a.className; })()`);
  const size = (width, height, mobile = true) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const clear = () => js(`(() => { const b = document.querySelector(".make-prompt"); if (!b) return; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(b, ""); b.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const button = (text) => `([...document.querySelectorAll("button")].find((b) => b.innerText.trim().startsWith(${JSON.stringify(text)}) && b.getClientRects().length))`;
  const nav = (name) => `([...document.querySelectorAll("button")].find((b) => (b.ariaLabel ?? b.innerText).trim().startsWith(${JSON.stringify(name)}) && b.getClientRects().length && b.getBoundingClientRect().top > innerHeight * 0.8))`;
  const show = async (hold = () => {}) => {
    await p.go(hold);
    const make = `[...document.querySelectorAll("button")].find((b) => /^Make/.test(b.ariaLabel ?? b.innerText.trim()) && b.getClientRects().length)`;
    assert.ok(await until(`!!${make}`), "Make is visible");
    await js(`${make}.click()`);
    assert.ok(await until(`!!document.querySelector(".make-composer")`), "Make is open");
    await js(`[...document.querySelectorAll("button")].filter((b) => b.innerText.trim() === "Connect").forEach((b) => { let e = b; while (e && !/reach your computer/.test(e.innerText)) e = e.parentElement; if (e) e.style.display = "none"; })`);
    await wait(300);
  };
  const asked = (hold) => (url, r) => url.startsWith("/api/artifacts") && r.method === "POST" ? hold(JSON.parse(r.postData)) : undefined;
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.errors = []; addEventListener("error", (e) => errors.push(e.message));
    const typing = () => window.__keys && document.activeElement?.matches?.("textarea, input");
    Object.defineProperty(visualViewport, "height", { get: () => innerHeight - (typing() ? window.__keys : 0) });
    for (const e of ["focusin", "focusout"]) addEventListener(e, () => setTimeout(() => visualViewport.dispatchEvent(new Event("resize")), 250));` });
  const step = (name, work, todo) => t.test(name, { skip: process.env.ONLY && !new RegExp(process.env.ONLY).test(name), ...(todo ? { todo } : {}) }, work);

  await step("New: opens its form with the cursor in it, and the bubble closes with the text kept", async () => {
    await show(); await tap(".make-prompt"); await type(LONG);
    await tap(".make-new");
    log("open", await isOpen(), "focus", await focus());
    assert.deepEqual([await isOpen(), await value(), await focus()], [false, LONG, "Artifact title…"]);
  });
  await step("with the New form open the bubble still shows its buttons above the keyboard", async () => {
    const seen = []; for (const [w, h, k] of [[375, 812, 336], [375, 667, 260], [320, 568, 253]]) {
      await size(w, h); await show(); await js(`window.__keys = ${k}`); await tap(".make-new"); await js(`document.activeElement.blur()`); await wait(500);
      await js(`document.querySelector(".make-prompt").scrollIntoView({ block: "center" })`); await wait(300);
      await tap(".make-prompt"); await wait(1200);
      const s = await at(".make-submit"), f = await at(".make-prompt");
      log(w, h, "keys at", h - k, "submit", s.top, s.bottom, "box", f.top, f.bottom, await isOpen());
      const list = await at(".make-scroll"); await shot(`new-form-${w}`);
      seen.push([w, h, Math.round(Math.min(f.bottom, list.bottom) - Math.max(f.top, list.top)), s.bottom <= h - k]);
    }
    await size(375, 812);
    log("px of the box in sight, Make it above the keyboard", seen);
    assert.ok(seen[0][2] > 40 && seen[1][2] > 24, `the words are in sight: ${JSON.stringify(seen)}`);
  });
  await step("a tab in the bottom bar works on the first tap, and the text is there on return", async () => {
    await show(); await tap(".make-prompt");
    await tap(nav("Tasks")); assert.equal(await js(`!!document.querySelector(".make-composer")`), false, "left Make");
    await tap(nav("Make")); assert.deepEqual([await isOpen(), await value()], [false, LONG]);
  });
  await step("a template, a pin and the search box each work on the first tap", async () => {
    for (const [what, sel, ok] of [["search", `(document.querySelector('[aria-label="Search artifacts"]'))`, `document.activeElement.type === "search"`],
      ["pin", `(document.querySelector('[aria-label^="Pin "]'))`, `!!document.querySelector('[aria-label^="Unpin "]')`],
      ["grid", `(document.querySelector('[aria-label="Show grid"]'))`, `!!document.querySelector('[aria-label="Show list"]')`],
      ["See all", button("See all"), `document.querySelectorAll(".make-library-item").length >= 7`],
      ["template", button("Daily priorities"), `document.activeElement.value === "Daily priorities"`]]) {
      await show(); await tap(".make-prompt"); await js(`${sel}.scrollIntoView({ block: "center" })`); await wait(300);
      await tap(sel); log(what, await js(ok), "open", await isOpen(), "focus", await focus());
      assert.equal(await js(ok), true, what); assert.equal(await isOpen(), false, what); assert.equal(await value(), LONG);
    }
    await js(`localStorage.clear()`);
  });
  await step("taps during the opening motion", async () => {
    await show(); await tap(".make-prompt", 0); await wait(60); await tap(".make-prompt", 700);
    assert.equal(await isOpen(), true); assert.equal(await js(`document.activeElement.className`), "make-prompt");
    await show(); await type(""); await tap(".make-prompt", 80);
    await tap(".make-composer-head button", 700);
    log("X in motion: open", await isOpen(), "card", await js(`!!document.querySelector(".make-composer")`));
    assert.equal(await isOpen(), false); assert.equal(await js(`!!document.querySelector(".make-composer")`), true);
    await tap(".make-prompt", 80); await tap(".make-title", 700); assert.equal(await isOpen(), false);
    assert.equal(await js(`document.querySelector(".make-composer-form").hasAttribute("data-moving")`), false);
    log("form after", await at(".make-composer-form"), await isOpen(), await js(`[document.querySelector(".make-prompt").style.cssText, document.querySelector(".make-composer-form").innerText]`)); await shot("after-motion-taps");
    assert.ok((await at(".make-composer-form")).height < 60);
  });
  await step("a double tap on X closes the bubble only", async () => {
    await show(); await tap(".make-prompt"); const x = await at(".make-composer-head button");
    await tapAt(x.x, x.y, 60); await tapAt(x.x, x.y, 700);
    log("after double touch on X: card", await js(`!!document.querySelector(".make-composer")`));
    assert.equal(await js(`!!document.querySelector(".make-composer")`), true);
  });
  await step("the text can be scrolled inside without moving the page or closing", async () => {
    await show(); await tap(".make-prompt"); await clear(); await type(LONG + LONG); await wait(300);
    const b = await at(".make-prompt"), top = await js(`document.querySelector(".make-prompt").scrollTop`), page = await js(`document.querySelector(".make-scroll").scrollTop`);
    await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x, y: b.y }] });
    for (let i = 1; i <= 12; i++) { await cdp("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: b.x, y: b.y + i * 9 }] }); await wait(16); }
    await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await wait(500);
    log(top, "->", await js(`document.querySelector(".make-prompt").scrollTop`), "page", page, await js(`document.querySelector(".make-scroll").scrollTop`));
    assert.ok(await js(`document.querySelector(".make-prompt").scrollTop`) < top - 40); assert.equal(await isOpen(), true);
    assert.equal(await js(`document.querySelector(".make-scroll").scrollTop`), page);
  });
  await step("typing in the middle of long text keeps the place", async () => {
    await js(`(() => { const b = document.querySelector(".make-prompt"); b.setSelectionRange(20, 20); b.scrollTop = 0; })()`); await type("ZZ"); await wait(200);
    assert.ok(await js(`document.querySelector(".make-prompt").scrollTop`) < 30);
    assert.equal(await js(`document.querySelector(".make-prompt").selectionStart`), 22);
  });
  await step("text changed while Zeus works is kept, and what was sent stays what was sent", async () => {
    let sent; await show(asked((b) => { sent = b; return true; }));
    await tap(".make-prompt"); await clear(); await type("a bee page"); await tap(".make-submit");
    log("focus while working", await focus(), "open", await isOpen());
    await tap(".make-prompt"); await type(" and more"); assert.equal(sent.generatePrompt, "a bee page");
    await tap(".make-title"); assert.equal(await isOpen(), true);
    p.release(); assert.ok(await until(`!!document.querySelector('[aria-label="Title"]')`));
    await js(`document.querySelector('[aria-label="Back to Make"]').click()`);
    assert.ok(await until(`!!document.querySelector(".make-prompt")`), "back at the prompt");
    log("left in the box", await value()); assert.match(await value(), /and more/);
    await clear();
  });
  await step("X and Escape while Working, then the reply", async () => {
    await show(asked(() => true)); await tap(".make-prompt"); await clear(); await type(LONG); await tap(".make-submit");
    await tap(".make-composer-head button"); assert.equal(await isOpen(), false);
    log("closed while working:", await js(`document.querySelector(".make-submit").innerText`));
    await tap(".make-prompt"); assert.equal(await isOpen(), true, "opens again to read"); assert.equal(await value(), LONG);
    await tap(".make-composer-head button"); p.release(); assert.ok(await until(`!!document.querySelector('[aria-label="Title"]')`));
    await js(`document.querySelector('[aria-label="Back to Make"]').click()`);
    assert.ok(await until(`!!document.querySelector(".make-prompt")`), "back at the prompt");
    assert.deepEqual([await isOpen(), await value()], [false, ""]);
  });
  await step("the reply comes, or fails, while the user is on another screen", async () => {
    await show(asked(() => true)); await tap(".make-prompt"); await type("a wasp page"); await tap(".make-submit"); await tap(nav("Tasks"));
    p.release(); assert.ok(await until(`document.body.innerText.includes("Your document is ready")`)); assert.ok(await js(`document.body.innerText.includes("A wasp page")`));
    await tap(nav("Make")); assert.equal(await value(), "");
    let r; await show(asked(() => (r ? { status: 400, body: { error: "No luck." } } : true)));
    await tap(".make-prompt"); await type("a very long request ".repeat(10)); await tap(".make-submit"); await tap(nav("Tasks"));
    r = true; await cdp("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await tap(nav("Make")); assert.ok((await value()).startsWith("a very long")); p.release(); await wait(800); await clear();
  });
  await step("odd text: emoji, right to left, one long word, 4,000 characters; no sideways scroll at any width", async () => {
    const wide = `[...document.querySelectorAll("html, .make-scroll, .make-composer, .make-composer-form, .make-prompt")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName + e.scrollWidth + ">" + e.clientWidth)`;
    for (const w of [320, 375, 430, 768, 1024, 1440]) {
      await size(w, w > 500 ? 900 : 800); await show();
      for (const [name, text] of [["emoji", "👩‍👩‍👧‍👦🌱".repeat(60)], ["rtl", "أريد صفحة عن الحديقة ".repeat(20)], ["word", "x".repeat(900)], ["full", "word ".repeat(800)]]) {
        await tap(".make-prompt"); await clear(); await type(text); await wait(150);
        const bad = await js(wide), s = await at(".make-submit"), f = await at(".make-composer-form");
        if (bad.length) log(w, name, bad);
        assert.deepEqual(bad, [], `${w} ${name}`); assert.ok(s.right <= f.right && f.right <= w && f.left >= 0, `${w} ${name}`);
        if (w === 320 || w === 1440) await shot(`${name}-${w}`);
        await tap(".make-composer-head button", 400);
        assert.ok((await at(".make-composer-form")).height < (w < 350 ? 100 : 60), `one row at ${w} with ${name}: ${(await at(".make-composer-form")).height}`);
        assert.deepEqual(await js(wide.replace(", .make-prompt", "")), [], `closed ${w} ${name}`);
        if (w === 320 && name !== "full") await shot(`${name}-closed-${w}`);
      }
      await clear();
    }
    await size(375, 812);
  });
  await step("turning the phone while typing", async () => {
    await show(); await tap(".make-prompt"); await clear(); await type(LONG); await size(812, 375); await wait(500);
    const b = await js(`(() => { const b = document.querySelector(".make-prompt"); return [b.clientHeight, b.scrollHeight]; })()`), s = await at(".make-submit");
    log("landscape box", b, "submit", s.bottom); await size(375, 812); await wait(500); assert.equal(await isOpen(), true); await clear();
  });
  await step("mouse: a small move while pressing does not select the text", async () => {
    touch = false; await cdp("Emulation.setTouchEmulationEnabled", { enabled: false }); await size(1280, 850, false); await show();
    await tap(".make-prompt"); await clear(); await type(LONG); await key("Escape", 27); await wait(300);
    await js(`document.activeElement.blur()`); await tap(".make-title"); assert.equal(await isOpen(), false);
    const b = await at(".make-prompt");
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: b.left + 100, y: b.y, button: "left", buttons: 1, clickCount: 1 }); await wait(120);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.left + 101, y: b.y + 1, button: "left", buttons: 1 }); await wait(60);
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: b.left + 101, y: b.y + 1, button: "left", clickCount: 1 }); await wait(700);
    const sel = await js(`(() => { const b = document.querySelector(".make-prompt"); return [b.selectionStart, b.selectionEnd]; })()`);
    log("selection after a click with a 1 px move", sel, "open", await isOpen()); await shot("mouse-press");
    assert.equal(await isOpen(), true); assert.ok(sel[1] - sel[0] < 3, `selected ${sel}`);
  });
  await step("mouse: selecting text out of the box does not close it", async () => {
    const b = await at(".make-prompt");
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: b.left + 100, y: b.top + 20, button: "left", buttons: 1, clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.left + 200, y: b.bottom + 150, button: "left", buttons: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: b.left + 200, y: b.bottom + 150, button: "left", clickCount: 1 }); await wait(500);
    assert.equal(await isOpen(), true);
  });
  await step("keys only: the way through, back, and where the cursor is after each close", async () => {
    let r = true; await show(asked(() => r)); await js(`document.querySelector(".make-new").focus()`); await clear();
    const path = []; for (let i = 0; i < 6; i++) { await key("Tab", 9); path.push([await focus(), await isOpen()]); } log("Tab", path);
    const back = []; for (let i = 0; i < 6; i++) { await key("Tab", 9, 8); back.push([await focus(), await isOpen()]); } log("Shift+Tab", back);
    await js(`document.querySelector(".make-prompt").focus()`); await type("a keyboard page"); await key("Tab", 9); await key("Escape", 27); await wait(300);
    log("Escape on the format:", await focus(), await isOpen()); assert.notEqual(await focus(), "BODY"); assert.equal(await isOpen(), false);
    await js(`document.querySelector(".make-prompt").focus()`); await key("Tab", 9); await key("Tab", 9); assert.match(await focus(), /Make it/);
    await key("Enter", 13, 0, "\r"); await wait(300); log("Make it by key, working:", await focus());
    const working = await focus();
    await key("Tab", 9); log("then Tab:", await focus());
    p.release();
    assert.ok(await until(`!!document.querySelector('[aria-label="Title"]')`));
    log("made:", await focus(), await js(`document.querySelector('[aria-label="Title"]')?.value`));
    await show(asked(() => ({ status: 400, body: { error: "No luck." } }))); await js(`document.querySelector(".make-prompt").focus()`); await type("again"); await key("Tab", 9); await key("Tab", 9); await key("Enter", 13, 0, "\r"); await wait(500);
    const failed = await focus(); log("failed:", failed);
    await clear(); await js(`document.querySelector(".make-prompt").focus()`); await key("Tab", 9, 8); log("X?", await focus()); await key("Enter", 13, 0, "\r"); await wait(300); log("X by key:", await focus(), await isOpen());
    assert.notEqual(await focus(), "BODY");
    await key("Enter", 13, 0, "\r"); await wait(300); log("X again hides the card:", await focus(), await js(`!!document.querySelector(".make-composer")`));
    log("page errors", await js(`errors`));
    result = { working, failed };
  });
  await step("keys only: the cursor stays somewhere after Make it", () => {
    assert.notEqual(result.working, "BODY", "focus while working"); assert.notEqual(result.failed, "BODY", "focus after a failure");
  });
  await step("light colours", async () => {
    await show(); await js(`${button("Light")}.click()`); await wait(500); await tap(".make-prompt"); await clear(); await type(LONG); await wait(400); await shot("light-desktop");
    const light = (c) => c.match(/[\d.]+/g).slice(0, 3).reduce((x, y) => x + Number(y), 0) / 3;
    const [ink, ground, go, on] = await js(`[getComputedStyle(document.querySelector(".make-prompt")).color, getComputedStyle(document.querySelector(".make-composer-form")).backgroundColor, getComputedStyle(document.querySelector(".make-submit")).color, getComputedStyle(document.querySelector(".make-submit")).backgroundColor]`);
    log("light", ink, ground, go, on); assert.ok(light(ground) - light(ink) > 120); assert.ok(light(go) - light(on) > 80);
  });
  await step("two taps on X that each count as a first one, as an iPhone may send them, close the bubble only", async () => {
    await show(); await tap(".make-prompt");
    await js(`(() => { const b = document.querySelector(".make-composer-head button"), go = () => b.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); go(); setTimeout(go, 180); })()`); await wait(600);
    assert.equal(await js(`!!document.querySelector(".make-composer")`), true);
  });
  await step("a tap on nothing that gives no click, then at once a tap in the box: it stays open", async () => {
    await show(); await tap(".make-prompt");
    await js(`(() => { const on = (el, x, y) => { for (const type of ["pointerdown", "pointerup"]) el.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, clientX: x, clientY: y, pointerType: "touch" })); };
      on(document.querySelector(".make-scroll"), 5, 500); setTimeout(() => { const b = document.querySelector(".make-prompt"); on(b, 100, 300); b.focus(); }, 200); })()`); await wait(700);
    assert.equal(await isOpen(), true);
  });
  await step("desktop: a document picked with the bubble open", async () => {
    await show(); await tap(".make-prompt"); await js(`document.querySelectorAll(".make-library-item button")[8].scrollIntoView({ block: "center" })`); await wait(300); await tap(`([...document.querySelectorAll(".make-library-item button")].find((b) => /^(Oldest|Older one|Old one)/.test(b.innerText)))`);
    assert.match(await js(`document.querySelector('[aria-label="Title"]')?.value`), /^Old/);
  });
});

const ASK = "I want a web page that explains how a camera lens bends light, with drawings";
test("odd names are kept or refused in a sensible way", () => {
  for (const name of ["C++", "مخطط الحديقة", "🌱 Garden plan 🌱", "<b>Big</b> plan"]) assert.equal(usableName(name, ASK), name);
  assert.equal(usableName("🌱", ASK), null);
  assert.equal(nameFromRequest("🌱".repeat(400)), "Untitled");
});
test("a name with a quoted word keeps both quotes", () => {
  assert.equal(usableName('What is "love"', ASK), 'What is "love"');
  assert.equal(usableName("“Garden” notes", ASK), "“Garden” notes");
});
test("a short name in a language without spaces is used", () => {
  assert.equal(usableName("庭の地図", "庭の地図を作ってください"), "庭の地図");
});
