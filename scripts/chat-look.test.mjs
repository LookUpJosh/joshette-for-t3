import test from "node:test";
import assert from "node:assert/strict";
import { isInternalThreadTitle } from "../server/src/duet/internalThreads.ts";
import { takeReplyBlocks } from "../server/src/duet/replyBlocks.ts";
import { mentionedThread, splitSpoken, threadStatusLabel } from "../web/src/spokenReply.ts";

test("test sessions are hidden and real sessions are not", () => {
  for (const title of ["[zeus-internal] anything", "Zeus latency benchmark (temporary)", "Zeus voice latency benchmark #2",
    "Zeus account switch test (temporary)"]) assert.ok(isInternalThreadTitle(title), title);
  for (const title of ["Fix Zeus completion updates and phone notifications", "Add latency benchmark to the garden app",
    "Test the Zeus setup guide", "Zeus test coverage", "Move files (temporary)", ""]) assert.ok(!isInternalThreadTitle(title), title);
});

test("reply blocks: plain, malformed, detail alone", () => {
  assert.deepEqual(takeReplyBlocks("Hello."), { text: "Hello." });
  assert.deepEqual(takeReplyBlocks("Hi.\n```duet-reply\nnot json\n```"), { text: "Hi." });
  assert.deepEqual(takeReplyBlocks("```duet-detail\n- one\n```"), { text: "The details are in our chat.", detail: "- one" });
  assert.equal(takeReplyBlocks("Hi.\n```duet-detail\ncut off").detail, "cut off");
});

test("spoken replies read as one paragraph and fold only when long", () => {
  assert.deepEqual(splitSpoken({ content: "Yes.\n\nIt's done." }), { lead: "Yes. It's done.", detail: "" });
  assert.deepEqual(splitSpoken({ content: "It's here.", detail: "- a" }), { lead: "It's here.", detail: "- a" });
  const long = "The build is finished and all tests pass. " + "Then I looked at version 2.5 and it holds up well on the phone too. ".repeat(6);
  const { lead, detail } = splitSpoken({ content: long });
  assert.ok(lead.length < 170 && /\.$/.test(lead) && detail.length > 100);
  assert.equal(`${lead} ${detail}`, long.trim());
  assert.equal(splitSpoken({ content: "- one\n- two" }).lead, "- one\n- two");
});

test("a reply names its session by link, id or full title", () => {
  const t = (threadId, title, extra) => ({ threadId, title, status: "idle", projectId: null, ...extra });
  const threads = [t("a1b2c3", "Short"), t("d4e5f6", "Set photo upload limit", { link: "https://x/d4", hasPendingRequest: true })];
  assert.equal(mentionedThread("See https://x/d4", threads)?.threadId, "d4e5f6");
  assert.equal(mentionedThread("Set photo upload limit is waiting", threads)?.threadId, "d4e5f6");
  assert.equal(mentionedThread("Short answer: no", threads), null);
  assert.equal(mentionedThread("a1b2c3", threads, ["a1b2c3"]), null);
  assert.equal(threadStatusLabel(threads[1]), "Needs input");
  assert.equal(threadStatusLabel({ status: "failed" }), "Stopped");
});
