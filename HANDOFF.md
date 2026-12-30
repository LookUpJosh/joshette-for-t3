# Handoff: Zeus for T3

Updated 2026-12-29. Setup, run and security rules are in [AGENTS.md](./AGENTS.md). This file covers the current state only.

## Start here

**Live: voice 21.13** (since 2026-12-29, about 6:30 PM Central; For you left as the user had it). 21.12 plus approvals in Zeus, crash guards and `scripts/keep-running.mjs`, which now runs the server. Typecheck and build passed; full suite 1,193 of 1,195 together before the version string changed, the two being `for-you` (fails the same without this change) and `md-table` (passes alone). **Not confirmed on the iPhone.**

- **Approvals in Zeus:** Allow once and Deny for T3 approvals on the card. Off until turned on in Settings → Connection. What it must do, how it works and its limits: `docs/in-zeus-approvals.md`. Tested only against a T3 stand-in. **Needs the real T3 and iPhone:** Turn on, one Allow and one Deny on a harmless command, one edit, and Turn off (check that T3 lists no "Zeus approvals" client after it).
- **Crash guards:** crash guards from the "Keep Zeus crash free" session. The server writes `crash.log`, survives a stray failed promise, ends on a taken port, stops while a page is connected, and survives a failed save while sending an alert; the page notes its own faults in the voice log; two silent taps now show an error. **Also auto-restart after a crash:** from that release on, start Zeus with `node scripts/keep-running.mjs` (or `start-duet.cmd`), not `dist/server/index.js`; stopping the server works as before. See `docs/stability.md`.

**Back to 21.12:** if approvals were turned on, turn them off first. Stop Zeus, rename `dist` to `dist-21.13` and `dist-21.12` to `dist`, start it. Nothing has to be restored. Data from just before the switch: the later folder in `~/.t3/backups/zeus-pre-21.13/` (Zeus stopped; keep private).

**Before that, voice 21.12** (`3519325`, since 2026-12-29, about 4:00 PM Central; For you left as the user had it). 21.11 plus highlighting that scrolls the chat at its top and bottom edge; see "New in 21.12". Typecheck and build passed; full suite on the exact commit 1,115 of 1,129 together, the failing files then 58 of 59 alone, the one being `for-you` (fails the same without this change). WebKit bench passed on the code before the version string changed. **Not confirmed on the iPhone.**

Commit IDs from the 21.11 call fix on were rewritten before the push of 2026-12-29 (one sentence in a doc reworded; code unchanged). The IDs here are the new ones; older commit messages still name the old ones.

**Back to 21.11:** stop Zeus, rename `dist` to `dist-21.12` and `dist-21.11` to `dist`, start it. Nothing has to be restored. Data from just before the switch: `~/.t3/backups/zeus-pre-21.12/` (keep private).

**Before that, voice 21.11** (`543c34a6`, since 2026-12-29, about 2:40 PM Central; For you left as the user had it, **Suggest**). 21.9 plus 21.10 (For you) plus the call fix: after leaving the app or turning the screen off, the user is heard again and the loudspeaker is prepared again. App code is `e671351`, passed by an independent session; `543c34a` changes one test. Full suite on `e671351`: 1,107 of 1,114; the failing files passed alone except `for-you` (a known timing fault in that test since 21.10). WebKit bench not run. **Not confirmed on the iPhone.** Zeus still cannot hear while the screen is off. Known gap: if iOS sends only `pagehide` and a reply ends while away, the call can still be muted on return. Not in it: `zeus/false-asks` (failed its check), `zeus/end-of-speech`, the call context work.

**Back to 21.10** (never ran live): stop Zeus, rename `dist` to `dist-21.11` and `dist-21.10` to `dist`, start it. **Back to 21.9:** same with `dist-21.9`. Nothing has to be restored. Data from just before the switch: `~/.t3/backups/zeus-pre-21.11/` (keep private).

**Before that, voice 21.8** (`671baa6a`, `zeus/release-21-8`, since 2026-12-28, 7:44 PM Central; For you is **Off**). 21.7 with `zeus/post-21-6-polish` (`e11673e`) merged in, so the loudspeaker fix and the four small fixes are together; see "New in 21.8". The live build matches `main`, apart from this file. The installed iPhone app keeps its old version until it is fully closed and reopened. 1,061 of 1,061 tests and the WebKit bench passed on the exact commit; an independent session passed it too (116 of 116 targeted tests, WebKit, a start with empty data). Simulated only, not confirmed on the real iPhone or against the real T3.

**Back to 21.7:** stop Zeus, rename `dist` to something else and `dist-21.7` to `dist`, start it again. Nothing has to be restored. If For you was ever switched on, switch it Off first. The data from just before the switch is in `~/.t3/backups/zeus-pre-21.8/zeus-data-2026-12-29T01-44-12/` (UTC in the name, Zeus stopped; `...T01-39-47` was taken a few minutes earlier while it ran; keep both private).

**Before that, 21.7** (`059ed57`, since 2026-12-27, 2:16 PM Central; For you **Off**). 21.6 plus one fix:

**21.7: reply on the earpiece.** In a call on 21.6 (2026-12-27 16:50Z) iOS named the earpiece as the system output for all three replies, and refused Zeus's `setSinkId` each time with `NotAllowedError` (no tap). No 21.x change to routing was found, and why iOS chose the earpiece is unknown. The learned echo (0 to -4 dB) was as loud as on loudspeaker calls, so the log does not prove where the sound came out. 21.7 keeps the refused move and makes it during a tap: a note "Not on the loudspeaker? Tap here.", the call circle and the mic button. Log lines: `route tap / moved to speaker` or `tap / move refused <name>`. **Not confirmed on the iPhone:** that iOS accepts it and that the sound then moves. The changed start chime is not explained or fixed. 1,035 of 1,035 tests passed before the version string changed; an independent reviewer read the first version of the diff, not the later small changes; WebKit bench not run.

**From there to 21.6:** stop Zeus, rename `dist` away and `dist-21.6` to `dist`, start it again. Nothing has to be restored. Data from just before the switch: `~/.t3/backups/zeus-pre-21.7/`.

**Before that, 21.6** (`30306ef1`, since 2026-12-26, 9:55 AM Central). It ran on the user's PC at `127.0.0.1:4310`, reached from the phone through `tailscale serve`. The version shows in voice settings (the empty circle at the top during a call). The live build matches `main`, apart from this file. The installed iPhone app keeps running its old version until it is fully closed and reopened. The 19.0 icon (added below the clock) is still the one to use; 19.1 needs no new icon.

**Released on 2026-12-25:** 21.1 (`5a6cb5e`: icon badge, closed-app reply alert, iPhone zoom and post-call audio fixes; Home Screen icon badge count and clearing confirmed on real iPhone, closed-app reply alert still unconfirmed on iPhone), then **21.2** (`9c4ab1a2`, `zeus/round3-fixes`: rounds 1 to 3 fixes, missed question cards, yearless due dates, per-chat offline send queue, draft and launch-form project preservation, single-send/approval guards, call word handling; see "Rounds 1 to 3 and 21.1 together"). An independent session passed exact commit `9c4ab1a2` (664 of 664 tests, WebKit on port 4684 passed; simulated only, not confirmed on real iPhone). Then **21.3** (`3217b07a`, `zeus/new-design` merged with 21.2: return summary, question cards with 5 s server-side hold/undo, finished-session cards in three outcomes with one-way hidden outcome reader, new Tasks page, plain wording, approval cards explaining what is asked; see "New in 21.3"). An independent session passed exact commit `3217b07a` (771 of 771 tests, WebKit on port 4684, `21.2 <-> 21.3` round-trip and rollback clean; simulated only, not confirmed on real iPhone or against the real T3 hidden readers). Committed locally only; ask before pushing.

**Known in 21.1–21.3, can wait:** (five more are fixed in 21.6, see "Small fixes in 21.6") one icon call that takes over 4 s can leave an old number; a bullet option without a blank line before a trailing sentence glues onto the last option button; `"Stopped:"` is used for both user-stopped runs and failed sessions in the return summary; a valid-JSON near-empty `state.json` is accepted without backup recovery and overwrites `state.json.bak` (pre-existing from 21.2).

**From there to 21.5:** stop Zeus, rename `dist` to something else and `dist-21.5` to `dist`, start it again. If For you was ever switched on, switch it Off first. Nothing has to be restored; see "Going back from 21.6". The data from just before the switch is in `~/.t3/backups/zeus-pre-21.6/zeus-data-2026-12-26T15-55-42/` (UTC in the name, Zeus stopped; `...T15-54-38` was taken a minute earlier while it ran; both outside `.duet-data`, keep them private). **From there to 21.4:** stop Zeus, rename `dist` to something else and `dist-21.4` to `dist`, start it again. The data from just before the switch is in `~/.t3/backups/zeus-pre-21.5/zeus-data-2026-12-26T00-52-09/` (UTC in the name; outside `.duet-data`, keep it private). **From there to 21.3:** see "Going live and back" under "New in 21.4"; its data is in `~/.t3/backups/zeus-pre-21.4/`. **From there to 21.2:** stop Zeus, rename `dist` to something else and `dist-21.2` to `dist`, start it again. The data from just before the switch is in `.duet-data/backups/2026-12-25-pre-21.3/`. `dist-21.1` + `.duet-data/backups/2026-12-25-pre-21.2/` and `dist-21.0` + `.duet-data/backups/2026-12-25-pre-21.1/` are the steps before that.

**Released on 2026-12-26, 9:55 AM Central: 21.6** (`30306ef1aadf72b91a96391d7d6f2c5266081ba4`, `zeus/release-21-6`: 21.5, the For you tab, which ships **Off**, and three branches of fixes; see "New in 21.6"). Suggest is still not approved. Committed locally only, on `main`; ask before pushing.

**Released on 2026-12-24:** 20.1 (`ef7bffb`, see "New in 20.1"), then 21.0, which contains it: every linked computer, instant alerts and better than Duet (see "Candidate `zeus/next`"). Committed locally only; ask before pushing.

**Released on 2026-12-25, 6:52 PM Central: 21.5** (`b11caf585f0d230330c7c82214ccb714fb0ea5fc`, `zeus/five-rounds`: rounds 4 and 5 plus four approved changes; see "New in 21.5"). Committed locally only; ask before pushing.

**Last task:** 20.0, highlight, copy and cite (see "New in 20.0"; it needs the iPhone list at the end of that section). Before it: 19.9, repeated "Finished" notices (see "New in 19.9"). Before it: 19.8, pictures from the PC in replies (see "New in 19.8"). Before it: 19.7, replies that never appeared in the chat (see "New in 19.7"). Earlier: 19.4 released the morning reminders (see "Morning reminders"; the Google read was checked against the real T3 after release, result below if recorded). Before it: 19.1, a release that combined four branches (see "New in 19.1"): the New line, documents in a sheet, spoken replies that no longer go silent on links, and spoken notices for waiting T3 questions. Simulated only so far; the user checks the list at the end of that section on the iPhone. Before it, 19.0 (no blur over the top icons) was still waiting for the iPhone result. Keep everything under "Must not regress".

**Git:** `main` holds everything up to 19.6: 17.12 to 19.0 as `1f44b1a`, then the merge commits of `zeus/chat-features`, `zeus/voice-audio` and `zeus/notifications`, then the 19.1 release commit, the 19.2 to 19.5 releases (19.4 merges `zeus/morning-reminders`) and 19.6. The user approved pushing `main` up to 19.6 on 2026-12-24, for that one push. 19.7 to 20.0 (20.0 merges `zeus/highlight-cite`) and everything after them up to 21.8 were committed locally only until the user approved pushing `main` with 21.8 on 2026-12-28, for that one push (plain fast-forward, never forced); compare `git ls-remote --heads origin main` for what is on GitHub. Older notes below that say "not pushed" are from before it. Ask before the next push. The repo is public, so search the new commits for private details first, including words from real calls and chats. Never push `backup/` branches. Not merged: `zeus/visual-polish` (untested, overlaps the 18.9 fix). The branches stay for reference. `.duet-data/backups/` holds a copy of the state before each release up to 21.3; from 21.4 on the copies are in `~/.t3/backups/zeus-pre-<version>/`, because `npm run backup -- <folder>` refuses a folder inside `.duet-data`.

**Morning reminders (branch `zeus/morning-reminders`, simulated only, never run against the real iPhone calendar or a real model)**
- The brief now picks at most 3 reminders (from 21.5 on also every task due today) from calendar events, dated open loops and saved notes. The server finds, dates and ranks them; the model only writes the short "why" and "next step", and any date or day count it writes that the server cannot explain is replaced by plain words. Cards (`kind: "reminder"`) have Done, Remind me later and Start this.
- Modules in `server/src/duet/`: `reminders.ts` (plan, ledger, cards, notices), `reminderRules.ts` (lead times per kind, holiday / day-off / busy-day check, ranking, injection-safe prompt), `calendarEvents.ts` (parse and clean an upload), `calendarStore.ts` (key and stored copy), `calendarRoute.ts` (upload and Settings routes), `dates.ts`, `briefSchedule.ts` (when a brief is due). Hooks in `service.ts` are small: `checkMorningBrief`, `runMorningBrief` wrapper plus `composeMorningBrief`, the `brief` argument of `processStructuredOutputs`, and `resolveReminder`.
- **Main calendar source: Google Calendar**, read before each brief by `calendarGoogle.ts` through one hidden T3 session (`[zeus-internal] Calendar reader`, small model, `auto` mode) on the account set in Settings > Calendar (default `claudeAgent`; the main chat's account does not matter). The session returns title, start, end, all-day and calendar name; Zeus checks its tool activity (calls completed, no stray tool, no unread page, titles found in the tool replies), then `parseUpload` validates and `CalendarStore.acceptGoogle` stores it in `calendar-google.json`. Failures (`calendarProblems.ts`) never overwrite the old copy. **Read-only is a prompt plus an after-the-fact audit; T3 gives no tool allowlist.** The session is told to search for its tools and Zeus asks once more after a pause if the connector was not there yet. Times use the event's own zone, else the computer's, never the calendar default. Doc: `docs/google-calendar.md`. Settings routes: `POST /api/calendar/google` (enabled, account), `POST /api/calendar/google/check`.
- **Optional second source: the iPhone Shortcut**, off until a key is made. It POSTs to `/api/calendar/upload` over the Tailscale address. That route is mounted before the global JSON parser, has its own key (`zck_...`, only a hash is stored) and can do nothing else. Wrong key: 401 (10 per 15 min per IP), key turned off: 403, 12 uploads per hour, body up to 512 KB and 1000 events. An empty, unreadable or past-only upload is refused and the old copy kept. Steps: `docs/iphone-calendar.md`. When both sources are on, a source over 36 hours old is left out of the merge and an event in both is listed once (`CalendarStore.read`).
- Data files in the data folder: `calendar-google.json` (Google's settings, session id, last problem and copy), `calendar-key.json`, `calendar.json` (the phone's copy), `reminders.json`. Neither copy holds notes, places or people. A copy is fresh up to 12 h, aging up to 36 h, older is "too old"; the brief says so in one line, and says in one line when no calendar is connected or the last read failed.
- The old bug "a scheduled brief that starts while Zeus is busy is skipped" is fixed: the brief is due from the set time, waits while busy, runs when Zeus is free within a 180 minute window, at most 3 tries 5 minutes apart.
- Tests: `scripts/calendar-intake.test.mjs`, `scripts/reminders.test.mjs`, `scripts/morning-brief.test.mjs`, `scripts/google-calendar.test.mjs`.
- **Confirmed against the real T3 and Google connector (19.4, Check now, 2026-12-24):** the hidden session starts in `auto` mode on a Haiku-class model and finishes in about 33 seconds; the connector tools ran with no approval; the audit accepted the real tool-activity shape; only ToolSearch, the calendar list and two event reads ran; stored moments matched a separate read of the same events, including events set in Central on an Eastern calendar. Not confirmed: a read when the connector is signed out, and the first scheduled brief with calendar items.
- **Not confirmed (needs the real T3 and Google connector):** that T3 accepts `runtimeMode: "auto"` for the hidden session and lets the connector tools run in it without an approval; the real shape of the session's tool activity (the audit expects `toolName` and the reply text in each item); how long a read takes; whether a Haiku-class model follows the format.
- **Not confirmed (needs the real iPhone):** the Shortcut actions and taps, the date text Shortcuts really produces, which calendars Find Calendar Events covers (subscribed, work), whether the daily automation runs with the phone locked, Tailscale On Demand reaching the address, how all-day events arrive, and how a real model words the why and next step and keeps to the block format.

| Version (all in 1f44b1a) | Files |
|---|---|
| 17.12 reactions | `server/src/duet/{reactions,service,contextBuilder}.ts`, `server/src/{types,routes/api,store/db}.ts`, `web/src/{App.tsx,api.ts,reactions.ts,index.css}`, `web/src/components/{Reactions,AssistantBubble,FeedView}.tsx`, `VoiceModeOverlay.tsx` (small part), `scripts/reactions.test.mjs`, `scripts/turn-outcome.test.mjs` |
| 17.13 audio release | `web/src/{voiceAudio,audioRest}.ts`, `App.tsx`, `FeedView.tsx`, `VoiceModeOverlay.tsx`, `SpeakerTest.tsx`, `scripts/audio-release.test.mjs`; `barge-in`, `buttery`, `echo-model` and `speaker-warmup` tests only gained `player.inCall = true` |
| 17.14 bug fixes | `server/src/duet/{recovery,service}.ts`, `server/src/store/db.ts`, `web/src/App.tsx`, `web/src/components/{FeedView,SessionView}.tsx`, `VoiceModeOverlay.tsx` (version only), `scripts/session-updates.test.mjs`, `scripts/{reliability,app-failures}.test.mjs` |
| 18.0 usage | `server/src/duet/{usage,usageRules}.ts`, `web/src/usageText.ts`, `UsagePanel.tsx`, `Modals.tsx`, `scripts/usage.test.mjs` |
| 18.1 call check-ins | `server/src/duet/checkIns.ts`, `web/src/callNews.ts`, `scripts/call-news.test.mjs` |
| 18.2 history and channel tasks | `server/src/store/history.ts`, `server/src/lookup.ts`, `web/src/olderMessages.ts`, `ChannelItems.tsx`, `scripts/history.test.mjs` |
| 18.3 top fade | `index.css`, `ChatFade.tsx`, `scripts/fade-holes.test.mjs` |
| 18.4 and 18.6 icon moves | `web/src/emblemMotion.ts`, `DuetEmblem.tsx`, `scripts/emblem-motion.test.mjs` |
| 18.5 sharp top icons | `index.css`, `App.tsx`, `FeedView.tsx`, `ChatFade.tsx`, `scripts/fade-holes.test.mjs` |
| 18.7 call start, icons, mouth | `web/src/{voiceAudio,micRelease,bargeIn,emblemMotion}.ts`, `VoiceModeOverlay.tsx`, `CallIndicator.tsx`, `index.css`, `App.tsx`, `FeedView.tsx`, `Modals.tsx`, `PluginsSheet.tsx`, `ChatFade.tsx`, `scripts/{call-start,speaker-warmup,fade-holes,emblem-motion}.test.mjs` |
| 18.8 waiting messages | `server/src/duet/{waiting,service}.ts`, `server/src/{types,routes/api,store/db}.ts`, `FeedView.tsx`, `SessionView.tsx`, `scripts/{waiting,app-failures}.test.mjs` |
| 18.9 | `web/src/{messageBox,micRehearsal,voiceAudio,emblemMotion}.ts`, `VoiceModeOverlay.tsx`, `CallIndicator.tsx`, `index.css`, `App.tsx`, `Modals.tsx`, `scripts/{chat-bottom,call-start,fade-holes,emblem-motion}.test.mjs` |
| 19.0 | `web/index.html`, `index.css`, `web/src/{theme,viewport,api}.ts`, `Modals.tsx`, `server/src/duet/push.ts`, `server/src/routes/api.ts`, `scripts/{below-clock,one-icon-alerts,fade-holes}.test.mjs` |
| Mixed | `HANDOFF.md`. `App.tsx`, `FeedView.tsx`, `VoiceModeOverlay.tsx`, `service.ts` and `db.ts` hold changes from more than one version |

**Rules from the user**
- Ask before each commit and each push. A push needs the user's GitHub sign-in: set `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never` so it cannot hang. The user was asked for a token several times; do not ask again.
- Building and deploying to the live local app is allowed once tests pass and the restart checks below hold.
- Never commit names, personal paths, host names, secrets, `.duet-data/`, the chime file or the user's screenshots.
- Keep the zigzag and the purple, Brian as the voice, the existing push key, and question text off the lock screen.
- Report simulated tests separately from what still needs the real iPhone, and end with one clear question if you need the user.

## New in 21.11 (prepared on `zeus/call-earpiece-resume`; simulated only)

21.10 plus one call fix: after leaving the app or turning the screen off, Zeus hears the user again and prepares the loudspeaker again. See `docs/call-earpiece-resume.md`.

**Cause (from the voice log, 2026-12-29):** the "app left" flag lived in an effect that every redraw replaced, so a return went unnoticed and the mic stayed closed. A mic asked for while away was refused and muted the call. The loudspeaker was prepared only once per call; that this is why the sound went to the earpiece is likely, not proven.

**Limit:** iOS gives a web app no mic while the screen is off. This fix is about after unlock.

**Not in it:** the end-of-speech fix (`zeus/end-of-speech`) and the call context work. Merge `main` into them before releasing.

## New in 21.10 (prepared on `zeus/21-10-review-audit-and-prefetch`, not live, not pushed)

`VOICE_VERSION` is `"21.10"`. 21.9 (`0299636`) plus two changes to For you, which still ships **Off**.

1. **A blind spot in reading a job's steps, closed.** T3 names a tool server's tool `server.tool` for Codex and ACP agents (Antigravity), and Zeus knew only Claude's `mcp__server__tool`. So `t3-code.t3_thread_send`, `t3-code.request_secret` or any connector called by such a job was noted as unchecked and did not stop it. Now every spelling is held to the same rules, in steps and in requests to approve. Also: T3's "Preparing workspace" entry is no longer listed as unknown, and `Format-Hex` counts as a reader. `ForEach-Object` stays unchecked.
2. **A review gets the session's messages, the commit log and the diff with its first message** (`proactivePrefetch.ts`), so it need not wait for a tap for each. See "What a review is given" in PROACTIVE.md. The launch, its limits and the clean copy are unchanged.

**Known:** the tap on a review now answers after these reads, usually well under a second, at worst after about 20 seconds. The hiding rules can also hide harmless code in the diff.

**Tests:** new `proactive-prefetch.test.mjs` and `proactive-toolnames.test.mjs`. Simulated only: the names T3 gives were read in the installed T3's source, and no review with these data has run against the real T3. The numbers are in the builder's report to the coordinator.

## New in 21.9 (prepared on `zeus/21-9-branch-from-read`, not live, not pushed)

`VOICE_VERSION` is `"21.9"`. 21.8 (`8432825` on `main`) plus one fix. For you still ships **Off**, and Off still makes no call to T3 and writes no `proactive.json`.

**Found on the real T3 (2026-12-28, supervised trial of Suggest):** `t3_thread_list` gives no `branch` and no `worktreePath`; `t3_thread_read` gives both. For you took them from the list, so it passed over every finished session without a pull request and held every failed one as having no branch. The tests' fake T3 listed both, which hid it.

**The fix:** in Suggest, a session that ended and could be raised is read once for that end, and that one read gives the branch, the folder and whether it is only a pause. See "The branch comes from reading the session" in PROACTIVE.md. On the real T3 a session without a branch can still have a `worktreePath` (a scratch folder), so a folder without a branch raises nothing.

**Known, not changed:** a failed session that 21.8 already held for a missing branch stays held for that run. The finished card's "on a branch" (`service.ts`) also takes the branch from the list, so it does not show on the real T3; it is only a label.

**Tests:** new `proactive-branch-read.test.mjs`. In `proactive-fake-t3.mjs`, `hooks.listOmits` lists sessions as the real T3 does. Simulated only: Suggest with this fix has not run against the real T3. The numbers are in the builder's report to the coordinator.

## New in 21.8 (live since 2026-12-28, 7:44 PM Central, `671baa6a`; simulated only)

`VOICE_VERSION` is `"21.8"`. 21.7 (`db2c2ac` on `main`) plus `zeus/post-21-6-polish` (`e11673e`). For you still ships **Off**, and Off still makes no call to T3 and writes no `proactive.json`.

**The merge.** The two sides share only this file, and Git merged it without a conflict; the text was then brought up to date by hand. 21.7's `voiceAudio.ts`, `VoiceModeOverlay.tsx` and `buttery.test.mjs` are as on `main`, apart from the version. The code and tests of the four fixes are as on `e11673e`.

**From 21.7:** the tap that moves a reply off the earpiece, see "21.7: reply on the earpiece" at the top. Still not confirmed on the iPhone.

**The four fixes:**

1. **For you knows a pause from an end.** In Suggest, a session that only waits for its background work is not offered for a check until it has truly finished. One read of its last steps for each end, only in Suggest and only for a session Zeus would otherwise raise (`onlyPaused` in `proactive.ts`; "A pause is not an end" in PROACTIVE.md).
2. **Only a real tool call is a pause.** `isParked` in `quiet.ts` goes by the kind of the step, so a message, a command's output or a file that quotes `t3_background_wait` no longer hides the finished card and its alert. **A check-in that fails after writing only `NO_UPDATE`** is told as failed in plain words: never the marker, never "Nothing needs you". A routine in a session of its own gets "No final reply was available." on its card, one in Zeus's thread "A check-in stopped before it was finished."
3. **Toasts keep clear of approval cards.** The buttons of an approval card that waits (`data-approval` in `DuetCardView.tsx`) are among the things a toast moves up from (`ANSWER_CONTROLS` in `keepClear.ts`), as a question's choices and Undo were already.
4. **For you, small ones.** A folded card no longer says "The job says:" before Zeus's own sentence; the caution of a report also stands above what a waiting job asks for; `git pu\sh` and other escapes inside a word are read as the shell reads them, in finished steps and in waiting requests.

**Tests:** new `proactive-paused.test.mjs` and `proactive-escapes.test.mjs`; more in `quiet-noise`, `toast-clear`, `for-you` and `proactive-engine`. `bench/webkit.mjs` runs `toast-clear` too.

**Needs the real thing:** on the iPhone, an approval card with a toast on screen, both buttons tapped. In the real T3, that `t3_background_wait` always comes as a tool step (`dynamic_tool` or a kind with "mcp" in it, as seen in a real timeline); under another kind a pause would be told as finished again. For you in Suggest as a whole is still not approved.

**Checks.** The numbers for the exact commit (type check, build, whole suite, WebKit) are in the builder's report to the coordinator, since this file is part of that commit.

## New in 21.6 (live since 2026-12-26, 9:55 AM Central, `30306ef1`; 21.5, For you shipping Off, and three branches of fixes; not pushed; simulated only)

`VOICE_VERSION` is `"21.6"`. Nothing was pushed. Four local branches, merged in this order:

| Branch | Tip | What it brings | Details |
|---|---|---|---|
| `zeus/proactive` | `8dbfbb3` | The For you tab, **Off** until the user switches it, this computer only | "For you in 21.6" below, the section "For you", and [PROACTIVE.md](./PROACTIVE.md) |
| `zeus/post-21-5-polish` | `0b70ce0` | Failure endings, alerts, paste, speech, Undo under a toast, Edge in the tests | "Small fixes in 21.6", "Undo under a toast" |
| `zeus/post-21-5-card-preview` | `eb3682d` | An opened session card says nothing twice | "Small fixes in 21.6" |
| `zeus/quiet-noise` | `62902b5` | No "finished" for a pause, silent check-ins without news | "Less noise in the chat" |

**Choices made in this merge.** Only this file had conflicts. The shared code merged by itself and was read afterwards:
- **`service.ts`, `watchSessions`:** For you's own jobs are left out before the look for a pause, so that look never reads a job's session. The context note of For you is empty while Off, so a silent check-in is sent the same words as without it.
- **`push.ts`:** only alerts about chat replies are merged after an outage. The alerts of For you carry no chat, so each still goes out.
- **`App.tsx`:** the four tabs and the toast that keeps clear of question cards do not touch each other.
- **Tests:** `for-you.test.mjs` starts its browser through `phone` in `realZeus.mjs`, which passes `NO_SIGN_IN`, and now clears up with `clearAway`. `bench/webkit.mjs` runs `finished-cards` and `for-you` too. Two tests were added to `quiet-noise.test.mjs`: with For you Off, a pause and a silent check-in cause no call by For you and no `proactive.json`; and a job's session is not read by the look for a pause.

**Seen, not changed:** in Suggest, For you takes its facts from T3's list and does not know of pauses, so a session that only waits for its background work can still be suggested for review as finished. Nothing starts without a tap, and Suggest is not approved. Settle it before Suggest is. (Settled in 21.8, see "New in 21.8".)

**Checks.** The numbers for the exact commit (type check, build, whole suite, WebKit on port 4696, Off) are in the builder's report to the coordinator, since this file is part of that commit. The combined commit has not been read by an independent session.

### For you in 21.6

Going live with 21.6 approves shipping For you Off and nothing more. The coordinator reports that a fifth independent safety check passed `8dbfbb3`, the commit that answers the fourth. **Suggest is still not approved**; the one trial in PROACTIVE.md needs the user's yes and its four conditions.

**The fourth safety check (of `89707fd`, For you merged with 21.5): yes to shipping Off as 21.6, not yet to Suggest**, for four findings. All four are fixed in `8dbfbb3`, each with tests in `scripts/proactive-fourth.test.mjs` that fail on `89707fd`.
1. *A denial with a note let a running job go.* T3's server writes the user's answer to a request into the session as the user's message (`createdBy: "user"`, `creationSource: "server"`), and Zeus read that as a takeover. Now only a message typed in T3's app (`creationSource` `web` or `mobile`) takes a session over (`startedBy` in `proactiveGuard.ts`).
2. *While "Did you continue it?" was open, nothing was stopped.* Now a step or a waiting request on the list sends the stop at once, with the mode limit, question or no question, and so do Pause and Off (`watch` and `stopAll` in `proactive.ts`). Work that is on no list is still left alone until the user answers.
3. *A command split with a backslash and a new line was not read as one.* Now continued lines are joined before a step or a request is read, and also read line by line, since cmd and PowerShell end a path with a backslash (`joinContinued`, `commandSight` in `proactiveAudit.ts`).
4. *Logins reached the card and `proactive.json`* through "Unchecked" notes and report text. Now every note about a command names its program and none of its arguments (`cmd`), `redact` covers the forms the check listed and more, and an opened report shows a line of the server's above the job's words: they are the job's, unchecked, and may still hold a password the job printed in a form Zeus does not know (`REPORT_CAUTION` in `proactiveReport.ts`, `reportCaution` in the view).
Also: a request T3 shows as `rejected`, `failed` or `superseded` no longer counts as open.

**What Off means, measured.** No `proactive.json` is written, also not by a tap on Pause or Off. The engine makes no call to T3. In the rehearsal below 21.5 and `89707fd` both made 45 calls of the same 13 kinds in their first 90 seconds on the same data, none with a mode limit, no launch, no stop, no message. A stop or a message from chat reads nothing extra. The one call 21.6 adds to 21.5 while Off is not For you's: one read of a session's last steps when it ends (see "Less noise in the chat").

**Choices made when For you was merged with 21.5** (`89707fd`, seven conflicts)
- **`t3/mcpClient.ts`:** 21.5's paged list of sessions is the base; `withSubagents` (helpers of every status, 100 a page, four pages at most) is added beside `activeWithSubagents`. The launch is 21.5's, with its computer ids, and takes the optional mode-limit header; so does the stop. A session keeps 21.5's `parentThreadId` and gains `relationshipToParent`. Callers of 21.5 send what they sent before.
- **`loopBlocks.ts`:** 21.5's renaming of a task, then the For you rule: a task the user wrote by hand that a model rewords becomes `source: "chat"`. Nothing else in 21.5 reads `source: "manual"`.
- **`service.ts`:** imports only. The hooks merged by themselves and were read one by one: construction, one line in `tick`, the finished-notice condition, the context note, the check at the top of `executeApprovalAction`, `proactive` in the snapshot.
- **`App.tsx`, `GlassNav.tsx`:** four tabs: Chat, Tasks, For you, Documents (21.3's name for the old Make tab).
- **`scripts/bench/zeus.mjs`:** both sets of controls. Projects are real folders with `.git` files, so a default branch can be read. A launch with a `clientRequestId` it has seen returns the same session (For you's lost starts need it; 21.5's own `launchedAs` did the same job and is gone). `for-you.test.mjs` uses 21.5's `BENCH_SOURCE`.

**This computer only.** 21.5 shows sessions on other computers the user has linked. For you leaves them alone: nothing is noticed there, no job is launched there, and the guard refuses to read or stop a session whose id names another computer, also behind a tap (`isTaken` in `proactiveGuard.ts` and `proactiveRules.ts`; test "another computer" in `proactive.test.mjs`). A stop or a message from chat to such a session works as in 21.5. Also new: the request check is tested against the shape the live Zeus finds open approvals by (`approval_request`, status `waiting`, the reason on the last line; `proactive-audit.test.mjs`).

**Checked on `89707fd`** (2026-12-25, before the other three branches; fake T3, invented data): the whole suite 972 of 972 in 85 files. The third check's own scripts, run again: its 471 probes give the same output byte for byte as on `b651392`; the engine scenarios give the same output apart from random ids (Off: 0 calls and no file; a session the user continued is not stopped; a fork is untouched; no stop without the mode limit; 0 of 31 login forms readable); the service scenarios have the same outcomes, with 21.3's wording of "Stopped" and "Sent".

**Rehearsed on `89707fd`: 21.5 to 21.6, back, and forward again** (not repeated with the other three branches; the real code of `4448c16f` built in a scratch folder, one data folder, one fake T3, ports of its own). 21.5 was filled with invented data (42 tasks, 19 messages with 14 cards, 12 full replies, documents, rules, memories, five channels). Then 21.6, 21.5, 21.6, and after switching For you to Suggest and Off on the fake T3, 21.5 and 21.6 once more. Each version added a task, finished one, renamed one, saved a memory, a rule and a document, and had one chat turn.
- **Nothing was lost.** At the end all 42 tasks, 19 messages, the cards, the replies folder (same bytes) and every document, rule, memory and channel of the start were there, plus what each version had added. The first start of 21.6 on 21.5's data changed no file. The only field that moved by itself was the reading position of the chat's own session, which moves the same way inside one version.
- **Off stayed Off.** 21.6 came up Off each time. With no `proactive.json`, none appeared. With one (Off, left by the switch to Suggest and back), 21.5 ignored it, left it byte for byte, and 21.6 read it as Off.
- **The backup** was made with `npm run backup -- <folder>` into a folder outside the data folder (17 files, the 12 replies among them); a folder inside the data folder was refused.

### Small fixes in 21.6

Every fix has a test that fails on `4448c16f`.

- **Endings that say something failed are no longer clean because of the words around them** (`sortReply.ts`). The rule that takes "handles errors" or "for missing files" out of a sentence now asks for trouble as a thing (`NOUN`, `THING`); what something does or is ("Logging in fails", "The page for admins is broken") stays and is judged. "The report shows 3 failures" is judged too; "It lists failed jobs" can mean two things and gives a plain card (`MAYBE`). The checker's 30 failure endings: 25 amber, 5 plain, none clean. The four sets in `fixtures/` have no clean ending in amber. "... 0 errors." in a reply with few common words is no longer taken for another language's bad news.
- **Deleting a chat tells the other devices at once** (`deleteChannel` in `service.ts`), so their icon's number is right.
- **After an outage the replies of one chat are one alert** (`sameWords` in `push.ts`): the first that gets through takes with it those that waited with the same words for the same chat and device. The icon's number still counts each. Questions are not merged, because each alert opens its own card. Without an outage each reply has its own alert, as before.
- **A reply right after a restart** waits 25 s for the open pages to say what they show (`started` in `push.ts`), like alerts that were already waiting. Read by then, it sends nothing. With nobody there its alert is up to 25 s late.
- **Pasting words with a picture keeps both** (`pasted` in `files.ts`), in the chat and in a session. The name of a copied file does not count as words.
- **"dashboard" documents keep their kind** (`ARTIFACT_TYPES` in `types.ts`, the one list). Tried with the real 21.5 store: it opens them and saves them as "doc"; only the label is lost on the way back. Those that 21.5 already turned into "doc" stay so.
- **Speech:** "Array<string> is the type" is "Array of string is the type", an address in angle brackets is said as it is, "I <3 this" is "I love this", and a heart after thanks is silent. "keep it <3" is still "less than 3".
- **An opened session card says nothing twice** (`linesAbove` in `outcome.ts`, `SessionCard.tsx`). Once the reply is there, the preview lines and "Next" go if the reply has them. One stays: the amber sentence when it stands more than 200 characters into the reply, so why the card is amber is seen at once; nearer than that only the amber sign says it. Closed, loading, or with the reply gone, the card is as before. No old test was changed; the new ones are in `finished-cards.test.mjs`, which `bench/webkit.mjs` now runs too. Not seen on the iPhone.
- **`natural-orders.test.mjs`**, from the check of 21.4, is in the suite. Its two quick second taps now come after 650 ms, because 21.5 takes a second tap within half a second for a double tap.
- Changed on purpose: in `icon-badge.test.mjs` the three saved alerts of one test have different words, or they would be merged.

**Seen, not fixed:** an event shown in two chats and read only in the one that is then deleted counts as unread again in the other (from the code, not tried). A "dashboard" document is shown as Markdown, as before 21.5, also when its text is HTML.

### Undo under a toast, and Edge clearing up

- **Undo could not be tapped: a real bug, not the bench.** The toast "A session has a question" comes up over the new card's own buttons and stays 5.2 s; Undo is there for 5 s. A tap on the middle of Undo hit the toast. Now a question's toast goes away while its card is on screen, and any other toast moves up until it lies over no control of a question card (`useToastPlace.ts`, `liftClear` in `keepClear.ts`). The bottom bar in the bench's error came only from Playwright scrolling about in search of a free spot. Test: `scripts/toast-clear.test.mjs`.
- **Edge clearing up.** Edge 159 starts a sign-in helper (`msedgewebview2`, folder `OneAuth`) in every test profile. Closing in the first 3 seconds failed 5 times out of 5. `--disable-sync` keeps the helper from starting. Every browser start in `scripts/` must pass `NO_SIGN_IN` from `scripts/lib/browser.mjs`, and folders go with `clearAway`; `scripts/browser-folder.test.mjs` fails otherwise. No leftover is ever ignored. `CHROME_PATH` is no longer needed. Also: a test that asked its page to run while it was still loading lost the question ("Execution context was destroyed", 1 to 2 in 25 starts, with or without the flag); `call-news`, `call-start`, `app-failures` and `chat-bottom` now ask again, as `history` did.

### Less noise in the chat

`server/src/duet/quiet.ts` holds both rules; tests in `quiet-noise.test.mjs`.

- **A session that only pauses on `t3_background_wait` is not "finished".** When a session newly ends, Zeus reads its last 40 steps once (`isParked`). If the run's last work was that call with something in `matched`, there is no card, alert, toast, line in a call or change to a waiting task. The next run is told as ever. A pause that fails, or whose last words ask the user something, is still told. Work after the wait makes it a real end, because T3 keeps no record of a background command that ends during the run (seen in a real timeline), so in doubt there is a card.
- **A scheduled check-in without news says nothing.** Its prompt ends with `QUIET_RULE`: the last message must be exactly `NO_UPDATE`. Then there is no message, badge number or alert; the time of the run is kept as before. Beside other words the marker counts for nothing, and a card for approval is always shown. A scheduled check-in is no longer in the chat while it is being written. One that fails is still shown. "Run Check-In Now" is not given the rule and always answers ("I checked just now. Nothing needs you." if the model sends only the marker).
- **Routines that T3 runs** follow the same marker, in Zeus's own thread or a session of their own. After "Run now" they are always told (`askedRuns` in `state.json`, which 21.5 ignores). Zeus puts the rule into recurring check-ins it schedules from now on. **Routines made before this do not have the rule in their prompt** and go on posting until it is added. The morning brief and evening summary are not touched.

### Going back from 21.6

**The switch** (2026-12-26, 9:55 AM Central): exact commit `30306ef1`, reported as passed by the builder (1034 of 1034, WebKit 19 of 19) and by an independent session (no blockers), was built into `dist-next` and tried on port 4716 with empty data and no T3. Then Zeus was stopped while idle, the data copied, the folders renamed and Zeus started. On port 4310 health, T3, version 21.6, For you Off and no `proactive.json` were confirmed; `tailscale serve` still points there. The automatic way back was not needed. The 21.5 build is `dist-21.5`; the data is in `~/.t3/backups/zeus-pre-21.6/` (it holds the access token and push keys).

- **Back to 21.5:** stop Zeus, rename `dist` away and `dist-21.5` to `dist`, start it again. 21.5 reads everything 21.6 leaves behind, and nothing has to be restored from the backup. It ignores `askedRuns` in `state.json`, and a "dashboard" document becomes "doc" there (only the label). A recurring check-in scheduled by 21.6 has the `NO_UPDATE` rule in its prompt, so under 21.5 that word can show up in the chat.
- **If For you was ever switched:** switch it **Off before going back**. Off sends its stop to every job; 21.5 neither watches nor stops a job. `proactive.json` stays in the data folder, unread by 21.5. A file saved in Suggest comes back as Suggest when 21.6 runs again. Deleting `proactive.json` while Zeus is stopped is Off and empty.
- **Forward again to 21.6:** the same renames the other way. Nothing else is needed.

**Not proven.** For you: everything under "Still unproven on the real T3" in PROACTIVE.md. On the iPhone: four tabs in the bottom bar, the For you tab and its two-tap switch, an opened session card, Undo with a toast on screen, and pasting words with a picture. With a real model: that it keeps to `NO_UPDATE`, and does not use it when there is news.

## For you: Zeus on its own initiative (live in 21.6, where it ships Off; simulated only; Suggest is not approved)

A chief of staff that notices useful work before being asked, for the user to try and judge. Built on `zeus/better-than-duet` (`11c0f0b`) and merged with live 21.5 as 21.6 (see "New in 21.6"). The design, what the server enforces and what is not proven are in [PROACTIVE.md](./PROACTIVE.md); read that first. Five safety checks were run on it by other sessions. The third (of `ef0c33f`) said: shipping it turned Off, yes; turning on Suggest, not yet; one trial on a throwaway repository, yes, with conditions. `b651392` answers that third check. The fourth (of the merge, `89707fd`) said the same and gave four findings; `8dbfbb3` answers them, and a fifth check passed that commit (see "New in 21.6").

- **Zeus never stops a session the user owns or has taken over.** A message the user typed in a job's session (T3 records `createdBy: "user"` with `creationSource` `web` or `mobile`) makes it theirs; their answer to a request, which T3's server records as theirs too, does not: `release` in `proactive.ts`, `theirs` in the guard, which then refuses every stop for it, also on Pause and Off. New work after the end is read by who started it (`startedBy` in `proactiveGuard.ts`): the user's, lets go quietly; T3's own wake-up or the job's helpers, stopped with the mode limit; neither, **not stopped**, and the card asks once with "Stop it" and "I continued it"; while that question is open, a step or request on the list, Pause and Off still send the stop. A fork of a job's session is never read or stopped. Do not weaken any of this without a new safety check.

- **Off is the default.** A fresh install, a missing `proactive.json` and an unreadable one all give Off. While Off nothing is noticed, read or started; the only T3 calls are for jobs that already exist (their stop, a lost start, the watch after they end). Do not change the default without the user.
- **Off and Suggest only. Nothing starts without a tap.** The first version (`fda9931`) could start work by itself; the first safety check found that unsafe. On and "start these yourself" are gone from the screen and refused by the server, also in a saved file. Do not bring them back without a new safety check.
- **Switching to Suggest takes a second tap** on a warning (`ALLOW_RULES_WARNING` in `proactiveRules.ts`): a job runs as the user's own Claude, so their saved allow rules apply inside it and run without a tap, and T3's own tools may run without a tap too. The server refuses the switch without `understood: true`. A short form of the warning stays on the screen while Suggest is on.
- **What it does:** notices four things from facts the server reads itself (a finished session with a branch, red checks or a failed session, a task due or promised and not started, a session standing still), then suggests, asks or leaves alone. Only what changed after it was switched on counts. The phone shows it in a fourth tab, **For you**.
- **A tapped job is prevented first, read second.** It runs as a separate T3 session titled `Zeus · <Kind>: <title>` in `approval-required` mode, launched with the header `T3-Mode-Limit: approval-required/default` and the item's id as `clientRequestId`. In a project it gets a worktree on `zeus/auto/<kind>-<id>` based on the default branch (read from `.git` by `gitDefault.ts`) and reads the reviewed branch with `git diff`, so that branch's instructions, settings and scripts are not loaded and its tests are not run.
- **Refused, with the reason on the card:** a review of work on the default branch, of work without a branch, or of a branch whose name does not pass `safeRef` (the pattern used for `baseRef`). An unsafe name is never stored or repeated.
- **Never without the user** (`MUST_ASK` in `proactiveAudit.ts`): push, release, merge into main, delete, spend, send outside, logins and secrets, other machines, interrupting or messaging sessions. Zeus reaches T3 only through `ProactiveGuard`, which has no method that messages a session. `proactiveAudit.ts` reads each job's steps in T3's real shapes and stops the job on a match; a read outside the job's folder is at least noted. **It sees a step after T3 recorded it and cannot see inside a script; the report says so and never says "none pushed". The tap is the wall; this reading is a second look.**
- **A request waiting for the user's tap is held against the same list** (`requestSight`). On a match the job is stopped and the card says to deny the request in T3; Zeus cannot deny it. A long request is shown with its end.
- **Helpers:** T3 shows a session's helper as "idle" with no run all its life. "Idle" without a run is never taken as ended (`shownEnded`). Helpers are listed without the status filter (`listThreads({ withSubagents: true })`), are always sent the stop, and a card says "its helpers may still be running" unless T3 showed otherwise. Only a child T3 labels `subagent` is a helper; a `fork` is the user's copy and is left alone; a child with no label is left alone and said.
- **Stops:** a job is "stopped" only when T3 shows it ended; until then it is `stopping`, keeps its slot and is asked again every tick. Pause and Off send the stop to every session Zeus started, ended or not. **Every one is watched for 6 hours after it ends** (`WATCH_MS`). The watch acts only on a change since its last look; a request T3 still lists for an ended session is said once and stops nothing. The reason a job first ended with stays on its card; later events go under it (`after` in the item view). Every stop Zeus sends by itself carries the mode limit; when T3 refuses it five times the card says to stop the job in T3. A lost start is found by its request id in the first line of the session's first message, never by title.
- **A job in the file that no tap started** (data of `fda9931`) is stopped on load and never followed as a job. Only such an item (`legacy`) may be sent a stop without the mode limit, once, for its own session; never a helper, never from the watch. The live Zeus never ran that version.
- **Copied text:** the reason for a stop names the command and the rule and never carries the command's text (`cmd` in `proactiveAudit.ts`), on the card, on disk and in alerts; Zeus's own notes about a command name its program and no argument either; reasons and notes an earlier version stored are cleaned when the file is read (`cleanReason`). Elsewhere logins and tokens are hidden (`redact`) wherever a card or `proactive.json` copies session text; the look at a stalled session names tools ("a command: curl"), not command lines. Findings go to another session as a quoted block marked as unverified claims from a job, not the user's instructions.
- **Approval cards** in the chat cannot reach a job's session, also one T3 renamed: `executeApprovalAction` asks `proactive.isJob`. A job is known by Zeus's own record, a helper by T3's `subagent` label, a lost start by the first line of its first message with its request id; never by title, branch or a quoted mark. With no job on record nothing is read, so chat stop and send work as in the live version while Off. When a needed read fails, a stop still goes out and only a message is refused.
- **State:** `proactive.json` in the data folder. Deleting it returns everything to Off and empty. The snapshot carries only `proactive: { mode, paused, waiting, running, rev }`; the tab reads `GET /api/proactive`.
- **Hooks in shared files are small** and listed under "Files" in PROACTIVE.md: `service.ts`, `t3/mcpClient.ts` (also `relationshipToParent` on a session and `createdBy`, `creationSource`, `senderThreadId` on an entry), `types.ts` (the same four fields), `loopBlocks.ts`, `routes/api.ts`, `App.tsx`, `GlassNav.tsx`, `Sidebar.tsx`, `main.tsx`, `scripts/bench/zeus.mjs`. How they were merged is under "New in 21.6".
- **This computer only.** A session or project on another linked computer is never noticed, read, started in or stopped by For you.
- **Tests:** `scripts/proactive-audit.test.mjs` (the first check's 91 probes, the second check's silent forms), `scripts/proactive-attacks.test.mjs` (16 attacks), `scripts/proactive-engine.test.mjs`, `scripts/proactive-takeover.test.mjs` (the third check), `scripts/proactive-fourth.test.mjs` (the fourth check), `scripts/proactive.test.mjs`, `scripts/proactive-service.test.mjs`, `scripts/for-you.test.mjs` (a browser test; rerun it alone if it fails in a full run). `scripts/proactive-fake-t3.mjs` is their fake T3; it refuses every call a job must not make, and its helpers are idle with no run. **Its `setup()` stands for a user who has switched to Suggest; `setup({ fresh: true })` is a fresh install.**
- **To try it on a bench copy:** `npm run build`, then `node scripts/bench/zeus.mjs <folder> <port> <fakeT3Port>`. It starts Off; switch to Suggest on the screen. A session must change after that and then be quiet for 2 minutes. The bench's fake T3 gives real step shapes: a reply's `steps` take `{cmd,out}`, `{tool,input}`, `{file,diff}`, `{search}` and `{ask}` (which waits for `{"approve":{"threadId":"<id>"}}` or `{"deny":{...}}`); `{"helper":{"parentThreadId":"<id>",...}}` adds a helper (`"fork":true` makes it a copy instead), `{"userSays":{"threadId":"<id>"}}` is the user typing in a session, `{"wake":{"threadId":"<id>"}}` is T3 waking one by itself.
- **Before any release:** the one trial at the end of PROACTIVE.md, on a throwaway repository, with the user's yes and under the third check's four conditions, which are written there (user present; tap only the trial card; no real login; do not continue the job's session for six hours unless that is the test). Its list "Still unproven on the real T3" names two known ways around ask-first mode (T3 pre-approves its own tools; the user's saved Claude allow rules apply to a job). PROACTIVE.md describes a separate Claude instance for jobs that would narrow both; it was not created, and nothing in T3's or Claude's settings was changed.

## New in 21.5 (live since 2026-12-25, 6:52 PM Central, `b11caf58`; rounds 4 and 5 and four approved changes on top of 21.4, `1b53c388`; not pushed; simulated only, nothing confirmed on the iPhone, a real T3 or a real model)

`VOICE_VERSION` is `"21.5"`. The merge commit is the tip of `zeus/five-rounds`; its parents are `e08de5b` (round 5) and `1b53c388` (`main`, 21.4 live).

**Four changes the user approved**
- **"Done" on a reminder also finishes its task** (`resolveReminder` in `service.ts`), and closes other open cards of that task. The card says so. Reminders from the calendar or a note work as before, and so do "Remind me later" and "Start this".
- **Every task due today has a reminder card in the morning brief** (`isTaskToday`, `pick` in `reminderRules.ts`), also when it was mentioned earlier. At most three others come with them; overdue tasks count among those three. A task added for today after the brief has gone out is in Tasks but gets no card.
- **A question before what cannot be taken back** (`AskFirst.tsx`): deleting a routine, document, rule, memory, channel note or task, and Rotate Access Token, which says that it signs out the other devices and turns off phone alerts. If it fails, the reason is in the question.
- **The switch "Auto-approve read-only inspection" and its built-in rule are gone.** They let nothing run since the safety fix. The rule is taken out when saved data is loaded, only if it is exactly the built-in one (`isDeadRule` in `db.ts`); every rule of the user stays, also one with the same name. The saved value of the switch stays in the data, unused.

**Choices made in the merge**
- **Typed words** (`drafts.ts`, `cite.ts`, `files.ts`): 21.4's way of keeping them is the base, with its stored format, so that going back loses nothing. From rounds 4 and 5 came the kept forms (`useField`, `tryId`, now for forms only), "Fresh context" kept with the words, one quote or file leaving at a time, and the reasons a file is refused. The `unsure` field of round 5 was dropped; `back` does its work.
- **New Session** is 21.4's, plus: words typed while a launch runs stay. The other forms are round 4's.
- **Question cards** are 21.3's, with the 5 seconds to undo. Added from round 5: a closed card says whether an unconfirmed answer had arrived, may not have, or was not sent.
- **Sending to a session** (`sendOnce`): the end of the session before the first try, from round 4, together with the check of 21.2. Approvals: 21.3's explanations and computer checks, and round 4's refusal of one without a summary.
- **Speech:** what is spoken is cleaned in `spoken.ts` (round 5), between 21.4's `sayArrows` and `sayWords` (`spokenWords.ts`). The `voice.ts` copy of the cleaning is gone. 21.4's waits, Mute after a reply, "hold on" and "hang up" are untouched.
- **Names** of 21.3 (Alerts & briefs, Zeus's model, Rules, Documents, Evening summary) are kept, also in what rounds 4 and 5 added. The add-task form opens by itself when something half typed is in it.

**Tests changed on purpose:** "the read-only rule ... stays as it was saved" became "a rule for any action lets nothing run by itself" and "the built-in read-only rule goes when saved data is loaded, and every rule of the user stays"; in `speech-skip` a missing sentence is now said, not passed over in silence (round 4). No other test of 21.4 was removed.

**Checked on the merged tree** (2026-12-25, fake T3, invented data, `ZEUS_PUSH_FAKE=1`): type check and build clean, the whole suite 847 of 847. New: `ask-first`, `reminder-tasks`, `written`, `kept-forms`; they and the changed ones fail on `1b53c388` where the behaviour is new. The questions were also looked at once in a 375 px browser. Confirmed on exact commit `b11caf58` by both the builder (847 of 847, WebKit passed) and an independent session (`zeus/v21-5-check`, PASS, no blockers: 847 of 847, WebKit passed, and a full-page rehearsal of going back).

**The switch** (2026-12-25, 6:52 PM Central): `b11caf58` was built from a clean export into `dist-next` and tried on port 4715 with empty data and no T3; then Zeus was stopped while idle, the data copied, the folders renamed and Zeus started. Health, T3 and version 21.5 were confirmed on port 4310. The automatic way back was not needed.

**Going back.** The 21.4 build is `dist-21.4`; the data from just before the switch is in `~/.t3/backups/zeus-pre-21.5/`. Back to 21.4: stop Zeus, rename `dist` away and `dist-21.4` to `dist`, start it again. Tried with the real code of `1b53c388`: 21.4 data opened by the 21.5 server, a brief with five tasks due today and one Done, back to the 21.4 server, forward again. Rules, tasks, documents and memories were the same each time, 21.4 did not bring the dead rule back, and the open reminder cards still worked there. Its switch shows again and does nothing, as before. Drafts written by 21.5 are read by 21.4's `drafts.ts`; half-filled forms it does not know wait for 21.5.

**Needs the real iPhone:** the questions and their buttons in reach above the keyboard and the bottom bar; half-filled forms after iOS drops the page; the note in a call and the double-tap guard; how signs, dates and skipped sentences sound. **Needs a real model:** the words of a brief with more than three cards.

## New in 21.4 (live since 2026-12-25, 5:05 PM Central; natural calls on top of 21.3, `297e6fef`; not pushed; simulated only, no real voice, T3 or iPhone)

`VOICE_VERSION` is `"21.4"`. The merge commit is the tip of `zeus/natural-calls`; its parents are e93e9c9 (natural calls, after the second check) and ff35d872 (`main`, 21.3 live). What 21.4 adds to 21.3 is the whole of "Natural calls" below and nothing else: `git diff ff35d872 -- web/src server/src` shows seven files, 118 lines added and 23 removed.

**Checked on the merged tree** (2026-12-25, with a fake T3, invented data, `ZEUS_PUSH_FAKE=1`): `npm run typecheck` and `npm run build` clean; the whole suite 784 of 784 in 74 files (`npx tsx --test --test-concurrency=2 scripts/*.test.mjs`: 21.3's 771 and the 13 of `natural-calls.test.mjs`), run after 08:30 local; `ZEUS_BENCH_PORT=4684 node scripts/bench/webkit.mjs` all passed (42 checks of the main paths and the live stream, 102 tests in 12 files). The only change after that run is this file. Confirmed on exact commit `297e6fef` by both the builder and independent checker (`zeus/natural-calls-check-4`, PASS: 784/784 pass including clock-sensitive tests, WebKit all passed, plus 16-step mixed hold-on/hang-up/Mute-after-reply test `scripts/natural-orders.test.mjs` at `8899603` and 21.3 -> 21.4 -> 21.3 rollback). Two pre-existing 21.3 call edge cases were noted (non-blocking): returning from background after a reply ends can stick on "Opening the mic", and speaking right after "Hold on" can prepend "Hold on".

**Choices made in the merge** (2 files had conflicts; every other file merged by itself and was read afterwards)
- **`web/src/components/VoiceModeOverlay.tsx`** merged without a conflict. It is 21.3's file with five additions and the version: the `replyOver` state, its two `setReplyOver(true)` at the ends of a reply, its reset when the stage leaves "speaking", the Mute branch at the top of `handleMicToggle`, and the mic button's label. 21.2's `endTurn` ("hold on", "hang up", the mic reopened after "hold on" and a return to the app) is untouched; so is every wait.
- **`web/src/voiceAudio.ts`** (conflict in the imports only): both are kept, `tailFor` / `TAIL_SEC` for the pauses and 21.3's `pointInside` for sentence ends. `inClosingSilence()` is still false for the plain player (`route === "Native"`).
- **`scripts/lib/callPage.mjs`** (conflict): 21.3's file is taken whole. 21.3 moved the older `onACall` into `scripts/lib/onACall.mjs` with settings as its third argument; the two things this branch needs were added there: a fourth argument `before` (script that runs first, used to turn "Interrupt while speaking" off) and `window.speech` (the test supplies the voice's sound). `natural-calls.test.mjs` and `bench/natural-check.mjs` pass `{}` for the settings.
- **`service.ts`, `contextBuilder.ts`, `voice.ts`** merged by themselves: 21.3's cards, Tasks, return summary, outcome reader and command reader are as on main; this branch's part is `pumpVoiceSentences(text, whole)`, one sentence of the voice prompt, and `sayArrows` / `sayWords` in `synthesizeSpeech`.
- **Waiting rules:** `phrase.ts` and `turnPause.ts` did not change between 21.1 and 21.3, so "as in 21.1" below also means "as in 21.3", and the fixture `waits-21.1.json` still holds.

**Going live and back.** Before the switch keep the running build as `dist-21.3` and back up the data to a folder **outside** `.duet-data` via `npm run backup -- <folder outside .duet-data>` (the script refuses paths inside `.duet-data`). Back to 21.3: stop Zeus, rename `dist` away and `dist-21.3` to `dist`, start it again. 21.4 writes nothing new to the data folder (it changes only the phone's call code, the text handed to the voice and the voice prompt), so 21.3 reads everything 21.4 leaves behind.

**Not proven, needs the real iPhone** (nothing below was tried on one): the five steps and the listening list at the end of "Natural calls"; a tap on the mic button in the middle of a reply with "Interrupt while speaking" off or in the car; and from 21.2, "hold on" and "hang up" in a real call. **Needs the real model:** the new sentence in the voice prompt.

## New in 21.3 (live since 2026-12-25, 2:45 PM Central; merge of 21.2 into `zeus/new-design`; simulated only, not confirmed on real iPhone or real T3)

`VOICE_VERSION` is `"21.3"`. The merge commit is the tip of `zeus/new-design`; its parents are a97e5f8 (design branch) and 90a3f84 (`main`, 21.2 live). Nothing was pushed.

**Checked on the merged tree** (2026-12-25, with a fake T3 and invented data): `npm run typecheck` and `npm run build` clean; the whole suite 771 of 771 in 73 files (`npx tsx --test --test-concurrency=2 scripts/*.test.mjs`); `ZEUS_BENCH_PORT=4684 node scripts/bench/webkit.mjs` all passed. The only change after that run is this file. The run before it had 769 of 771: "Add a routine shows its form" failed in Chromium and in WebKit on a busy machine, see the last choice below.

**Choices made in the merge** (12 files had conflicts):
- **Settings tab:** it stays "Alerts & briefs". `scripts/icon-badge.test.mjs` from 21.1 now looks for that name.
- **A reply that ends with a question** (`service.ts`): 21.2's words and title ("finished and asks: …", "Finished, with a question: …") on the design's card with its metadata. `outcome.ts` strips that longer title too.
- **Finished and stopped sessions** (`service.ts`): the design's wording and three outcomes with the model's second reading, plus 21.2's stopped runs ("Stopped: …", no alert) and the session id in the toast. The evening summary goes through 21.2's `presentBrief` and is titled "Evening summary".
- **Which replies get a question card** (`waits.ts`): 21.2's `askedInReply`, which finds the missed questions, with the list of questions the design's card needs. When one of them ends in a question mark, lines that end in a full stop are left out of that list.
- **A typed answer** (`QuestionCard.tsx`): the design's card uses `useTypedAnswer` / `useKept`, so what was typed is kept in memory only (matching 21.2 and never written to disk, since it can be a secret) — it survives card updates/closures in the same tab, not a full page reload — and a closed card says "Your answer was not sent: …" when it never went out. The old card's copy in `DuetCardView.tsx` is gone with the old card.
- **Tasks page** (`TasksView.tsx`): the design's page, with 21.2's changes put in by hand: drafts kept per task (`draftKeys`, `EditWithoutTask`), notes on a new task, the first 8 sessions and "Show all N", a routine's time in words (`sayWhen`), the routine form brought into view, and a row in "Needs you" for a session that waits while session questions are off.
- **Right panel:** 21.2's "Waiting for you" (it counts questions with the approvals) replaces the design's "Waiting for approval".
- **Saved state** (`db.ts`): 21.2's loader with backup recovery; the design's renewal of the old welcome and channel words runs on what it returns.
- **Small ones:** the design's "Can't reach your computer…" line with 21.2's wrapping; "Tools" as the plug-in group with 21.2's "Built in" or "Not in this browser"; 21.2's removal of the "Session started" toast; `emitSnapshot()` without its old argument.
- **Tests after 08:30:** 21.2's bench writes `morningBriefEnabled: false` into every new data folder, so the lines added for that in `instant-alerts` and `together` are gone; `waiting` keeps its own.
- **21.2's tests on the new screens:** `chat-use`, `typed-kept`, `by-hand` and `late-replies` open a task's row before Edit, reach routines and sessions through their rows, and use the new names ("New session", "Toggle navigation", "Evening summary", "Add a routine"). What they prove is unchanged.
- **Found by the merge and fixed in the app:** the Tasks page went to its top one frame after a page change, which on a slow machine undid the routine form's move into view. It now happens with the page change (`useLayoutEffect` in `TasksView.tsx`).

**Going live and back.** Before the switch keep the running build as `dist-21.2` and back up the data to a folder **outside** `.duet-data` via `npm run backup -- <folder outside .duet-data>` (copies `replies` too; the script refuses paths inside `.duet-data`). Back to 21.2: stop Zeus, rename `dist` away and `dist-21.2` to `dist`, start it again. 21.2 reads data written by 21.3: card titles and bodies are what it expects and the new facts are in `metadata` and in settings it ignores (`outcomeReaderThreadId`, the command reader's id); the `replies` folder is left alone. There the cards have 21.2's look again, and the welcome and channel descriptions keep their new words.

**Not proven, needs the real T3:** the two hidden sessions (`[zeus-internal] Command reader`, `[zeus-internal] Outcome reader`): that they answer without a tool, how long they take and what each costs per approval and per finished reply. Until one answers, an approval card keeps its general sentence and a finished card stays unclear, so neither can do harm by failing.

**Not proven, needs the real iPhone:** everything in "Needs the real iPhone" of the design section below, the closed-app reply alert from 21.1, and everything under "Must not regress".

## Design branch `zeus/new-design`: five design changes (live in 21.3; simulated only, nothing confirmed on the iPhone)

Built on `zeus/next` (merged up to 7587cff, which carries `zeus/20.1-fix` ef7bffb and the fix for the cite test). One commit per change, then small follow-ups: 205c09c questions, 71f0b90 finished sessions, e33333d on return, 4fa8166 tasks, a2c3e07 wording. They are not fully independent: the return summary uses the question and finished cards, tasks and the summary share `web/src/components/cards.css`, and the wording commit touches many files. Before and after pictures at phone size are in `design-build/` (not committed).

**1. On return** (`web/src/returnSummary.ts`, `ReturnSummary.tsx`, `FeedView.tsx`). Under the New line: one sentence, the waiting questions, what stopped, one folded card of what finished. The sentence is counted from the cards after the last read message and nothing else: "In the last 5 hours, 6 sessions finished, 1 stopped, and 2 are waiting on you." A finished notice whose summary says the work was not done (`saysNotDone`) is not counted as finished. A question shown in the summary is a short row in the history below that leads back up. The history has time lines between days and after gaps of an hour. The summary goes when the New line goes.

**2. Questions** (`server/src/duet/questionParts.ts`, `QuestionCard.tsx`, `service.ts`, `routes/api.ts`). The question is the headline; several questions are asked one at a time and sent as one message. One tap on an option holds the answer for five seconds with Undo. **The hold is on the server** (`card.answer`: id, label, state, sendAt): nothing reaches the session until it ends. Closing the app or losing the connection does not stop it; a reload shows the same hold. The phone repeats a tap with the same id, so one tap is never sent twice. If Zeus restarts during the hold, the answer is marked failed and the card says nothing went out; if it restarts while sending, the card says it cannot tell and asks the user to look. A typed answer is kept in memory only, never in the saved state. Approval cards keep their explicit buttons and secret requests are handled as before. Splitting uses what `askedInReply` found (`found`); when a reply cannot be split with confidence the card shows the session's own words and one reply box. **Do not add a second detector; build on `waits.ts`.**

**3. Finished sessions** (`server/src/duet/outcome.ts`, `SessionCard.tsx`). A short card: title, the session's own first sentence, and in amber the first later sentence that reads like a caveat. Zeus never rewrites the outcome, so a failure cannot become good news. The card opens to the full reply as Markdown, read from `<data>/replies/<cardId>.md` (redacted, at most 40,000 characters, the oldest removed past 500) through `GET /api/cards/:id/reply`. Card title and body are unchanged, the new facts are in `metadata`, so the older version still reads the saved state. `npm run backup -- <folder>` (`scripts/backup.mjs`) copies the whole data folder, `replies` included; before it there was no backup code in the repository, only copies made by hand.

**4. Tasks** (`web/src/taskGroups.ts`, `TasksView.tsx`). Needs you first, then Overdue, Today, This week, Later, No date. Inside a group the earlier date leads, then importance; an important open row says "High". Dates in words. A small header with two round buttons; the add form opens from the plus. Sessions and routines are one row each at the end and open their own views.

**5. Wording** (`scripts/wording.test.mjs` holds the list). One plain name per thing: Documents, Zeus's model, Rules, Alerts & briefs, Evening summary, Send. **Not done:** the long paragraphs in Settings are not rewritten.

**Tests:** `question-cards`, `finished-cards`, `return-summary` (with a phone-size browser), `tasks-tab`, `wording`. Bench scenes with invented data: `scripts/bench/seed.mjs` (`away`, `again` for the second round, `quiet`, `one`, `plain`, `empty`), `fresh.sh`, `open.sh`, `tab.sh`, `at.sh`, `scenes.sh`. **The bench phone loses its size and theme between commands;** reload inside a held `eval`, and a picture waits for colour fades.

**Second round, after the independent check of d11e7d3** (tests `answer-flow`, `backup`, and new ones in `question-cards`, `finished-cards`, `session-runs`, `return-summary`, `tasks-tab`, `wording`):
- **Choices under a question** (`questionParts.ts`): a list under a question is its `options`, each one a button; words after it are kept as `after`. A list in which a line itself asks something is not guessed at: the card shows the session's own words and the reply box. No word from the first question on is dropped. `waits.ts` is untouched; another branch (`zeus/round3-fixes`) changes which replies get a card.
- **A lost reply is never "Not sent"** (`web/src/answerFlow.ts`, `GET /api/cards/:id/answer/:answerId`, `answerState` in `service.ts`). The phone retries the tap with the same id for 45 seconds, then stops sending and asks Zeus what became of that id until Zeus answers. Until then the card says it isn't known yet. "Not sent" is said in two places only: when Zeus said so, and when Zeus recorded a failure on the card. A tap that never arrived is sealed first, so a late copy cannot send anything afterwards. The tap's id stays in `localStorage` until that is settled, so a reload asks too.
- **Which computer:** question and session cards keep `metadata.computer`; cards saved before are read from the start of their `subtitle` (`cardComputer` in `outcome.ts`).
- **Dismiss** is back for questions read out of plain text (`wait: "reply"`), not for ones T3 asked itself.
- **Bad news is never under the green tick** (`outcome.ts`): every "n't" with either apostrophe, "no longer" unless what stopped was a fault, and clear words anywhere in the whole reply ("but" and "however" only near the outcome). Such a card is amber (`doubt` in `sessionCardWords`), is not folded, and the summary counts it as "finished with something to check". Expect more amber than misses: one too many costs an amber line.
- **A session that ended with a question** has `metadata.asks` (the question's `requestId`) on its finished card. While that question is pending the session counts as waiting, in project channels too (`askingCard` in `sessionRuns.ts`), and the summary there shows the question itself, answerable.
- **Nothing twice:** while the summary stands, the history leaves out what the summary shows (`shown`, the `line` item of `foldRuns`); stopped and doubtful sessions are full cards in the summary. Each keeps an element with `data-msg`, and what counts as read goes by the order the messages came (`lastSeenId`), not the order on screen.
- **Tasks:** `watchDay` regroups just after midnight and when the app comes back. A due time written as a moment elsewhere (`…Z`) is shown in the phone's day and time. The page runs under the top controls with the chat's `ChatFade`. The Documents and session screens have their own header under the controls and are unchanged.
- **Words the server writes:** "A session has a question" (`QUESTION_ALERT`), "finished", "Evening summary" (`EVENING_TITLE`; the page tells an evening card by `EOD` or `Evening summary`), "Check the session". Two places matched on the old words and were changed with them: the "unsure" test on an error's text in `service.ts`, and the evening label in `DuetCardView.tsx`. Saved data with the old welcome or the old channel descriptions, word for word, gets the new ones on load (`WORDS_BEFORE` in `db.ts`). **An older version shows a new evening card with the "Morning brief" label**, because it looks for a title that starts with `EOD`.

**Needs the real iPhone:** one tap and Undo with a thumb; a real connection drop during a tap; the fade over Tasks with the iOS blur; the keyboard over the reply box; the summary's place under the New line after a real absence; opening a long reply; a question alert on the lock screen (the alert code is unchanged); everything under "Must not regress".

**Third round: the "Approval needed" card says what is asked** (`server/src/duet/commandSentence.ts`, `web/src/approvalCard.ts`, test `approval-card`; simulated only):

- **What T3 gives for an approval** (read from the installed T3's code, not from a live session): one text, which is the whole command and then, on a last line of its own, the reason its provider asked (Claude Code's `decisionReason`; absent when there is none or it equals the command). There is no description by the session: T3 drops the Bash tool's description when a command exists. T3 cuts the text at the size the reader asks for and marks it `textTruncated`. Zeus asked for 600 characters and kept 300 on one line, so the reason, which comes last, was lost on every long command.
- The card now leads with one sentence, then what fixed rules found in the command ("It includes steps that delete files or data…", scripts whose contents aren't shown, a command built while it runs), then "Why it asks:" with T3's reason if it gave one, then the command folded under "Show command" (a `details`; whole, line breaks kept, scrolls inside the card), the cancel warning and the two links as before. A command T3 would not give whole says so.
- The sentence starts as "This session wants to run a command." A hidden session (`[zeus-internal] Command reader`, mode `approval-required`, a Haiku-class model on the account the chat uses, turned on in `index.ts` by `startCommandWriter`) is asked once per request for a better one. Its reply is used only if it is one sentence beginning "This session wants to" with no word about safety, approving or allowing, no code and no hidden value (`acceptSentence`), and only if the session used no tool. It is saved in the card's `metadata.says`. The card, the push and the toast never wait for it; a failure, a slow reply or a request answered meanwhile leaves the card as it was.
- The command is untrusted: it is shown as text and given to the model between two random marks, with credentials hidden first (`redactSecrets`). What it deletes, sends or hides is found by rules in code (`commandNotes`), never by the model. A last line that vouches for itself ("safe", "approved") is not taken for T3's reason.
- The chat line and the push no longer carry the command. The push says what it said. The toast inside the open app adds the sentence in `says`; its `body`, which can become a system notification, does not. The one-line row (Tasks, the return summary) uses the same sentence through `questionLine`.
- A card's `title` and `body` are what 21.1 wrote, so new cards read the same there. Cards saved by 21.1 open with the general sentence and their 300 characters under "Show command", with a line saying an older Zeus cut them.
- Not proven: the hidden session against the real T3 (that `approval-required` lets it answer, how long it takes, what it costs per approval); reading a cut approval item to its end on the real T3 (`readFullItemText` with `view: "messages"`); the reason format of providers other than Claude Code; a screen reader; the iPhone.

**Third round, after the recheck of 19c06d1: three outcomes for a finished session** (`server/src/duet/sortReply.ts`, tests `sort-reply`, `question-cards`; simulated only):

- A finished session's reply is sorted **clean**, **unclear** or **problem** (`sortReply`). Clean: every sentence says something the rules know as done, and nothing gives pause. Only these get the green tick and fold into "N sessions finished". Problem: a clear shape of failure (a count of failures, an exit code, "could not", "below the target", "mocked for now"…); amber. Unclear is everything else: a plain card of its own with the session's words, no tick and no amber. A reply with a question mark or a request to the reader is never clean, whatever `waits.ts` makes of it.
- The server sorts the whole reply when it writes the card (`metadata.sort`). A card saved before is sorted from the part it kept; a long or cut one is never called clean.
- **How good it is, measured** (`npx tsx scripts/outcome-score.mjs scripts/fixtures/endings-<set>.json --misses`; `scripts/outcome-why.mjs "<reply>"` says why). On 19c06d1, of 32 invented endings with a problem 24 were green, and of the check's 16, 15. Now: 0 of both. But on wording written after the rules and scored once, problems still came out green: 6 of 30 (second set), then, after requiring every sentence to say "done", 8 of 30 (third set). After changes made because of those two sets: 0 and 2 of 30, which is no longer a blind score. **Word rules cannot keep an unseen problem from being green** ("The query is correct and takes 40 seconds."). And they are strict enough that long, ordinary replies rarely fold: of the bench's invented multi-paragraph replies, none does. The next step that could do both is to let a model read the reply and only ever take the tick away, never grant it; not built.
- Question cards: "…rounded prices. Pick one:" over a list is a question with the list as buttons; Markdown in a choice is drawn and the session gets the bare words (`bareOption`); a question over 160 characters shows four lines and "Show all of the question"; at 320 px the four links fit one line (measured in the bench with `BENCH_WIDTH=320`).
- A finished reply the rules call clean is read once more by a small model before it may be green (`server/src/duet/outcomeCheck.ts`, `scripts/outcome-check.test.mjs`). It goes one way: the model is never asked about a reply the rules sorted as unclear or a problem, and `afterCheck` can only keep clean or take it away. The card is written as unclear with `metadata.check: "pending"`; a plain CLEAN makes it clean (`check: "done"`), PROBLEM n makes it amber with sentence n of the reply as its caveat, and anything else, no answer in 60 seconds, a tool used, a refusal or a usage limit leaves it unclear (`check: "failed"`). It is asked once, when the card is written; a card still pending after a restart stays unclear and is not asked about again. The hidden session is `[zeus-internal] Outcome reader`, its own session beside the command reader's (`settings.outcomeReaderThreadId`), same account, smallest model, tightest mode, fresh context per reply, secrets redacted, replies over 8,000 characters not sent. `index.ts` turns it on; a `DuetService` built without `startOutcomeReader()` (tests of other things) uses the rules alone. The "Session finished" toast is green only for a reply already known clean, so on the real server it is plain. Cards saved before this have no `check` and are sorted by the rules from what they kept, as before. Not proven against the real T3: time and cost per reply, and how often the real model says CLEAN to a problem. The bench's fake T3 answers the reader with CLEAN unless told otherwise (`{"verdict":...}`).
- The recheck's small ones are done (`scripts/small-ones.test.mjs`): a tap on Cancel that could not be confirmed leaves "Cancel taken" where the button was; the Connect, Sync and Disconnect buttons wrap inside their card; the Sessions sheet says Sessions, Document, What Zeus knows, Working now, Waiting for you (21.2's name, taken in the merge); the scroll-down arrow steps aside while it would lie over an answer to a question (`web/src/keepClear.ts`) and comes back once it is clear. Still old: the settings heading says "Chief of Staff brain".
- **The merge with main** is done as 21.3 (see "Prepared: 21.3"): the tab is "Alerts & briefs" and main's icon-badge test follows it.
## Rounds 1 to 3 and 21.1 together (merge of `5a6cb5e` into `zeus/round3-fixes`; simulated only; not released)

`VOICE_VERSION` is 21.2, raised for the release after the merge. Where both sides had changed one thing:

- **Alert retries** (`push.ts`): 21.1's (5 s doubling to 5 minutes until the alert is too old, 404 and 410 remove the device, written only on a change, history at sending). Added: an alert the phone confirmed is dropped, also when the provider's answer to that try was lost, and a longer `Retry-After` is waited for. The field is `retryAt`; a saved queue with the older `next` is read.
- **Sessions** (`watchSessions`): answered question cards close there, for this PC and for every linked computer, and keep what was asked.
- **Send, start, stop** happen once and on the right computer. "Did it arrive?" (`sendOnce`) reads the session where it is, so a lost answer from another computer no longer gives an error when the message is there. A start whose answer got lost still says "may have arrived"; tried again it carries the same id, and T3 starts it once. The fake T3 only shows that the id is the same.
- **Calls**: the one timer that sends (`submitIn`) goes through `endTurn`, so "hold on" and "hang up" are never sent as a message. So do the two ways a turn ends early: a tap on the circle, and coming back to the app. After "hold on" and a return to the app, the mic is opened again, because iOS had taken it.
- **Unread**: there is one count, 21.1's (`unseen` in `db.ts`). `addUnread` of the rounds is gone; `emitSnapshot` takes no argument.
- **Chat rows** (`drawRow` in `FeedView.tsx`): no Listen during a call, also on rows kept drawn. Suggestions stay under Zeus's last own message. Messages that wait for the connection show at the end, not in an old stretch.
- **Older messages**: an old card that still waits shows at its own time, also in an old stretch, and the search can open the chat at it (`near` in `history.ts` takes it from the live list).
- **A session on a slow line**: asked again only after 20 s without an answer; `moreBefore` says that earlier messages are missing.
- **Wrap-up card**: `presentBrief(msg, true)`, with `sameAs`, so it counts once.
- **Launch form**: the kept words come back with the project they were for (`new-session:project`), and so with its computer. The project on screen is saved as soon as words are typed and again at launch, also when nobody touched the menu, and cleared once the session has started. "New session in …" under a project (`explicitProjectId`) wins over the kept project, and the kept words then belong to that one; the main button and a channel's project (`defaultProjectId`) do not. Without kept words the form opens on the usual project. The account and model are not kept, so choosing another one and then reloading gives a retry a new id.

**Tests:** every test of both sides is there. Added for the combinations: four in `computers`, two in `icon-badge`, one each in `call-words`, `older-stretch` and `history`, six in `chat-use`. Two more in `call-words` for the turns that end early. The two launches in `chat-use` and these two fail on 0638091; "New session in a project wins…" fails on 17ac3bc. Changed:
- `call-words`, "a warning about the mic…": the warning now also says where the words went (rounds).
- `session-updates`, "closed app, signed encrypted request…": both sides had changed how it skips the wait; it now sets `retryAt` to 0.
- `history`, "older messages arrive above…": 21.1's expectations for a jump, because a jump now opens a stretch.
- `by-hand`, "a session: the second tap on Send…": the taps are timed in the page. On a busy PC the last one could come after the guarded second and count as Stop (seen once).
- `turn-outcome`, "a reply in a channel marks it as unread…": it reads the count that is shown now (`unseenByChat`), because the stored one is not used any more.
- `scripts/bench/webkitPaths.mjs`, "a document: open, change, save": asks for the document itself, because the snapshot lists documents without their text (rounds).
- `scripts/lib/callPage.mjs` holds the rounds' pretend phone, and 21.1's `onACall` is in `scripts/lib/onACall.mjs`. Added since: `run(code, { reload: true })` keeps what the phone had saved, `onACall` takes settings, and `window.away` puts its app in the background.
- **The time of day**: from 08:30 to 11:30 the made-up Zeus of some tests sent its own morning brief, so one test each in `waiting`, `instant-alerts` and `together` failed then (`waiting` and `instant-alerts` also on 0638091, where they were tried). `scripts/bench/zeus.mjs` now starts a new folder with the brief off, and so do the tests and benches that fill the folder themselves.
- `webkitPaths`, "a growing reply keeps its end in view": failed now and then, because the reply to the check before it could come while no page was open, and the chat then opens at New line, by design. It now goes to the end first.

**Checked:** type check, build, the full suite (664 of 664, two files at a time, connections off this PC blocked and logged; none was tried) and `node scripts/bench/webkit.mjs` (all passed; WebKit on Windows, not iOS). In one earlier full run "in another chat nothing else takes the mic…" in `call-hold` hung until its time limit. The cause was not found; 14 runs of that file alone and the later full runs passed it. `app-failures`, "nothing typed is lost…", fails now and then (about 1 in 12 alone, once in the full run before the last): it asks the page something while it still loads ("Execution context was destroyed"). Not changed; `onACall` shows how to wait for the page. Two WebKit benches at once on the same ports stop each other's Zeus: give each its own `ZEUS_BENCH_PORT`.

**Only the real things can show:** the iPhone (calls, alerts, the icon), a real T3, a real second computer, and a real push provider.

## Fixes after the check of round 2 (on `zeus/round3-fixes`, from cc651c2; simulated only; not released)

An independent check of 038ebcf found these. The version number is unchanged.

**Questions** (`waits.ts`, rules rewritten)
- A question gets a card unless a rule says plainly that it is not for the user: quoted, settled by the next words, an extra on offer, an explainer, a report's own (20.1), or part of a letter, survey or list written for others (`passedOn`). Labels (question, decision, need) and work that is blocked or waiting always pass.
- Requests without a question mark count too: `NEEDS`, `STILL`, `CANNOT`, `ON_YOU`, `YOURS`, `INSTRUCTION`, `ASKING_LABEL`. Once one question counts, all are shown (8 at most). "Your call." brings the sentence before it. A request for a password or code links to T3 also without a question mark.
- Missed / false cards:

| Replies | ef7bffb | cc651c2 | now |
|---|---|---|---|
| Checker's (68 real, 26 not) | 43 / 3 | 37 / 1 | 0 / 0 |
| Builder's (40, 20) | 22 / 10 | 0 / 2 | 0 / 1 |
| Own, written before the change (35, 32) | 21 / 4 | 18 / 2 | 0 / 0 |
| Checker's 33 targeted | 13 | 29 | 0 |

- **These zeros are not what new wording gives:** the rules were changed with the sets in view. Five more sets, each scored before anything was changed for it, missed 7 of 30, 5 of 25, 3 of 20, 7 of 25 and 7 of 20 (29 of 120; ef7bffb 88, cc651c2 83), with 6 false cards in 80. Expect roughly one in four unusual wordings to be missed still, mostly requests without a question mark. All sets are in `scripts/fixtures/replies-*.mjs`.

**Dates** (`dueDate.ts`, `dayWithoutYear`): a date without a year has passed only when it is at most 3 calendar months back (three months before May 31 is the last day of February). Otherwise it is the next one ahead. On Jan 3, "Dec 28" and "Oct 10" are last year's and "Aug 1" is this coming August. "Feb 29" is the next real one, even if that is years away. Decided by the coordinator. "last August" and "next March" stay as written. Saved dates stay as they are, also when only repeated. "Today" goes by the computer's time zone, not the phone's.

**Sending without a connection** (`outbox.ts`): Send stays on. Messages of one chat go one after another, other chats have their own line. When one fails, those behind it are not sent; all come back in the box in order. All of them outlive a reload (`sending` in `drafts.ts`, see the next section). A T3 session's own message box still sends one at a time.

**Smaller:** a stop of the user's own is remembered over a restart (`watch.stopped`); a launch keeps its repeat id when the form is closed or the app reloaded; tests cannot open a line to the voice service.

**Checked:** type check, build and the full suite (527 of 527, two files at a time) with connections off this PC blocked and logged; none was tried. The new tests fail on cc651c2.

**Left:** a list for others that is not named as a survey, quiz, FAQ or the like still gets a card (riddles, a checklist), as do a research report's open questions. After a reload the launch form has its words, but project and model are back at their defaults; launched with others, it counts as a new launch.

## Fixes after the check of bb1d585 (on `zeus/round3-fixes`; simulated only; not released)

Tests: `scripts/sent-once.test.mjs`. Each of its three tests fails on bb1d585.

- **A chat message that arrived although it was called "not sent"** leaves the box, with its quotes, files and the error, as soon as the chat shows it, also without a reload (`unsure` in `drafts.ts`, saved as `back`). Sent again before that, unchanged, it keeps its id (`triedBefore` in `cite.ts`), so Zeus takes it once. If something was added to it, Zeus is asked first what arrived. Words from a call do the same. Words changed in the middle are the user's own and stay.
- **A message to a T3 session keeps its id over a reload.** Not kept over a reload: the choice of a fresh session.
- **Going back to 21.0 keeps every word.** `sending` is one text again, which 21.0 reads; the list is in `line` and counts only while both say the same. Forward again nothing doubles. Tested with 21.0's real `drafts.ts` (`scripts/fixtures/drafts-21.0.ts`), and once by hand with the whole 21.0 page. **21.0 cannot show photos and files that wait in a box; they are not lost** and are there again in the newer version. In 21.0 a message goes without them.
- **What is said goes one after another, also from one call to the next** (`afterTheLast` in `VoiceModeOverlay.tsx`). If the last words of an ended call hang on a dead line, the first ones of the next call wait for them. A reload during a call still drops words that were on their way.

**Checked:** type check, build and the full suite (539 of 539, two files at a time) with connections off this PC blocked and logged; none was tried. Not seen on an iPhone.

## Round 5 of five (live in 21.5; simulated only)

As written on `e08de5b`, before the merge. Where 21.2 to 21.4 had solved the same thing, 21.5 has one of the two: see "Choices made in the merge" above. `markUnsure`, `maybeArrived` and `closeArrived` are names from before it.

Three testers once more: messages and approvals, calls, the rest of the app. Every round found faults, this one too, so none of the five was clean. Most of the worst ones need a lost answer or a restart at a bad moment.

**Sent and allowed once** (`service.ts`, `web/src/drafts.ts`, `cite.ts`)
- Words, quotes and files that came back into the box although they had arrived are known after a reload too (`unsure` in the draft on disk), so they leave the box and do not go twice. Only what arrived leaves: a quote cited later stays. "Fresh context" is kept with the words (`freshKey`).
- Another answer given after a first one that had arrived unconfirmed is not taken for it. The card says the first is in the session and shows the new one as not sent (`closeArrived`, `metadata.other`). No answer is kept on the card.
- A form sent again after a restart is not carried out twice (`formsSent`). A changed form is a new one (`useField`).
- An end-of-day wrap-up asked for just before a restart is made after it (`eodAskedAt`). A brief that ends after a restart has its reminder cards (`settleTurn` makes the plan again).
- Where nobody knows whether something worked, the app says that: an automatic action T3 did not confirm, Allow once or a session message without an answer, and a reaction, which is asked for again first (`saveOnce` in `reactions.ts`).

**Speech and calls** (`spoken.ts`, `voiceAudio.ts`, `VoiceModeOverlay.tsx`)
- Text like `a < b` or `<name>` no longer swallows what follows it, and menus, arrows and ticked boxes are spoken as words. A sentence skipped in the middle of a reply is said to be missing.
- A cough does not close the mic for good. A double tap counts once per button. The note in a call can be closed and does not cover the buttons under it.

**Forms, documents, cards**
- New Session, New Channel, Make, rules and memories keep what is typed; all but New Session keep choices too. A session whose start got no answer is started again under the same id, so once. A lost edit keeps its document type, and is also offered when the document was deleted. Making a document does not pull the user out of another screen.
- Signing out also stops a message still being tried. Long words wrap in cards. Documents and memories broken by earlier versions are repaired when read (`readable`, `inWords` in `db.ts`).

**Checked:** type check, build and the full suite (566 of 566) on this code. One more test, for New Session, was added after that run and passes with its own file. New tests, failing on the code of round 4: additions to `once`, `typed-kept`, `kept-forms`, `late-replies`, `reactions`, `written`, `call-hold`, `speech-clean` and `speech-skip`.

**Without a test:** the header at 320 px, where the call note sits on each screen, and a quote without words while it waits for the connection.

**Left:** half-typed answers to a question are lost on a reload; inline lists ("1. Milk 2. Bread") are split at the number when spoken; ending a call from Tasks puts unsent words in the chat box without saying so. (The two about reminders are solved in 21.5.)

## Round 4 of five (live in 21.5; simulated only)

Three testers again: messages and approvals, calls, the rest of the app. Four of the worst were new in round 3.

**Sent and allowed once** (`service.ts`)
- A photo sent to a session with the same words as an earlier one was taken for that one and lost. Zeus now writes down where the session ended before the first try (`fileSends`) and looks only after that. This also covers files without words.
- A yes to something only the model can do settles its card at once and is told once, also after a restart. An automatic action that failed stays open, with the reason, so it can be allowed again.
- An answer T3 took without confirming is looked up (`closeMovedOn`, `metadata.unsure`, `metadata.arrived`); the card no longer calls it unsent. A choice that lost to another phone is named.
- A brief finished just before a restart is not written again.
- Forms (task, memory, rule, document, schedule) carry a `formId` and are carried out once (`once`).

**Typed words** (`web/src/drafts.ts`, `cite.ts`)
- A message keeps its id until it is settled, also over a reopened screen or a reload (`tryId`). Words that came back although the message had arrived leave the box again (`dropArrivedDraft`), in chats and sessions.
- Half-filled task, schedule, rule and memory forms are kept. Words too long are refused, not cut. More than 8 files, and why a file was refused, are said.
- A document deleted elsewhere is not swapped for another one; an unsaved edit of it can become a new document (`LostEdit.tsx`). A document that takes long to write does not pull the user back into Make.

**What a model writes** (`processStructuredOutputs`): lists in memory and approval blocks work, odd types cannot break the app, and a time already over is refused. Pictures in documents Zeus writes are copied like those in replies. If drawing the app fails there is a message and a button (`Broken.tsx`).

**Calls**
- A reply whose end could not be voiced says so. The note under the small call bar has its own ground. A double tap counts once on the circle and the mic button. Noise holds a message once, not again and again.
- Speech does not stop at "Sept.", "J." or "December 24, 2026", and says "less than", "more than", "to" and "times" for signs.

**Checked:** type check, build and the full suite (544 of 544) on this code. New tests, failing on the code before: `written`, `kept-forms`, and additions to `once`, `typed-kept`, `call-hold`. Two older tests were changed on purpose: a missing end of a spoken reply is now said (`speech-skip`), and a picture from another site in a document shows words, since the page never could load it (`document-sheet`).

**Without a test:** wrapping of long names and buttons at 320 px, and pictures in documents Zeus writes.

## Round 3 of five (on `zeus/five-rounds`; simulated only; not released)

Three testers, on messages, calls and the rest of the app.

**Sent and allowed once** (`service.ts`)
- What goes to a session has an id from the phone (`id`, `again` in `POST /t3/threads/:id/send`; `sendOnce`). After a lost answer Zeus looks in the thread before it says "not sent" or sends again. T3 takes no id with files, so there the words decide; a file without words can still go twice.
- Approval cards keep their id over a restart, and T3 gets `zeus-<card>` as the request id. `metadata.tried` is on disk before the action runs. Allowed again, Zeus looks first. An automatic action cut off by a crash comes back as a card that says so.
- A schedule without a task or a readable time makes no card, and the chat says why; it used to run hourly with an empty task. Cards and rows say when it runs (`schedules.ts`, `sayWhen`). A yes to a kind of action Zeus cannot do by itself goes to the model.
- A brief asked for just before a restart is made after it (`briefAskedAt`). An end-of-day wrap-up gets its card after a restart too.
- A thumb while T3 is away or Zeus is busy is not kept for later: it says so and can be tapped again.

**Files and typed words** (`web/src/files.ts`, `drafts.ts`)
- One place holds the files of every message box, also over a reload. A failed upload is tried again at Send; if it fails again nothing is sent. When T3 is away a chat message waits together with its files.
- One slow message no longer blocks Send in other chats. An answer typed on a question that was answered elsewhere stays on the card, or goes to the session's box.
- Saving a document over a text not begun from always keeps that text as a version (`began`). Task fields are also compared on the server (`was`). An edit whose task was deleted meanwhile can be added again.

**Calls** (`VoiceModeOverlay.tsx`)
- A send belongs to its call: one that fails later no longer mutes the next call. Cancel works at once. Mute and the sound tests put unsent words in the message box.
- When the voice cannot be made the call says so until the user speaks. One sentence has 12 s per try. The small bar on other screens shows errors.
- The sound of a voice holds the message for 0.9 s so the words can follow. The longer pause after talking over Zeus also holds after a breath.
- A tap on the circle within 0.5 s of the last does not close the mic. Typing as an update begins is sent, and the update waits.
- During a call other chats have no Listen and no dictation button. The waiting photo goes along from every screen.
- Speech does not pause inside "20.1", "9 a.m.", "app.tsx" or "1." (`sentences.ts`). Code after "Run this:" is mentioned.

**App:** long words in memories wrap; "Launch" says why it is grey; the session list shows 8 and "Show all"; Plugins no longer says "Connected" for things that are only possible.

**Checked:** type check, build and the full suite (517 of 517) on this code. The new tests fail on the code before it (`once`, `call-hold`, `typed-kept`, and additions to `late-replies` and `by-hand`).

**Left**
- HTML documents cannot run scripts: the page's `script-src 'self'` counts inside the frame. Allowing it loosens a security header, so it is for the user.
- Settings: "Auto-approve read-only inspection" does nothing since the safety fix. Remove it? Also for the user: undo or a question for deleting schedules, documents, rules and memories, and before "Rotate Access Token". (All solved in 21.5.)
- Without a test: the longer pause after talking over, the Plugins words, the quotes on a message that waits for the connection.

## Round 2 of five (on `zeus/five-rounds`, after 20.1; simulated only; not released)

**Saved data** (`store/db.ts`)
- A save is on the disk (fsync) before it replaces the old file. `state.json.bak` is the last good copy, made from a file that could be read. A damaged or missing `state.json` is set aside, the copy is used, and Zeus says so in the chat.

**Alerts, approvals, questions**
- An alert is tried again by itself, not only when the next one comes (since the merge with 21.1 with its waits). "Always allow" saves its rule only after the action worked.
- Questions without a label or a question mark ("Say yes and I'll begin", "It ships once you approve") get a card; those in a letter, a survey or a list written for others do not (`STEP`, `STATED`, `LOOKS`, `SETTLED`, `elsewhere` in `waits.ts`). When unclear, still show the card.
- A closed question keeps what was asked. The answer is still never stored. The right panel counts questions with the approvals ("Waiting for you").
- A session the user stops from Zeus is reported calmly, without an alert (`stoppedHere`). A project's own channel says when its session asks something.
- Reminder cards nobody needs to answer close by themselves, hourly (`Reminders.settledCards`): raised again under the same key, task done, entry gone, long past. Approvals and questions are never closed like that.
- "Start this" shows words in the chat; T3 gets the details with their warning (`told` on the message).

**Loading**
- Documents travel only when opened: the state has their titles, `GET /api/artifacts/:id` the text (`documentText.ts`). **An old app page that is still open after the update shows documents without text until it is fully closed and opened again.**
- A state that did not change is not sent. Each state carries `made: {run, n}`, and the app ignores one older than what it shows.
- The first message after a restart reads only the end of the chief's thread (`readTail`). Reading long sessions from the end exists on `zeus/all-computers` (`readEnd`, 8c7cbc1) and was not built again here.

**Messages**
- Sent without a connection: it stays in the chat as "Waiting for the connection" for about a minute, goes out as soon as the phone is online, and else comes back in the box. Calls still give up after about 9 s.
- Words that Zeus had taken just before the page closed do not come back in the box (`dropArrived`, by `clientId`). Sessions do not have this.
- The New Session and Make forms and a task being edited outlive a reload. A task field changed meanwhile by Zeus is shown before it is written over.
- A brief that ends after a restart gets its card and its copy in #morning-brief (`presentBrief`).

**Checked:** type check, build and the full suite (485 of 485) on this code. Every fix has a test that fails on the code before it, except the notice over an open session and the text on a slow start.

**Left**
- Words just before a code block can end up in the document when the document before them was closed without a blank line ("Run this" and a fence). The text alone does not say which is meant.
- A hard kill within 0.4 s of a small change; a cancelled call turn leaves its words without a note; older session messages take the new model's name; Copy and Cite drop list numbers; a half-typed answer on a question card is not kept over a reload (it could be a secret).
- For the user to decide: a sign that Zeus is away while the app is open.

## New in 21.1 (prepared, not released; simulated only, never seen on an iPhone)

21.1 is 21.0 with the number on the app's icon and the alert for a reply (next section, checked twice by an independent session), and these follow-ups from the second check. `VOICE_VERSION` is 21.1.

- **Somebody has to be there.** A page counts as showing a chat, and as reading it, only if it had a touch, a key, a wheel turn, a real movement of the pointer or a return to the app in the last 5 minutes (`web/src/presence.ts`, used by `useViewing` in `badge.ts` and by the read report in `newLine.ts`). A computer left open on the chat no longer keeps the phone from being told and no longer marks replies as read: within its next 20 s report the page says it shows the chat to nobody, and the waiting alert goes out. On the first sign of the user, what is on screen counts as read at once and the page says again what it shows. Scroll events do not count, because the chat scrolls by itself when a reply comes; nor does the page moving under a still pointer. A call counts as being there throughout (`holdPresent` in `App.tsx`), and nothing in the call's own code changed. For someone who is there the New line is as in 19.1: `new-line.test.mjs` passes unchanged.
- **A lock that fails does not leave the number stuck.** The worker and the page give `navigator.locks` 4 s (`LOCK_WAIT_MS` in `push-worker.js` and `badge.ts`). If the request is refused or not granted by then, it is called off and the step is done once without the lock. A lock granted late does nothing more.
- **`state.json` is written for alerts only when the queue changed** (`queueMark` in `push.ts`): which alerts wait, for whom, whether they wait for a reader, and how many tries they had. A check that changes nothing writes nothing. Before a send, what waits is on disk.
- **A device's history holds what was sent, or given up for a reason.** A line is written when the provider took the alert, or when it was dropped as expired, turned off, answered or refused. An alert that was read before it went out leaves no line, so reply alerts read on the computer no longer push real alerts out of the 20 lines. "Send test" reports its own line (`status(endpoint, id)`), also when another alert went out to the device meanwhile.
- **With the internet or the provider out, an alert is tried until it is too old** (its own expiry, one hour for most), not five times. Waits double from 5 s up to 5 minutes (`retryMs`, `retryMaxMs`) and the time of the next try is kept in the queue, also across a restart. No code, 429 and 5xx are waited out. 404 and 410 remove the device at once, with everything waiting for it. Any other refusal is final and gets a history line. An alert leaves the queue the moment the provider takes it, so it is not sent twice. Not prevented: if a try timed out here but did reach the provider, the next try is a second copy, unless the phone has confirmed the first by then; it has the same `tag`, so the phone shows one.
- **A very short session that begins while a check is under way is announced** (an older bug, also in 21.0; it made `instant-alerts.test.mjs` fail now and then). Zeus took the time of a check after it had the list of sessions, so a session made in between was older than "the last check" and never told. The time is now taken before the list is asked for (`listingAt` in `service.ts`). Only this computer's sessions use it; linked computers go by their own clocks as before. The checker's loop: 0 never told in 44 rounds, and 0 in 44 with a wait for Zeus's first check. The test waits for that first check, because a session from before Zeus ever looked is old on purpose. Nothing old is announced after a restart (same test, two restarts, one with a slow T3).
- **Tests never reach a real push provider.** With `ZEUS_PUSH_FAKE=1`, or inside `node --test` (`NODE_TEST_CONTEXT`), `push.ts` uses a sender that sends nothing. `realZeus.mjs` and `bench/zeus.mjs` set it for the servers they start. Before, a server started on saved data with a waiting alert could try `web.push.apple.com`. **Never set `ZEUS_PUSH_FAKE` for the live Zeus.**
- **Left as it is (the checker's point E):** a reply that arrives in the first seconds after a restart. Nothing was changed for it.
- Tests: six new ones in `icon-badge.test.mjs` (one drives the real app in a desktop browser through `scripts/lib/lab.mjs`, which runs the real service and API in the test's own process so a reply can arrive at a chosen moment), one in `instant-alerts.test.mjs`. Each fails on `f536dd3`.
- **Way back to 21.0.** Before the switch, keep the live `dist` as `dist-21.0` and copy `.duet-data` to `.duet-data/backups/<date>-pre-21.1/`. Back: stop Zeus, rename `dist` away and `dist-21.0` to `dist`, start it again, and fully close and reopen the app on the phone. 21.0 opens data saved by 21.1, and 21.1 opens it again afterwards (tried with made-up data on the 21.0 code, `a3cff9d`). At the switch back, alerts that were waiting go out once at once, because 21.0 does not wait for a reader. 21.0 never sets the icon's number, so the phone keeps the last one; turning Badges off for Zeus in the iPhone's notification settings should remove it (not tried).
- **Only the iPhone can show:** everything in the list at the end of the next section, and that the page and the worker share locks in Safari.

## The number on the app's icon (in 21.1; simulated only, never seen on an iPhone)

- **What counts:** finished messages from Zeus, in any chat, after the last one the user had on screen (`lastReadMessageId`). Not the user's own, not a reply still being written or awaited (`streaming`, `late`), not one spoken in a call, not internal session notices. A message with a card is one. Only messages after `state.badge.since` (set the first time this version runs) count.
- **One place:** `DuetStore.badge()` in `server/src/store/db.ts` gives `{ count, rev }`. `rev` grows each time the count changes and is kept across restarts. It goes out in the snapshot (`badge`) and with every alert (`badge`, `badgeRev` in `push.ts`, read at the moment of sending).
- **The phone never adds.** `web/public/push-worker.js` and `web/src/badge.ts` set the number given, clear at zero, and ignore one with a smaller `rev` than the newest seen (kept in the `zeus-badge` cache, shared by both). The alert is shown whatever becomes of the number. No support, no number, or a refusal: nothing happens.
- **One step.** Looking up the newest `rev`, comparing, keeping the new one and setting the icon happen under one lock (`navigator.locks`, name `zeus-badge`) shared by the worker and the page, so two alerts at once, or an alert and the open app, cannot cross. A lock that is refused or not granted within 4 s is done without (21.1). Without locks each side still takes turns with itself; a page and a worker could then still cross, but every browser that has icon numbers has locks.
- **"Alert me when Zeus replies"** (`notifyOnReply`, on unless turned off; Settings, with the other alert switches): one alert, "New reply / Open Zeus to read it.", for each finished chat reply, only to devices with alerts on. This replaces "chat replies send no phone alert" below. There are no quiet hours or mute in Zeus; the switch for all alerts is respected.
- **While a device shows the chat, the alert waits** (`SessionPush.watchedUntil`; pages say what they show at `/api/viewing` every 20 s and count for 45 s; since 21.1 only while somebody is at that page, see "New in 21.1"). Read in the meantime, it is dropped. When nobody shows the chat any more, as with a phone that was put away without saying so, it goes out, once, by a timer of its own. A device that keeps showing the chat keeps it waiting, for an hour at most, after which it is dropped. A waiting alert is in `state.push.queue` (`held`) and survives a restart; after one, whoever was watching has 25 s (`graceMs`) to say so again.
- **A slow reply** is announced after it has been put in its finished place, so having read something newer than its "still working" note does not hide it.
- **Also announced, without their words:** a message that could not be sent ("Not sent", under the reply switch) and a usage warning ("Usage warning", no switch of its own). Each goes out once and follows the same waiting rule.
- **Counted but quiet on purpose:** a notice whose own alert switch the user turned off (session finished, session failed, questions) sends nothing and still counts as unread. So does the note a restart leaves on a reply it cut off.
- **One event in several chats is one.** A session or pull request notice in the main chat, the project's chat and `pr-watch`, and a brief in the main chat and `morning-brief`, share `sameAs`. The icon counts it once, and once any copy was on screen none of them counts. Each chat that shows an unseen one has a dot, so the dots can add up to more than the icon; there is never a number without a dot or a dot without a number. Copies from before this version have no `sameAs` and count each.
- **The dots in the menu say the same.** The snapshot's `unreadCount` per chat is now this count for that chat (`unseenByChat`), from the same place as the icon's number. The stored `unreadCount` and `markChannelRead` are no longer what is shown. A dot stays until the messages were really on screen, not just until the chat is chosen.
- **A tap on a reply's alert opens its chat.** The alert carries the chat's id (never its name, and not in the words shown). The worker starts the app at `/?channel=<id>` and tells any open page (`zeusOpenChat`); `App.tsx` goes there, or to the main chat when it does not exist.
- **Not fully prevented:** a number is right as of sending. If the computer reads after the last alert, the phone's icon stays too high until the app is opened or the next alert comes. If iOS empties the `zeus-badge` cache, one late alert could bring an old number back until then.
- A late reply that takes the place of a message the user had seen is unseen again (`unsee`), and the open page says again what is on screen (`newLine.ts`).
- Tests: `scripts/icon-badge.test.mjs` (also the real app in a desktop browser with a pretend icon), `late-replies.test.mjs` (reply alerts through the real reply path, a slow reply, a failed send), `usage.test.mjs` (the warning's alert).
- **Only the iPhone can show:** that the icon shows the number at all, that it changes with the app closed when an alert arrives, that it goes away on reading, and that a tap on a reply's alert brings the app forward in the right chat, both closed and already open.
- **Accepted as they are, for the checker:**
  1. "Devices that already have alerts on" is the existing rule: registered devices, while the switch for all alerts is on. There is no reply switch per device.
  2. Every open page with somebody at it tells Zeus which chat it shows, every 20 s while visible, also in browsers without icon numbers. Turning the reply switch off stops it; a usage warning then goes out without waiting.
  3. A phone still running the old cached app does not say which chat it shows, so it gets a reply alert even with that chat open, until the app is fully closed and reopened. Its old worker also opens the main chat on a tap.
  4. Replies spoken in a call never count, also one that arrives after the call ended.
  5. A reply placed above messages already read (it finished before they were written) counts as seen.
  6. A late reply that replaces a placeholder the user had seen counts as unseen again, and the "New" line can appear above it on reopening. Old cached apps keep it counted until a newer message is seen.

## Candidate `zeus/next`: 20.1, every linked computer and instant alerts together (not released; simulated only)

One build of three finished branches, for one release after 20.1. Each merge is its own commit, so one can still be dropped: 591d467 (20.1, `73656fa`), b7814b7 (20.1's last three fixes, `ef7bffb`), 4a2bfe8 (`zeus/all-computers`, `8c7cbc1`), 09fa8a0 (`zeus/instant-alerts`, `70ea7a4`). It also holds `zeus/better-than-duet`, on which this branch was built. Fixes come after the merges; 122a333 and 4427ccc need all three.

**What the merge broke, now fixed** (tests in `computers.test.mjs` and `together.test.mjs`):
- **Short sessions on another computer were never told.** All computers shared one "newest seen" time. Each other computer now has its own, by its own clock, in `state.watch.computers`; an empty one means it had no sessions yet, so every later one is new. It is dropped once a link was gone for more than 10 minutes. **Do not compare times of two computers.** This PC's `watch.at` is only moved by this PC.
- **Notices did not say which computer.** The words, the phone alert, search results and folded rows now do, for other computers only.
- **A long session on a newer T3, read through an older one here, opened at the wrong end.** The T3 here removes the field that tells where the page starts and refuses a start of -1. `wholePage` then reads again from item 0. If the very first item is missing, the session says earlier messages are not shown.
- **Menu:** a long project name hid the computer. The project name is shortened first.

**Fixed after an independent review of e3e79e5**
- **A question on another computer survives its link being removed and made again**, also a link that is missing from T3's list for a moment. `removed` sets the card aside (`metadata.unlinked` holds its words), `takeUpAgain` opens it at the first look after the link is back, and the usual checks close it if it was answered. Told again only if the link was gone for more than 10 minutes or the first alert had not gone out. A card set aside stays in the live list for up to 30 days.
- **Opening a very old message** (search results and tapped quotes) loads a page on each side of it (`GET /channels/:id/older?around=` and `?after=`), not everything in between. `stretch` in `olderMessages.ts` is that part of the chat; it grows both ways and becomes the normal list when it reaches the live messages. While it is open the end of the list is **not** the newest message (`elsewhereRef`): nothing follows it, and the arrow stays. Sending and the arrow go through `toNewest`.
- **A jump that loses the connection** says so and offers "Try again" (`lostJump` in `FeedView.tsx`); a request that hangs counts as lost after 12 s. `find` throws when Zeus could not be asked and returns false only for a message that is gone.
- **Ids that start with `pc~` are Zeus's own.** A session or project that a T3 lists under such an id is left out, and an id that names two computers is refused. **Never give a listed id through unchecked.**
- **Computer names** go through `plainName` where T3's list is read: one line, 40 characters, no Markdown.
- **Same project or session id on two computers:** if a card from the model does not say which, nothing starts and the reply asks. `environmentId: "here"` means this PC. T3 tools that the model calls directly are not covered; there it has only the instructions.
- **Search runs in steps of about 8 ms** (`searchSteps`), newest first, and stops when the page no longer waits. With 60,000 messages a hard search still takes up to 0.9 s, but holds nothing up. Reading the history file for the first time does: 0.04 s with 12,000, 0.2 s with 60,000. After that, new messages are added to what was read.
- **Folding:** only cards titled "Finished: …". One whose summary says plainly that the work was not done (`saysNotDone`) keeps its own card. It knows clear English phrases only.
- **A T3 event during a slow refresh** made Zeus check every 0.1 s until it ended. Now one check follows.
- Two suspicions did not hold: a mic warning is never hidden behind the live words (test in `call-words`), and T3 numbers a session's items without gaps.

**With 20.1's last fixes (`ef7bffb`)**
- Merged without conflicts; its gzip live stream, question detection and rule matching are unchanged.
- **Which computer comes before the rules:** a card whose project or session is on two computers is refused before `ruleFor` looks at it, so an "Always allow" rule can't start work in the wrong place. A rule holds for every computer.
- The loading times below were measured with the brotli stream. See "New in 20.1" for what gzip costs.

**Measured**
- What Zeus is sent with 78 open tasks and 80 sessions, then 80 more on a laptop: chat 15,659 to 18,550 characters, a call 11,020 to 12,725. An unchanged next turn adds nothing. A laptop going away costs 4,824 (chat) or 2,278 (call) once.
- Loading, `scripts/bench/load.mjs`, 7 rounds, middle value, chat on screen. The spread between two runs of one build is as large as the differences, so read it as "no slower", not as faster:

| | 20.1 (two runs) | this (two runs) | this, 80 more sessions on a laptop |
|---|---|---|---|
| First open, good 4G | 1683, 1231 ms | 1308, 1256 ms | 1067 ms |
| Later open, good 4G | 1386, 933 ms | 986, 836 ms | 776 ms |
| First open, weak 4G | 2498, 2054 ms | 2451, 2172 ms | 2058 ms |
| Later open, weak 4G | 1630, 1328 ms | 1395, 1318 ms | 1324 ms |

  Measured before the fixes after the review. The program is 5 KB larger. The second typeface is no longer fetched at the start in that test, because folded cards don't show the line that uses it.
- Saved data: a 20.0 folder opens here, and one from here opens in 20.1, with messages, tasks, channels, documents and settings unchanged.

**Found, not fixed**
- **Going back to 20.1 with a computer linked:** 20.1 can't open that computer's sessions ("Thread not found"). A question card from there may also close, and then stays closed here although the session still waits: 20.1 closes it if T3 answers "no questions" for a session it doesn't know. If T3 refuses instead, the card is kept (both tried with the fake T3; which one the real T3 does is not known). The question can still be answered in T3.
- **`VOICE_VERSION` is 21.0** in that build, and 21.1 on `zeus/icon-badge` (see "New in 21.1").
- Events come only from the T3 on this PC. Alerts from another computer still wait for the regular look, about every 8 s.

**Not proven:** the iPhone; a real link, with Zeus's own sign-in and with two T3 versions (the rules above were read in T3's code and copied into the fake T3); the real T3 update.

## Natural calls (in prepared 21.4; branch `zeus/natural-calls`; simulated only, no real voice or iPhone)

**The rule, set by the user after the independent check: never cut people off more than 21.1 does. Speed only where the sentence is clearly finished. Faster settings are the user's choice, later.**

The first try (4e12008) sent whole questions and short answers sooner. The check found it cut people off more: 77 of 136 two-part sentences, against 42. So **when Zeus sends your words is exactly as in 21.1 again**: `web/src/phrase.ts` and `web/src/turnPause.ts` are the same files as on main, and nothing in `VoiceModeOverlay.tsx` changes a wait. What is left makes the reply sound better; it does not make Zeus answer sooner.

**What this branch changes**
- **Pauses inside a reply fit the words.** `web/src/speechRhythm.ts`: 0.14 s at a comma, 0.22 s after one or two words, 0.37 s after a sentence or a question, in place of about 0.53 s after every piece. `prepareSpeechBuffer` takes the tail as its third argument; with one, the silence in front of the piece is cut to 0.02 s. No pause is longer than before. **A piece with nothing queued behind it keeps the old 0.35 s** (`tailFor(text, more)`), so the end of a reply, and the mic after it, are timed as in 21.1 whether the end mark comes early or late. Only the live reply path (`runStreamConsumer`) uses it; Listen, notices and the native player are untouched.
- **A one-sentence reply is not cut at its comma.** A message T3 has finished is split at sentence ends only (`pumpVoiceSentences(text, whole)` and the final flush in `service.ts`).
- **Shorthand is said in words**, and capitals are respected: `server/src/spokenWords.ts` (`sayWords`, inside `synthesizeSpeech` only). "e.g.", "etc.", "vs.", "approx.", "w/o", "~5 min", "->", " & " and all-lowercase `snake_case` become words. "VS Code", "SEC filing", "MIN", "HR", "Sec.", "ETC", "IE", "EG" and names with a capital in them are left alone; "min", "hr", "sec" only count straight after a number. A typed arrow with a space on each side ("6 -> 5") is turned into "to" by `sayArrows` before the markdown is taken out, which would otherwise leave "6 - 5".
- **Tapping Mute in the instant after a reply ends mutes** (an old fault, also in 21.1: it opened the mic). `handleMicToggle` treats a tap as Mute once every word has been said: `replyOver`, or the player's `inClosingSilence()` while the last piece's silence still plays. `inClosingSilence()` is always false for the plain player ("Interrupt while speaking" off, or a car), which keeps no such clock: there a tap in the middle of a reply stops Zeus and listens, as in 21.1. (4c56d5f got this wrong and muted.)
- **Wording** (`buildVoiceBootstrap`): write for the ear, do not open two replies the same way, ask one question at most and end on it. Not tried with the real model.

**Cut-offs, old (21.1, f054aa4) against new, really played in the app on the pretend iPhone.** Two-part sentences with a pause in the middle; "cut" means the message went out with words still unsaid. `npx tsx scripts/bench/natural-check.mjs gaps plain` is the checker's own bench with their 34 sentences; `CASES=own` plays the 48 in `scripts/lib/twoParts.mjs`, which were written and committed (359d796) before any waiting rule was changed back.

| Pause in the middle | checker's 34: old | new | own 48: old | new |
|---|---|---|---|---|
| 1.1 s, seven runs each | 6 to 9 (mean 7.4) | 5 to 9 (mean 7.7) | 17 to 20 (mean 18.4) | 16 to 23 (mean 19.6) |
| 1.4 s | 17 | 17 | 32 | 32 |
| 1.7 s | 1 | 1 | 5 | 5 |
| 2.2 s | 17 | 17 | 32 | 32 |

The 1.4, 1.7 and 2.2 s rows are one run each and the same sentences are cut in both builds. **The 1.1 s row is a race in both builds**: the mic reopens 1.58 s after the first half, the message goes at about 1.7 s, and one word heard in between decides it. The count moves by a few from run to run, a single run of the new build can be above or below a single run of the old one, and the ranges overlap. The code that decides when to send is the same file for file, so the cause is timing on this PC; it is not proven beyond that. The checker measured 7, 17, 1, 17 (42) for the old build.

Last word to send, checker's 44 phrases (`deadlines`): old and new agree within 25 ms on every phrase (whole question 1.74 s, short answer after a question 3.02 s). Mic after Zeus's last sound (`final`, end mark 0 to 1.0 s late, quick and slow voice): 1260 to 1290 ms in both. Own voice (`echo`): not heard up to a sound delay of 0.8 s in both, heard at 1.1 s in both. Call states (`states`): as on 21.1, and the Mute tap after a reply now ends in "Mic off".

**Why whole questions are not faster.** At a pause of p, a build does not cut iff it waits longer than p. 21.1 sends a whole question about 1.73 s after its last word, and at a 1.7 s pause it catches the next word with some 30 ms to spare. Any shorter wait for "is the report ready" cuts "or does it need another day" at 1.7 s where 21.1 does not. So the shortest wait that keeps the old cut-offs is the old wait, and none of the first try's 0.7 s is left. No rule on the words alone gets around this: every kind of question that sounds finished also turns up as a first half ("what's on my calendar tomorrow ... and the day after that"). `npx tsx scripts/bench/cut-model.mjs [folder] [check|own] [plain|marks|late]` is the arithmetic of the send time without a browser, for trying a rule in seconds.

**Ways to get speed, each the user's choice**
- The pause setting already exists; 1.2 s sends everything 0.3 s sooner and cuts more.
- A switch "answer whole questions sooner" that brings back the first try's rule (in 4e12008: `complete` in `phrase.ts`), off by default.
- Send early and take it back when more words come. Not built; it needs the server to drop a turn that has started.

**Tests** (`scripts/natural-calls.test.mjs`, 13; eight of the first eleven fail on 4e12008, and the plain-player tap fails on 4c56d5f): nobody is sent sooner than in 21.1 (`scripts/fixtures/waits-21.1.json`, 297 phrases, bare and with "." or "?", asked or not); an opening clause that begins like a question; short words and answers; a full stop at a breath ("I need you to."); the pauses; no tail over 0.35 s and 0.35 s when nothing follows; no sound cut; shorthand; capitals; a one-sentence reply whole; a scripted call in the real app (send times, pauses, mic 1.2 to 1.4 s after the last sound also with a late end mark, Mute tap); a typed arrow; and a tap on the mic button in the middle of a reply on the plain player. The checker's `natural-check.mjs taps` and `native` play such taps at more moments. `npx tsx scripts/bench/call-turns.mjs` prints that call's times.

**Pretended, and unknown from the real phone:** Safari ends recognition 1.0 s after the last word, is deaf for 0.58 s while it reopens, adds no punctuation (or adds it, in `marks`), and the mic takes 0.4 s to open.

**Looked at and left alone**
- "Open mic early (test)" would take the talk-over mic's opening out of the wait for the first sound. It is still waiting for the iPhone.
- A spoken line while the model only thinks: 18.1 decided that nothing is said without a tool call on record.
- The 320 ms between the end of a reply and the mic's start, and talk-over itself.
- Making opening clauses ("when I get home tonight") wait 3 s would cut people off less than 21.1 does, and slow those sentences when they are whole. Not done.
- Brian has no speaking styles on the free service, so delivery can only change through wording, pauses and grouping.

**iPhone test (the checker's five steps; nothing here was tried on an iPhone)**
1. Ask "What's on my list today?" Does he answer sooner? (Expected now: no, the same as 21.1. This step is for a faster setting, if the user wants one.)
2. Say "When I get home tonight", breathe for a second and a half, then "remind me to water the plants". Does he wait?
3. When he asks you something, say "Tuesday, no wait, Wednesday" with a pause after Tuesday.
4. Answer the moment he stops. Is your first word there, and is his last word whole?
5. Repeat step 4 on Bluetooth or in the car. Do his own words show up as yours?

Also listen for: the pauses between his sentences (too quick after "Yep.", a clipped first consonant), a one-sentence reply spoken in one go and not starting later, "VS Code" and "e.g." said right, and Mute tapped right as he stops.

## Not released: better than Duet (branch `zeus/better-than-duet`, simulated only; not confirmed on the iPhone)

Six things people asked of Claude Duet in reviews and issues, each in its own commit and independent of the others.
- **Search from the menu** (`SearchSheet.tsx`, `web/src/searchText.ts`, `searchChat` in `store/history.ts`, `GET /api/search`): every kept message in every channel, live and history, plus channels, sessions and documents by name. It wants every word and matches a word while it is typed; `searchMessages`, which Zeus's threads use, is unchanged. A tap sets `jump` in `App.tsx`; `goTo` in `FeedView.tsx` (also behind tapped quotes) opens the part of the chat around the message and `holdInPlace` keeps the message where it is for 2.5 s while pictures load. While a jump is under way `useNewLine` does not scroll to the New line.
- **Live words in a call** (`heard` in `VoiceModeOverlay.tsx`): the newest two lines of what was understood, under the call mark, only while listening. Hidden from screen readers.
- **Codes are spelled out** (`server/src/spokenCodes.ts`): IDs, codes, phone numbers, long numbers and commit hashes. Applied only inside `synthesizeSpeech`, so everything that compares texts keeps the digits. Amounts, years, versions and short PR numbers stay.
- **"Hold on" and "hang up"** (`web/src/callOrders.ts`, `endTurn` in `VoiceModeOverlay.tsx`): only when that is all that was said. After "hold on" nothing is sent, call news waits, and the mic is reopened for up to 2 minutes of silence (`holdUntilRef`). "Hang up", "end the call" and goodbyes play two falling notes and close the call. Typed words are never taken as orders.
- **Finished notices fold** (`web/src/sessionRuns.ts`, `SessionRun.tsx`): three or more in a row become one card. Stopped sessions, questions, reactions and the New line part a run. Only what was there when the chat was opened folds, so nothing shrinks while it is read. Hidden messages keep a `data-msg` element, which the New line and "read up to" need.
- **All open tasks** (`byUrgency`, `formatOpenLoopLines`): late or due within 3 days first, then priority; the ones past the first 6 (call) or 12 (chat) come by title. `lookup.js ... tasks` lists all with notes.
- Tests: `search-chats`, `call-words`, `spoken-codes`, `session-runs`, `task-updates`. `scripts/lib/callPage.mjs` runs the real app in a call on a pretend iPhone whose speech is scripted.
- **Only the iPhone can show:** that the keyboard comes up with the search, that live words keep up with speech, that the mic really reopens during a long "hold on", and that the ending notes are heard.

## New in 20.1: round 1 of five (simulated only; not confirmed on the iPhone)

**Opening the app**
- `web/index.html` holds a starting screen (`#start`) that shows before any file has come; fonts and styles no longer hold up the page (`stylesLater` in `vite.config.ts`). Files under `/assets` are kept by the phone for good and sent packed; `index.html` is never kept. The build makes `.br` and `.gz` copies.
- `/api/events` is packed too, flushed after each event (`server/src/compress.ts`). **Always with gzip, never brotli, for every browser (`streamEncoding`):** in Playwright's WebKit on Windows a brotli stream hung on "Connecting" for about 8 s. Files and JSON answers still use brotli. The flush is a sync flush: a small event takes about 12 bytes instead of 90, and leaves at once. `?plain=1` turns that off, and the app falls back to it by itself. A snapshot has an id; a phone that comes back names the one it shows (`?have=`) and gets `snapshot_same`. **A browser's own retry repeats the old address, so `have` is ignored when `Last-Event-ID` is there.** Every answer must carry an id.
- Safari leaves out every stylesheet that comes after one still on its way, so the fonts' stylesheet counts as print only until it has come (`styles.ts`). Chromium does not show this; check it on WebKit.
- The newest 24 messages are drawn first, the rest in steps (`olderMessages.ts`). One `app-open` line per start in `voice-events.log` says where the time went.
- `node scripts/bench/load.mjs <folder>` measures it. Median of 5 with a processor 4 times slower and 485 KB of state, 19.9 to 20.1: weak 4G first open 2860 to 184 ms until something shows, 6388 to 1882 ms until the chat; later open 344 to 252 and 3814 to 988 ms; good 4G later open 1367 to 772 ms and 1450 to 41 KB (135 KB since the live stream uses gzip, see the next line).
- What gzip on the live stream costs against brotli, same measurement, run one after the other: each full state 132 to 136 KB instead of 42 to 44 (20.0 sent all 485 KB unpacked). Brotli also sent a repeated state for almost nothing; gzip remembers only 32 KB, so every state change costs the full 130 KB or so. Coming back to a new reply: 258 KB instead of 43. Weak 4G, median of 5: chat on screen at first open 2113 against 1948 ms, later open 1327 against 1433, back to a new reply 705 against 663: within what differs from run to run, apart from about 0.2 s for the extra data.

**Messages**
- A message accepted just before Zeus dies is sent after the restart. `unsent` on the unfinished reply lists what T3 has not heard; it is cleared in the same save that records the turn. Calls do not have this.
- Session messages: shown once, long ones read whole (`wholeItem`), over 64,000 characters refused instead of cut. A failure gives words, files and quotes back and says why, also when the session is no longer on screen. A second tap on Send does not press Stop or the microphone that take its place (`justSent`).
- Tapping a quote from far back stays there (`leave` in `followLatest.ts`).
- "Zeus Daemon Unreachable" goes away by itself.
- A long report's own questions are not questions for the user (`reportQuestions` in `waits.ts`). A repeated label alone proves nothing. The reply must have 1,500 characters or more and three sections or more where the question comes first, starts with a question word, and has its result, finding, method or hypothesis under it. "Decision" and "Need" never count, nor does anything with options or a recommendation under it, nor any question in a reply that says work is blocked or waiting. **Every other labelled question gets a card, as in 20.0: when unclear, show the card. A missed question is worse than a card too many.** A finished session's preview starts at the reply's own summary, else after titles and file paths.

**Approvals** (`server/src/duet/standingRules.ts`)
- An action runs by itself only when a rule for that very kind of action allows it. A rule for "any" action allows nothing: no action only reads. The saved "read-only" rule matched "read" in "thread" and "already", and could launch a session without asking; it is still in the data, unchanged, and now does nothing.
- Asking wins over allowing. Words in a rule that allows match whole words ("read" is not in "thread"). Words in a rule that asks also match part of a word ("deploy" covers "redeploy" and "deployment"). "Any action, always ask" without words now applies too.
- "Always allow" saves its rule once, says so when another rule still asks first, and is not offered for actions Zeus does not know.
- Not covered: Zeus's own T3 thread has T3's tools and can start or message sessions with them directly. Only its instructions ask it to use a card there.

**By hand**
- Tasks can be edited (`TaskEditor.tsx`), and deleting one asks first. The server refuses a second open task with the same name in a channel, and notes over 800 characters.
- Documents: an unsaved edit is kept on the device (`docDraft.ts`), in Make and in the sheet alike. A save names the version it began from (`base`), and the server refuses it when there is a newer one.
- Escape closes the top-most panel only (`useEscape.ts`).

**Calls:** a finished phrase is not held back, a sentence that ends in bold is spoken at once, the first sentence goes to the voice service ahead of the next ones, and words that could not be sent go back to the message box.

**Tests:** `scripts/by-hand.test.mjs` and `scripts/loading.test.mjs` run the real server and page (`scripts/lib/realZeus.mjs`). Tests do not open a line to the voice service any more; an idle one used to keep `reactions.test.mjs` from ending. The full suite takes about 3.5 minutes with `--test-concurrency=4`. `scripts/bench/zeus.mjs` is a Zeus with a fake T3 to try things on, `phone.mjs` drives it.

**Left for round 2**
- A page closed after the server took a message, before the answer: the words are in the box again although they are in the chat.
- Typed text that is not kept: a task edit over a reload, a custom answer to a question, the New Session prompt, Make's New form.
- A task's notes changed by Zeus and by hand at once: the hand wins without a word.
- Nothing shows that Zeus is away while the app is open; a sent message is nowhere for 6 to 12 s.
- "Connecting" has no end when Zeus accepts the connection but never answers.
- Escape in the task form, the delete question and the side menu; the T3 banner's empty space and raw reason; "Session completed" over that same session; Make shows unsaved text without saying so; line breaks in task notes; Copy and Cite drop list numbers.
- A hard kill within 0.4 s of a saved change can lose it. A cancelled call turn leaves its words without a note. A session's older messages take the new model's name.

**Only the iPhone can show:** the starting screen and how fast it opens; replies growing live; calls (speed, talk-over, voice); that a double tap on Send in a session is harmless; the task form with the keyboard open; quotes still there after closing and opening the app.

**Back to 20.0:** check out `de2809b` in the main checkout, build, restart. Saved data needs no change: 20.0 ignores the new fields. **After going back, delete the "Always allow" rules and turn off "Auto-allow read-only inspections": 20.0 reads them loosely and would let more run without asking.**

## Not released: every linked computer (branch `zeus/all-computers`; tested with two fake T3s, and with answers recorded from a real link; Zeus's own sign-in over a real link is not tested)

- **T3 does the reaching.** Its `t3_environment_links` lists the linked computers, and nearly every tool takes an `environmentId` and is forwarded there. Zeus needs no sign-in of its own on the other computer. That Zeus's own connection may do this was read in T3's code (0.1.9 nightly 20261110) and not yet seen with a real link.
- **What the user needs:** Linked environments on in T3 Settings, Labs, on both computers, a recent T3 on both, and a link **with full access**. With less, T3 refuses changes to sessions that were not started through the link. Links expire and must then be made again.
- **Ids** (`server/src/t3/computerIds.ts`, also bundled for the web): an id on another computer is `pc~<environmentId>~<id>` everywhere in Zeus. Ids on this PC are unchanged. `T3McpClient.callTool` takes them apart in one place (`routed`). **Never cut the prefix off or compare the bare id**: both computers can have the same one.
- **Reading** (`server/src/duet/computers.ts`): each computer by itself, never waited for. What was last seen is kept in `computers.json` in the data folder. `service.projects`, `threads` and `pendingRequests` are this PC only; `everywhere()` adds the others. `watchSessions` runs once per computer. Zeus's own threads on the other computer are left out.
- **Away or expired:** the heading says why and since when, rows are dimmed and say "last known", and a running session has no known state. Nothing is sent, and the words stay in the box. A forwarded call that gets lost may have arrived, so it is never sent again by itself.
- **Not on other computers:** files and pictures (T3 cannot carry them over a link), schedules, automatic account switching, and a channel's own thread.
- With no other computer linked there are no headings or labels.
- **Size:** like this PC, each computer gives its 80 newest sessions and all its projects. With 43 projects and 80 sessions more, the state is 217 KB and a load on a slowed browser took 0.7 instead of 0.6 s. A refresh is 3 to 6 calls.
- **Long sessions open from their end** (`readEnd` in `service.ts`, this PC too). Before, Zeus read from the first item, up to 40 pages: slow over a link, and the Activity tab of a session with over 4000 steps showed old steps as the newest.
- **To try it:** `scripts/bench/zeus.mjs` takes `links`, and `BENCH_T3_ONLY=1` starts a second fake T3. Test: `scripts/computers.test.mjs`.

## Instant alerts and the T3 update (branch `zeus/instant-alerts`, not released; T3 itself not updated)

**Zeus must run this branch before T3 is updated.** It works with the installed T3 (0.1.9-nightly.20261110) and the newer ones (0.1.17, 0.1.18-nightly). The Zeus before it does not read the newer ones properly.

- **Events** (`server/src/t3/events.ts`): newer T3 versions tell when a run ended, when a session needs the user and when that was answered. An event only makes Zeus check now (`checkSoon` in `service.ts`); the alert is still decided by `tick` and the saved `state.watch`, so repeated, late and out-of-order events can't repeat an alert. Every new connection asks for a check, so nothing that happened without one is lost. **Do not make alerts from an event's own content, and do not slow the regular checks:** T3 sends no event for a run that never started, for secret cards, or for what happened while T3 was restarting.
- A T3 without events answers 400 and is asked again every 5 minutes, so an update is noticed without a restart. Lost or silent connections are retried after 1 s, doubling to 60 s.
- **What newer T3 versions changed for Zeus** (`mcpClient.ts`): `t3_thread_read` without a start gives the newest items, not the first; pages of threads and items end at 30,000 bytes, so 80 sessions take several pages; the list of scheduled tasks has no prompts. `wholePage`, `listThreads` and `listScheduledTasks` hide all three.
- **Known loss after the update:** thread lists hold only open pull requests, so the "PR merged" notice will stop.
- As before, a run that ends and is followed by another before Zeus looks is not told on its own.
- **Bench:** `{"newT3":true}` makes the fake T3 act like the newer versions, with controls to drop, silence, hold, repeat and reverse events. `BENCH_SOURCE=1` runs Zeus from source. Test: `scripts/instant-alerts.test.mjs`.
- **Checked with real T3 programs on made-up data:** both versions, alerts about 4 s after the end with the old and under 1 s with the new, a killed and restarted T3, and the database upgrade from the old to the new with the same sign-in.
- **Only the real update can show:** the upgrade of the real database, real Claude and Codex sessions carrying on after the restart, Zeus's own sign-in, calls and questions on it.

## Checked on WebKit (from `zeus/safari-check`, now in `zeus/next`; WebKit on Windows, not iOS: nothing here is confirmed on the iPhone)

- Fixed, each with a test: the app stood without its styles while Google's font styles were on their way (also in 20.1); an iPhone zooms in on fields under 16px, so touch screens now get 16px in Tasks, Settings, Make and the dialogs (`index.css`); after iOS "interrupted" the audio (phone call, Siri) the first tap to play counted as blocked, and `speak()` waited for ever when iOS never answered (`wakeAudio` in `voiceAudio.ts`, 3 s).
- WebKit ignores every stylesheet behind one that is still loading. Load a late one with `media="print"` first, as `styles.ts` does.
- The live stream with brotli arrived seconds late or not at all on this build (it gets its data through curl). It is sent with gzip since 20.1; `webkitStream.mjs` checks that.
- The document editor sets its own size in `docSheet.css`, which that rule does not reach; it is 16px now. `by-hand` measures the chat, search, tasks, a task and a document being edited, and Settings on a touch screen. **A new field with its own font size in CSS needs 16px too.**
- Safari 27 keeps the reader's place by itself when something is added above (Apple's Safari 27 notes; older ones do not). `olderMessages.ts` does it too; `history` passes on WebKit 27.2 with both.
- Needed Safari versions (MDN data): `dvh` 15.4, `color-mix` 16.2, alerts 16.4 and only from the Home Screen, plain `backdrop-filter` 18, `setSinkId` on a media element 18.4. `interactive-widget` in `index.html` is ignored by WebKit; `viewport.ts` does that work.
- **Tools, optional and never part of the normal suite:** `node scripts/bench/webkit.mjs install` once (into `.webkit/`, not in git), then `node scripts/bench/webkit.mjs` and `... webkit.mjs long`. `onWebkit.mjs` runs an existing browser test on WebKit unchanged.
- This build has no Web Audio, mic, speech, alerts, on-screen keyboard or Home Screen, and does not draw blur. Those need the iPhone.

## New in 20.0: highlight, copy and cite (simulated only; not confirmed on the iPhone)

- **Hold to react is gone.** A long press now selects text the phone's own way. `HoldDetector`, `data-hold` and "Select text" were removed. Each message has a small React control under it (`ReactButton`, `.duet-react`); session messages still have none.
- **Cite** (`web/src/cite.ts`, `components/Quotes.tsx`, `quotes.css`): anything inside `data-cite="<message id>"` with `data-cite-by` can be cited. `CiteButton` shows just above the message box, or under the top controls when the end of the highlight is down there. It acts on `touchend` and stays while pressed, so it works even if the phone drops the highlight first. Alt+Q does the same. One highlight over several messages gives one quote for each.
- **The controls cannot be highlighted** (user screenshot on 19.7: the message box, arrow and tabs were blue): everything inside `data-controls` (top bar, tabs, message box with its buttons and arrow, session header, reaction picker) has `user-select` and `-webkit-touch-callout` off, in `quotes.css`. Put `data-controls` on any new bar. Text boxes are set to `text` outright, because Safari breaks typing in a box that takes over `none`. Cite places itself by the highlighted words only (`markedBox`), not by where a dragged highlight ends.
- **Copy** gives plain text only (a `copy` listener in `CiteButton`): no buttons, hidden words or colours.
- **Quotes** are kept like the typed text (since 20.1: per chat or session, over other screens and a reload). At most 6 in a message, each cut at 3000 characters, and the quote says so. A failed send gives them back. In a call they go with the next thing said (`CallAttachments.quotes`).
- **Server** (`server/src/duet/quotes.ts`, also bundled for the web: no Node APIs): `DuetMessage.quotes` is kept apart from `content`. `withQuotes` puts them in front of the user's words for the agent, every line marked with `>`, with the message id. Whose message it was comes from the server's copy. A session gets the same text, and `splitQuotes` reads it back to show quotes there; **changing that wording stops old session messages from showing as quotes**.
- **Tapping a quote** goes to the message, fetching older pages if needed (`find` in `olderMessages.ts`).
- **While a reply is being written**, a bubble whose changing part is highlighted waits until the highlight is gone (`useSteadyWords`). Whether its pictures are still coming waits with it (`Words.live`), so a highlight outlasts the end of a reply with a picture. Component maps for Markdown must stay fixed module-level objects: an inline one replaces the text and clears highlights. Spoken replies no longer redraw their paragraphs with every update.
- **Stop is gone from the chat's message box** (user request). The box looks the same while Zeus is busy; messages sent then wait their turn as before. The server's interrupt route, Stop in calls, dictation, Listen and T3 sessions stay.
- Tests: `scripts/quotes.test.mjs`, `scripts/cite.test.mjs` (real app, desktop browser). **Only the iPhone can show:** the long press with its grips and menu, that the controls stay uncoloured when a grip is dragged over them, that typing, pasting and moving the cursor still work in every text box, that Cite is clear of both, that a tap on Cite is delivered and opens the keyboard, and that Copy gives clean text.

## New in 19.9

**A working helper no longer posts "Finished" again and again.** T3 gives a session's own helpers (Claude's `Agent` tool) no runs, and their status always reads "idle". `watchOutcomes` took every new step as an end, with a chat notice and a phone alert each time. Threads with a parent and no run are now left out: T3 never says when they end, and the session they work for is reported. Delegated tasks have runs and are still reported. Test: `scripts/session-updates.test.mjs`.

## New in 19.8 (simulated with a fake T3 and made-up files; not confirmed on the iPhone)

**Pictures from the PC show up by themselves.** A finished reply may hold `![what it shows](C:/folder/file.gif)`. Zeus saves its own copy in `uploads` and puts `/api/uploads/<id>/<name>#w=..&h=..` in the text; the page keeps the place free from that size.
- **Files:** `server/src/duet/pictures.ts` (which files may be read, copies, space), `pictureText.ts` (pictures in Markdown, what a file really is), `web/src/components/Picture.tsx`. Hooks in `service.ts`: the end of a chat turn, `readReply` (late and background replies), `getThreadDetail` (session pages) and `fetchFinalReply` (copies when a session ends, before its page is opened).
- **Allowed folders** are in `.duet-data/pictures.json` (`folders`, `maxTotalMB`), only editable on the PC; no route reads or changes it. New installs start with T3's projects, scratch, worktrees and attachments folders. The whole user folder, or anything above it, is ignored even if listed. A damaged file means no folders.
- **Paths are untrusted.** Network and device paths are refused from the text alone, since even asking about one sends a sign-in. Links are followed one step at a time and every step must stay inside. Folders starting with a dot and Zeus's data folder are closed. Folders that are only marked hidden in Windows are not recognised: Node cannot see that mark.
- PNG, JPEG, GIF, WebP and AVIF by content, 20 MB, 100 million pixels, 20 per reply. A picture that can't be shown is replaced by one line that says why, without the path.
- **Space:** 1000 MB for these copies. When full, only copies that no message, history or document mentions and that were not shown for an hour are removed, oldest first; otherwise the new picture is refused. The user's own uploads are not counted or touched. `uploads/pictures.json` lists the copies and which session message uses which.
- **Not done:** pictures inside documents (Make) are not copied. Pictures attached to session messages: `t3_thread_read` does not list attachments, so there is no supported way to show them. Linked machines: `keep` takes bytes from anywhere, so only a reader is missing.
- Test: `scripts/pictures.test.mjs`.

## New in 19.7 (simulated with a fake T3; not confirmed on the iPhone)

**Some replies never appeared in the chat.** Only the turn that sent a message read the thread, and only while it ran.
- **Causes, confirmed in the code and in T3's records:** (1) T3 starts a run by itself when a background command ends, and nothing read that run: seen once on the chat thread, never yet on the voice thread, which had the same gap. (2) A turn was followed for 5 minutes and its reply never read after that: seen twice. (3) The same after a Zeus restart or a minute of failed reads.
- **Fix:** `server/src/duet/replies.ts` plus `collectReplies` in `service.ts`. `state.json` keeps, per Zeus thread, how far the chat has come (`from`) and the turns whose reply is still owed. Each tick, each start, and each chat message before it is sent collect what has finished. Turns match by the `duetreq_` id T3 keeps in the message's own id; files have no id and match by run or place.
- A late reply replaces its own note ("still working on this", "Zeus restarted") and moves to the time it finished. Blocks of a slow reply are applied only at its end. A background reply goes to the channel of the turn that left a command running, else that of the latest turn. T3's own notice is never shown.
- **Safe start:** a thread without a record begins at its latest place, once idle. Nothing older comes in. Linking another thread starts over the same way.
- **Unchanged on purpose:** a run the user starts in T3, or on the session screen of a Zeus thread (`zeusdirect_` id), stays there. Chat replies sent no phone alert then, late ones neither (since the icon number they send one that says only that there is a reply). Late replies are not spoken in a call.
- After a crash while a reply's automatic actions ran, those are offered as cards, not run again.
- The brief and the wrap-up wait for a late reply before they finish.
- Test: `scripts/late-replies.test.mjs`.

## New in 19.6 (simulated only; not confirmed on the iPhone)

**Zeus stopped partway through replies** (user report, 2026-12-24 19:51 to 19:54Z). The text was complete; talk-over stopped the playback.
- **Cause, proven in simulation:** a loud 40 ms sound was enough to count as the user talking (the 160 ms limit counts loud sound up to three times). Voicing the real replies again and placing nine stops of 2026-12-24 on them put five in the silence between two sentences, where Zeus's echo cannot be the reason. What made the sound on the phone is not known; the log keeps none.
- **Fix** (`CONFIRM` in `echoModel.ts`): a stop also needs 100 ms of unexplained sound with 50 ms of voice pitch, within 480 ms. In simulation 82 of 129 noises stopped Zeus before, 2 now; a real voice takes about 50 ms longer. A voice quieter than Zeus's echo may need its second word. A steady noise that starts in a pause is learned as the room.
- **Pauses:** the voice adds about 1 s of silence to every sentence. `prepareSpeechBuffer` keeps 0.35 s, so sentences follow after about half a second. Longer gaps (1.9, 4.3 and 9 s in the log) come from the reply text itself: the model says a sentence, runs a tool, and the rest arrives only then.
- **Open:** 5 of 12 replies with a gap on the loudspeaker were stopped, often 0.6 to 1.5 s after the sound came back. If iOS plays sooner after a gap (50 ms or more), Zeus's own echo still stops him in simulation. Nothing in the log shows that it does. The new log lines can.
- **Also open, older:** until Zeus has spoken for 0.75 s in a reply, talk-over is not ready. After a very short first sentence a long gap cannot be interrupted by voice, only by a tap.
- **Reading the log:** `talk-over` now says in a pause or over speech, ms unexplained and voiced, the best delay match (`like Zeus 0.80 at 7` with `lag 12` means his echo had moved), the sentence, and any gap before it. `talk-over result` says whether words followed: none, or only after many seconds, means a false stop. `talk-over unused` lists ignored sounds. `tap` and `call closed` mark the other ways a reply ends.
- Test: `scripts/false-talk-over.test.mjs`. The last check of `call-start.test.mjs` now wants the call mark to move while Zeus speaks, as it does since 19.5.
- iPhone check: a call with replies of two or more sentences, some knocks and rustling meanwhile, then real talk-over in a pause and in mid-sentence.

## New in 19.3 (simulated only; not confirmed on the iPhone)

**Confirmed on the iPhone (user, with the new Home Screen icon): the top icons are sharp, so 19.0's clock-area fix works. Keep it.** What was left: a visible line where the cloudy effect starts. Cause: the first of three blur layers in `.duet-top-fade > i` ended in a hard lower edge (about 245px in their 3x screenshot). Fix: ten thin blur layers (`ChatFade.tsx`, `nth-child` rules in `index.css`), each a little stronger and reaching a little higher; sizes add as the root of the sum of squares, so the blur grows from nothing at the bottom of the zone. Same zone height, colour gradient, cut-outs around the controls (each layer still has its own clip-path, no mask). Test: `scripts/top-fade-smooth.test.mjs` renders stripes through the zone at 3x in Chrome/Edge and fails on the old three layers. Only the iPhone confirms: no visible line at any scroll position, the look over text, bubbles, pictures and tables in light and dark, and that scrolling is still smooth (ten small backdrop layers cost more than three; if it stutters, go to five layers, same method).

## New in 19.2 (simulated only; not confirmed on the iPhone)

Wide Markdown tables slide sideways inside the bubble (`MarkdownTable.tsx`, `mdTable.css`; chat, session screens, Make, the right panel and the document sheet). Cells wrap at 17rem, words never break mid-word (a long URL may). A table that fits looks as before. A soft fade marks the edge with hidden columns. Test: `scripts/md-table.test.mjs`. iPhone check: slide a wide table with a finger; the page and chat stay put, links tap, and up/down on the table still scrolls the chat. The headless test used the mouse wheel because touch gestures could not be synthesized, so the finger slide is only confirmed on the iPhone.

## New in 19.1 (simulated only; not confirmed on the iPhone)

**Also in 19.1, from the voice and notification branches**
- Spoken replies no longer go silent on links: `prepareTextForSpeech` removes links, images and bare addresses of any scheme properly, returns "" for punctuation alone, and a streamed chunk is never cut inside a Markdown link (`speech-clean.test.mjs`).
- Waiting T3 questions, secrets and approvals are also said on a live call (a `call_notice` event, like finished work). The call queues them only while it is open and says them in a real quiet moment, never over the user's words; with no call open they are dropped, not saved for the next one. The notice never contains the question text.
- One sentence the voice cannot make (or makes empty) is skipped and the rest of the reply plays; only a reply where nothing plays reports an error (`speech-skip.test.mjs`, in `voiceAudio.ts`, both `speak` and the live stream).
- Known flaky browser tests when the whole suite runs in parallel: `follow-latest` ("late buttons, pictures and the keyboard never hide the end"), `history` ("older messages arrive above...") and `app-failures`. They pass alone; they time chat scrolling against a loaded machine. Do not read one failure in a full run as a regression: rerun it alone.

**The two chat features** are below. They are part of 19.1.

**The wavy "New" line** (`web/src/newLine.ts`, `components/NewLine.tsx`, `FeedView.tsx`, `scripts/new-line.test.mjs`)
- The server keeps `lastReadMessageId` on each channel (`setLastRead` in `db.ts`, `markRead` in `service.ts`, body `{messageId}` on `POST /channels/:id/read`). It only moves forward and every device gets the snapshot.
- When a chat opens (or the app returns after 60 s away), `useNewLine` puts the line before the first message from Zeus after that position and freezes it. It clears when a message from the user that was not there at opening appears. No saved position, or nothing newer from Zeus, means no line.
- With more than one screen after the line the chat scrolls so the line sits just under the top controls (and re-aligns for 2.5 s while pictures load above it); otherwise it opens at the end as before. Reading is saved from what was on screen, after 600 ms, never while the app is hidden.
- Screen readers get "New messages" (hidden text); the waves and the visible word are `aria-hidden`.

**Documents** (`server/src/duet/documents.ts`, `web/src/components/DocumentSheet.tsx`, `DocMarkdown.tsx`, `docSheet.css`, `web/src/docPlace.ts`, `scripts/documents.test.mjs`, `scripts/document-sheet.test.mjs`)
- A document card opens a full-height sheet over the chat (the Make screen is still there from the sidebar). Close, history, edit and restore are in the sheet; no comments, sharing or tabs.
- `MakeArtifact.versions` keeps up to 30 earlier versions (3 million characters at most), written on disk only. The snapshot carries `versionCount`; `GET /artifacts/:id/versions` lists them and `POST /artifacts/:id/restore` puts one back (what it replaced is kept too). The user's own saves within 2 minutes count as one; Zeus's never do. Old documents have no `versions` and load as before.
- A `duet-artifact` block with `"id"` updates that document in place (an unknown id makes a new one). Zeus sees the ids of its 12 newest documents in its context and reads the current text with `lookup.js doc <id>` (`docs` lists them). That needs T3 on this computer, like the history search; otherwise it is told to ask the user to paste the text.
- An open sheet follows changes and keeps the line being read (`useKeepPlace`). Raw HTML in Markdown is shown as text. `html` documents stay in a sandboxed frame, `dashboard` renders as Markdown, as in Make.
- `MakeView` still keeps its own draft and saves it on blur: with a document open there while Zeus changes it, a stale draft can replace Zeus's text (the version is kept, so it can be restored).

## New in 18.0 to 19.0 (simulated only; not confirmed on the iPhone)

**19.0 No blur over the top icons, in a newly added icon**
- `theme.ts` changed the status bar tag to `black-translucent` in dark mode, so an icon added in the dark got the blurred kind whatever `index.html` said. The tag is `default` now and nothing changes it.
- A new icon's page starts below the clock (safe area 0). `viewport.ts` sets `data-below-clock`, `--bar-top` is then 0, and the controls sit where they were on the screen (53 px on this phone). An old icon looks and works as in 18.9. The `screen-launch` log line says `below clock true` or `false`.
- `.duet-clock-strip` in `index.html` is what WebKit looks for before it fills the area behind the clock with a colour instead of blurring it. It paints nothing. Keep it fixed, 11 px high, full width, on top of everything, without opacity, filter or transform. The band is always the page colour, also over the menu and windows.
- The chat fades out over 47 px below that band, ending where 18.3's fade did, with our own light blur.
- `below-clock.test.mjs` runs both kinds of install and asks WebKit's question on every screen, light and dark. **No iPhone or Simulator was available**, so the blur itself is unproven until the user adds the icon.
- **Alerts:** one phone gets each alert once. The icon where they were turned on last has them (`subscribe` in `push.ts`, by screen size); the old one is dropped at once, because Apple goes on accepting alerts for a deleted icon. An icon that lost them does not take them back by being opened (`one-icon-alerts.test.mjs`).
- **A new icon starts empty:** sign-in (Safari's is copied when adding, if there is one; otherwise a pairing code from the old icon), alert permission, theme, and the voice switches (their iPhone defaults apply). Chats, settings, memory and the chosen voice are on the server.

**18.9 Hidden end of a reply.** Typing measured the message box while the bottom bar was away. Closing the keyboard brings the bar back through the box's outer padding, which a `ResizeObserver` does not report by default, so the chat kept 90 px too little room. `useGrowingBox` now watches the `border-box`. `chat-bottom.test.mjs` measures 14 situations in the real app (it gave -47 px without the fix). Session screens were never affected.

**18.9 First reply from the earpiece** (a call on 18.8, 2026-12-24 14:40Z: -38 dB, then -11 and -16)
- 18.7's explanation was wrong: the mic had closed after 16 ms and the settling had run. Over the whole log, on the loudspeaker path, every quiet reply was the first time that page opened the talk-over mic (5 of about 11 such first times), and none of the later ones was. Where the first opening had failed (18.6), the next was loud.
- `micRehearsal.ts` therefore opens that mic once unheard while Zeus thinks about the first turn, plays an inaudible moment, closes it, and then settles as before. The log says `rehearsal ready in X ms`.
- **Not proven.** Why iOS does this is unknown. If a first reply is still quiet with `rehearsal ready` in the log, a real reply may be what cures it, not the opening.

**18.9 Call icon:** the mouth is gone. The mark stands still while Zeus speaks; listening and thinking are as before. The idle `talk` move of the top icon (18.6) is separate and still there.

**18.9 Top buttons** are back right below the clock (53 px on this phone), so iOS blurs them again. **The cause is how the icon was installed:** `black-translucent` (the clock lies over the page) is stored when an app is added to the Home Screen. For such an install iOS reports nothing as covered, so WebKit never swaps its blur for a solid colour, whatever the page does. That is why 18.5's strip failed. Rules and device tests: github.com/rexdotsh/ios-pwa-top-blur.

**18.8 Writing while Zeus thinks**
- The message box was never locked; the server refused anything sent during a turn. `postChatMessage` now stores it in the chat as `deliveryStatus: "waiting"`, on disk before the phone is told it was accepted. That mark is the whole queue.
- `sendWaiting` hands them over after each turn, after Stop, at start and on every tick that reaches T3: all from one channel in one turn (at most 8 files or 64,000 characters), the channel that has waited longest first. Zeus holds them rather than T3, because what T3 does with a message for a running turn depends on the provider.
- They are marked as sent and saved before T3 hears of them, so a crash cannot send them twice. A crash right then shows "Zeus restarted before this reply finished" instead of sending again. If T3 is away before the send, they go back to waiting.
- Stop ends the reply, then waiting messages go out as the next turn. Stop before a message reached T3 now really keeps it from being sent, and the chat says so.
- Calls still refuse a second voice turn, as before. Briefs and Make still need Zeus to be free.
- Session screens had no such block: Zeus passes those messages straight to T3. Send takes Stop's place there only while there is a draft.

**18.7 Call start** (two calls on 18.6 in the voice log, 2026-12-24 14:09Z and 14:14Z)
- **Talk-over mic unavailable: cause seen in the log.** The first reply came 0.6 s before the loudspeaker settling ended. Settling sets the session type to `playback`, and the mic request made in that time failed at once (`mic 67 ms`, no `route outputs` line). `openReplyMic` now waits for `settlingRef`, and the reply waits with it.
- **Quiet first reply:** not fixed by this, see 18.9. `MicRelease` waits for the recogniser's `end` event (1 s at most), then 250 ms, then settles. The log line says `speaker again ready in X ms, mic closed after Y ms`.
- **Quiet first chime: a user report, cause likely.** No mic is open then, so nothing measures it. The chime was itself the first thing played. `warmSpeaker` now plays an inaudible moment, stops, and then plays the chime. A call opens about 0.4 s later.
- A mic refused before the first word gets one more try, never in mid-reply. `talk-over mic` in the log gives the error name.
- `call-start.test.mjs` runs the real app through two turns on a fake iPhone (mic closes late, no mic during `playback`). It cannot show where an iPhone really sends the sound.

**18.0 Usage** (Settings > Usage, or ask in chat)
- Limits are the percentages T3 stores in `~/.t3/caches/*.json`; turns and tokens come read-only from `~/.t3/userdata/statev2.sqlite`. Only named fields are read, never sign-in data. Providers give a percentage, not an amount, and the page says so. T3 offers no way to refresh the figures, so the page shows when T3 last checked. A limit past its reset time shows as "Has reset".
- One chat post and toast per level at 75, 90 and 100%, checked every 5 minutes. The New Session window warns when the chosen account is close to a limit.
- At 100%, chat and calls do not switch account by themselves. T3 project sessions may (`recoverCap`).
- "Chat" includes Zeus's own briefs and check-ins. "Background work" includes sessions the user starts in T3 directly.

**18.1 Call check-ins**
- `CheckIns` says "On it." only after a real tool call has run for 2.5 s with nothing said yet, then at most three short lines after 20, 45 and 90 s of silence. Quick answers get no filler and no delay. The lines are spoken but not saved in the message.
- The voice prompt tells Zeus to give work over about half a minute to a T3 session, so the call stays free. This has not been tried with the real model.
- When a session that a call gave work to ends, the server sends `call_notice` and the phone says it in a gap (`isGap`: 3 s of quiet, mic open, hands-free on). It uses the normal reply path. The list of such sessions is in memory, so a restart forgets it; the chat post still appears.
- Work inside a voice turn still stops if the user talks over it.

**18.2 One long conversation**
- `state.json` keeps the newest 250 messages per channel. Older ones move to `.duet-data/history/<channel>.jsonl`, written and flushed before they leave `state.json`. If that write fails, nothing moves. Unfinished replies and pending cards stay live. `state.before-history.json` is the copy from before the first move.
- 18 main-chat messages found only in backups were added back. Anything trimmed before 2026-12-23 22:56Z is gone.
- `useOlderMessages` loads 40 at a time near the top, keeps the line being read in place (Safari does not do that by itself) and lets old pages go once the reader is back at the end. `KeptRows` skips redrawing old rows; if an old row gains something new to show, add it to the `uses` list in `FeedView.tsx`.
- Zeus searches with `node dist/server/lookup.js`, named in the prompt. Only a sentence is added to the context. That Zeus really uses it in chat and on calls has not been tried with the real model.
- Tasks and notes can belong to a channel (`channelId`). A channel sees its own first, then shared ones. The main chat sees all tasks but only shared notes. Older tasks and notes are shared. Deleting a channel deletes its messages and makes its tasks and notes shared.

**18.3 Top fade**
- The text gives way at 0 / 15 / 60 / 90 / 100%. It is a layer in the page colour, not a mask: a real mask gave the same picture (at most 3 of 255 apart). In the installed iPhone app it spans the top 100 px and iOS adds the blur; elsewhere it is 54 px with three blur layers of ours.
- All layers lie under the controls and are cut out with `--holes`. Never add a mask to a clipped layer: the browser ignores it.

**18.6 The third idle move, `talk`**: the zigzag goes flat, opens as two lips and says two short phrases and a last word, then eases back. `Pose` gained `mouth` and `round` (`mouthLines`); `markLines` picks what the line shows. It is only for fun and not tied to real speech.

**18.5 Cloudy top icons: iOS did it, not Zeus** (user report with a screenshot, taken on 18.3)
- Since iOS 26 the system draws a soft "scroll edge" blur over the top of installed web apps, icons included. On the user's phone (safe area 53) it ends about 88 px down. A screenshot from 17:12 on 2026-12-23, hours before 18.3, has the same softness in the menu icon almost to the pixel value, so 18.3 did not cause it. Desktop browsers never show it.
- 18.5's fix (a solid strip) failed on the phone; the reason is under 18.9. 18.7 moved the controls lower instead, which the user turned down.

**18.4 Two more idle moves for the top icon**, asked for by the user
- `pull`: drawn out slowly from both ends, held, let go, with shrinking wobbles. `heartbeat`: the zigzag goes flat, two heart monitor beats run left to right, and it eases back.
- `Pose` gained `pull` (stretches line and blob) and `trace` (0 to 1; in between, the line is `heartPoints` instead of the zigzag). The line only changes over while flat, so there is no step.

**Test browsers:** headless Edge stops drawing after some seconds when Windows counts its window as covered, and then nothing scrolls. Turn on `Emulation.setFocusEmulationEnabled` and call `Page.bringToFront`, as in `history.test.mjs`.

## Fixed in 17.14 (simulated only; not confirmed on the iPhone)

- **Automatic model fallback could never finish.** T3 answers `t3_thread_configure` with only a sequence number, but `recoverCap` expected the settings in that reply, so it switched the model and then stopped. It now reads the settings back. All safety checks stayed. The old test's fake T3 returned more than the real one does.
- **Turns no longer fail over one dropped read.** Failed reads are waited out for 60 s in chat and 10 s on a call. A refusal from T3 still ends the turn at once.
- **A failed refresh no longer turns success into failure** (`refreshAfterChange`): finished replies are kept, and sends, launches and approvals T3 accepted are reported as done.
- **Approval cards run once**, even when tapped on two devices.
- **Stop, then send:** the stopped turn no longer unlocks the turn after it (`chatTurn`).
- **A reply cut off by a Zeus restart** says so instead of thinking forever.
- **`state.json`:** a damaged file is kept as `state.damaged-<time>.json`. A file that stays unreadable for a second stops the start. Before, both were overwritten with an empty workspace.
- **T3 sign-in expired (401) or T3 moved to another port:** Zeus reconnects by itself, at most once a minute, local mode only. The saved sign-in expires on 2027-01-21.
- **Messages that fail to send** come back into the box with their pictures and the reason, in the chat and the session view. Buttons that failed silently now show a message.
- **Live updates** resume about 3 s after an error page. The browser gives up on those for good, for example while Zeus restarts behind `tailscale serve`.
- **Zeus unreachable at launch** shows that screen, not the sign-in screen.
- **Listen** returns from Stop when the sound is blocked or fails, and says so. `voiceAudio.ts` was not changed.

`reliability.test.mjs` covers the server side. `app-failures.test.mjs` runs the real app in Edge or Chrome with a fake server. Both were also run against the old code and failed there. The session view changes are only type-checked.

## Opening Zeus paused a game on AirPlay (parked by the user)

**Status:** the user has set this aside. The 17.13 fix is live but unconfirmed on the iPhone. Do not work on it, research it or ask for the test unless the user brings it up.

**Reported:** with a game streaming from another app over AirPlay, going into Zeus paused it completely, picture and sound. AirPlay stayed connected, and pressing play in that app continued it.

**Observed on the user's phone, all on 17.11**
- Fresh open with no call yet, then the keyboard: the game kept playing (2026-12-24, 03:28:38Z).
- Starting a call stopped it (03:28:59Z). Ending the call, pressing play and switching back to the same Zeus page stopped it again.
- In the voice log, a call opened 10 s after another already said `context running` at 0.0 s; the one after the fresh launch said `suspended`. So the audio outlived its call.
- **Unexplained:** an earlier stop, possibly at the 03:26:20Z return, with no logged call since that page's launch at 03:08:58Z. Listen may explain it: it left audio running the same way and is not logged. That is a guess.

**Cause: well supported, not proven on the phone.** Read in WebKit's `main` source; the user's Safari 27.0 may differ slightly.
- `MediaSessionManagerCocoa::updateSessionState` picks the audio category. A page with an audio element that has played audibly gets the exclusive `MediaPlayback` category, **even while that element is paused**, until its source is gone. Web Audio alone gets the mixing `AmbientSound`. An open mic gets `PlayAndRecord`.
- A running `AudioContext` counts as playing. When the app returns from the background, WebKit activates the session, and activating an exclusive one stops other apps.
- A context suspended by script is not resumed on return; one that was running is.
- With `audioSession.type` set to anything but `auto`, WebKit skips giving the session up. That is why idle Zeus is **not** pinned to `ambient`.
- Before 17.13, Zeus never closed the context or emptied its two elements (reply loudspeaker and native player) after a call or Listen. That gives exactly a running context plus an element that has played.

**Fix** (`voiceAudio.ts`)
- `inCall` is set by the call screen on every render. During a call nothing changes.
- Outside a call, every start and end of playback schedules `release()`: 300 ms after the last sound (longer when the output reports a delay, as Bluetooth and AirPlay do), or 2 s after a tap that led to nothing. It closes the context, empties both elements and puts the session type back to `auto`. The next tap builds everything again, the same path as a first call after launch.
- `ensureRunning()` does nothing outside a call or playback.
- `audioRest.ts` (iPhone only): leaving the app releases at once without timers, so Listen now ends when the app is left. It logs `audio-launch` and `audio-return`: context, elements and session state, at once and after 1.5 s. Never content.
- Ending a call while the recording mic is still opening now closes that mic.

**The user's acceptance check** (first fully close and reopen Zeus, and check the version is 17.13 or later): play the game, open Zeus, type: it keeps playing. Make a call: it may stop. End the call, press play in the game's app, go back to Zeus: it keeps playing. Then call again: loud first chime, loud first reply, working mic.

If it still fails, read the `audio-return` line. `context none, speaker none, native none` means this player holds nothing, so look elsewhere. Anything else means a release was missed.

**What to tell the user:** a call or Listen may still pause the game, and releasing does not restart it. Whether an iPhone web app can hold a call with the mic open without pausing another app's video is an open question. Probably not, unverified. Do not risk the confirmed call fixes for it.

## New in 21.12: highlighting past the screen (simulated only)

`VOICE_VERSION` is `"21.12"`. 21.11 plus `zeus/select-scroll`. Dragging a highlight to the top or bottom of a chat or session now scrolls it (`web/src/selectScroll.ts`); older messages are no longer dropped while part of a highlight is in them. Done criteria and limits: `docs/select-scroll.md`. Tests: `select-scroll.test.mjs`, `select-scroll-check.test.mjs` (a second session's cases), both in the WebKit bench. Two fixes made after that session's check (unpin when going up; start after a single flick) have tests but no second reader.

**Needs the real iPhone:** long press a word, drag the end grip down to just above the message box, then wiggle it: the chat should move up in steps and the highlight should keep growing. The same upward with the start grip. Then Copy and paste somewhere to check the whole text came. Check that the grips and Copy menu survive the scrolling, and try it once during a call.

## Must not regress (confirmed by the user on the iPhone)

- Loud first chime and loud first reply; the mic opens; talk-over works on the loudspeaker; the call goes on after an interruption.
- Phone alerts arrive for real questions. The darkness at the bottom of the chat. Text wraps in the message box.
- Leaving and returning during a live call restarts the mic (simulated only, keep it).

## Known bugs and suspicious spots (seen, not fixed)

- **A session message whose reply from Zeus is lost** shows as unsent although T3 may have it. Unlike chat, that route has no repeat protection.
- **`ensureCoordinatorThread`** treats any failed read as "thread gone", so one dropped read could start a new Chief of Staff thread. Only possible once that thread is no longer among the 80 most recent.
- **A failed save of `state.json`** is only retried at the next change.
- **Tasks forms** (add loop, new schedule) keep the text when they fail but show no reason.
- **Listen is not logged**, so the voice log cannot tie an audio problem to it.
- **Leaving the app during a call keeps the context running**, even with the mic off or muted. Returning to that open call will probably pause another app. Kept on purpose, but a muted call could let go.
- **`hintDuplex` can remember the warm-up's `playback` type** and restore it on cleanup, if the two overlap at call start. `release()` now clears it after a call; within a call it is unverified.
- **`screen-return` is skipped when the sizes have not changed** (`reportViewport` drops repeats). Its absence does not mean there was no return. Use `audio-return`.
- **Sheets with `fixed inset-0`** may stop 53 px short in the short-height state (see "Bottom gap").
- **Session screen:** its messages stop above the message box instead of running behind it, and have no reactions.
- `reactions.test.mjs` takes about 37 s because existing voice code leaves a timer running.

## New in 16.8 to 17.0

**1. Zeus notices when a session waits on the user** (`server/src/duet/waits.ts`, `service.ts`, `DuetCardView.tsx`, `waits.test.mjs`)

- Open secret cards and permission approvals are found in the thread's activity: `secret_request` and `approval_request` items with status `waiting`. T3's pending-request list does not return them. They get a card that only links to T3. Plain questions at the end of a final reply get a card that can be answered in Zeus.
- Each wait makes one card and one phone alert. The alert never contains the question. Cards close when the wait is answered, cancelled or timed out.
- **Any message to a session cancels its open secret card or approval in T3.** Zeus's server therefore refuses to send while one is open. The coordinator can also call `t3_thread_send` directly; there the rule is only an instruction, not enforced.
- A follow-up that was withdrawn before it started no longer makes finished work look cancelled.
- The plain-question detector is a set of rules, not a model. It was tuned on real replies, so expect an occasional miss or extra card.

**2. The end of the latest reply stays visible** (`web/src/followLatest.ts`, `FeedView.tsx`, `SessionView.tsx`, `follow-latest.test.mjs`)

- The old scroll ran only on new text, so buttons, pictures and cards that arrived later were left behind the message box. The chat now follows its own height while the user is at the end. Only the user moving up turns that off.

**3. Always-moving top icon** (`web/src/emblemMotion.ts`, `DuetEmblem.tsx`, `.duet-lens` in `index.css`, `emblem-motion.test.mjs`)

- Uneven purple blob, resistor zigzag, still glass button at 56 px (menu button is 48). About 30 drawings a second. It stops under Reduce Motion, in the background and off screen. `thinking` and `active` run faster and wider than idle. Tune it in `EMBLEM_MOOD`.
- Since 17.9, every 5 to 13 seconds while idle it also does one small move at random: blink, double blink, wobble, tilt, bounce, stretch or a slow spin. They use the same drawing loop, so the same pauses apply. Tune them in `EMBLEM_MOVES` and `MOVE_GAP`.
- In `index.css`, write only `backdrop-filter`. Adding the `-webkit-` line by hand makes the build drop the standard one, which removed the blur on desktop browsers.

**4. Call-start chime** (`web/src/callChime.ts`, `/api/voice/start-sound`, `call-chime.test.mjs`)

- Plays once per call, when the mic opens. Trimmed to 0.8 s and lowered to 40% of the recording in code; the file itself is unchanged. It bypasses the reply path, so talk-over and speaker routing are not involved. It stops when the user speaks, and nothing waits for it.
- **The sound file is not in git.** It is the user's choice, in `.duet-data/sounds/call-start.mp3`. Its name suggests Pixabay, whose license bars passing files on by themselves, so do not commit it unless the user confirms the rights. Without the file, the old short tone plays.
- Each chime writes a `start-chime` line to the voice log: how long the mic took to open, and the kind of output.

## Reactions (17.12, not yet confirmed by the user)

- **Data:** `DuetMessage.reactions` is a list of `{emoji, by: "user"|"zeus", at, toldAt?}`. Old plain strings load as Zeus's (`loadReactions`). `reactionAnswer` holds a thumb on its way to whoever asked. Rules live in `server/src/duet/reactions.ts`, which the web app also imports, so keep Node and newer regex syntax out of it.
- **To Zeus:** a reaction starts no turn. `takeReactions` adds each one once, with a masked excerpt, to the next chat or call turn, whichever comes first, and puts it back if the send fails.
- **Thumbs as answers:** `openAnswer` accepts only the newest open question that is clearly yes or no. It waits 5 s (`answerDelayMs`) with Undo, then sends once: `sendChatMessage` for Zeus, `answerReply` or `respondToPendingRequest` for a session, after `assertNoOpenCard`. Deleting, pushing, deploying, paying, approving and secrets never count as thumb questions, and approval cards are never touched. A restart during the wait sends nothing. A send T3 did not confirm becomes `unsure` and is never repeated.
- **Zeus reacting:** `duet-react` works in chat and on calls. A reaction alone to a message with a question mark counts as no reply.
- **Screen:** the React control under each message opens the picker, which also has "Copy". Badges take up room below the bubble, so they never cover text or the end of the chat.
- **Limits:** no vibration on iPhone, because Safari does not support it. Session-screen messages come from T3 and have no reactions.

## Phone alerts (17.10, a real question alert was confirmed by the user and by its receipt)

- **Likely cause of the missed alerts:** the app had been deleted and re-added to get updates. Old registrations stayed behind, and Apple kept accepting alerts for them. `accepted` therefore never proves delivery; only `displayed` does.
- On 2026-12-24 two old registrations without a single receipt were removed with the user's approval. One remains, and its test alert was confirmed by the user. The push key was not changed.
- `push.ts` keeps the last 20 alerts per device (kind and times: queued, accepted, received, displayed), never their text. Since 21.1 a line is written when an alert was sent or given up, not when it was queued, and none for a reply read first. The phone's worker keeps a receipt it could not send, and the app sends it when next opened.
- On opening, the app checks its registration, renews it if it can, writes a `push-check` line to the voice log, and warns if alerts are off on that device.

## Chat fades that skip the controls (17.11; the user confirmed the bottom darkness)

- See-through glass shows any fade lying behind it, so changing the layer order cannot keep a button clear. `ChatFade.tsx` measures the floating controls and cuts them out of the top fade and the bottom darkening with a clip path (`fadeHoles.ts`, `fade-holes.test.mjs`). It measures again only when a control moves, never while scrolling.
- A new floating control is picked up if it uses `.duet-glass`, `.duet-lens` or `.duet-composer-pill` inside an element marked `data-chat-bar`, or in `.duet-nav`.
- Put the clip on the fade's own layers. On their parent it would switch the blur off.

## Clearer glass (17.8, not yet confirmed by the user)

- All glass buttons are more see-through (`--glass-bg` and `.duet-glass` in `index.css`). The bottom bar, call button and call controls now use the same `.duet-glass` as the top. The message box has slightly more frost so typing stays readable.
- Chat runs to the bottom edge of the screen, behind the message box and the icons. In 17.11 it darkens gradually towards that edge (near-black in dark mode, the page colour in light mode). The list's bottom padding keeps the last reply above the box. The session view is laid out differently: its messages still stop above its message box. Reduce Transparency still gives solid buttons.

## First sound on the loudspeaker (17.6) and interruptions (17.5), both confirmed by the user

- **Quiet first sound.** The first chime, and sometimes the first reply, came from the earpiece. In the `talk-over` log line, an `echo` near -30 dB is the earpiece and near 0 dB the loudspeaker; the `system speaker` text is wrong in that case. Best explanation, from the speaker test and call logs: the first mic a page opens moves iOS to the earpiece until something has played after that mic closed. 17.5 only played something before the first mic, and one of its calls still had a quiet first reply (-35 dB).
- **17.6:** `warmSpeaker()` in `voiceAudio.ts` runs twice per call, always with the mic closed. First with the chime itself, before the mic opens (`speaker ready`), then with an inaudible moment while Zeus thinks about the first turn (`speaker again ready`). The mic therefore opens about 0.6 s later at the start of a call, after the chime instead of before it; the call mark brightens when it is open. The user confirmed the first chime is loud after a full close and reopen.
- **Interruptions.** 17.4 rejected a mic that opened within 150 ms on every turn, which cost up to 2.5 s after an interruption. That check now ends once the mic has opened in the call, and later restarts show no text. The audio self-check runs once per call.

## Call start on the iPhone (17.4, calls confirmed by the user)

Calls in the installed app were sometimes silent on 2026-12-24. The voice log shows a pattern: all four calls where the mic claimed to open at once (0.0 s) heard nothing; calls that worked took 0.4 s or more. One silent call opened normally (1.3 s) and one never logged an open, so there may be more than one cause.

- `web/src/listenGuard.ts` watches every mic start (`listen-guard.test.mjs`): opened too fast, never opened, open without words for 7 s on a new call, cut off by an error. It restarts the mic by itself, then says what is wrong. The time limits are at the top of the file.
- `checkAlive` in `voiceAudio.ts` tests that the audio clock moves each time the mic opens, and wakes or replaces dead audio. `unlock` now also wakes the iOS "interrupted" state.
- Leaving the app releases the mic; coming back restarts it. A call opened before T3 is connected starts once it is.
- The call mark is dim until the mic is really open. On the iPhone the chime now comes before that (17.6).
- Each step writes a `mic` line to the voice log, with version and app or browser, never what was said. Read those first if a call is silent. A `start-chime` line without `mic` lines means the phone still runs 17.0.
- The installed app keeps running an old version until it is fully closed.

## Shipped earlier

| What shipped | Where |
|---|---|
| Talk-over (barge-in) works again: the echo filter now learns equally fast at all sample rates (16.2). The user confirmed it; headset, USB and car routes were only simulated | `bargeIn.ts`, `echoModel.ts` |
| Less lag: shorter spoken replies, and short answers no longer wait for the longer "unfinished sentence" pause | `contextBuilder.ts`, `turnPause.ts` |
| Voice model is Sonnet 5.5 (saved setting; chat stays on Opus 5.6). About 6.4 s → 5.0 s per turn | `pickFastVoiceModel` in `service.ts` |
| A refused fresh-context send is retried on the existing session; raw errors are never spoken | `service.ts`, `T3McpError.refused` in `mcpClient.ts` |
| Pictures can be added during a call and go with the next thing said | `FeedView.tsx`, `callAttachmentsRef` in `App.tsx` |
| Bottom gap fix, plus a log of screen sizes | `viewport.ts`, `--screen-height` in `index.css` |
| Message box grows to 6 lines, Return adds a line on touch devices, one-line hint | `messageBox.ts`, `.duet-composer-input` in `index.css` |
| Voice icons hide while there is typed text, so the box is wider | `FeedView.tsx`, `SessionView.tsx` |

## Bottom gap: what is known

The installed iPhone app (375x812) alternates between two states with the `black-translucent` status bar:

| | innerHeight, 100dvh | clientHeight, 100svh | 100lvh | top inset |
|---|---|---|---|---|
| Full | 812 | 759 | 812 | 53 |
| Short | 759 | 759 | 812 | 53 |

The old code used the short number, which put the nav pill's bottom at 736, exactly as in the user's screenshot. The app height is now `min(100lvh, 100dvh + top inset)`, which is 812 in both states. `--app-height` is set only while the keyboard is open.

- The logged short readings are all with the keyboard open. A short state with the keyboard closed has only been simulated on this build.
- `theme.ts` switches the status bar style from `default` to `black-translucent` after load in dark mode. Whether that triggers the flip is unknown.
- Sheets that use `fixed inset-0` or `bottom-0` follow the short height, so they could stop 53 px early. Not seen on the phone.
- Readings are `screen-launch`, `screen-return`, `screen-typing` and `screen-rotate` lines in `.duet-data/voice-events.log`. They hold sizes and display modes only. Remove `reportViewport` once the fix is confirmed.

## Not confirmed on the iPhone

- 19.1: the iPhone list in "New in 19.1" (below). Then 18.0 to 19.0: everything in "New in 18.0 to 19.0". First check that calls still behave as under "Must not regress", since 18.1 changed the call screen.
- 17.14: see "Fixed in 17.14".
- 17.13 (the AirPlay part is parked): the second call in one session still has a loud chime, loud first reply and a working mic, now that its audio is rebuilt; Listen reaches its last word on Bluetooth.
- Reactions: the React control under each message; Undo; the picker with the keyboard open.
- The end of replies staying visible: short and long, with reply buttons, after reopening, in a call, and in a session.
- The moving icon: looks right, runs smoothly, no noticeable battery cost.
- The call-start chime (loudspeaker confirmed): on headphones and in the car; quiet enough; never picked up as speech; first words not lost.
- Filling in a real secret card has not been tried from start to finish; cancelling and timing out have.
- The gap staying away after launch, app switching, typing and rotation.
- Voice icons hiding while typing. (The user has confirmed that text wraps.)
- Adding a picture during a call.
- "Open mic early (test)" in voice settings, off by default. It may save about 0.5 s, but could move sound to the earpiece.
- The user's choice from the blind A/B/C voice listening test. Until then speed stays 1.04 and sentence grouping stays off. Do not reveal which sample is which.

Confirmed by the user: talk-over works on the loudspeaker.

## Open loops

- **Bluetooth car speaker: parked by the user.** Code exists and passed simulation, but was never proven in the car. Do not work on it unless asked.
- **Model questions: working, no partial code.** Questions from T3 sessions show as answerable cards in chat, tasks and the session view (`QuestionForm.tsx`, covered by `questions.test.mjs`).
- **Phone alerts:** see "Phone alerts" above. Keep the existing push key; the user chose not to replace it.
- **Voice step 2:** built in 18.1. Left: whether the real model hands long work to a session as told.
- **Open question:** should the SAML account be excluded from automatic account switching?

## Next steps

1. Get the iPhone result for 18.0 to 19.0, then ask whether to commit 17.12 to 19.0. Take further bugs from the list only if the user wants them.
2. Get the user's iPhone result for the other items under "Not confirmed". For the gap, compare it with the `screen-*` lines in the voice log. If it is back, fix that first.
3. If it holds, remove `reportViewport` and check whether any sheet stops short of the bottom.
4. After that, ask for the listening-test choice. Do not start on it unasked.

## Build, test, deploy

```
npm run typecheck
npx tsx --test scripts/*.test.mjs      # 270+ tests, about a minute
npm run build                           # writes dist/web and dist/server
npm run status -- --json                # expect healthOk and t3Connected true
```

`npm run build` replaces the live web files at once. A web-only change is live after that, with no restart, but do not build during a call. Server changes also need a restart. Bump `VOICE_VERSION` in `VoiceModeOverlay.tsx` with each release so the user can see which one the phone runs. To try a build first, send it elsewhere inside the repo (the server needs `node_modules`), then delete it:

```
npx vite build --config web/vite.config.ts --outDir "<repo>/dist-test/web" --emptyOutDir
npx tsc -p server/tsconfig.json --outDir "<repo>/dist-test/server"
```

Run that copy with a different `ZEUS_PORT`, `ZEUS_DATA_DIR` and `T3CODE_HOME`, so it never touches the real data or T3.

Before restarting:
1. Check that the Chief of Staff and Live Voice threads have no active run (`t3_thread_read`, `activeRunId`).
2. Check that `.duet-data/voice-events.log` has been quiet for over 60 seconds.
3. Stop only the process listening on 4310, then start `dist/server/index.js` detached as described in AGENTS.md.

## Pitfalls

- A test that simulates a call must set `player.inCall = true`, or the player closes its audio 300 ms after each sound.
- `reactions.ts` and `usageRules.ts` in the server are also bundled for the web: no Node APIs, and no newer regex syntax that older iOS cannot load.
- A restart just before a call broke voice once: the first turn asks T3 for fresh context, which T3 refuses if it thinks the session has background work. It now falls back, but still avoid restarting near a call.
- T3 delivers Claude replies whole, not streamed. Model start time and the phone's mic opening (about 1.2 s) are the main delays left.
- Headless Edge cannot reproduce iPhone sound routing or the short-height state. For layout tests turn on focus and touch emulation, or `focusout` and `pointer: coarse` silently do nothing.
- `navigator.standalone` is used to detect the installed app, because `display-mode` is reported as unreliable on some iOS versions.
- Commits `46374de` and `36bd258` each have one type error on their own; later commits are clean.
- Use only free Edge voices; Brian is the default. No paid voices or new accounts.
- Title benchmark threads `[zeus-internal] …` so they stay out of the feed, archive them afterwards, and never use the user's live voice thread.
- `follow-latest.test.mjs` runs the real scroll code in Edge or Chrome and skips that part if neither is installed.
- `.duet-data/` holds access tokens and push keys. It is git-ignored; never commit or print it.
