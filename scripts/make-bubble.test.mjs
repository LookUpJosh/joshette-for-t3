// The message bubble of "Create with Zeus" in Make, in the real app at the size of an iPhone. The keyboard is pretend.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const LONG = "I want a web page for our garden club that lists what to plant each month, with a photo for every plant, notes about sun and water, and a small calendar of the days we meet. Keep it friendly and easy to read on a phone. ".repeat(3).trim();
/** MAKE_SHOTS=<folder> keeps pictures of each step there. */
const shots = process.env.MAKE_SHOTS;

test("the Make bubble on a phone", { skip: !browser && "no Edge or Chrome", timeout: 300_000 }, async (t) => {
  const z = await zeus(t, (store) => {
    for (const title of ["Trip plan", "Shopping", "Paint colours", "Reading list"]) store.createArtifact({ title, type: "doc", content: "Leave at nine.", summary: "", pinnedToSidebar: false });
  });
  const p = await phone(z), { cdp, js, until } = p;
  const key = async (name, code, modifiers = 0, text) => { for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers, ...(type === "keyDown" && text ? { text } : {}) }); await wait(60); };
  const enter = (shift) => key("Enter", 13, shift ? 8 : 0, "\r");
  const type = async (text) => { await cdp("Input.insertText", { text }); await wait(80); };
  const at = (sel) => js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; })()`);
  let touch = true;
  const tapAt = async (x, y) => {
    if (touch) { await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
    else for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    await wait(700);
  };
  const tap = async (sel) => { const { x, y } = await at(sel); await tapAt(x, y); };
  const shot = async (name) => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); };
  const isOpen = () => js(`document.querySelector(".make-composer-form").hasAttribute("data-open")`);
  const value = () => js(`document.querySelector(".make-prompt").value`);
  const clear = () => js(`(() => { const b = document.querySelector(".make-prompt"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(b, ""); b.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const show = async (hold = () => {}) => {
    await p.go(hold);
    const make = `[...document.querySelectorAll("button")].find((b) => /^Make/.test(b.ariaLabel ?? b.innerText.trim()) && b.getClientRects().length)`;
    assert.ok(await until(`!!${make}`), "Make is visible");
    await js(`${make}.click()`);
    assert.ok(await until(`!!document.querySelector(".make-composer")`), "Make is open");
    // No T3 here. The notice that says so takes room the user's own screen has.
    await js(`[...document.querySelectorAll("button")].filter((b) => b.innerText.trim() === "Connect").forEach((b) => { let e = b; while (e && !/reach your computer/.test(e.innerText)) e = e.parentElement; if (e) e.style.display = "none"; })`);
    await wait(300);
  };
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  // iOS covers the page with its keyboard and says so only through the visual viewport.
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    const typing = () => window.__keys && document.activeElement?.matches?.("textarea, input");
    Object.defineProperty(visualViewport, "height", { get: () => innerHeight - (typing() ? window.__keys : 0) });
    for (const e of ["focusin", "focusout"]) addEventListener(e, () => setTimeout(() => visualViewport.dispatchEvent(new Event("resize")), 250));` });

  await show();
  assert.equal(await js(`matchMedia("(pointer: coarse)").matches`), true);

  await t.test("at rest it is one row, and a tap drops the bubble open with the cursor in it", async () => {
    const rest = await at(".make-composer-form");
    assert.ok(rest.height < 60, `one row, not ${rest.height}`);
    const order = await js(`["format", "prompt", "submit"].map((c) => document.querySelector(".make-" + c).getBoundingClientRect().left)`);
    assert.ok(order[0] < order[1] && order[1] < order[2], "format, prompt, Make it");
    await shot("1-rest");
    await js(`window.heights = []; new ResizeObserver(() => heights.push(document.querySelector(".make-composer-form").offsetHeight)).observe(document.querySelector(".make-composer-form"))`);
    await tap(".make-prompt");
    assert.equal(await isOpen(), true);
    assert.equal(await js(`document.activeElement.className`), "make-prompt");
    const heights = await js(`heights`), end = heights.at(-1);
    assert.ok(heights.length > 6 && Math.max(...heights) > end + 2, `springs: ${heights}`);
    assert.equal(await js(`document.querySelector(".make-composer-form").hasAttribute("data-moving")`), false);
    const form = await at(".make-composer-form"), box = await at(".make-prompt");
    assert.ok(box.right - box.left > form.right - form.left - 24, "as wide as the card");
    await shot("2-open");
  });

  await t.test("letters of 16 px or more, so iOS does not zoom", async () => {
    assert.deepEqual(await js(`[".make-prompt", ".make-format"].map((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize) >= 16)`), [true, true]);
  });

  await t.test("it grows with the text, and Return adds a line", async () => {
    await type("One"); const one = await at(".make-prompt");
    for (let i = 0; i < 5; i++) { await enter(); await type("more"); }
    const six = await at(".make-prompt");
    assert.equal(await value(), "One" + "\nmore".repeat(5));
    assert.ok(six.height > one.height + 30);
    assert.ok(await js(`(() => { const b = document.querySelector(".make-prompt"); return b.scrollHeight <= b.clientHeight + 1; })()`), "all of it is in sight");
    await clear();
  });

  for (const [name, width, height, keyboard] of [["iPhone", 375, 812, 336], ["small iPhone", 375, 667, 260], ["narrow", 320, 568, 253], ["sideways", 812, 375, 210]]) {
    await t.test(`long text: the choices and Make it stay above the keyboard (${name})`, async () => {
      await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
      await show(); await js(`window.__keys = ${keyboard}`);
      await tap(".make-prompt"); await clear(); await type(LONG); await wait(1300);
      const keys = height - keyboard;
      const [submit, format, form] = [await at(".make-submit"), await at(".make-format"), await at(".make-composer-form")];
      assert.ok(submit.bottom <= keys && format.bottom <= keys, `Make it ends at ${submit.bottom}, the keyboard starts at ${keys}`);
      await shot(`3-keyboard-${width}x${height}`);
      const hit = await js(`document.elementFromPoint(${submit.x}, ${submit.y})?.closest("button")?.className`);
      assert.equal(hit, "make-submit", "nothing lies over Make it");
      assert.ok(await js(`(() => { const b = document.querySelector(".make-prompt"); return b.scrollHeight > b.clientHeight && Math.abs(b.scrollTop + b.clientHeight - b.scrollHeight) < 3; })()`), "scrolls inside, at the cursor");
      assert.ok(form.left >= 0 && form.right <= width);
      assert.equal(await js(`document.documentElement.scrollWidth <= innerWidth && document.querySelector(".make-scroll").scrollWidth <= document.querySelector(".make-scroll").clientWidth`), true, "no sideways scroll");
      await clear();
    });
  }
  await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });

  await t.test("X, Escape and a tap outside close it and keep the text; the X then hides the card", async () => {
    await show(); await tap(".make-prompt"); await clear(); await type(LONG);
    await tap(".make-composer-head button"); assert.equal(await isOpen(), false); assert.equal(await value(), LONG);
    assert.ok((await at(".make-composer-form")).height < 60);
    assert.notEqual(await js(`document.activeElement.className`), "make-prompt", "the keyboard is gone");
    await tap(".make-prompt"); await key("Escape", 27); await wait(300); assert.equal(await isOpen(), false); assert.equal(await value(), LONG);
    await tap(".make-prompt"); assert.equal(await isOpen(), true);
    await tap(".make-title"); assert.equal(await isOpen(), false); assert.equal(await value(), LONG);
    await p.go(() => {}); await show(); assert.equal(await value(), LONG, "after a reload");
    await tap(".make-composer-head button"); assert.equal(await js(`!!document.querySelector(".make-composer")`), false);
  });

  await t.test("a tap on a document opens that one, and scrolling the page closes nothing", async () => {
    await show(); await tap(".make-prompt");
    await cdp("Input.synthesizeScrollGesture", { x: 180, y: 600, yDistance: -120, gestureSourceType: "touch" }); await wait(500);
    assert.equal(await isOpen(), true);
    await js(`document.querySelector(".make-scroll").scrollTop = 0`); await wait(200);
    const row = await js(`(() => { const b = [...document.querySelectorAll(".make-library-item button")].find((b) => b.innerText.startsWith("Shopping")); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; })()`);
    await tapAt(row.x, row.y);
    assert.equal(await js(`document.querySelector('[aria-label="Title"]')?.value`), "Shopping");
  });

  await t.test("Working shows the whole prompt; a failure keeps it; the request goes out whole and without a title", async () => {
    let sent; const ask = "A page about\n\n  bees, with   odd spaces";
    await show((url, r) => { if (url.startsWith("/api/artifacts") && r.method === "POST") { sent = JSON.parse(r.postData); return true; } });
    await tap(".make-prompt"); await clear(); await type(ask); await tap(".make-submit");
    assert.match(await js(`document.querySelector(".make-submit").innerText`), /Working/);
    assert.deepEqual([await isOpen(), await value()], [true, ask]);
    await tap(".make-title"); assert.equal(await isOpen(), true, "stays while Zeus works");
    await shot("4-working");
    assert.deepEqual([sent.generatePrompt, sent.type, "title" in sent], [ask, "html", false]);
    await show((url, r) => url.startsWith("/api/artifacts") && r.method === "POST" ? { status: 400, body: { error: "Zeus is busy." } } : undefined);
    await tap(".make-prompt"); await tap(".make-submit");
    assert.match(await js(`document.querySelector(".make-composer [role=alert]").innerText`), /Not made\. Zeus is busy/);
    assert.deepEqual([await isOpen(), await value()], [true, ask]);
    await show(); await tap(".make-prompt"); await tap(".make-submit");
    assert.ok(await until(`!!document.querySelector('[aria-label="Title"]')`), "the new one opens");
    assert.equal(await js(`document.querySelector('[aria-label="Title"]').value`), "A page about bees, with odd spaces");
    await js(`document.querySelector('[aria-label="Back to Make"]').click()`);
    assert.ok(await until(`!!document.querySelector(".make-prompt")`), "back at the prompt");
    assert.deepEqual([await isOpen(), await value()], [false, ""]);
  });

  await t.test("no motion with Reduce Motion, and dark mode has its own colours", async () => {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: "dark" }] });
    await show(); await js(`document.documentElement.dataset.theme = "dark"`);
    await js(`document.querySelector(".make-prompt").focus()`);
    assert.equal(await until(`document.querySelector(".make-composer-form").hasAttribute("data-open")`), true);
    assert.equal(await js(`document.querySelector(".make-composer-form").getAnimations().length`), 0);
    await type(LONG.slice(0, 200)); await wait(200); await shot("5-dark");
    const light = (c) => c.match(/[\d.]+/g).slice(0, 3).reduce((a, b) => a + Number(b), 0) / 3;
    const [ink, ground] = await js(`[getComputedStyle(document.querySelector(".make-prompt")).color, getComputedStyle(document.querySelector(".make-composer-form")).backgroundColor]`);
    assert.ok(light(ink) - light(ground) > 120, `${ink} on ${ground}`);
    await clear();
  });

  await t.test("with a mouse and keys: Enter makes it, Shift+Enter adds a line, Tab goes on, 4,000 characters at most", async () => {
    touch = false; let posts = 0;
    await cdp("Emulation.setEmulatedMedia", { features: [] });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
    await show((url, r) => { if (url.startsWith("/api/artifacts") && r.method === "POST") { posts++; return true; } });
    assert.equal(await js(`matchMedia("(pointer: coarse)").matches`), false);
    await tap(".make-prompt"); await type("A map"); await enter(true); await type("of the garden");
    assert.equal(await value(), "A map\nof the garden"); await shot("6-desktop");
    await key("Tab", 9); assert.equal(await js(`document.activeElement.className`), "make-format");
    await key("Tab", 9); assert.equal(await js(`document.activeElement.className`), "make-submit"); assert.equal(await isOpen(), true);
    await key("Tab", 9); assert.equal(await isOpen(), false, "Tab went on");
    await tap(".make-prompt"); await key("Escape", 27); await wait(250);
    assert.deepEqual([await isOpen(), await js(`document.activeElement.className`)], [false, "make-prompt"], "the cursor stays");
    await type("!"); assert.equal(await isOpen(), true, "and the next letter opens it");
    await js(`document.querySelector(".make-prompt").select()`); await type("x".repeat(4100)); assert.equal((await value()).length, 4000);
    await enter(); await enter(); assert.equal(posts, 1);
    await clear();
  });
});
