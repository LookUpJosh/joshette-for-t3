# Handoff: Zeus for T3

Updated 2026-12-23. Setup, run and security rules are in [AGENTS.md](./AGENTS.md). This file covers the current state only.

## What is live

**Voice 16.7** runs on the user's PC at `127.0.0.1:4310` and reaches the phone through `tailscale serve`. It is built from the commit that contains this file. The version shows in voice settings (the empty circle at the top during a call). Close and reopen the app to load a new build.

**Git:** everything is pushed to GitHub on branch `main`. The final code commit is `bdbd1a2709f8434331af9cdd42437a1a92d74d80`; only updates to this file come after it. The repo is public, and each new push needs the user's approval. The work below is in `afd3638`, except talk-over and speaker routing, which are in `36bd258`.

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
- **Open question:** should the SAML account be excluded from automatic account switching?

## Next steps

### First: the end of Zeus's latest reply is hidden behind the message box

Reported by the user; not started. On the iPhone the chat stops short, and the user has to drag it up to see the end of the message. Seen 2026-12-23 at 5:47 PM, in the main chat, keyboard closed, not on a call.

- **Evidence:** two user screenshots, kept off GitHub; Zeus will give them to the next session. Before dragging, only the tops of the suggested reply buttons show above the message box. After dragging, they are fully visible with room to spare. So there is enough bottom space; the chat just does not scroll all the way.
- **Likely cause, from reading `FeedView.tsx`, not reproduced:** the auto-scroll effect runs only when the message count, last message's content, activity count or `inCall` changes. The suggested reply buttons depend on `onSuggest`, which is only passed when `!sending`, so they can appear after that scroll and add height that nothing follows. The resize observer in `messageBox.ts` watches the message box and composer, not the chat content.
- **Also check:** during the smooth scroll, `handleScroll` can see more than 140 px remaining and set `isNearBottomRef` to false, which would block later follow-up scrolls.
- **Suggested direction:** follow changes in the chat content's height (for example a `ResizeObserver` on the list content) while the user is at the bottom, and only let a real user scroll turn following off. Never pull the user down if they have scrolled up to read.
- **Done when:** the whole reply, its Listen/Copy row and the reply buttons are visible above the message box without dragging, for short and long replies, cards and pictures that load late, on reopening the app, and in a call. Check the session view for the same problem. Add a regression test, and have the user confirm on the iPhone.

### Then: always-moving top icon

Requested by the user; not started. The small icon at the top middle of the app should move gently all the time, including when no call is on. The reference is the Claude Duet iPhone app, as the user described it. How that app builds it is unknown.

- **Today:** `DuetEmblem` (`web/src/components/DuetEmblem.tsx`), used in the `App.tsx` header at size 40, is a still purple circle with a resistor zigzag. It only breathes in the `thinking` and `active` states. The sidebar and sign-in screens use the same component.
- **Line: keep the resistor zigzag** (the user's decision, 2026-12-23). Do not replace it with a brush wave. It crosses the middle and sticks out past both sides of the blob. It can have a slightly hand-drawn, varying thickness, as long as it still reads clearly as the zigzag.
- **Blob:** slightly uneven and hand-drawn-looking, instead of a perfect circle.
- **Button:** round clear glass with a thin dark edge, a little bigger than the menu button, with a soft glow near the bottom. The glass stays still; only the drawing inside moves. Chat text fades and blurs as it scrolls behind it.
- **Motion:** slow and small. Starting points, not measurements: 4 to 8 second eased loops, 2 to 5% size change, slight turn or drift.
  - Blob outline: about 6 to 8 points that drift in and out.
  - Zigzag: peak heights rise and fall slowly and slightly out of step, with rounded joins. Avoid sliding the peaks sideways quickly, since sharp corners can look jittery.
  - Run size, rotation and color on loops of different lengths, so it does not visibly repeat and has no jump at the seam.
- **States:** it is not driven by the voice. Keep `thinking` and `active` distinguishable from idle.
- **Stillness:** hold still when Reduce Motion is on, and pause when the app is in the background.
- **Colors:** the user asked earlier to keep Zeus's original colors, so default to the purple, not the reference's terracotta.
- **Check:** smoothness and battery-friendliness on the iPhone, where it is always visible.

### Also

1. Get the user's iPhone result for the items under "Not confirmed". For the gap, compare it with the `screen-*` lines in the voice log. If it is back, fix that first.
2. If it holds, remove `reportViewport` and check whether any sheet stops short of the bottom.
3. After that, ask the user which comes next: voice step 2 or the listening-test choice. Start neither unasked.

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
