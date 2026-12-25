// The main paths of the built app on WebKit, against the real server and the bench's fake T3, with real taps.
//   node scripts/bench/webkitPaths.mjs <folder> [distFolder] [words in the names of the checks to run]
// Exits with 1 when a check fails. Ports 4694 and 4695, or ZEUS_BENCH_PORT and the one after it.
// This is WebKit's Windows, Mac or Linux build, not iOS: no keyboard, no real finger scrolling, no Home Screen, no sound.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { devices, webkit } from "./webkitHome.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.resolve(process.argv[2] ?? ".webkit/bench"), dist = path.resolve(process.argv[3] ?? path.join(root, "dist")), only = process.argv.slice(4).join(" ");
const port = Number(process.env.ZEUS_BENCH_PORT ?? 4694), t3Port = port + 1, site = `http://127.0.0.1:${port}`;
if (dir.includes(".duet-data") || port === 4310) throw new Error("That is the live Zeus.");
if (!webkit) throw new Error("WebKit is not here yet: node scripts/bench/webkit.mjs install");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 12_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await f(); if (v) return v; } throw new Error(`never happened: ${what}`); };
const must = (ok, what) => { if (!ok) throw new Error(what); };

// Invented chats, long enough to scroll and to need more than the first rows.
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
fs.mkdirSync(dir, { recursive: true });
const { DuetStore } = await import(pathToFileURL(path.join(dist, "server/store/db.js")).href);
const store = new DuetStore(path.join(dir, "data"));
store.updateSettings({ onboarded: true, morningBriefEnabled: false });
for (let i = 0; i < 80; i++) store.addMessage({ channelId: "everything", role: i % 2 ? "assistant" : "user", source: "chat", content: `Line ${i}. ${"Some words about the garden and the shed. ".repeat(i % 2 ? 9 : 2)}` });
store.addLoop({ title: "Send the invoice", notes: "To the printer", priority: "normal", owner: "user", status: "open", channelId: "everything" });
store.createArtifact({ title: "Trip plan", type: "doc", content: "# Trip\n\nLeave at nine.", pinnedToSidebar: false });
store.setLastRead("everything", store.getState().messagesByChannel.everything.at(-1).id);
store.flush();

const zeus = spawn(process.execPath, [path.join(root, "scripts/bench/zeus.mjs"), dir, String(port), String(t3Port)], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, BENCH_DIST: dist } });
const ctl = async (c) => (await fetch(`http://127.0.0.1:${t3Port}/ctl`, c ? { method: "POST", body: JSON.stringify(c) } : {})).json();
const browser = await webkit.launch();
let stopping;
const stop = () => (stopping ??= (async () => { await browser.close().catch(() => {}); await ctl({ stop: true }).catch(() => {}); zeus.kill(); })());
process.on("exit", () => zeus.kill());

const results = [];
const check = async (name, run) => {
  if (only && !name.includes(only)) return;
  const from = Date.now();
  try { const note = await run(); results.push({ name, ok: true }); console.log(`ok    ${name}${note ? `  (${note})` : ""}  ${Date.now() - from} ms`); }
  catch (err) { results.push({ name, ok: false }); console.log(`FAIL  ${name}\n      ${String(err.message).split("\n").slice(0, 6).join("\n      ")}`); }
};

let cookies;
/** A phone of its own. `fonts` is how many ms Google's font styles take; Infinity never answers. */
const phone = async ({ fonts = 60, ...more } = {}) => {
  const context = await browser.newContext({ ...devices["iPhone 13 Mini"], viewport: { width: 375, height: 759 }, colorScheme: "dark", serviceWorkers: "block",
    // The Windows build unpacks brotli with curl, which holds back the end of a long event until the next one. An iPhone does not use curl.
    // Set WEBKIT_AS_IS for a Zeus that no longer sends its stream with brotli.
    ...(process.env.WEBKIT_AS_IS ? {} : { extraHTTPHeaders: { "accept-encoding": "gzip" } }), ...more });
  await context.addCookies(cookies);
  await context.route(/fonts\.(googleapis|gstatic)\.com/, async (r) => {
    if (fonts === Infinity) return;
    await sleep(fonts);
    await r.fulfill({ status: 200, contentType: "text/css", body: ".x{color:red}" }).catch(() => {});
  });
  const page = async () => {
    const p = await context.newPage();
    p.errors = [];
    p.on("pageerror", (e) => { if (!/ResizeObserver loop/.test(e.message)) p.errors.push(e.message); });
    await p.addInitScript(() => {
      // What the screen looks like while it opens, and a hold on the live stream.
      window.seen = [];
      const look = () => {
        const box = document.querySelector("textarea"), t = Math.round(performance.now());
        window.seen.push([t, box ? (parseFloat(getComputedStyle(box).fontSize) > 16 ? "app" : "undressed") : document.querySelector("#start") ? "start" : document.querySelector("#root svg") ? "connecting" : "nothing", document.querySelectorAll("[data-msg]").length]);
      };
      const timer = setInterval(look, 25); setTimeout(() => clearInterval(timer), 9000);
      const Real = window.EventSource;
      window.EventSource = class extends Real { constructor(...a) { super(...a); window.stream = this; } };
      window.list = () => { let e = document.querySelector("[data-msg]"); while (e && getComputedStyle(e).overflowY !== "auto") e = e.parentElement; return e; };
      window.gap = () => { const l = window.list(); return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight); };
    });
    return p;
  };
  return { context, page, close: () => context.close() };
};
const ready = (p) => p.waitForFunction(() => document.querySelector("textarea") && document.querySelectorAll("[data-msg]").length >= 80, null, { timeout: 15_000 });
const tap = async (p, find) => { const l = typeof find === "string" ? p.locator(find).last() : find; await l.scrollIntoViewIfNeeded(); await l.tap({ timeout: 5000 }); };
const button = (p, name) => p.getByRole("button", { name, exact: true }).last();
const send = async (p, words) => { await tap(p, "textarea"); await p.keyboard.type(words); await tap(p, 'button[aria-label="Send"]'); };
const has = (p, words) => until(() => p.evaluate((w) => document.body.innerText.includes(w), words), words);
/** A reply that arrives bit by bit on the live stream. */
const grow = (p, id, n, more = {}) => p.evaluate(({ id, n, more }) => window.stream.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({
  id, channelId: "everything", role: "assistant", source: "chat", streaming: true, createdAt: "2099-01-01T00:00:00.000Z", content: Array.from({ length: n }, (_, i) => `Part ${i}. ` + "It keeps growing while it is read. ".repeat(4)).join("\n\n"), ...more }) })), { id, n, more });

try {
  await until(() => fetch(`${site}/api/health`).then((r) => r.ok, () => false), "the bench Zeus starts", 30_000);
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(dir, "data", "auth.json"), "utf8"));
  const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
  const [name, ...value] = login.headers.getSetCookie()[0].split(";")[0].split("=");
  cookies = [{ name, value: value.join("="), url: site }];

  for (const [how, fonts] of [["normal", 60], ["3 s late", 3000], ["never answering", Infinity]]) await check(`opening with the fonts ${how}`, async () => {
    const f = await phone({ fonts }), notes = [];
    try {
      for (const which of ["first", "later"]) {
        const p = await f.page();
        await p.goto(site, { waitUntil: "commit" });
        await ready(p);
        const box = await p.locator("textarea").evaluate((e) => ({ font: getComputedStyle(e).fontSize, inPill: !!e.closest(".duet-composer-pill") }));
        await sleep(400);
        const { seen, paint } = await p.evaluate(() => ({ seen: window.seen, paint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime }));
        const at = (s) => seen.find((x) => x[1] === s)?.[0], bare = seen.filter((x) => x[1] === "undressed");
        const usable = seen.find((x) => x[1] === "app" && x[2] > 0)?.[0];
        must(!bare.length, `${which} open: without its styles from ${bare[0]?.[0]} to ${bare.at(-1)?.[0]} ms (${box.font})`);
        must(paint !== undefined && paint < 1500, `${which} open: the first picture took ${paint === undefined ? "forever" : Math.round(paint)} ms`);
        must(usable < 2500, `${which} open: usable after ${usable} ms`);
        await send(p, `Hello from the ${which} open, fonts ${how}`);
        await has(p, `Hello from the ${which} open, fonts ${how}`);
        must(!p.errors.length, p.errors.join("; "));
        notes.push(`${which}: seen ${Math.round(paint)}, app ${at("app")}, chat ${usable} ms`);
        await p.close();
      }
    } finally { await f.close(); }
    return notes.join("; ");
  });

  for (const reducedMotion of ["no-preference", "reduce"]) {
    const calm = reducedMotion === "reduce" ? ", with Reduce Motion" : "";
    await check(`a growing reply keeps its end in view${calm}`, async () => {
      const f = await phone({ reducedMotion }), p = await f.page(), gaps = [];
      try {
        await p.goto(site); await ready(p); await sleep(1500);
        // The reply to the check before can come while no page is open. The chat then opens at New line, by design.
        if (await p.evaluate(() => window.gap() > 2)) { await tap(p, p.locator('button[aria-label*="latest" i]').first()); await until(() => p.evaluate(() => window.gap() <= 2), "at the end"); await sleep(500); }
        const start = await p.evaluate(() => `${window.gap()} px from the end at the start, New line: ${!!document.querySelector("[data-new-line]")}`);
        // Steps of every pace: a quick stream, and long silences in which nothing else moves on the screen.
        for (let n = 1; n <= 12; n++) { await grow(p, "grows", n); await sleep(n < 8 ? 120 : 1300); if (n >= 8) gaps.push(await p.evaluate(() => window.gap())); }
        await grow(p, "grows", 12, { streaming: false, suggestions: ["Yes, do it", "Not now"] }); await sleep(1300); gaps.push(await p.evaluate(() => window.gap()));
        must(gaps.every((g) => g <= 2), `px hidden below after each step: ${gaps.join(", ")} (${start})`);
        const end = await p.evaluate(() => { const rows = [...document.querySelectorAll("[data-msg]")]; return Math.round(document.querySelector("textarea").closest("form").getBoundingClientRect().top - rows.at(-1).getBoundingClientRect().bottom); });
        must(end >= 0, `the end is ${-end}px behind the message box`);
      } finally { await f.close(); }
      return `${gaps.length} steps, 0 to ${Math.max(...gaps)} px`;
    });
    await check(`someone reading further up stays where they are${calm}`, async () => {
      const f = await phone({ reducedMotion }), p = await f.page();
      try {
        await p.goto(site); await ready(p); await sleep(1500);
        await grow(p, "above", 2); await sleep(600);
        await p.evaluate(() => { window.list().scrollTop -= 1400; }); await sleep(500);
        const spot = () => p.evaluate(() => { const el = window.line ??= [...document.querySelectorAll("[data-msg]")].find((e) => e.getBoundingClientRect().bottom > 200); return Math.round(el.getBoundingClientRect().top); });
        const was = await spot();
        for (let n = 3; n <= 12; n++) { await grow(p, "above", n); await sleep(200); }
        await sleep(1200); const now = await spot();
        must(Math.abs(now - was) <= 1, `moved by ${now - was}px`);
        await tap(p, button(p, "Jump to latest").or(p.locator('button[aria-label*="latest" i]')).first());
        await until(() => p.evaluate(() => window.gap() <= 2), "the button goes to the newest");
      } finally { await f.close(); }
    });
  }

  await check("sending, thinking and a long reply", async () => {
    const f = await phone(), p = await f.page();
    try {
      await p.goto(site); await ready(p);
      await ctl({ replies: [{ text: `Long answer begins.\n\n${"A sentence of a long answer. ".repeat(120)}\n\nLong answer ends.`, delayMs: 2500, steps: ["Read file"] }] });
      await send(p, "Tell me a lot"); await until(() => p.locator('[aria-label="Zeus is thinking"]').count(), "the dots");
      must(await p.locator("textarea").inputValue() === "", "the box is empty after sending");
      await has(p, "Long answer ends."); await sleep(1500);
      const gap = await p.evaluate(() => window.gap()); must(gap <= 2, `${gap}px hidden below`);
    } finally { await f.close(); }
  });

  await check("highlight, Cite and going to the original", async () => {
    const f = await phone(), p = await f.page();
    try {
      await p.goto(site); await ready(p); await sleep(1200);
      const words = await p.evaluate(() => {
        const el = [...document.querySelectorAll('[data-cite][data-cite-by="assistant"]')].filter((e) => /^Line \d+/.test(e.innerText)).at(-1), n = document.createTreeWalker(el, 4).nextNode();
        const l = window.list(); l.scrollTop += el.getBoundingClientRect().top - 250;
        getSelection().setBaseAndExtent(n, 0, n, 24); return n.data.slice(0, 24);
      });
      await until(() => p.locator("[data-cite-button]").count(), "the Cite button"); await sleep(300);
      await p.locator("[data-cite-button]").tap();
      await until(() => p.evaluate((w) => document.querySelector(".duet-quote-draft")?.innerText.includes(w), words), "the quote above the box");
      must(await p.evaluate(() => document.activeElement?.tagName === "TEXTAREA"), "the message box has the cursor");
      await p.keyboard.type("What about this?"); await tap(p, 'button[aria-label="Send"]');
      await until(() => p.locator(".duet-sent-quotes button").count(), "the quote on the sent message"); await sleep(600);
      must((await ctl()).threads && JSON.stringify(await ctl()).includes("What about this?"), "Zeus passed it on");
      await tap(p, p.locator(".duet-sent-quotes button").last());
      await until(() => p.evaluate((w) => [...document.querySelectorAll('[data-cite-by="assistant"]')].some((e) => e.innerText.startsWith(w) && e.getBoundingClientRect().top > 40 && e.getBoundingClientRect().top < 500), words), "the original on screen");
    } finally { await f.close(); }
  });

  await check("a question card: choose, type, send", async () => {
    const f = await phone(), p = await f.page();
    try {
      const { threadId } = await ctl({ session: { title: "Paint the shed", status: "running", texts: ["Which colour shall it be?"] } });
      await ctl({ question: { threadId, question: "Which colour for the shed?", options: ["Moss green", "Barn red"] } });
      await p.goto(site); await ready(p);
      await until(async () => (await p.getByRole("button", { name: /Moss green/ }).count()) || (await fetch(`${site}/api/sync`, { method: "POST", headers: { cookie: `${cookies[0].name}=${cookies[0].value}`, origin: site, "x-duet-client": "1", "content-type": "application/json" }, body: "{}" }), 0), "the card", 40_000);
      // One tap on a choice holds it for five seconds with Undo; taken back, the question is there again.
      const form = p.locator("[data-question]", { has: p.getByRole("button", { name: /Moss green/ }) }).last();
      await tap(p, form.getByRole("button", { name: /Moss green/ }));
      const held = p.locator("[data-question]", { hasText: "Sending in a moment" }).last();
      await tap(p, held.getByRole("button", { name: "Undo" }));
      await until(async () => await form.getByRole("button", { name: /Moss green/ }).count(), "undone, the choices are back");
      must(!(await ctl()).calls.some((c) => c.name === "t3_pending_request" && c.args.answers), "nothing went to T3");
      // The user's own words: typed, sent, and with the session once the time to undo is over.
      await tap(p, form.getByRole("button", { name: "Type it" }));
      const size = await form.locator("textarea").evaluate((e) => parseFloat(getComputedStyle(e).fontSize)); must(size >= 16, `iPhone zooms in on ${size}px`);
      await tap(p, form.locator("textarea")); await p.keyboard.type("Dark green, two coats");
      await tap(p, form.getByRole("button", { name: "Send", exact: true }));
      const call = await until(async () => (await ctl()).calls.find((c) => c.name === "t3_pending_request" && c.args.answers), "T3 gets the answer", 20_000);
      must(JSON.stringify(call.args.answers).includes("Dark green, two coats"), JSON.stringify(call.args.answers));
    } finally { await f.close(); }
  });

  await check("approval cards: allow one, turn one down", async () => {
    const f = await phone(), p = await f.page();
    try {
      const { threadId } = await ctl({ session: { title: "Water the beds", status: "completed", texts: ["Done for today."] } });
      const card = (title, message) => "Shall I?\n\n```duet-approval\n" + JSON.stringify({ actionType: "send_message", title, summary: "Pass it on", payload: { threadId, message } }) + "\n```";
      await p.goto(site); await ready(p);
      for (const [title, words, name] of [["Tell the first one", "Start with the roses", "Allow once"], ["Tell the second one", "Dig up the lawn", "Dismiss"]]) {
        await ctl({ replies: [{ text: card(title, words), delayMs: 500 }] });
        await send(p, `About: ${title}`); await has(p, title); await sleep(900);
        await tap(p, p.getByRole("button", { name }).last());
        await until(async () => !(await p.getByRole("button", { name: "Allow once" }).count()), "the card is settled");
      }
      await sleep(800); const sent = (await ctl()).calls.filter((c) => c.name === "t3_thread_send" && c.args.threadId === threadId).map((c) => c.args.message).join("\n");
      must(sent.includes("Start with the roses"), "the allowed message reached the session"); must(!sent.includes("Dig up the lawn"), "the one turned down stayed here");
      must(!p.errors.length, p.errors.join("; "));
    } finally { await f.close(); }
  });

  /** One check on a phone of its own, with the app open. Page errors fail it. */
  const onPhone = (name, run, more) => check(name, async () => {
    const f = await phone(more), p = await f.page();
    try { await p.goto(site); await ready(p); await sleep(800); const note = await run(p, f); must(!p.errors.length, p.errors.join("; ")); return note; }
    finally { await f.close(); }
  });
  const nav = (p, name) => tap(p, p.locator('nav[aria-label="Main"]').getByRole("button", { name }));

  await onPhone("a picture and a moving GIF", async (p) => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");
    const gif = Buffer.from("R0lGODlhAQABAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAKAAAALAAAAAABAAEAgAAA/wAAAAICRAEAOw==", "base64");
    await p.locator('input[type=file][accept="image/*"]').first().setInputFiles([{ name: "shed.png", mimeType: "image/png", buffer: png }, { name: "wave.gif", mimeType: "image/gif", buffer: gif }]);
    await until(async () => (await p.getByRole("button", { name: /^Remove / }).count()) === 2, "both wait above the box");
    await send(p, "Two pictures"); await has(p, "Two pictures");
    const shown = () => p.evaluate(() => [...document.querySelectorAll("[data-msg] img")].filter((i) => i.complete && i.naturalWidth > 0).map((i) => i.src));
    await until(async () => (await shown()).length >= 2, "both are drawn in the chat");
  });

  await onPhone("search, and going to an old message", async (p) => {
    await tap(p, button(p, "Toggle navigation")); await sleep(400); await tap(p, p.getByRole("button", { name: "Search" }).first());
    const box = p.locator('input[type="search"]'); await box.waitFor(); await sleep(300);
    must(await box.evaluate((e) => document.activeElement === e), "the search box has the cursor");
    await p.keyboard.type("Line 3."); await tap(p, p.locator("[data-hit]", { hasText: "Line 3." }).first());
    await until(() => p.evaluate(() => [...document.querySelectorAll("[data-cite]")].some((e) => { const r = e.getBoundingClientRect(); return e.innerText.startsWith("Line 3.") && r.top > 0 && r.top < innerHeight; })), "the message on screen");
  });

  await onPhone("a task, with the keyboard only", async (p) => {
    await nav(p, /^Tasks/); await tap(p, p.locator("[data-task] .zt-main", { hasText: "Send the invoice" })); await tap(p, p.getByRole("button", { name: "Edit Send the invoice" }));
    const form = p.locator('form[aria-label="Edit Send the invoice"]'); await form.locator("input").first().tap();
    for (let i = 0; i < 40; i++) await p.keyboard.press("Backspace"); await p.keyboard.press("End"); for (let i = 0; i < 20; i++) await p.keyboard.press("Backspace");
    await p.keyboard.type("Pay the invoice"); await p.keyboard.press("Tab"); await p.keyboard.press("End"); await p.keyboard.type(" today");
    await p.keyboard.press("Tab"); await p.keyboard.type("Friday"); await p.keyboard.press("Enter");
    await until(async () => !(await form.count()), "saved with Enter"); await has(p, "Pay the invoice");
    // The notes are in the task's details, one tap in.
    if (!(await p.evaluate(() => document.body.innerText.includes("To the printer today")))) await tap(p, p.locator("[data-task] .zt-main", { hasText: "Pay the invoice" }));
    await has(p, "To the printer today");
  });

  await onPhone("a document: open, change, save", async (p) => {
    await nav(p, "Documents"); await tap(p, p.getByRole("button", { name: /Trip plan/ })); await has(p, "Leave at nine.");
    await tap(p, button(p, "Edit")); const box = p.locator('textarea[aria-label="Document text"]').last(); await box.tap(); await box.press("Control+End"); await p.keyboard.type(" Bring water.");
    // The snapshot lists documents without their text.
    const saved = () => p.evaluate(async () => {
      const get = (at) => fetch(at).then((r) => r.json()), { artifacts } = await get("/api/snapshot");
      return (await Promise.all(artifacts.map((d) => get(`/api/artifacts/${d.id}`)))).some((d) => d.artifact.content.includes("Bring water."));
    });
    await box.blur(); for (const name of ["Save", "Done"]) if (await button(p, name).count()) await tap(p, button(p, name)).catch(() => {});
    await until(saved, "Zeus has the change");
  });

  await onPhone("a session opened from an alert's link, and an answer in it", async (p) => {
    const { threadId } = await ctl({ session: { title: "Mend the gate", status: "completed", texts: ["The gate is mended."] } });
    await p.evaluate(() => fetch("/api/sync", { method: "POST", headers: { "x-duet-client": "1", "content-type": "application/json" }, body: "{}" })); await sleep(1500);
    await p.goto(`${site}/?session=${threadId}`); await until(() => p.evaluate(() => document.body.innerText.includes("The gate is mended.")), "the session", 20_000);
    const box = p.locator('textarea[placeholder^="Reply"]').last(); await box.tap(); await p.keyboard.type("Paint it as well"); await tap(p, button(p, "Send"));
    await until(async () => (await ctl()).calls.some((c) => c.name === "t3_thread_send" && c.args.threadId === threadId && c.args.message.includes("Paint it as well")), "T3 gets it");
    await has(p, "Paint it as well");
  });

  await onPhone("light and dark, chosen by hand and after a reload", async (p) => {
    const ground = () => p.evaluate(() => { const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true }); c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg-canvas"); c.fillRect(0, 0, 1, 1); return c.getImageData(0, 0, 1, 1).data[1]; });
    for (const [name, light] of [["Light", true], ["Dark", false]]) {
      await tap(p, button(p, "Toggle navigation")); await sleep(400); await tap(p, p.getByRole("radio", { name }).first());
      await until(async () => (await ground()) > 128 === light, name); await p.reload(); await ready(p);
      must((await ground()) > 128 === light, `${name} after a reload`); await sleep(500);
    }
  });

  await onPhone("alerts on a phone that has none: a reason, no error", async (p) => {
    await tap(p, p.getByRole("button", { name: "Open settings" }).first()); await tap(p, p.getByRole("button", { name: "Alerts & briefs" }).last());
    await until(() => p.locator("#device-push-status").count(), "the alerts part");
    return (await p.locator("#device-push-status").innerText()).replace(/\s+/g, " ").slice(0, 120);
  });

  await check("a phone that refuses to store anything still opens and sends", async () => {
    const f = await phone(), p = await f.page();
    try {
      await p.addInitScript(() => { for (const f of ["getItem", "setItem", "removeItem"]) Storage.prototype[f] = () => { throw new DOMException("full", "QuotaExceededError"); }; });
      await p.goto(site); await ready(p); await send(p, "Nothing is stored"); await has(p, "Nothing is stored"); must(!p.errors.length, p.errors.join("; "));
    } finally { await f.close(); }
  });
} catch (err) { results.push({ ok: false }); console.log(`FAIL  ${err.stack}`); }
await stop();
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad} of ${results.length} passed on WebKit`);
process.exit(bad ? 1 : 0);
