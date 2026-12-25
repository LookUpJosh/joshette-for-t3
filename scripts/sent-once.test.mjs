// A message arrives once, or it is back in the box: when the answer gets lost, over a reload, over a change of version,
// and from one call to the next.
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";
import { callPage } from "./lib/callPage.mjs";

const skip = !browser && "no Edge or Chrome";

test("a message whose answer got lost is not sent a second time", { skip, timeout: 300_000 }, async (t) => {
  const run = await callPage(t);
  const it = (name, code, check) => t.test(name, async () => check(await run(helpers + code)));
  const helpers = `
    const field = () => document.querySelector("textarea.duet-composer-input"), box = () => field().value, says = () => /reachable/.test(document.body.innerText);
    const type = words => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field(), words); field().dispatchEvent(new Event("input", { bubbles: true })); return wait(100); };
    const nav = async name => { document.querySelector('nav[aria-label="Main"] button[aria-label^="' + name + '"]').click(); await wait(250); };
    // The minute of trying goes by in a moment.
    const slow = window.setTimeout; const hurry = on => { window.setTimeout = on ? (f, ms, ...a) => slow(f, ms >= 400 && ms <= 5000 ? 5 : ms, ...a) : slow; };
    const bodies = []; let online = false; z.chat = body => { bodies.push(body); if (!online) return "fail"; };
    const arrives = (n = 0) => ({ id: "m" + n, role: "user", source: "chat", content: bodies[n].content, clientId: bodies[n].clientId, quotes: bodies[n].quotes });
    const lost = async words => { await type(words); hurry(true); const n = bodies.length; z.tap("Send"); await z.need("given up", () => bodies.length >= n + 10 && box().includes(words)); await wait(200); hurry(false); };
  `;

  await it("it leaves the box, with the word that it was not sent, as soon as the chat shows it", `
    await lost("Buy seeds"); const before = [box(), says()];
    online = true; z.put(arrives()); await wait(300); return { before, after: [box(), says()] };`,
  (r) => assert.deepEqual(r, { before: ["Buy seeds", true], after: ["", false] }));

  await it("also when another screen was open when it failed, and when it arrived", `
    await type("Buy seeds"); hurry(true); z.tap("Send"); await nav("Tasks"); await z.need("given up", () => bodies.length >= 16); await wait(200); hurry(false);
    z.put(arrives()); await nav("Chat"); await wait(200); return box();`,
  (r) => assert.equal(r, ""));

  await it("Send before the chat shows it: the same message under the same id", `
    await lost("Buy seeds"); const n = bodies.length; online = true; z.tap("Send"); await z.need("sent", () => bodies.length > n);
    return { ids: new Set(bodies.map(b => b.clientId)).size, box: box() };`,
  (r) => assert.deepEqual(r, { ids: 1, box: "" }));

  await it("Send with more words before the chat shows it: only the new ones go", `
    await lost("Buy seeds"); const n = bodies.length; online = true; await type("Buy seeds\\nand soil");
    const m = { channelId: "everything", createdAt: new Date().toISOString(), ...arrives() }; z.snap = { ...z.snap, messagesByChannel: { ...z.snap.messagesByChannel, everything: [...(z.snap.messagesByChannel.everything ?? []), m] } };
    z.tap("Send"); await z.need("sent", () => bodies.length > n); await wait(200); return { sent: bodies.slice(n).map(b => b.content), box: box() };`,
  (r) => assert.deepEqual(r, { sent: ["and soil"], box: "" }));

  await it("two that came back, one of which arrived: the other one stays", `
    let fail; const down = z.chat; z.chat = body => fail ? down(body) : (bodies.push(body), new Promise(r => { fail = () => r("fail"); }));
    await type("First"); z.tap("Send"); await wait(200); await type("Second"); z.tap("Send"); await wait(200); hurry(true); fail(); await z.need("given up", () => box() === "First\\nSecond"); hurry(false);
    z.put(arrives()); await wait(300); return box();`,
  (r) => assert.equal(r, "Second"));

  await it("what never arrived stays, and the same words typed for a new message are a new message", `
    await lost("Yes"); const n = bodies.length; online = true; z.put({ id: "other", role: "assistant", source: "chat", content: "Hello" }); await wait(200); const kept = box();
    z.tap("Send"); await z.need("sent", () => bodies.length > n); await wait(100); z.put(arrives(n)); await wait(100); await type("Yes"); z.put({ id: "more", role: "assistant", source: "chat", content: "And?" }); await wait(200);
    const again = box(); z.tap("Send"); await z.need("sent again", () => bodies.length > n + 1); return { kept, again, fresh: bodies[n].clientId !== bodies[n + 1].clientId };`,
  (r) => assert.deepEqual(r, { kept: "Yes", again: "Yes", fresh: true }));

  await it("the last words of a call that was ended never arrive after the first ones of the next", `
    let go; z.chat = body => body.content === "Plant the tulips" ? new Promise(r => { go = () => r(); }) : undefined;
    await z.call(); await z.words("Plant the tulips"); await z.need("on its way", () => go); z.tap("End call"); await wait(200);
    await z.call(); await z.words("Water the roses"); await wait(1500); const early = [...z.chats]; go(); await z.need("both", () => z.chats.length === 2); await wait(200);
    return { early, chats: z.chats, box: box() };`,
  (r) => assert.deepEqual(r, { early: [], chats: ["Plant the tulips", "Water the roses"], box: "" }));

  await it("the same when the line was down as the call ended", `
    let down = true, tries = 0; z.chat = body => { if (body.content === "Plant the tulips") tries++; return down ? "fail" : undefined; };
    await z.call(); await z.words("Plant the tulips"); await z.need("tried", () => tries); z.tap("End call"); await wait(100);
    await z.call(); await z.words("Water the roses"); await wait(200); down = false; await z.need("both", () => z.chats.length === 2);
    return z.chats;`,
  (r) => assert.deepEqual(r, ["Plant the tulips", "Water the roses"]));

  await it("words of a call that arrived although it said otherwise leave the box too", `
    await z.call(); hurry(true); await z.words("Feed the hens"); await z.need("back in the box", () => box() === "Feed the hens"); hurry(false); z.tap("End call");
    z.put({ ...arrives(), source: "voice" }); await wait(300); return box();`,
  (r) => assert.equal(r, ""));
});

test("a message to a T3 session whose answer got lost goes again under its own id after a reload", { skip, timeout: 120_000 }, async (t) => {
  const z = await zeus(t, () => {}), p = await phone(z), { js, until } = p;
  const see = async (expr, why) => assert.ok(await until(`Boolean(${expr})`), `${why ?? expr}\n${await js("document.body.innerText.slice(0, 900)")}`);
  const thread = { threadId: "garden", title: "Garden work", status: "idle", projectId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const snap = await (await fetch(`${z.site}/api/snapshot`, { headers: { cookie: z.cookie } })).json();
  snap.connected = true; snap.t3 = { ...snap.t3, connected: true, threads: [thread] };
  const sends = []; let answers = false;
  const hold = (url, r) => {
    if (url.startsWith("/api/snapshot")) return { status: 200, body: snap };
    if (url.startsWith("/api/stream") || url.startsWith("/api/events")) return true;
    if (url.endsWith("/send") && r.method === "POST") { sends.push(JSON.parse(r.postData)); return answers ? { status: 200, body: { result: {} } } : true; }
    return url.startsWith("/api/t3/threads/garden") ? { status: 200, body: { thread, items: [], pendingRequests: [], totalItems: 0 } } : null;
  };
  const box = `document.querySelector("textarea")?.value`;
  const type = (words) => js(`(() => { const el = document.querySelector("textarea"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ${JSON.stringify(words)}); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const send = () => js(`[...document.querySelectorAll("button")].find((b) => (b.ariaLabel || b.title) === "Send").click()`);
  const open = async () => { await p.go(hold, "/?session=garden"); await see(`${box} !== undefined && document.body.innerText.includes("Garden work")`, "the session opens"); await wait(300); };

  await open(); await type("Water the beans"); await send(); await see(`${box} === ""`); await wait(200);
  assert.equal(sends.length, 1);
  await open(); await see(`${box} === "Water the beans"`, "not known to have arrived: kept");
  answers = true; await send(); await see(`${box} === ""`, "sent"); await wait(300);
  assert.equal(sends.length, 2);
  assert.equal(sends[1].id, sends[0].id, "Zeus can tell that it is the same one"); assert.equal(sends[1].again, true);
  // A new message with the same words is a new one.
  await type("Water the beans"); await send(); await wait(300);
  assert.equal(sends.length, 3); assert.notEqual(sends[2].id, sends[0].id); assert.equal(sends[2].again, false);
});

test("back to the version before and forward again: every word is there, once", async () => {
  const disk = new Map(), KEY = "zeus-drafts";
  globalThis.localStorage = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, String(v)), removeItem: (k) => void disk.delete(k) };
  let loads = 0;
  /** A reload: the version's own code, with nothing in memory. */
  const load = async (file) => {
    const { outputFiles } = await build({ entryPoints: [file], bundle: true, write: false, format: "esm", define: { "process.env.NODE_ENV": '"production"' } });
    return import(`data:text/javascript;base64,${Buffer.from(`${outputFiles[0].text}\n//${++loads}`).toString("base64")}`);
  };
  const now = () => load("web/src/drafts.ts"), older = () => load("scripts/fixtures/drafts-21.0.ts");
  /** What stands in the box of the older version. Looking at it is what puts words that were on their way back. */
  const seenBy = async (app, key) => { app.giveBack(key, ""); return JSON.parse(disk.get(KEY) ?? "{}")[key]?.text ?? ""; };
  const photo = JSON.stringify([{ id: "u1", name: "beans.png", type: "image" }]), quote = JSON.stringify([{ text: "Older words", by: "user" }]);

  let app = await now();
  app.holdSending("everything", "First\nin two lines", "id-1"); app.holdSending("everything", "Second", "id-2"); app.setDraft("everything", "Half typed");
  app.holdSending("quotes:everything", quote, "id-1"); app.holdSending("files:everything", photo, "id-2"); app.setDraft("files:garden", photo);
  const all = "First\nin two lines\nSecond\nHalf typed";
  let old = await older();
  assert.equal(await seenBy(old, "everything"), all); assert.equal(await seenBy(old, "quotes:everything"), quote);

  app = await now();
  assert.equal(app.draftNow("everything"), all); assert.equal(app.draftNow("quotes:everything"), quote);
  assert.equal(app.draftNow("files:everything"), photo, "a photo the older version cannot show waits for the newer one"); assert.equal(app.draftNow("files:garden"), photo);
  // The older version did not know that the first one had arrived. This one still does.
  app.dropArrived("everything", (id) => id === "id-1"); assert.equal(app.draftNow("everything"), "Second\nHalf typed");

  // Straight back and forth again, with nothing opened in between: the same.
  await older(); app = await now(); assert.equal(app.draftNow("everything"), "Second\nHalf typed");

  // Sent from the older version: gone, and it does not come back.
  old = await older(); await seenBy(old, "everything"); disk.set(KEY, JSON.stringify({ everything: JSON.parse(disk.get(KEY)).everything }));
  const done = old.holdSending("everything", "Second\nHalf typed"); old.setKept("text:everything", "", ""); const mid = JSON.parse(disk.get(KEY)); mid.everything.text = ""; disk.set(KEY, JSON.stringify(mid)); done();
  app = await now(); assert.equal(app.draftNow("everything"), "");

  // Closed while the older version was sending something else: that comes back, and nothing of ours twice.
  disk.clear(); app = await now(); app.holdSending("everything", "Ours", "id-3");
  old = await older(); await seenBy(old, "everything"); old.giveBack("everything", "Theirs"); old.holdSending("everything", "Theirs\nOurs"); const half = JSON.parse(disk.get(KEY)); half.everything.text = ""; disk.set(KEY, JSON.stringify(half));
  app = await now(); assert.equal(app.draftNow("everything"), "Theirs\nOurs");

  // What the versions in between left behind is still read.
  disk.set(KEY, JSON.stringify({ a: { sending: [{ text: "One", id: "x" }, { text: "Two", id: "y" }], text: "Three" }, b: { sending: "Four", id: "z" } }));
  app = await now(); assert.equal(app.draftNow("a"), "One\nTwo\nThree"); assert.equal(app.draftNow("b"), "Four");
  app.dropArrived("a", (id) => id === "x"); app.dropArrived("b", (id) => id === "z"); assert.deepEqual([app.draftNow("a"), app.draftNow("b")], ["Two\nThree", ""]);
});
