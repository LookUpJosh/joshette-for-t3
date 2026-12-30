# Keeping Zeus crash free

A standing session watches for crashes, freezes, hangs and silent failures.

## What "done" means for a fix

1. It was reproduced or clearly proven. A suspicion is listed, not "fixed".
2. A test fails before the fix and passes after it.
3. Type check, build and the whole suite pass. A test that already failed is named.
4. Nothing is released, restarted or pushed without the user's yes.

## Where faults are written

- `crash.log` in the data folder: the server's crashes, failed promises nobody waited for, and a port it could not get.
- `voice-events.log`: `web-crash` (the app could not draw a screen) and `web-error` (another fault of the page). Kind and place only, never the user's words.

Both need a release that includes them. Until then a server crash leaves no record.

## Restart after a crash

`scripts/keep-running.mjs` runs the server and starts it again when it crashed: an error nobody caught, out of memory, or a fault in Node itself. It does nothing when Zeus is stopped from outside (Ctrl+C, Task Manager, `Stop-Process`, a release) or could not start. It gives up after 5 crashes in 10 minutes. Every restart is written to `crash.log`. It does not notice a Zeus that hangs, and it does not start Zeus after the PC restarts.

## The daily check

Read only, against the main checkout's `.duet-data`:

1. `GET http://127.0.0.1:4310/api/health` answers, and the process on 4310 has not changed without a release.
2. New entries in `crash.log`, and new `web-crash` or `web-error` lines in `voice-events.log*`.
3. New failures in the voice log (`mic error`, `refused`, `stopped after`, long `max gap`).
4. `state.json` parses, and no `state.damaged-*.json` appeared.
5. Test processes running for more than an hour.

Nothing wrong: say nothing beyond `NO_UPDATE`.
