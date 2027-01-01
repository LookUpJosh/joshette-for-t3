// What is made in Make gets a proper name: the user's own exactly, else one Zeus picks, else a clean piece of the request.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nameFromRequest, usableName } from "../server/src/duet/makeName.ts";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";

const ASK = "I want a web page that explains how a camera lens bends light, with drawings I can move around and a quiz at the end";

test("a name out of the request is cut between words", () => {
  const name = nameFromRequest(ASK);
  assert.ok(name.length <= 60 && ASK.startsWith(name) && /^\W/.test(ASK.slice(name.length)), name);
  assert.equal(name, "I want a web page that explains how a camera lens bends");
  assert.equal(nameFromRequest("  a garden\n\nmap. "), "A garden map");
  assert.equal(nameFromRequest("https://example.com/" + "x".repeat(90)), "Untitled");
  assert.equal(nameFromRequest("庭の地図"), "庭の地図");
});

test("a name Zeus gives is tidied, and what is no name is refused", () => {
  assert.equal(usableName(' "How lenses  bend light" ', ASK), "How lenses bend light");
  assert.equal(usableName("庭の地図", ASK), "庭の地図");
  assert.equal(usableName("A garden map", "a garden map"), "A garden map");
  for (const bad of [undefined, "", "  ", "Untitled", "Title", "Short descriptive title", "Web page", "…", ASK, ASK.slice(0, 90), "I want a web pa"]) assert.equal(usableName(bad, ASK), null, String(bad));
  assert.ok(usableName("A very long name ".repeat(20), ASK).length <= 60);
});

function desk(t, reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-names-")), store = new DuetStore(dir), service = new DuetService(store), sent = [];
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  service.client = {};
  service.sendChatMessage = async (params) => {
    sent.push(params);
    await service.processStructuredOutputs("everything", reply, null, null, { make: params.make });
    return { content: reply };
  };
  return { store, service, sent };
}
const block = (title) => "Here.\n```duet-artifact\n" + JSON.stringify({ title, type: "html" }) + "\n---\n<p>Light</p>\n```\n";

test("Zeus names it in the same turn, and the whole request is sent", async (t) => {
  const z = desk(t, block("How lenses bend light")), made = await z.service.generateMakeArtifact({ type: "html", prompt: ASK });
  assert.equal(made.title, "How lenses bend light");
  assert.equal(z.sent.length, 1);
  assert.ok(z.sent[0].content.includes(`Instructions:\n${ASK}\n\n`) && /2 to 7 words in sentence case/.test(z.sent[0].content) && !z.sent[0].content.includes("titled"));
});

test("a typed title is kept exactly, whatever Zeus calls it", async (t) => {
  const z = desk(t, block("Something else")), made = await z.service.generateMakeArtifact({ title: "my LENS page, v2", type: "html", prompt: ASK });
  assert.equal(made.title, "my LENS page, v2");
  assert.match(z.sent[0].content, /titled "my LENS page, v2" of type "html"\.\n/);
});

test("without a usable name, or without a block, the fallback is clean; other replies keep their own rules", async (t) => {
  const clean = nameFromRequest(ASK);
  assert.equal((await desk(t, block("Untitled")).service.generateMakeArtifact({ type: "html", prompt: ASK })).title, clean);
  assert.equal((await desk(t, "Just words.").service.generateMakeArtifact({ type: "doc", prompt: ASK })).title, clean);
  const z = desk(t, "");
  await z.service.processStructuredOutputs("everything", block("Web page"));
  assert.equal(z.store.getState().artifacts[0].title, "Web page");
});
