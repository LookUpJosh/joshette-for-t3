# Duet for T3

An open-source replica of **Claude Duet** — an always-on, proactive AI chief-of-staff workspace — built to attach natively to **T3 Code** so it can orchestrate coding sessions across **every provider** T3 Code supports (Claude, Codex, Antigravity, Gemini, ACP, and more).

## Features

- **Native T3 Code Attachment (Local & Remote):** Auto-discovers your local T3 Code server and pairs via PKCE OAuth (`full-access` MCP token), or pairs with a remote T3 Code instance over Tailscale / T3 Connect using an origin URL and pairing code.
- **Dedicated Chief-of-Staff Brain:** Runs inside a live T3 Code coordinator thread (`"Duet Chief of Staff"`), inheriting T3 Code's native MCP orchestration tools with live provider/model switching.
- **Everything Feed & Channels:** Continuous chief-of-staff feed plus project-linked channels organized in collapsible sidebar groups, live tool activity indicators, and voice dictation (Web Speech API).
- **Proactive Session Watcher & Action Cards:** Monitors all T3 Code threads in real time, surfacing completion/failure cards, interactive **T3 Pending Question** cards (`t3_pending_request`), and **Approval** cards (`Allow once`, `Always allow → Standing Rule`, `Deny`).
- **Tasks & T3 Queue:** Pending approvals, live/completed T3 sessions with filter & interrupt controls, daily **Morning Brief**, and native **T3 Scheduled Tasks**.
- **Make Studio:** Living Markdown & sandboxed HTML artifacts that Duet can draft or you can edit and pin to the sidebar.
- **Deep Session Inspector & `Ctrl/Cmd+K` Command Palette:** Inspect messages or tool activity in any T3 thread, switch models mid-thread, send follow-ups, interrupt runs, and jump anywhere instantly.

---

## Prerequisites

- **Node.js 20+** (includes `npm`)
- **T3 Code** installed and running locally (or reachable remotely with a pairing code)

---

## Quick Start

```bash
git clone https://github.com/LookUpJosh/joshette-for-t3.git
cd joshette-for-t3
npm install
npm run build
npm start
```

Open **http://127.0.0.1:4310** in your browser.

On Windows, you can also double-click `start-duet.cmd` after building to launch Duet in LAN/Tailscale mode and open the browser automatically.

### Development Mode (Hot Reload)

```bash
npm run dev
```

- Backend daemon + API + SSE stream: `http://127.0.0.1:4310`
- Vite dev frontend (proxies `/api/*` to `4310`): `http://127.0.0.1:5173`

---

## Connecting to T3 Code

### 1. Automatic Local Pairing (Default)
When T3 Code is running on the same machine, Duet automatically:
1. Reads `~/.t3/userdata/server-runtime.json` (respects `T3CODE_HOME` if set) to discover the running local T3 Code server.
2. Runs `t3 auth pairing create --ttl 5m --label "Duet for T3" --json` (respects `T3CODE_CLI_PATH` if set).
3. Completes T3 Code's 4-step PKCE OAuth exchange (`/oauth/mcp/register` → `/oauth/mcp/decision` → `/oauth/mcp/token`) to obtain a 30-day `full-access` Bearer token.

Your connection token and workspace state are stored locally in `.duet-data/state.json` (gitignored).

### 2. Remote / Tailscale Pairing
To attach Duet to a T3 Code server running on another machine:
1. On the remote host running T3 Code, generate a pairing code:
   ```bash
   t3 auth pairing create --ttl 5m --label "Duet for T3"
   ```
2. In Duet, open **Settings → T3 Connection → Attach to Remote T3 Code Server**, paste the remote origin URL (e.g. `https://<host>.ts.net` or relay URL) and the pairing code, and click **Pair Remote Server**.

---

## Using Duet on Your Phone or Another PC

Start the server bound to all network interfaces:

```bash
npm run start:lan
```

On startup, Duet prints your reachable URLs (Local, Wi-Fi LAN, and Tailscale if installed):
- **Same Wi-Fi (LAN):** `http://<your-lan-ip>:4310`
- **Anywhere via Tailscale:** `http://<your-tailscale-ip>:4310` or `http://<your-machine>.<tailnet>.ts.net:4310`

### HTTPS & Mobile Voice Input (Recommended with Tailscale)
Mobile browsers require HTTPS for microphone voice dictation. If you use Tailscale, run:

```bash
tailscale serve --bg 4310
```

Then open `https://<your-machine>.<tailnet>.ts.net` on your phone (and keep Duet running locally with `npm start`).

### Install as a Mobile Web App (PWA)
Open Duet in **Safari** (iOS) or **Chrome** (Android) and choose **Add to Home Screen** / **Install app** for a full-screen mobile experience with safe-area support.

---

## Environment Variables (Optional)

| Variable | Default | Description |
| --- | --- | --- |
| `DUET_PORT` / `PORT` | `4310` | HTTP port for the Duet daemon & UI |
| `DUET_HOST` | `127.0.0.1` (`0.0.0.0` with `--lan`) | Bind address |
| `DUET_DATA_DIR` | `./.duet-data` | Directory where local `state.json` (tokens, channels, rules, memory) is stored |
| `T3CODE_HOME` | `~/.t3` | Override T3 Code home directory for local auto-discovery |
| `T3CODE_CLI_PATH` | Auto-detected | Explicit path to the `t3` CLI binary |

---

## Architecture

```text
server/src/
  t3/oauth.ts        # Local T3 discovery + PKCE OAuth pairing (local & remote)
  t3/mcpClient.ts    # Persistent Streamable HTTP MCP client for {origin}/mcp
  store/db.ts        # Atomic JSON workspace state (.duet-data/state.json)
  duet/service.ts    # Coordinator thread brain, session watcher, Morning Brief, rules
  routes/api.ts      # REST + SSE (/api/events) endpoints
  index.ts           # Express server & static web UI hosting
web/src/
  App.tsx            # Root SSE state, responsive 3-pane Duet layout, theme, Ctrl/Cmd+K
  components/        # Sidebar, FeedView, DuetCardView, TasksView, MakeView, SessionView, RightPanel, Modals
```
