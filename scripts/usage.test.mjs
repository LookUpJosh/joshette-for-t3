import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { addTurns, asksAboutUsage, dueWarnings, readAccount, readUsage, usageText, warningText } from "../server/src/duet/usage.ts";
import { windowApplies } from "../server/src/duet/usageRules.ts";
import { agoText, nearLimit, resetText } from "../web/src/usageText.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z"), iso = h => new Date(NOW + h * 3_600_000).toISOString();
const cache = (percent = 40, extra = {}) => ({ enabled: true, displayName: "Main", email: "person@example.com",
  auth: { label: "Some Plan", email: "person@example.com" },
  usageLimits: { checkedAt: iso(-1), credentialFingerprint: "abc123secret", windows: [
    { id: "s", label: "Session", kind: "session", windowDurationMins: 300, usedPercent: percent, resetsAt: iso(2) },
    { id: "f", label: "Weekly · Fable", kind: "weekly", windowDurationMins: 10080, usedPercent: 99, resetsAt: iso(50) }] }, ...extra });
const turn = (inputTokens, cachedInputTokens, outputTokens, usageStatus = "complete") =>
  JSON.stringify({ turnTokenUsage: { inputTokens, cachedInputTokens, outputTokens, usageStatus } });

function t3Home(t, { percent = 40, turns = [], db = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-usage-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, "caches"));
  fs.mkdirSync(path.join(home, "userdata"));
  fs.writeFileSync(path.join(home, "caches", "main.json"), JSON.stringify(cache(percent)));
  fs.writeFileSync(path.join(home, "caches", "off.json"), JSON.stringify(cache(10, { enabled: false })));
  fs.writeFileSync(path.join(home, "caches", "broken.json"), "{");
  if (db) {
    const d = new DatabaseSync(path.join(home, "userdata", "statev2.sqlite"));
    d.exec("CREATE TABLE orchestration_v2_projection_provider_turns (thread_id TEXT, started_at TEXT, payload_json TEXT);" +
      "CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, title TEXT)");
    for (const [id, at, payload] of turns) d.prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?,?,?)").run(id, at, payload);
    d.prepare("INSERT INTO orchestration_v2_projection_threads VALUES ('old-voice','Zeus Live Voice')").run();
    d.close();
  }
  return home;
}
const source = (home, extra = {}) => ({ home, local: true, chat: { accountId: "main", model: "claude-opus-5-6" }, calls: { accountId: null, model: null },
  groupOf: id => (id === "c" ? "chat" : "background"), dayStart: NOW - 6 * 3_600_000, now: NOW, ...extra });

test("the report holds limits and nothing private from the account file", async t => {
  const r = await readUsage(source(t3Home(t)));
  assert.deepEqual(r.accounts.map(a => a.id), ["main"], "accounts that are off or unreadable stay out");
  assert.equal(r.accounts[0].windows[0].label, "5-hour");
  assert.doesNotMatch(JSON.stringify(r), /person@|abc123secret|fingerprint/i);
});

test("tokens are split by chat, calls and the rest, and by day", async t => {
  const home = t3Home(t, { turns: [["c", iso(-1), turn(1000, 900, 50)], ["c", iso(-30), turn(500, 0, 5)], ["x", iso(-2), turn(100, 0, 10, "partial")],
    ["x", iso(-2), "{}"], ["x", iso(-24 * 8), turn(9e6, 0, 9)]] });
  const { activity } = await readUsage(source(home));
  assert.deepEqual(activity.today.chat, { turns: 1, read: 100, written: 50, reread: 900, uncounted: 0 });
  assert.equal(activity.week.chat.turns, 2);
  assert.deepEqual(activity.week.background, { turns: 2, read: 100, written: 10, reread: 0, uncounted: 2 }, "older than a week is out, missing counts are said");
  assert.equal(addTurns([{ thread_id: "a", title: null, started_at: iso(0), usage: "not json" }], () => "calls", 0).calls.uncounted, 1);
});

test("what cannot be read is said, never guessed", async t => {
  const gone = await readUsage(source(t3Home(t, { db: false })));
  assert.equal(gone.activity, null);
  assert.match(gone.notes.join(), /breakdown is missing/);
  const remote = await readUsage(source(t3Home(t), { local: false }));
  assert.deepEqual([remote.accounts, remote.activity], [[], null]);
  assert.match(remote.notes[0], /another computer/);
  assert.equal(readAccount("a", { enabled: true, usageLimits: { windows: [{ id: "x", label: "Weekly" }] } }, NOW).windows.length, 0, "a window without a percentage is no window");
});

test("a percentage from before a reset is not shown as current", async t => {
  const r = await readUsage(source(t3Home(t, { percent: 95 }), { now: NOW + 3 * 3_600_000 }));
  assert.equal(r.accounts[0].windows[0].lapsed, true);
  assert.deepEqual(dueWarnings(r, {}), [], "and it warns of nothing");
  assert.match(usageText(r, NOW + 3 * 3_600_000), /was 95% before it reset/);
  assert.equal(nearLimit(r.accounts[0], "claude-opus-5-6", NOW), undefined);
});

test("each warning level is said once per period, only for accounts Zeus uses", async t => {
  const warned = {}, at = async (percent, extra) => dueWarnings(await readUsage(source(t3Home(t, { percent }), extra)), warned).map(w => w.level);
  assert.deepEqual(await at(74), []);
  assert.deepEqual(await at(76), [75]);
  assert.deepEqual(await at(80), []);
  assert.deepEqual(await at(91), [90]);
  assert.deepEqual(await at(89), [], "wobbling under a level does not repeat it");
  assert.deepEqual(await at(100), [100]);
  assert.deepEqual(await at(5), []);
  assert.deepEqual(await at(77), [75], "a new period starts again");
  assert.deepEqual(await at(99, { chat: { accountId: "other", model: null } }), []);
  const next = await readUsage(source(t3Home(t, { percent: 90 })));
  next.accounts[0].windows[0].resetsAt = iso(7);
  assert.equal(dueWarnings(next, warned)[0].level, 90, "the next period, even without a dip in between");
  const [w] = dueWarnings(await readUsage(source(t3Home(t, { percent: 100 }))), {});
  assert.match(warningText(w, NOW).body, /replies may fail/);
});

test("a limit on one model family counts only for that family", () => {
  assert.equal(windowApplies("Weekly · Fable", "claude-opus-5-6"), false);
  assert.equal(windowApplies("Weekly · Fable", "claude-fable-5-2"), true);
  assert.equal(windowApplies("Weekly", "claude-opus-5-6"), true);
});

test("questions about usage are recognised, other uses of the word are not", () => {
  for (const q of ["How close am I to my limit?", "what's my usage", "How many tokens have we used today?", "Am I near the weekly limit?", "how much Claude usage is left"]) assert.ok(asksAboutUsage(q), q);
  for (const q of ["Check the memory usage of the server", "What's the character limit there?", "Fix the login page", "show me usage examples"]) assert.ok(!asksAboutUsage(q), q);
});

test("times read naturally", () => {
  assert.equal(agoText(iso(-2 / 60), NOW), "2 minutes ago");
  assert.equal(agoText(iso(0), NOW), "just now");
  assert.match(resetText(iso(0.5), NOW), /^in 30 min, at /);
  assert.equal(resetText(undefined, NOW), "");
});

test("Zeus warns in the chat once, and gets real figures only when asked", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-usage-")), store = new DuetStore(dir), service = new DuetService(store);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  const soon = new Date(Date.now() + 3_600_000).toISOString(), home = t3Home(t);
  const data = cache(78); data.usageLimits.windows[0].resetsAt = soon;
  fs.writeFileSync(path.join(home, "caches", "main.json"), JSON.stringify(data));
  service.t3Home = () => home;
  store.updateSettings({ coordinatorProviderInstanceId: "main", coordinatorModel: "claude-opus-5-6" });
  store.setConnection({ mode: "local", origin: "http://127.0.0.1:1", accessToken: "x", connectedAt: soon });
  const posts = () => (store.getState().messagesByChannel.everything ?? []).filter(m => /78% of the 5-hour limit/.test(m.content)).length;
  // A pretend phone with alerts on.
  const sent = [];
  store.updateSettings({ browserNotifications: true, notifyOnReply: false });
  service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload)); };
  service.push.subscribe({ endpoint: "https://web.push.apple.com/made-up", keys: { p256dh: randomBytes(65).toString("base64url"), auth: randomBytes(16).toString("base64url") } });
  store.badge();
  await new Promise(r => setTimeout(r, 3));
  await service.checkUsage();
  service.lastUsageCheckAtMs = 0;
  await service.checkUsage();
  assert.equal(posts(), 1);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(sent.map(p => [p.title, p.body, p.badge]), [["Usage warning", "Open Zeus to read it.", 1]], "the phone hears of it once, without the figures, whatever the reply switch says");
  assert.match(await service.usageDirective("voice", "Launch the big refactor"), /large job/);
  assert.equal(await service.usageDirective("voice", "Hi"), "", "told once, and ordinary messages carry nothing extra");
  assert.match(await service.usageDirective("chat", "What's my usage?"), /78% used/);
});
