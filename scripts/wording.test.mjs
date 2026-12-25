import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cantReach } from "../web/src/App.tsx";

// The words the owner reads. One name per thing, said the way it would be said aloud, and no plumbing.
const dir = path.resolve("web/src"), files = [];
const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { if (f.isDirectory()) walk(path.join(d, f.name)); else if (/\.tsx$/.test(f.name)) files.push(path.join(d, f.name)); } };
walk(dir);
/** What a screen can show: the source without its comments. */
const shown = (file) => fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "");

test("retired names are gone from every screen", () => {
  const retired = [/Open Loops?\b/, /\bopen loops?\b/, /[Cc]ommitments?\b/, /Standing Rules?\b/, /Shared Memor(?:y|ies)\b/, /Zeus Brain/, /Make Studio/, /Make Artifacts?/, /[Ll]iving (?:brief|Artifacts)/,
    /Send answer to T3/, /Open in T3\b/, /Send to T3 session/, /EOD Wrap-Up/, /End-of-Day/, /Wrap-Up/, /PKCE/, /Tools & MCP/, /MCP ·/, /Control Plane/, /Not attached/, /Auto-Attach\b/, /Automations\b/,
    /Waiting for Your Review/, /Session Inspector"?\s*</, />\s*Inspect\s*</];
  const found = [];
  for (const file of files) { const text = shown(file); for (const word of retired) { const m = word.exec(text); if (m) found.push(`${path.relative(dir, file)}: ${m[0]}`); } }
  assert.deepEqual(found, []);
});

test("one name per thing: Documents, Rules, What Zeus knows, Evening summary, See session", () => {
  const read = (name) => shown(path.join(dir, "components", name));
  assert.match(read("GlassNav.tsx"), /item\("cards", "Documents"/);
  assert.match(read("MakeView.tsx"), />Documents<\/h1>/);
  for (const label of ['label: "Rules"', 'label: "What Zeus knows"', 'label: "Connection"', "Evening summary"]) assert.ok(read("Modals.tsx").includes(label), label);
  assert.ok(read("SessionCard.tsx").includes("See session") && read("QuestionCard.tsx").includes("See session"));
  assert.match(read("QuestionForm.tsx"), /"Send"/);
  // "Open on computer" is only on the session's own screen.
  assert.deepEqual(files.filter((f) => shown(f).includes("Open on computer")).map((f) => path.basename(f)), ["SessionView.tsx"]);
  // The version line in Voice settings is still there to be found.
  assert.match(read("Modals.tsx"), /Server version: \{snapshot\.connection\.serverVersion\}/);
});

test("when the computer can't be reached the bar says so in plain words, and keeps a reason that is not just the network", () => {
  for (const error of [null, undefined, "", "fetch failed", "connect ECONNREFUSED 127.0.0.1:3773", "The operation timed out", "network error"]) {
    assert.equal(cantReach(error), "I can't reach your computer. Trying again…", String(error));
  }
  assert.equal(cantReach("The pairing has expired. Pair again in Settings."), "I can't reach your computer: The pairing has expired. Pair again in Settings.");
  assert.doesNotMatch(cantReach("fetch failed"), /fetch|attached|T3 Code/);
});

// ---- Round two: the words Zeus itself writes on the computer ----
import os from "node:os";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService, EVENING_TITLE, QUESTION_ALERT } from "../server/src/duet/service.ts";

test("retired names are gone from what the server writes: alerts, notices, the welcome and the first channels", () => {
  const retired = [/T3 question/, /T3 needs (?:a secret|your approval)/, /EOD Wrap-Up/, /End-of-Day/, /finished in T3 Code/, /Check the thread/i, /Open thread\]/, /Launched T3 Session/, /T3 Code session\*\*/,
    /Master Chief of Staff/, /control plane/, /chief-of-staff feed/, /open loops ·/, /Input needed:/, /executive briefings/];
  const found = [];
  for (const file of ["server/src/duet/service.ts", "server/src/store/db.ts", "server/src/duet/recovery.ts"]) {
    // What older versions wrote is kept word for word in one table, to find it in saved data. It is not written any more.
    const text = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/const WORDS_BEFORE[\s\S]*?\n\};/, "");
    for (const word of retired) { const m = word.exec(text); if (m) found.push(`${file}: ${m[0]}`); }
  }
  assert.deepEqual(found, []);
});

test("a new Zeus greets in plain words, and saved data with the old starting texts gets the new ones; what the user wrote stays", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-words-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fresh = new DuetStore(dir).getState();
  const welcome = fresh.messagesByChannel.everything[0].content;
  assert.match(welcome, /^Welcome to \*\*Zeus\*\*\./, "still starts the way the tests and the chat know it");
  const first = [welcome, ...fresh.channels.map((c) => c.description)].join("\n");
  assert.doesNotMatch(first, /Chief of Staff|control plane|open loops|executive|synthesi|spin up|living brief|cross-provider/i);

  // Saved by an older version: its own starting texts, one description the user changed, and a later message.
  const old = JSON.parse(JSON.stringify(fresh));
  old.channels.find((c) => c.id === "everything").description = "Your continuous chief-of-staff feed across all T3 Code projects, sessions, briefs, and approvals.";
  old.channels.find((c) => c.id === "ch_pr_watch").description = "My own words about pull requests.";
  old.messagesByChannel.everything[0].content = "Welcome to **Zeus for T3**. I'm attached to your T3 Code control plane and ready to act as your always-on Master Chief of Staff.\n\nAsk me to spin up parallel T3 Code sessions (across Claude, Codex, Antigravity, or any configured provider), track open loops and PR checks, run a **Morning Brief**, or draft a living brief in **Make**.";
  old.messagesByChannel.everything.push({ id: "m2", channelId: "everything", role: "user", source: "chat", content: "Welcome to **Zeus for T3**. I'm attached", createdAt: new Date().toISOString() });
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-words-"));
  t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir2, "state.json"), JSON.stringify(old));
  const loaded = new DuetStore(dir2).getState();
  assert.equal(loaded.messagesByChannel.everything[0].content, welcome);
  assert.equal(loaded.channels.find((c) => c.id === "everything").description, fresh.channels.find((c) => c.id === "everything").description);
  assert.equal(loaded.channels.find((c) => c.id === "ch_pr_watch").description, "My own words about pull requests.");
  assert.equal(loaded.messagesByChannel.everything.at(-1).content, "Welcome to **Zeus for T3**. I'm attached", "only the starting text itself is renewed");
});

test("the alert for a question still goes out under its new name, and still says nothing of the question", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-words-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new DuetStore(dir), service = new DuetService(store), alerts = [], toasts = [];
  Object.assign(service, { syncFromT3: async () => {} });
  service.push.enqueue = (n) => { alerts.push(n); };
  service.push.drain = async () => {};
  service.on?.("event", () => {});
  const emit = service.emit.bind(service);
  service.emit = (e) => { if (e.type === "toast") toasts.push(e.payload); return emit(e); };
  service.postNeedsAnswer({ threadId: "t1", title: "Garden planner", projectTitle: "Garden" },
    { wait: "reply", requestId: "reply:r1", title: "Finished, with a question for you", questions: [{ id: "reply", question: "Should the frost dates come from the weather station?" }], metadata: { run: "r1" } },
    "**Garden planner** finished and asks: Should the frost dates come from the weather station?");
  assert.equal(QUESTION_ALERT, "A session has a question");
  assert.deepEqual(alerts.map((a) => [a.title, a.kind, a.threadId]), [[QUESTION_ALERT, "question", ""]]);
  assert.ok(alerts[0].questionId, "it can still be taken back when the question is answered");
  assert.doesNotMatch(JSON.stringify(alerts), /frost|Garden/, "the lock screen says that something waits, never what or where");
  assert.equal(toasts[0]?.title, QUESTION_ALERT);
  // The page tells an evening summary from a morning brief by its card's name: both sides use the same words.
  assert.equal(EVENING_TITLE, "Evening summary");
  assert.match(fs.readFileSync("web/src/components/DuetCardView.tsx", "utf8"), /\/\^\(\?:EOD\|Evening summary\)\/\.test\(card\.title\)/);
});
