# AGENTS.md — Automated Setup Guide for AI Coding Agents

If a user gives you this repository and asks you to set up **Zeus for T3** for them (and optionally link their own project repository), follow these exact steps. This playbook works on **Windows, macOS, and Linux**.

---

## Security Rules (Non-Negotiable)

1. **Never commit runtime secrets or state:** `.duet-data/` (which contains `auth.json`, `state.json`, and `uploads/`) is gitignored and must **never** be committed or copied into tracked files. If `npm run status` shows another **Data Folder**, the data was moved ([docs/data-folder.md](./docs/data-folder.md)): use that folder wherever this guide says `.duet-data`, and always start Zeus with `node scripts/keep-running.mjs`.
2. **Keep the server loopback-only (`127.0.0.1`) by default:** Do **not** start with `--lan` unless the user explicitly asks for Wi-Fi LAN exposure without Tailscale. For mobile access, always prefer `tailscale serve --bg 4310` proxying `127.0.0.1:4310`.
3. **Never disable authentication or security headers:** Zeus holds a T3 Code MCP OAuth token; keep `AuthManager` and the `Origin`/`Host` guards intact.
4. **Never echo the user's `accessToken` into git commits, READMEs, or public logs.**

---

## Step 1 — Run the Automated Setup Script

From the root of this repository:

```bash
npm run setup -- --json
```

What this does automatically:
- Verifies **Node.js 20+**.
- Runs `npm install` (if `node_modules/` is missing) and `npm run build` (compiles both `dist/web` and `dist/server`).
- Creates `.duet-data/auth.json` with owner-only `0600` permissions and a 256-bit workspace `accessToken` (if not already present).
- Detects whether a local **T3 Code** server is running (`~/.t3/userdata/server-runtime.json` or `T3CODE_HOME`).
- Detects whether **Tailscale** is installed and whether `tailscale serve` HTTPS is configured.

If `tailscaleInstalled` is `true` and `tailscaleHttpsUrl` is `null` (and the user wants phone/remote access), configure private tailnet HTTPS in one command:

```bash
tailscale serve --bg 4310
```

---

## Step 2 — Start Zeus as a Detached Background Service

Always start Zeus detached so it stays alive after your agent command exits (bound safely to `127.0.0.1:4310`):

- **macOS / Linux:**
  ```bash
  nohup node scripts/keep-running.mjs > /tmp/zeus-for-t3.log 2>&1 &
  ```
- **Windows (PowerShell — survives outside sandbox Job Objects):**
  ```powershell
  $nodeExe = (Get-Command node).Source
  Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = "`"$nodeExe`" scripts\keep-running.mjs"
    CurrentDirectory = (Get-Location).Path
  }
  ```

---

## Step 3 — Verify Live Health & T3 Code Attachment

Wait ~2 seconds, then run the status doctor in a separate command:

```bash
npm run status -- --json
```

Confirm:
- `ok: true` and `running: true`
- `t3Connected: true` (if `false`, check whether T3 Code is running locally; if T3 Code is on another host, guide the user to pair via **Settings → T3 & Security → Remote T3 Code Server**).

---

## Step 4 — Optional: Link the User's Own Project Repository as a Channel

If the user asked you to set Zeus up **for their own repo** (e.g., `/path/to/their-repo`):

1. Read the local workspace `accessToken` from `.duet-data/auth.json` inside your command (do not print it to public logs).
2. Query `GET http://127.0.0.1:4310/api/snapshot` with `Authorization: Bearer <accessToken>` to inspect `t3.projects`.
3. Match the user's repo path/name to its `projectId` in `t3.projects` (if the repo isn't registered in T3 Code yet, tell the user to open that folder once in T3 Code, or create a channel without `linkedProjectId`).
4. Create a dedicated channel for their repo via `POST http://127.0.0.1:4310/api/channels`:
   ```json
   {
     "name": "<repo-slug>",
     "description": "Chief-of-staff channel for <repo-name>",
     "groupId": "grp_projects",
     "linkedProjectId": "<matching-t3-project-id>",
     "systemInstructions": "Focus on sessions, PRs, builds, and tasks in <repo-name>."
   }
   ```
5. Optionally seed 1–2 helpful workspace memories via `POST http://127.0.0.1:4310/api/memories` describing the user's repo tech stack or preferred test commands.

---

## Step 5 — Hand Off Cleanly to the User

Give the user:
1. **Desktop URL:** `http://127.0.0.1:4310`
2. **Phone / Tailscale HTTPS URL** (if configured): `https://<machine>.<tailnet>.ts.net` (remind them they can tap **Share → Add to Home Screen** on iOS or **Install app** on Android).
3. **One-Time Device Unlock:** Tell them where to copy their `accessToken` (`.duet-data/auth.json`), or explain they only need to enter it once per browser/phone (stored in an `HttpOnly; SameSite=Lax` cookie for 30 days).
4. **Confirmation** of T3 Code attachment status and any project channel you created for their repo.

---

## Useful Commands Reference

| Command | Purpose |
| --- | --- |
| `npm run setup` | One-shot install, build, auth init, T3 & Tailscale check |
| `npm run setup -- --json` | Machine-readable JSON setup output for agents |
| `npm run setup -- --tailscale` | Setup + configure `tailscale serve --bg 4310` |
| `npm run status` | Verify daemon health, T3 attachment, and Tailscale HTTPS |
| `npm run status -- --json` | Machine-readable JSON health report for agents |
| `npm run move-data` | Move the private data out of a synced folder such as OneDrive (Zeus stopped; see `docs/data-folder.md`) |
| `npm start` | Start daemon on `127.0.0.1:4310` (secure loopback default) |
| `npm run start:lan` | Start daemon on `0.0.0.0:4310` (auth still enforced) |
| `npm run typecheck` | Typecheck both `server/` and `web/` |
| `npm run build` | Rebuild production `dist/web` and `dist/server` |
