// "If it stops, send me the message" is not what a card asks. See docs/if-then-cards.md. Synthetic examples.
import assert from "node:assert/strict";
import test from "node:test";
import { splitQuestions } from "../server/src/duet/questionParts.ts";
import { askedInReply, askedOfZeus } from "../server/src/duet/waits.ts";

/** Nothing else is wanted: no card. */
export const ALONE = [
  "The valve is fixed. If it ever stops again, tell me the time.",
  "The orchard demo is merged and live. If the sync fails again, send me the message on the page.",
  "Thanks. The line is repaired. If a call drops, it may be the old router, so tell me roughly when it was.",
  "All tests pass. Let me know if this ever happens again.",
];

/** The step or question is shown, and the "if" is not. */
export const INSTEAD = [
  ["## Steps\n\n1. Open PowerShell and run this:\n   ```\n   node orchard-demo.js\n   ```\n2. Press **Start**.\n\n**Cost:** $0. If the demo stops midway, it may be the timer, so send me the message on the screen before retrying.\n\nNothing of mine is running.", "Open PowerShell and run this:"],
  ["## Start\n\n1. In PowerShell:\n   ```\n   node orchard-demo.js\n   ```\n2. Wait for **\"Ready after … s.\"** If it says the demo did not start, stop and send me that message.\n3. Open the new link in Chrome.\n\n## Checks\n\nMy 12 tests passed on the orchard demo. Nothing of mine is running.", "Open the new link in Chrome."],
  ["Restart the app. If it fails again, tell me the time.", "Restart the app."],
  ["In Settings, turn off Battery Saver. If it happens again, tell me the time.", "In Settings, turn off Battery Saver."],
  ["Now switch the pump on. If nothing happens, tell me.", "Now switch the pump on."],
  ["If it happens again, tell me the time.\n\nShould I push the fix?", "Should I push the fix?"],
  ["The fix is in. If it fails again, tell me the time.\n\nI still need the pump's model.", "I still need the pump's model."],
];

/** Waits for the user, or may: the card stays. */
export const STAYS = [
  // What is wanted is a decision, a secret, or something that is so already.
  "The valve is fixed. If it fails again, tell me whether to roll back.",
  "The valve is fixed. If it stops again, tell me which pump you want.",
  "The valve is fixed. If it fails again, tell me the code.",
  "The valve is fixed. If it says the password is wrong, tell me the new one.",
  "The valve is fixed. If the payment failed, tell me.",
  "The valve is fixed. If that suits you, tell me.",
  "The valve is fixed. If you want the blue one, tell me.",
  "The valve is fixed. If it breaks or you dislike it, tell me.",
  "The valve is fixed. If it fails again, tell me before you sign.",
  "The valve is fixed. If it fails again, tell me the time and please approve the pull request.",
  // The rest of the reply is not plainly over.
  "The cause is unknown. If it happens again, tell me the time.",
  "The valve is fixed in the branch. If it happens again, tell me the time.",
  "The rollout sits at ten percent. If it happens again, tell me the time.",
  "The valve is fixed. Renew the certificate by Friday. If it happens again, tell me the time.",
  "The valve is not fixed. If it happens again, tell me the time.",
  "The valve is fixed. If it happens again, tell me the time.\n\n| Open | Who |\n|---|---|\n| the lease | you |",
  "The valve is fixed. If it happens again, tell me the time.\n\n```\nflash now\n```",
  // From the independent check: all that is wanted, work that is not over, and an order the finder does not know.
  "Thanks. If a call drops, tell me roughly when it was.",
  "Thanks. If the label on the router shows a model number, send me that.",
  "Good. If the light doesn't work, tell me what it does.",
  "The app is live. If it shows a version number, tell me the number.",
  ...["Everything except payment is live.", "The unsigned contract is complete.", "The rest is done.", "The test build is live."].map((more) => `${more} If it stops again, tell me the time.`),
  // A question after a quotation, in one sentence with it.
  'Should I send "See you there!" Monday or Tuesday? Both drafts are ready.', 'Should I book "Mamma Mia!" Friday evening? Seats are left.',
  'Is "All is ready!" OK with you? The page needs a line.', 'Do you want "Buy now!" Or "Order now!"? The button is small.', 'You have to press "Install now?" So I can go on.',
  // A request for Zeus beside it does not make it Zeus's.
  "The cause is unknown. I need a turn for the full suite. If it happens again, tell me the time.",
];

for (const text of ALONE) test("no card: " + JSON.stringify(text), () => {
  assert.equal(askedInReply(text), null, askedInReply(text)?.text);
  assert.equal(askedOfZeus(text), null);
});
for (const [text, shown] of INSTEAD) test("shown instead: " + JSON.stringify(shown), () => {
  const asked = askedInReply(text);
  assert.equal(asked?.text, shown);
  assert.doesNotMatch(splitQuestions(text, asked.found).words, /^(?:Nothing of mine|My 12 tests)/, "the passage is where the step is");
});
for (const text of STAYS) test("a card: " + JSON.stringify(text), () => assert.ok(askedInReply(text)));

test("the request right before the \"if\" stays on the card, and a report is no step", () => {
  for (const [before, wanted] of [["Start time is down to 3 seconds. Replace the fuse.", "Replace the fuse."], ["Sign in works again. Renew the certificate by Friday.", "Renew the certificate by Friday."],
    ["## What I did\n\n1. Install the guard\n2. Run the tests\n\n## For you\n\nReplace the fuse in the kitchen.", "Replace the fuse in the kitchen."], ["Fix: Call the new helper. Replace the fuse.", "Replace the fuse."],
    ["Sign-in now takes two seconds. The fuse needs replacing.", "The fuse needs replacing."], ["- Call button added\n- Play button repaired\n\nThe form has to go to the office today.", "The form has to go to the office today."],
    ["Open the page to see the alarm.\n\nThe contract has to be signed by Friday.", "The contract has to be signed by Friday."]]) {
    const text = askedInReply(before + " If it stops again, tell me the time.")?.text ?? "";
    assert.ok(text.startsWith(wanted), text);
    assert.match(askedInReply(before + " If it stops again, tell me the time.\n\nShould I push the fix?").text, new RegExp(wanted + ".*Should I push the fix\\?"));
  }
  assert.equal(askedInReply("Open the app. The pairing code is on the box. If it doesn't connect, send me that.")?.secret, true);
});

test("a step that asks for a secret is still a secret", () => {
  const asked = askedInReply("Enter the API key in the form. If it fails, tell me the time.");
  assert.match(asked?.text, /^Enter the API key in the form\./);
  assert.equal(asked.secret, true);
});

test("what stands in quotation marks is shown, and ends its sentence", () => {
  assert.equal(askedInReply('The page says "No release before Monday." Should I wait?')?.text, 'The page says "No release before Monday." Should I wait?');
  assert.equal(askedInReply('Should I rename "the old garden list" to "the new garden list"?')?.text, 'Should I rename "the old garden list" to "the new garden list"?');
  // One sentence: the quotation belongs to the condition.
  assert.match(askedInReply('Once you have seen "All is ready." I\'ll push it.')?.text ?? "", /^Once you have seen "All is ready\." I'll push it/);
});

test("the passage under a question with a quotation in it starts at that question", () => {
  const reply = 'The page is ready.\n\nShould I call it "the new garden list" from now on?\n\nAll tests pass, and nothing of mine is running.';
  const { words, parts } = splitQuestions(reply, askedInReply(reply).found);
  assert.match(words, /^Should I call it/);
  assert.equal(parts?.[0].question, 'Should I call it "the new garden list" from now on?');
});
