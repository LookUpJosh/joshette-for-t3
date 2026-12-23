# Handoff: Zeus for T3

Updated 2026-12-23. Setup, run and security rules are in [AGENTS.md](./AGENTS.md). This file covers the current state only.

## What is live

**Voice 16.7** runs on the user's PC at `127.0.0.1:4310` and reaches the phone through `tailscale serve`. It is built from the commit that contains this file. The version shows in voice settings (the empty circle at the top during a call). Close and reopen the app to load a new build.

**Git:** everything is committed on local `main`, which is 26 commits ahead of `origin/main` counting this file's latest update. **Nothing has been pushed; the user has not decided on that.** The work below is in `afd3638`, except talk-over and speaker routing, which are in `36bd258`.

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

- The gap staying away after launch, app switching, typing and rotation.
- Voice icons hiding while typing. (The user has confirmed that text wraps.)
- Adding a picture during a call.
- "Open mic early (test)" in voice settings, off by default. It may save about 0.5 s, but could move sound to the earpiece.
- The user's choice from the blind A/B/C voice listening test. Until then speed stays 1.04 and sentence grouping stays off. Do not reveal which sample is which.

Confirmed by the user: talk-over works on the loudspeaker.

## Open loops

- **Bluetooth car speaker: parked by the user.** Code exists and passed simulation, but was never proven in the car. Do not work on it unless asked.
- **Model questions: working, no partial code.** Questions from T3 sessions show as answerable cards in chat, tasks and the session view (`QuestionForm.tsx`, covered by `questions.test.mjs`).
- **Phone alerts: working code, no partial code.** Web Push for finished, failed and waiting sessions (`server/src/duet/push.ts`, `web/public/push-worker.js`, covered by `session-updates.test.mjs`). Two devices are registered and Apple's push service accepted the latest alert for both, but the last alert has no receipt from the phone, so whether it was shown is unconfirmed. If alerts arrive twice, one registration may be an old install. Keep the existing push key; the user chose not to replace it.
- **Voice step 2, not started:** check-ins while long work runs, staying available during lookups, and announcing finished work only in gaps. Ask before starting.
- **Push to GitHub:** waiting for the user's decision.
- **Open question:** should the SAML account be excluded from automatic account switching?

## Next steps

1. Get the user's iPhone result for the items under "Not confirmed". For the gap, compare it with the `screen-*` lines in the voice log. If it is back, fix that first.
2. If it holds, remove `reportViewport` and check whether any sheet stops short of the bottom.
3. Ask the user which comes next: voice step 2, the listening-test choice, or pushing to GitHub. Start none of them unasked.

## Build, test, deploy

```
npm run typecheck
npx tsx --test scripts/*.test.mjs      # 75 tests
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
- `.duet-data/` holds access tokens and push keys. It is git-ignored; never commit or print it.
