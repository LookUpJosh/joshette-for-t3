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
