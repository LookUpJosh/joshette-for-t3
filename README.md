<p align="center">
  <img src="./web/public/icon-512.png" alt="Zeus for T3 Logo" width="128" height="128" style="border-radius: 28px;" />
</p>

<h1 align="center">Zeus for T3</h1>

<p align="center">
  <strong>An independent, open-source proactive AI Master Chief of Staff workspace built natively for T3 Code.</strong>
</p>

<p align="center">
  Orchestrate parallel coding sessions across every AI provider configured in your T3 Code instance — with a warm mobile-first PWA, live voice mode, open loops &amp; commitments tracking, PR/CI watchtower, morning &amp; end-of-day briefs, and hardened security by default.
</p>

---

## 1-Minute Setup (Give This Repo to Your AI Agent)

The fastest way to get running is to hand this repo to your coding agent (**T3 Code**, **Codex**, **Cursor**, **Antigravity**, or **Claude Code**) inside your own project workspace and paste:

> Clone `https://github.com/LookUpJosh/joshette-for-t3.git` and follow `AGENTS.md` to install, build, start Zeus for T3 attached to my T3 Code instance (with Tailscale HTTPS if available), and link my current repo as a dedicated project channel.

This repository includes [`AGENTS.md`](./AGENTS.md), [`CLAUDE.md`](./CLAUDE.md), and machine-readable setup/status scripts (`npm run setup -- --json`, `npm run status -- --json`) so any AI agent can configure everything deterministically without compromising security.

---

## Features

- **Native T3 Code Attachment (Local & Remote):** Auto-discovers your local T3 Code server and pairs via PKCE OAuth (`S256`), or pairs with a remote T3 Code instance over Tailscale / T3 Connect using an origin URL and pairing code.
- **Dedicated Master Chief-of-Staff Coordinator:** Runs inside a live T3 Code coordinator thread (`"Zeus Chief of Staff"`), inheriting T3 Code's native MCP orchestration tools with live provider & model switching, plus a low-latency voice thread (`"Zeus Live Voice"`) for hands-free voice conversations.
- **Everything Feed & Channels:** Continuous chief-of-staff feed plus project-linked channels organized in a clean slide-out drawer, with photo & file attachments, live tool activity pills, and streaming neural voice.
- **Executive Session & PR/CI Watchtower:** Monitors all T3 Code threads and linked PRs in real time, extracting actual session outcomes on completion, alerting on failing CI checks / green checks / merges, and surfacing interactive **T3 Pending Question** (`t3_pending_request`) and **Approval** cards (`Allow once`, `Always allow → Standing Rule`, `Deny`).
- **Open Loops, Tasks & Scheduled Routines:** Track commitments across chat, voice, and delegated sessions alongside pending approvals, live/completed T3 sessions, daily **Morning Brief**, **End-of-Day Executive Wrap-Up**, and native **T3 Scheduled Tasks**.
- **Make Studio:** Living Markdown briefs & sandboxed HTML dashboards that Zeus can draft or you can edit and pin to your sidebar.
- **Deep Session Inspector & `Ctrl/Cmd+K` Command Palette:** Inspect messages or tool activity in any T3 thread, switch models mid-thread, send follow-ups, interrupt runs, and jump anywhere instantly.

---

## Security Architecture

Because Zeus attaches directly to T3 Code with orchestration capabilities, it ships with defense-in-depth protections enabled out of the box:

- **Workspace Access Token & Signed `HttpOnly` Sessions:** Every `/api/*` endpoint (including `/api/events`, `/api/snapshot`, `/api/chat`, `/api/uploads/*`, and `/api/t3/*`) requires authentication. A 256-bit workspace token is auto-generated on first boot in `.duet-data/auth.json` (`0600` owner-only permissions) or supplied via `ZEUS_AUTH_TOKEN`. Unlocking sets a 30-day HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookie (`Secure` over HTTPS).
- **Instant Token Rotation & Remote Device Revocation:** Rotate your workspace token anytime from **Settings → T3 & Security** to immediately invalidate all sessions on other devices.
- **Zero Wildcard CORS + DNS Rebinding Protection:** Wildcard CORS is disabled. Every request validates the `Host` header (blocking DNS rebinding) and blocks unauthorized cross-origin `Origin` headers with `403 Forbidden`, preventing drive-by browser CSRF/RCE attacks against localhost.
- **Brute-Force & Abuse Rate Limiting:** Sliding-window rate limits protect `/api/auth/login` (8 failed attempts per 15 min per IP), `/api/uploads`, general API endpoints, and concurrent SSE streams.
- **Stored-XSS Prevention on Uploads & Sandboxed HTML Previews:** Only safe raster image types (`png`, `jpeg`, `webp`, `gif`, `avif`) are served inline; all other uploads (including SVG/HTML/JS) are forced to `application/octet-stream` downloads with `Content-Security-Policy: default-src 'none'; sandbox` and `X-Content-Type-Options: nosniff`. Make Studio HTML previews render inside `sandbox="allow-scripts"` iframes with `referrerPolicy="no-referrer"` (no `allow-same-origin`).
- **Strict Security Headers & Input Validation:** Sends strict CSP, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `COOP`/`CORP: same-origin`, HSTS over HTTPS, strict field whitelisting against mass-assignment/prototype pollution, attachment ID verification, SSRF-safe OAuth origin validation, and token redaction in error responses.
- **Loopback-First Networking:** Binds strictly to `127.0.0.1:4310` by default. For phone access, use **Tailscale Serve** (`tailscale serve --bg 4310`) so port `4310` is never exposed on untrusted Wi-Fi LANs.

---

## Prerequisites

- **Node.js 20+** (includes `npm`)
- **T3 Code** installed and running locally (or reachable remotely with a pairing code)

---

## Quick Start (Manual)

```bash
git clone https://github.com/LookUpJosh/joshette-for-t3.git
cd joshette-for-t3
npm run setup
npm start
```

1. Open **http://127.0.0.1:4310** in your browser.
2. Copy your auto-generated `accessToken` from `.duet-data/auth.json` (or set `ZEUS_AUTH_TOKEN` before starting) and enter it once on the **Unlock Zeus for T3** screen.
3. Verify everything anytime with `npm run status`.

On Windows, you can also double-click `start-duet.cmd` after building to start Zeus in loopback-only mode and open the browser automatically.

### Development Mode (Hot Reload)

```bash
npm run dev
```

- Backend daemon + API + SSE stream: `http://127.0.0.1:4310`
- Vite dev frontend (proxies `/api/*` to `4310`): `http://127.0.0.1:5173`

---

## Connecting to T3 Code

### 1. Automatic Local Pairing (Default)
When T3 Code is running on the same machine, Zeus automatically:
1. Reads `~/.t3/userdata/server-runtime.json` (respects `T3CODE_HOME` if set) to discover the running local T3 Code server.
2. Runs `t3 auth pairing create --ttl 5m --label "Zeus for T3" --json` (respects `T3CODE_CLI_PATH` if set).
3. Completes T3 Code's 4-step PKCE (`S256`) OAuth exchange (`/oauth/mcp/register` → `/oauth/mcp/decision` → `/oauth/mcp/token`) to obtain a 30-day Bearer token.

Your connection token and workspace state are stored locally in `.duet-data/` (`state.json` and `auth.json`, both gitignored with owner-only `0600` permissions on POSIX).

### 2. Remote / Tailscale Pairing
To attach Zeus to a T3 Code server running on another machine:
1. On the remote host running T3 Code, generate a pairing code:
   ```bash
   t3 auth pairing create --ttl 5m --label "Zeus for T3"
   ```
2. In Zeus, open **Settings → T3 & Security → Attach to Remote T3 Code Server**, paste the remote origin URL (e.g. `https://<host>.ts.net`) and the pairing code, and click **Pair Remote Server**.

---

## Using Zeus on Your Phone (Recommended: Tailscale HTTPS)

Keep Zeus bound safely to localhost (`npm start`) and publish it exclusively to your private tailnet over HTTPS:

```bash
tailscale serve --bg 4310
```

Then pair your phone effortlessly — no copying long tokens:

```bash
npm run pair
```

Point your phone camera at the single-use 5-minute QR code (or type the 8-character code like `K7M4-P9Q2`, or click **Pair Phone (QR Code)** in **Settings → T3 & Security**). Then choose **Add to Home Screen** (iOS Safari) or **Install app** (Android Chrome) for a full-screen PWA experience with microphone voice support.

> **LAN-Only Fallback:** If you don't use Tailscale and want direct Wi-Fi LAN access on a trusted home network, run `npm run start:lan`. Workspace authentication remains strictly enforced.

---

## Voice Calls: Pause Before Sending

During a call, tap the empty circle at the top to open voice settings. **Pause before sending** is how long Zeus waits after your last word before it takes your turn as finished. The choices are 1.2, 1.5 (the default), 1.8 and 2.2 seconds.

The right value depends on how you talk. If Zeus answers before you're done, choose longer. 1.8 s suits someone who often stops to think. Longer isn't free: each step up also adds that much wait after a sentence you had already finished. Very short answers such as "yes" don't wait the extra time, and a sentence that sounds unfinished (ending on "and", say) is given longer than the setting.

The pause only applies with **Hands-free auto-send** on. The same panel also has the voice, speaking speed, audio output (speakerphone or earpiece), **Interrupt while speaking** and the voice model.

---

## Environment Variables (Optional)

| Variable | Default | Description |
| --- | --- | --- |
| `ZEUS_AUTH_TOKEN` | Auto-generated in `.duet-data/auth.json` | Fixed workspace access token (min 16 characters; `JOSHETTE_AUTH_TOKEN` also supported) |
| `ZEUS_PORT` / `PORT` | `4310` | HTTP port for the daemon & UI |
| `ZEUS_HOST` | `127.0.0.1` (`0.0.0.0` with `--lan`) | Bind address |
| `ZEUS_DATA_DIR` | `./.duet-data` | Directory where local state, auth, and uploads are stored. To move existing data, use `npm run move-data` instead ([docs/data-folder.md](./docs/data-folder.md)) |
| `ZEUS_ALLOWED_HOSTS` | Loopback, LAN, `*.ts.net` | Comma-separated extra hostnames allowed by the DNS-rebinding guard |
| `ZEUS_ALLOWED_ORIGINS` | Same-origin (+ Vite dev) | Comma-separated extra browser origins allowed for CORS |
| `T3CODE_HOME` | `~/.t3` | Custom T3 Code data directory for auto-discovery |
| `T3CODE_CLI_PATH` | Auto-detected `t3` binary | Explicit path to the T3 Code CLI |

---

## Disclaimer

Zeus for T3 is an independent, community-built open-source project. It is not affiliated with, endorsed by, or sponsored by Anthropic, OpenAI, Google, or any other third-party AI provider. All product names, logos, and trademarks are the property of their respective owners.
