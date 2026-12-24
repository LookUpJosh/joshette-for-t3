# Handoff: Zeus for T3

Updated 2026-12-23. Setup, run and security rules are in [AGENTS.md](./AGENTS.md). This file covers the current state only.

## What is live

**Voice 17.11** runs on the user's PC at `127.0.0.1:4310` and reaches the phone through `tailscale serve`. The version shows in voice settings (the empty circle at the top during a call). To update on the phone, fully close and reopen the app. Do not delete and re-add it to the Home Screen: that most likely drops its alert registration.

**Git:** `main` matches GitHub up to `d9da1cc`. The items under "New in 16.8 to 17.0" came after that; run `git status` and `git log origin/main..` to see whether they are committed or pushed. The repo is public. Committing and pushing each need the user's approval, and a push needs the user's GitHub sign-in: set `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never` so it cannot hang.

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

## Phone alerts (17.10, a real question alert was confirmed by the user and by its receipt)

- **Likely cause of the missed alerts:** the app had been deleted and re-added to get updates. Old registrations stayed behind, and Apple kept accepting alerts for them. `accepted` therefore never proves delivery; only `displayed` does.
- On 2026-12-24 two old registrations without a single receipt were removed with the user's approval. One remains, and its test alert was confirmed by the user. The push key was not changed.
- `push.ts` keeps the last 20 alerts per device (kind and times: queued, accepted, received, displayed), never their text. The phone's worker keeps a receipt it could not send, and the app sends it when next opened.
- On opening, the app checks its registration, renews it if it can, writes a `push-check` line to the voice log, and warns if alerts are off on that device.

## Chat fades that skip the controls (17.11; the user confirmed the bottom darkness)

- See-through glass shows any fade lying behind it, so changing the layer order cannot keep a button clear. `ChatFade.tsx` measures the floating controls and cuts them out of the top cloud and the bottom darkening with a clip path (`fadeHoles.ts`, `fade-holes.test.mjs`). It measures again only when a control moves, never while scrolling.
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
- **Voice step 2, not started:** check-ins while long work runs, staying available during lookups, and announcing finished work only in gaps. Ask before starting.
- **Open question:** should the SAML account be excluded from automatic account switching?

## Next steps

1. Get the user's iPhone result for the items under "Not confirmed". For the gap, compare it with the `screen-*` lines in the voice log. If it is back, fix that first.
2. If it holds, remove `reportViewport` and check whether any sheet stops short of the bottom.
3. After that, ask the user which comes next: voice step 2 or the listening-test choice. Start neither unasked.

## Build, test, deploy

```
npm run typecheck
npx tsx --test scripts/*.test.mjs      # 120 tests
npm run build                           # writes dist/web and dist/server
npm run status -- --json                # expect healthOk and t3Connected true
```

`npm run build` replaces the live web files at once. Server changes also need a restart. To try a build first, send it elsewhere inside the repo (the server needs `node_modules`), then delete it:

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

- A restart just before a call broke voice once: the first turn asks T3 for fresh context, which T3 refuses if it thinks the session has background work. It now falls back, but still avoid restarting near a call.
- T3 delivers Claude replies whole, not streamed. Model start time and the phone's mic opening (about 1.2 s) are the main delays left.
- Headless Edge cannot reproduce iPhone sound routing or the short-height state. For layout tests turn on focus and touch emulation, or `focusout` and `pointer: coarse` silently do nothing.
- `navigator.standalone` is used to detect the installed app, because `display-mode` is reported as unreliable on some iOS versions.
- Commits `46374de` and `36bd258` each have one type error on their own; later commits are clean.
- Use only free Edge voices; Brian is the default. No paid voices or new accounts.
- Title benchmark threads `[zeus-internal] …` so they stay out of the feed, archive them afterwards, and never use the user's live voice thread.
- `follow-latest.test.mjs` runs the real scroll code in Edge or Chrome and skips that part if neither is installed.
- `.duet-data/` holds access tokens and push keys. It is git-ignored; never commit or print it.
