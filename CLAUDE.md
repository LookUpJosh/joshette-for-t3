# CLAUDE.md

See [AGENTS.md](./AGENTS.md) for the complete automated setup, verification, security rules, and repo-linking playbook for **Zeus for T3**.

Quick start for agents:
1. Run `npm run setup -- --json`
2. Start `scripts/keep-running.mjs` (never `dist/server/index.js` directly, see `docs/data-folder.md`) detached on `127.0.0.1:4310` (see OS-specific commands in `AGENTS.md`)
3. Optionally enable private phone HTTPS via `tailscale serve --bg 4310`
4. Verify with `npm run status -- --json`
5. Optionally link the user's repo as a project channel via `POST http://127.0.0.1:4310/api/channels`
