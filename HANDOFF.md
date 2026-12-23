# Handoff: Zeus for T3

Written 2026-12-23. Setup, run and security rules are in [AGENTS.md](./AGENTS.md); this file covers current state only.

## What it is

A Claude Duet style "chief of staff" app that orchestrates T3 Code sessions instead of Claude ones. It was called Joshette, so old names remain as fallbacks (`JOSHETTE_*` env vars, `joshette.*` storage keys, the GitHub repo name).

## Architecture

- **Server** (`server/src`, Express, port 4310, loopback only): talks to T3 Code over MCP, stores state in `.duet-data/state.json`, pushes updates to the browser over SSE (`/api/events`). The phone connects through `tailscale serve`.
- **Web** (`web/src`, React + Vite + Tailwind): built to `dist/web` and served by the server. No service worker; `index.html` is `no-store`.
- **Two T3 coordinator threads:** "Zeus Chief of Staff" (chat) and "Zeus Live Voice" (voice, currently Claude Opus 5.5 at low effort).
- The server polls T3 for replies and parses `duet-*` fenced blocks into cards, loops, memories and artifacts.

After changing `web/`, run `npm run build` and reload the app. After changing `server/`, also restart the process. There is no automated test suite; `npm run typecheck` is the only standing check.

## Key files

| File | Role |
|---|---|
| `server/src/duet/service.ts` | Core: T3 sync, chat/voice turns, sentence emitter, feed events, proactive jobs |
| `server/src/duet/contextBuilder.ts` | Coordinator prompts and context rollover |
| `server/src/duet/internalThreads.ts` | Rules that hide internal test sessions |
| `server/src/voice.ts` | Edge TTS, voice catalog, warm socket per voice, Whisper |
| `server/src/t3/mcpClient.ts`, `t3/oauth.ts` | T3 MCP client and pairing |
| `server/src/routes/api.ts`, `security.ts`, `store/db.ts` | HTTP API, auth, persistence |
| `web/src/components/VoiceModeOverlay.tsx` | Voice screen and its state machine |
| `web/src/voiceAudio.ts` | Gapless Web Audio player |
| `web/src/bargeIn.ts` | Talk-over detector, echo filtering, iOS crackle check |
| `web/src/voices.ts` | Web copy of the voice list and default; keep in step with `voice.ts` |
| `web/src/App.tsx`, `components/Sidebar.tsx` | Layout, mobile drawer, navigation |
| `web/src/components/Modals.tsx` | Settings and command palette |

## Current features

- **Voice pipeline:** browser speech recognition → silence timer (2.2 s; 1.25 s for known short phrases, 3 s if the sentence looks unfinished) → voice thread → `voice_sentence` SSE events → one TTS request per sentence → gapless playback with 6 ms edge fades and a 12 ms stop fade.
- **Barge-in:** an echo-cancelled mic runs while Zeus speaks. The detector learns the real echo level. Desktop also uses a parallel speech recognizer. Tapping the orb always interrupts.
- **Command palette** (Ctrl/Cmd+K): actions, workspace pages, channels, up to 30 T3 sessions, artifacts. Coordinator and delegated threads are left out.
- **Drawer:** slide-out navigation on mobile, sidebar on desktop. Shows channels, recent sessions, collapsible projects with their sessions, Tasks and Make.
- **Theme:** light, dark (dark plum) or follow system.
- **Feed:** session results, PR/CI alerts, approvals, open loops, morning brief, optional end-of-day wrap-up.

## Latest fixes

| Commit | Result |
|---|---|
| `5e36d65` | Removed clicks on stop and between chunks. |
| `f57fdfc` | Fixed crackle during speech; the user confirmed the audio is clean. Attributed to [WebKit bug 326286](https://bugs.webkit.org/show_bug.cgi?id=326286): iOS 27.0/27.1 crackles while an echo-cancelled mic is open. Barge-in is off by default on affected or unidentifiable iOS versions. |
| `e71a612` | Barge-in detects normal-volume speech. Reaction time 2.4 s → 0.9–1.0 s (iPhone profile), 1.0 s → 0.4–0.5 s (desktop profile). |
| `f429f1c` | Brian (`en-US-BrianNeural`) is the default. Multilingual voices were dropped because Edge throttles them, and saved ids migrate. Switching mid-reply no longer sticks on "Speaking". |
| `c048525` | One sentence per paragraph, faster polling, leading TTS silence skipped. |
| `6b03134` | Threads titled `[zeus-internal] …` stay out of the feed and announcements. Approvals always show. |

End of speech to first audio (medians, summed from separately measured stages, excluding network to the phone): about 7.4 s before, 6.4 s after with Claude, 5.9 s with Codex. Only about 0.5 s of the Claude gain is from the code; the rest is model variance.

The barge-in, switching and audio checks ran in headless desktop Edge with recorded speech as the mic input, not on an iPhone.

## Known open issues

1. **Talk-over is unverified on the iPhone.** It must be turned on under voice settings → "Interrupt while speaking". The phone's iOS version is unknown. The server now logs each client's user agent on connect, but a Home Screen app may omit the version.
2. **Claude replies do not stream.** T3's Claude adapter delivers reply text only when the message is complete. Codex replies do stream, released at blank lines.
3. **The 2.2 s silence wait is the largest fixed delay.** It was set long because Zeus used to cut the user off. Shortening it needs the user's decision.
4. **Very quiet speech can still be missed** by barge-in, especially with background noise.
5. **The drawer fix still needs a smoke test** together with voice, before pushing.

## Git state

- Branch `main`, **18 commits ahead of `origin/main`** including this file. Nothing has been pushed.
- **34 modified files are uncommitted** (about 2,900 added and 650 removed lines). This is earlier work, not leftovers from the fixes above: the Joshette → Zeus rename, open loops, end-of-day wrap-up, PR watch, and the session view, sidebar/drawer and tasks redesigns. The biggest are `SessionView.tsx`, `service.ts`, `Sidebar.tsx` and `TasksView.tsx`.
- The running app is built from the working tree, so it includes that uncommitted work. Do not reset or stash it.
- Several files mix committed fixes with uncommitted work, so stage by hunk or check `git diff --cached`. Committed `HEAD` typechecks on its own.

## Suggested next steps

1. Test on the iPhone: talk-over, crackle, Brian, and switching voices mid-reply. Get the iOS version from Settings → General → About. On 27.0/27.1, update to 27.2.
2. Smoke-test the drawer and voice together.
3. Review and commit the 34 files in logical groups, then push once the user approves.
4. Ask the user about shortening the silence wait (about 1.4 s would save 0.8 s a turn) and about trying a Codex voice model.
5. Consider adding a small test suite, starting with the barge-in detector, sentence splitter and feed filter.

For new benchmarks, title the T3 thread `[zeus-internal] …` and do not use the user's live voice thread.
