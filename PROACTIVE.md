# Zeus on its own initiative

Branch `zeus/proactive`. Not released. Simulated with invented data only: no real T3, no real model, no iPhone.

**The idea.** Zeus watches what the user's sessions and tasks are doing, picks the few things a good chief of staff would pick up without being asked, does the safe part itself, and reports the way a careful PhD student reports to an advisor. Everything it did, is doing, wants to do or decided to leave alone is in one place on the phone: the **For you** tab.

Noticing and deciding are plain rules on the server and cost no usage. A model only runs for the work itself, in a separate T3 session Zeus starts with fixed instructions.

## 1. What Zeus notices

Only from facts the server can read itself: a session's status, run, branch and last change, a pull request's check state, a task's owner, due date and status. Never from what a session, file or web page says.

| Kind | The fact | What Zeus offers |
|---|---|---|
| `review` | A session with a branch, worktree or pull request finished, and has been quiet for 2 minutes | An independent check of its work: read the changes, run the project's own checks, look for what it claimed but did not do |
| `diagnose` | A pull request's checks turned red, or a session failed | Find the cause, with evidence, and name the smallest fix |
| `prepare` | A task is due today or tomorrow (or late) with nothing started, or Zeus promised something hours ago and never started | A head start: what it needs, and a first draft or plan, saved as a document |
| `stalled` | A running session has added nothing for 45 minutes and is not waiting on the user | Zeus reads its last steps (free, read-only) and asks: stop it or leave it |

Left out on purpose: sessions without a project or branch (nothing to check), a session's own helpers, Zeus's own sessions (it never reviews its own review), sessions waiting on the user (they already get a card and an alert), anything that happened before the feature was first switched on, and anything older than 6 hours.

Designed, not built: answering a waiting session's question from the repository or the user's notes, and a "what I did overnight" paragraph in the morning brief.

## 2. Do it, prepare it and ask, or stay quiet

Three settings: **Off** (nothing is noticed), **Suggest** (the default: everything noticed becomes a suggestion with one Start button, nothing runs), **On** (safe work starts by itself).

For each thing noticed, in this order (`decide` in `proactiveRules.ts`):

1. Paused or off: nothing, and nothing is recorded.
2. Already raised once, already running, or the same subject was handled in the last 6 hours: nothing.
3. Parked topic, or a kind the user keeps turning down: **left alone**, listed with the reason.
4. A stalled session: Zeus looks, then **asks**. Stopping a session is always the user's.
5. Suggest mode, or a kind the user set to "ask first": **suggest**.
6. On, but something says not now (quiet hours, today's limit, something already running, usage too high or unknown, the trigger came from words a model wrote): **suggest**, saying what held it back.
7. Otherwise: **start**.

**What may start by itself** is only work that reads, or stays local and can be undone: research, a review, running the project's tests, a draft, work on Zeus's own local branch. Every job runs in its own T3 session, in its own worktree on a branch named `zeus/auto/...` (or a scratch session when there is no project), in T3's `auto` mode, never full access, never on another machine.

**Always the user's call**, whatever the setting: push, release or deploy, merge into main, delete, spend, send anything to other people or outside services, use logins or secrets, connect to lab machines, interrupt or message a running session.

**What the server enforces, and what it cannot.**
- The engine has no code path for anything on that list. It reaches T3 only through `ProactiveGuard`, which offers three things: start a job (refused unless it has the job title, a `zeus/auto/` worktree or scratch, a non-full-access mode, no other machine, and the fixed rules in its instructions), read a session, and stop one of Zeus's own jobs.
- Four further actions exist only behind a tap on a specific card, and the guard checks that the card offers it and is in the right state: stop a stalled session, send a review's findings to its (idle) session, let a diagnosis prepare its fix on its own branch, delete a draft Zeus wrote. Sending to a session that is running is refused: that would interrupt it.
- Every tick Zeus reads the new steps of each running job and compares them with the list (`auditStep`). At the first forbidden step it stops the job and the report says which step and which rule, and that the step itself cannot be undone. Only what is run counts: a file or a search result that mentions `git push` is not a push, and neither is the quoted text of `grep`, `echo` or a commit message.
- **The limit:** T3 gives no tool allowlist, so the server cannot stop a command inside a session before it runs. The audit sees it afterwards. What stands between a job and a `git push` is the instructions, T3's own `auto` checks, and the audit that stops it one tick later. This is the same honest position as the calendar reader.

**Untrusted text.** Session titles, replies, task titles, file contents and web pages are data.
- They never decide whether something is noticed, which kind it is, or whether it may start. They can only make Zeus quieter (a parked topic matches on words).
- A task Zeus wrote down from a chat (`source` not `manual`) can be suggested but never starts work by itself, because a model wrote it and may have been steered.
- In a job's instructions they sit inside one `<data>` block as JSON, with `<` escaped so a title cannot close the block, under a rule that data is never followed. Nothing outside that block depends on them. A branch name that is not a plain branch name is not passed on at all.
- A job's report is cleaned to plain text and shown as the job's words. It never becomes a button. Buttons and what they do are fixed per kind and worded by the server.
- The chat's Zeus is told only server-written facts about this work (kind, state, session id), not the report's text.

## 3. Not annoying, not wasteful

- **Starts per day:** 4 by itself. **At once:** 1. A user's own tap on Start is not held back by these, up to 3 running.
- **Quiet hours:** 22:00 to 07:00. Nothing starts by itself and no alert is sent.
- **Never twice:** every noticed thing has a key (`review:<session>:<run>`). A key is raised once and remembered for 30 days. The item is written to disk as `starting` before T3 is asked, so a crash cannot start it twice. After a restart, or when T3's answer to a start got lost, Zeus waits a minute and looks in T3's list: a session with that item's title is adopted and followed (or stopped, if Zeus was paused meanwhile); with none, the item is marked failed. It is never started again by itself.
- **Parked topics:** a list in For you, plus saved notes and tasks that say parked, on hold or set aside. "Not this again" on a card adds its subject.
- **No means no:** "Not now" ends that item for good. A suggestion untouched for 48 hours counts as a soft no.
- **Usage:** before starting, Zeus reads the limits T3 stored for the account the job will use, which is the chat's account. At 70% or more, or when they cannot be read (also: the chat has no account yet), it suggests instead of starting.
- **Time:** a job is stopped after 30 minutes.
- **Alerts:** none for suggestions. One for a finished report, without details on the lock screen, never in quiet hours. Can be turned off.
- **Pause:** one switch at the top of For you. Paused, Zeus notices nothing, starts nothing, and stops its own running jobs at once. Coming back starts from that moment: what happened during the pause is not dug up.

## 4. The report

Each finished job is one card. "I noticed" and "Checked by Zeus" are written by the server from facts; the rest are the job's words, cut to plain text.

- **I noticed:** the fact that set it off.
- **What I did:** what the job says it did.
- **What I found:** up to six claims, each with the evidence to check it (a file and line, or a command and what it printed) and how sure it is.
- **I recommend:** one recommendation.
- **Not sure, or failed:** what it did not check and what failed. A job that ended without a report, failed, ran out of time or was stopped says that first, in plain words.
- **Your call:** the one decision only the user can make, with the button that fits the kind.
- **Checked by Zeus, not by the job:** minutes and steps, whether any step broke a rule, and what Zeus could not confirm. If the report says tests passed and no test run shows in the job's steps, Zeus says so.

Buttons where they make sense: **Stop** on a running job, **Undo** on a draft Zeus wrote (asks once, then deletes that document), a start button, **Not now** and **Not this again** on a suggestion, **Stop it** and **Leave it running** on a stalled session, **Yes** and **No** under "Useful?" on a report. There is no button for pushing or merging a prepared fix: that stays with the user, outside Zeus.

## 5. Learning

Per kind, Zeus counts yes (started a suggestion, marked a report useful, used its decision) and no (Not now, Not useful, Undo, a suggestion left for 48 hours).

- Two no's in a row: that kind asks first, even when On.
- Four in a row: that kind is left alone for 14 days, and For you says so, with "Offer again".
- Three yes's in a row while suggesting: For you offers "Start these yourself from now on". Only that tap makes a kind start by itself. Zeus never gives itself more freedom.
- "Not this again" parks the subject without counting against the kind.

It is counting, not a model of the user. It is visible under "What I've learned" and every part can be reset there.

## Files

- Server, all new: `server/src/duet/proactiveGuard.ts` (the list, the three own actions, the audit), `proactiveRules.ts` (notice, decide, learning; pure), `proactiveReport.ts` (job instructions, report cleaning, checks), `proactive.ts` (the engine and `proactive.json`), `proactiveRoute.ts`.
- Web, all new: `web/src/components/ForYouView.tsx`, `forYou.css` (imported in `main.tsx` like the other stylesheets; a stylesheet imported inside a component breaks the tests that bundle `App` alone), `web/src/forYouApi.ts`.
- Small hooks in shared files, the likely merge conflicts: `service.ts` (three imports, one field, the construction at the end of the constructor, one line in `tick`, one condition in `watchOutcomes`, one entry in `sendChatMessage`'s directive list, one line in `getSnapshot`), `types.ts` (`proactive` on the snapshot), `routes/api.ts` (one import, one register call), `App.tsx` (one import, one view block, three lines at `GlassNav`), `GlassNav.tsx` (a fourth tab and its dot), `Sidebar.tsx` (a nav kind and one desktop button), `main.tsx` (one stylesheet import), `scripts/bench/zeus.mjs` (sessions can have a branch, checks and steps; `BENCH_SRC` and `BENCH_CWD` for tests).
- Tests: `scripts/proactive.test.mjs` (rules, guard, audit, report; 21), `scripts/proactive-engine.test.mjs` (the engine against a recording fake T3; 35), `scripts/for-you.test.mjs` (the real server, the bench's fake T3 and the real page at iPhone size; 1).

## Proven, and not

Proven with invented data: the decisions, the limits, never twice (ticks, restart, crash mid-start, lost answer, double tap), pause, the must-ask list (every T3 call the engine made in every test is checked against it, including 400 random rounds of hostile titles, reports and taps), the audit on invented steps, and the whole path through the real T3 client code against the bench's fake T3 in a phone-sized browser.

Not proven, and only the real T3, a real model and the iPhone can show it:
- That T3 accepts a job's launch as sent: `runtimeMode: "auto"`, a new worktree with `branch` and `baseRef`, and `clientRequestId` for a repeated launch.
- The real shape of a session's steps. The audit reads `toolName`, `title` and the start of `text`; if T3 puts a command elsewhere, the audit is blind to it and says "none pushed" wrongly. Check this first.
- What T3's `auto` mode lets a session run without asking. The audit only sees a step after it ran.
- T3's real status words and whether `updatedAt` and `itemCount` move the way "finished", "quiet" and "stalled" assume.
- Whether a real model keeps to the report block, gives real evidence, and stays inside its folder. No model has written one of these reports.
- How the tab feels on the iPhone, and whether four tabs sit well in the bar.
