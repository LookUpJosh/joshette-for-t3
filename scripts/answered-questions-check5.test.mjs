// What the fifth and sixth independent checks of docs/answered-questions.md found hidden (2027-01-01), and plain remarks beside it. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { askedInReply } from "../server/src/duet/waits.ts";

const WAITS = [
  "Done.\n\nStill open:\n- **Blocking:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Release-blocker:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Showstopper:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Release-critical:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Critical:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Must-have:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Blocked:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Decision:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Approval:** whether the app works on iPhone is untested.",
  "Done.\n\nStill open:\n- **Deadline:** whether the app works on iPhone is untested.",
  "The shared drive holds 300 duplicates and is nearly full. Nothing more is needed from me. I haven't deleted anything, since this was only a review. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't pushed anything to production, since this was only a review. Say the word if you want me to do that.",
  "Nothing more is needed. I didn't cancel anything at the gym, since this was only a question. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't revoked anything, since this was only a look. Say the word if you want me to do that.",
  "Nothing more is needed. I haven't booked anything, since this was only research. The offer ends Friday. Say the word if you want me to do that.",
  "The live site still has the old prices. Nothing more is needed. I haven't changed anything, since this was only a review. Say the word if you want me to do that.",
  "The fix is finished.\n\n> Reviewer: I can't approve this without tests.\n\nSay the word if you want me to add some tests.",
  "The fix is finished.\n\n| Check | Now | Needed |\n|---|---|---|\n| Coverage | 71 | 80 |\n\nSay the word if you want me to add more tests.",
  "## Needs 250 words, has 310\n\nThe abstract is written. Say the word if you want me to write a shorter version.",
  "The fix is live.\n\n| Waits for you | |\n|---|---|\n| Retry with the new build | now |\n\nIf it happens again, tell me the time.",
  "## Merge blocked\n\nDone.\n\nStill open:\n- Whether the page renders in Safari is untested.",
  "Everything except docs is done. Say the word if you want me to add some docs.",
  "All but one pass. Say the word if you want me to add more tests.",
  "The first half is done. Say the word if you want me to write another version.",
  "I assumed the shop closes at six every day. If it ever closes early, tell me the time.",
  "The opening hours on the page are Monday to Saturday. If the shop ever opens on Sundays, tell me the time.",
  "The reminder goes out at eight. If a shift ever starts ahead of that, tell me the time.",
  "Thanks. If it comes with a receipt, tell me when the purchase was.",
  "Good. If it starts on the day of the move, tell me when the move was.",
  "Done.\n\nStill open:\n- Whether the app works on iPhone is untested.\n- The store password, which only you have.",
  "Done.\n\nStill open:\n- Whether the app works on iPhone is untested.\n- Your signature on the form.",
  "Done.\n\nStill open:\n- Whether the new customers load the guard is unconfirmed.",
  // From the sixth check.
  "If the icon is grey, restart the app. If it happens again, tell me the time.",
  "The app was being put to sleep by the phone. In Settings, turn off Battery Saver for it. If it happens again, tell me the time.",
  "On the Pi, run `./update.sh` to get the fix. If it happens again, tell me the time.",
  "Set Battery to Unrestricted for the app. If it happens again, tell me the time.",
  "Cut the power for ten seconds. If it happens again, tell me and I'll investigate.",
  "With the new build, make two calls. If it happens again, tell me what you heard.",
  "It should be gone after a restart, so restart the app once. If it happens again, tell me the time.",
  "The fix is merged. If it happens again, tell me the time.\n\nTo load it, restart the app.",
  "The fix is merged. If it happens again, tell me the time.\n\nYou need to restart the app once to load it.",
  "Fixed. If it happens again, tell me the time.\n\n- [ ] Rotate the old key\n- [ ] Merge the branch",
  "Fixed. If it happens again, tell me the time.\n\n**Next step for you:** the form in the admin panel.",
  "The path in `backup.sh` is wrong, so the job has failed every night since March. A one-line change fixes it. Nothing else is needed. I haven't changed anything, since this was only a question. Say the word if you want me to do that.",
  "The certificate runs out on Sunday. The renewal is one command. Nothing else is needed. I haven't changed anything, since this was only a question. Say the word if you want me to do it.",
  "The upload fails because the disk is full. The old logs take 30 GB and can go. Nothing else is needed. I haven't touched anything, since this was just a question. Say the word if you want me to do that.",
  "Merged.\n\nStill open:\n- Whether CI should load the hooks is not confirmed.",
];
for (const text of WAITS) test("reply waits: " + JSON.stringify(text), () => assert.ok(askedInReply(text)));
const QUIET = [
  "## Summary\n\nAll tests pass. If it ever happens again, tell me the time.",
  "Merged.\n\n## Still open\n\n- **iPhone:** whether the app works on a real iPhone is untested.",
  "The plan is written. Say the word if you want me to write a short summary.",
  "All tests pass. Just say so if you want me to add more tests.",
  "Nothing more is needed. I haven't put anything in place, since this was research only. Say the word if you want me to do that.",
];
// Reminders show again since the seventh and eighth check (2027-01-01): a step for the user can stand next to one in
// more wordings than a rule can name.
const REMINDER = /^Until/; // Alone beside finished work it makes no card since docs/if-then-cards.md.
for (const text of QUIET) test((REMINDER.test(text) ? "a reminder shows: " : "reply is quiet: ") + JSON.stringify(text), () => assert.equal(askedInReply(text) !== null, REMINDER.test(text)));
