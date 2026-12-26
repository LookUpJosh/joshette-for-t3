import test from "node:test";
import assert from "node:assert/strict";
import { prepareTextForSpeech as clean } from "../server/src/voice.ts";
import { splitIntoSpeechChunks } from "../web/src/voiceAudio.ts";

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

test("comparisons, arrows, menus and tags keep their meaning, in the server and in the app", () => {
  for (const [text, want] of [
    ["If revenue > costs and a<b and c>d, then we win", "If revenue more than costs and a less than b and c more than d, then we win"],
    ["Age >= 18 and count <= 5", "Age at least 18 and count at most 5"],
    ["Keep it < -5 or < zero", "Keep it less than -5 or less than zero"],
    ["Put it in a `<div>` or a `<span>` tag", "Put it in a div or a span tag"],
    ["Type `<name>` here, or <name> there", "Type name here, or name there"],
    ["Go to **Settings** > **Rules** > Add", "Go to Settings, Rules, Add"],
    ["Keep it > 5 beds, 3 * 4 plants, beds -> paths, learn C#", "Keep it more than 5 beds, 3 times 4 plants, beds to paths, learn C#"],
    ["<b>Bold</b> and <a href=\"x\">link</a> stay", "Bold and link stay"],
    ["The `->` operator returns Array<string>", "The arrow operator returns Array of string"],
    ["- [x] Call Ann", "Done: Call Ann"],
    ["See https://a.b/c->d now", "See now"],
    ["Read the [docs](https://a.b/c_(d)) today", "Read the docs today"],
    ["> A quote that is kept", "A quote that is kept"],
    ["Array<string> is the type", "Array of string is the type"],
    ["Map<string, Array<number>> holds it", "Map of string, Array of number holds it"],
    ["Email <me@example.com> now", "Email me@example.com now"],
    ["I <3 this", "I love this"],
    ["Thank you! <3", "Thank you!"],
    // Still comparisons.
    ["Now 5 < 10 and keep it <3 seconds", "Now 5 less than 10 and keep it less than 3 seconds"],
    ["If a<b and c> d it stops", "If a less than b and c more than d it stops"],
  ]) {
    assert.equal(clean(text), want);
    assert.equal(splitIntoSpeechChunks(text).map(clean).join(" "), want, "said in parts");
  }
  assert.ok(!splitIntoSpeechChunks("Look:\n~~~js\nrun()\n~~~\nDone.").join(" ").includes("run()"));
});
