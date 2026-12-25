import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { CoordinatorContextManager, documentLines, documentNote } from "../server/src/duet/contextBuilder.ts";
import { COALESCE_MS, MAX_VERSIONS, withoutVersions } from "../server/src/duet/documents.ts";

const root = process.cwd();
const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-docs-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })); return dir; };
const make = (store, content = "# Plan\n\nFirst draft.") => store.createArtifact({ title: "Plan", type: "doc", content, summary: "", pinnedToSidebar: false });
const block = (meta, body) => "Here you go.\n```duet-artifact\n" + JSON.stringify(meta) + (body === undefined ? "" : "\n---\n" + body) + "\n```\n";

test("every change keeps the version it replaces, by whom, and nothing else does", (t) => {
  const store = new DuetStore(folder(t)), art = make(store);
  assert.equal(art.versions, undefined, "a new document has no history");
  store.updateArtifact(art.id, { content: "# Plan\n\nSecond." }, "zeus");
  assert.deepEqual(art.versions.map((v) => [v.by, v.content]), [["zeus", "# Plan\n\nFirst draft."]]);
  store.updateArtifact(art.id, { content: "# Plan\n\nSecond." }, "zeus");
  store.updateArtifact(art.id, { pinnedToSidebar: true });
  assert.equal(art.versions.length, 1, "the same text and a pin are not edits");
  store.updateArtifact(art.id, { title: "Renamed" }, "zeus");
  assert.equal(art.versions.length, 2, "a title is part of a version");
  assert.equal(art.versions[0].title, "Plan");
});

test("small saves by hand close together count as one, Zeus's edits never do", (t) => {
  const store = new DuetStore(folder(t)), art = make(store, "v0");
  const real = Date.now;
  let now = Date.UTC(2026, 11, 24, 10, 0, 0);
  Date.now = () => now;
  t.after(() => { Date.now = real; });
  // nowIso() reads the clock through Date, so move that too.
  const RealDate = Date;
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } };
  t.after(() => { globalThis.Date = RealDate; });
  store.updateArtifact(art.id, { content: "v1" });
  now += 30_000;
  store.updateArtifact(art.id, { content: "v2" });
  assert.deepEqual(art.versions.map((v) => v.content), ["v0"], "kept the text from before the first save");
  now += COALESCE_MS;
  store.updateArtifact(art.id, { content: "v3" });
  assert.deepEqual(art.versions.map((v) => v.content), ["v2", "v0"]);
  store.updateArtifact(art.id, { content: "v4" }, "zeus");
  store.updateArtifact(art.id, { content: "v5" }, "zeus");
  assert.deepEqual(art.versions.slice(0, 2).map((v) => [v.by, v.content]), [["zeus", "v4"], ["zeus", "v3"]]);
});

test("only the newest versions are kept, and a huge document cannot fill the disk", (t) => {
  const store = new DuetStore(folder(t)), art = make(store, "x0");
  for (let i = 1; i <= MAX_VERSIONS + 10; i++) store.updateArtifact(art.id, { content: "x" + i }, "zeus");
  assert.equal(art.versions.length, MAX_VERSIONS);
  assert.equal(art.versions[0].content, "x" + (MAX_VERSIONS + 9));
  const big = make(store, "a".repeat(400_000));
  for (let i = 0; i < 30; i++) store.updateArtifact(big.id, { content: String(i).repeat(400_000 / String(i).length | 0) }, "zeus");
  assert.ok(big.versions.reduce((n, v) => n + v.content.length, 0) <= 3_000_000 + 400_000, "bounded by size too");
  assert.ok(big.versions.length >= 1);
});

test("restoring puts an old version back and keeps what it replaced, so it can be undone", (t) => {
  const store = new DuetStore(folder(t)), art = make(store, "one");
  store.updateArtifact(art.id, { content: "two", title: "Two" }, "zeus");
  store.updateArtifact(art.id, { content: "three" }, "zeus");
  const first = art.versions.find((v) => v.content === "one");
  assert.ok(store.restoreArtifact(art.id, first.id));
  assert.equal(art.content, "one");
  assert.equal(art.title, "Plan");
  assert.equal(art.versions[0].content, "three", "the text it replaced is kept");
  assert.equal(art.versions[0].by, "restore");
  assert.ok(art.versions.some((v) => v.id === first.id), "the restored version stays too");
  assert.equal(store.restoreArtifact(art.id, "nope"), null);
  assert.equal(store.restoreArtifact("nope", first.id), null);
});

test("documents saved before there were versions load and edit as before, and history is kept across a restart", (t) => {
  const dir = folder(t);
  const old = new DuetStore(dir);
  const art = make(old, "from before");
  old.flush();
  const file = path.join(dir, "state.json"), state = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal("versions" in state.artifacts.find((a) => a.id === art.id), false);
  const again = new DuetStore(dir), same = again.getState().artifacts.find((a) => a.id === art.id);
  assert.equal(same.content, "from before");
  assert.equal(withoutVersions(same).versionCount, 0);
  again.updateArtifact(art.id, { content: "after" }, "zeus");
  again.flush();
  const third = new DuetStore(dir).getState().artifacts.find((a) => a.id === art.id);
  assert.deepEqual(third.versions.map((v) => v.content), ["from before"]);
});

test("the phone gets documents without their old versions", (t) => {
  const store = new DuetStore(folder(t)), service = new DuetService(store), art = make(store, "a");
  store.updateArtifact(art.id, { content: "b" }, "zeus");
  const sent = service.getSnapshot().artifacts.find((a) => a.id === art.id);
  assert.equal(sent.versions, undefined);
  assert.equal(sent.versionCount, 1);
  assert.equal("content" in sent, false, "its text comes when it is opened");
  const list = service.documentVersions(art.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].preview, "a");
  assert.equal("content" in list[0], false, "the list carries previews, not whole texts");
  assert.throws(() => service.documentVersions("nope"), /not found/);
  const restored = service.restoreDocument(art.id, list[0].id);
  assert.equal(restored.content, "a");
  assert.equal(restored.versions, undefined);
});

test("a duet-artifact block with an id changes that document instead of making a copy", async (t) => {
  const store = new DuetStore(folder(t)), service = new DuetService(store);
  const first = await service.processStructuredOutputs("everything", block({ title: "Trip", type: "doc", summary: "Plan" }, "# Trip\n\nDay 1."));
  const [{ artifactId }] = first.cards;
  assert.equal(store.getState().artifacts.filter((a) => a.title === "Trip").length, 1);
  assert.match(first.cards[0].subtitle, /^Make/);
  const second = await service.processStructuredOutputs("everything", block({ id: artifactId, title: "Trip" }, "# Trip\n\nDay 1.\n\nDay 2."));
  assert.equal(second.cards[0].artifactId, artifactId, "the card points at the same document");
  assert.match(second.cards[0].subtitle, /^Updated/);
  const docs = store.getState().artifacts.filter((a) => a.title === "Trip");
  assert.equal(docs.length, 1, "no copy");
  assert.match(docs[0].content, /Day 2/);
  assert.equal(docs[0].summary, "Plan", "what it did not mention is kept");
  assert.deepEqual(docs[0].versions.map((v) => [v.by, v.content]), [["zeus", "# Trip\n\nDay 1."]]);
  // Only a new title: the text stays.
  await service.processStructuredOutputs("everything", block({ id: artifactId, title: "Trip to Oslo" }));
  const now = store.getState().artifacts.find((a) => a.id === artifactId);
  assert.equal(now.title, "Trip to Oslo");
  assert.match(now.content, /Day 2/);
  // An id that is not there makes a new document rather than losing the text.
  const lost = await service.processStructuredOutputs("everything", block({ id: "art_gone", title: "Other" }, "Some text"));
  assert.notEqual(lost.cards[0].artifactId, "art_gone");
  assert.equal(store.getState().artifacts.some((a) => a.title === "Other" && a.content === "Some text"), true);
  // Without an id it still creates, as before.
  await service.processStructuredOutputs("everything", block({ title: "Trip", type: "doc" }, "A second, separate one."));
  assert.equal(store.getState().artifacts.filter((a) => a.title === "Trip").length, 1 + 0, "the renamed one is no longer called Trip");
  assert.equal(store.getState().artifacts.filter((a) => a.content === "A second, separate one.").length, 1);
});

test("Zeus is told the ids of its documents, how to update one and how to read its text", () => {
  const docs = [
    { id: "art_old", title: "Old", type: "doc", updatedAt: "2026-12-20T10:00:00.000Z" },
    { id: "art_new", title: "New", type: "brief", updatedAt: "2026-12-23T08:30:00.000Z", versions: [1, 2] },
  ];
  const lines = documentLines(docs);
  assert.match(lines[0], /"New" \(id: art_new, brief, updated 2026-12-23 08:30 UTC, 2 earlier versions\)/);
  assert.match(lines[1], /art_old/);
  assert.equal(documentLines(Array.from({ length: 30 }, (_, i) => ({ ...docs[0], id: "d" + i, updatedAt: "2026-12-" + String(i + 1).padStart(2, "0") }))).length, 12);
  const note = documentNote('node "lookup.js" "data"');
  assert.match(note, /"id":"art_/);
  assert.match(note, /Never make a second copy/);
  assert.match(note, /lookup\.js" "data" doc <id>/);
  assert.doesNotMatch(documentNote(undefined), /run node/);
  assert.match(documentNote(undefined), /paste/);

  const channel = { id: "everything", name: "Everything", description: "", unreadCount: 0 };
  const manager = new CoordinatorContextManager();
  const ask = (documents, mode = "chat") => manager.buildEnvelope({
    mode, coordId: "c", channel, userMessage: "Shorten the plan", projects: [], threads: [], memories: [], rules: [], channelMessages: [],
    lookup: 'node "l.js" "d"', documents,
  }).message;
  const first = ask(lines);
  assert.match(first, /Documents you made \(newest first\):\n- "New" \(id: art_new/);
  assert.match(first, /"id":"art_\.\.\."/);
  assert.match(first, /doc <id>/);
  assert.doesNotMatch(ask(lines), /Documents \(changed/, "nothing changed, nothing repeated");
  const changed = ask(documentLines([{ ...docs[1], updatedAt: "2026-12-24T09:00:00.000Z" }, docs[0]]));
  assert.match(changed, /Documents \(changed since you last looked\):\n- "New".*2026-12-24 09:00/);
  const voice = new CoordinatorContextManager().buildEnvelope({
    mode: "voice", coordId: "v", channel, userMessage: "Hi", projects: [], threads: [], memories: [], rules: [], channelMessages: [], documents: lines,
  }).message;
  assert.doesNotMatch(voice, /art_new/, "calls stay short");
});

test("the lookup command prints a document's current text and lists them, and changes nothing", (t) => {
  const dir = folder(t), store = new DuetStore(dir), art = make(store, "# Plan\n\nSecond line.");
  const big = store.createArtifact({ title: "Big", type: "doc", content: "z".repeat(70_000), pinnedToSidebar: false });
  store.updateArtifact(art.id, { content: "# Plan\n\nEdited by hand." });
  store.flush();
  const before = fs.readFileSync(path.join(dir, "state.json"), "utf8");
  const run = (...args) => execFileSync(process.execPath, ["--import", "tsx", path.join(root, "server/src/lookup.ts"), dir, ...args], { encoding: "utf8" });
  const text = run("doc", art.id);
  assert.match(text, new RegExp(`"Plan" \\(id: ${art.id}, doc`));
  assert.match(text, /Edited by hand\./, "the current text, not an older version");
  assert.doesNotMatch(text, /Second line/);
  const list = run("docs");
  assert.match(list, new RegExp(art.id));
  assert.match(list, /"Big".*70000 characters/);
  assert.match(run("doc", "art_nope"), /No document with that id/);
  const cut = run("doc", big.id);
  assert.match(cut, /CUT: 10000 more characters/);
  assert.match(run("search"), /Use:/);
  assert.equal(fs.readFileSync(path.join(dir, "state.json"), "utf8"), before);
});
