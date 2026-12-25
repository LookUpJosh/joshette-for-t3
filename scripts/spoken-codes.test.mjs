import test from "node:test";
import assert from "node:assert/strict";
import { spellCodes } from "../server/src/spokenCodes.ts";
import { prepareTextForSpeech } from "../server/src/voice.ts";

const say = (text) => spellCodes(prepareTextForSpeech(text));

test("codes, phone numbers and hashes are read one by one", () => {
  for (const [text, spoken] of [
    ["Your code is 482913.", "Your code is four eight two, nine one three."],
    ["The ID is `4821`.", "The ID is four eight two one."],
    ["PIN: 0420", "PIN: zero four two zero"],
    ["PR #1482 is merged.", "PR one four eight two is merged."],
    ["PR 1482 fixes it.", "PR one four eight two fixes it."],
    ["PRs 1482, 1490 and 1501 are open.", "PRs one four eight two, one four nine zero and one five zero one are open."],
    ["It is #120156 on GitHub.", "It is number one two zero, one five six on GitHub."],
    ["Your order number is AB-20417.", "Your order number is A B two zero four, one seven."],
    ["The card ending in 4821 was charged.", "The card ending in four eight two one was charged."],
    ["Call (555) 010-4477 now.", "Call five five five, zero one zero, four four seven seven now."],
    ["It's +1 555-010-4477.", "It's one, five five five, zero one zero, four four seven seven."],
    ["Call them at 010-4477.", "Call them at zero one zero, four four seven seven."],
    ["Commit b37ca13 is live.", "Commit B three seven C A one three is live."],
    ["Tracking 940011189922", "Tracking nine four zero zero, one one one eight, nine nine two two"],
    ["Thread 54216467-8fda-4a1a-b31d-3b20aa11c9e4 is done.", "Thread ending in C nine E four is done."],
  ]) assert.equal(say(text), spoken);
});

test("amounts, years, times, dates and versions stay as they are", () => {
  for (const text of ["It costs $4,821 or 4821 dollars.", "Since 2026 it has 1200 lines.", "The code is 482 lines long.", "All 1482 tests passed.", "Version 20.4821 and 19.4 are out.",
    "Meet at 10:30 on 2026-12-24.", "That is 12500000.5 or 3000000 people.", "I closed issue 12 and PR 482.", "Order 5000 cages.", "Between 200-4000 steps.", "The decade was good.", "Pi is 3.14159265."])
    assert.equal(say(text), text);
});

test("the text the rest of Zeus compares keeps its digits", () => {
  assert.equal(prepareTextForSpeech("Your code is 482913."), "Your code is 482913.");
});
