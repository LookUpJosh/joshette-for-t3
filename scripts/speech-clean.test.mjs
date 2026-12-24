import test from "node:test";
import assert from "node:assert/strict";
import { prepareTextForSpeech as clean } from "../server/src/voice.ts";

test("links of every kind keep their label and drop the address", () => {
  assert.equal(clean("I opened [the thread](t3://thread/abc-123) for you."), "I opened the thread for you.");
  assert.equal(clean("See [Fix (v2)](https://t3.local/t/a(1)) now"), "See Fix (v2) now");
  assert.equal(clean('Go [here](https://x.io/a "title") ok'), "Go here ok");
  assert.equal(clean("Look <https://x.io/a> ok"), "Look ok");
  assert.equal(clean("![shot](file:///C:/a/b.png) done"), "shot done");
});

test("a link cut in half by a sentence split leaves no junk", () => {
  assert.equal(clean("audio and more](t3://thread/abc)"), "audio and more");
  assert.equal(clean("](t3://thread/abc)"), "");
});

test("text with no letters or digits is not spoken", () => {
  assert.equal(clean("https://t3.local/x"), "");
  assert.equal(clean("( ) , ."), "");
  assert.equal(clean("[ ]"), "");
});
