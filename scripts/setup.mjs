#!/usr/bin/env node
/**
 * Zeus for T3 — Cross-platform Zero-Friction Setup Script
 *
 * Designed for both humans (`npm run setup`) and AI coding agents (`npm run setup -- --json`).
 * Safe, idempotent, and security-first:
 *  - Verifies Node.js >= 20
 *  - Installs dependencies if needed and builds web + server bundles
 *  - Initializes `.duet-data/auth.json` with owner-only (0600) permissions if missing
 *  - Detects local T3 Code server runtime automatically
 *  - Detects Tailscale Serve HTTPS (and optionally configures `tailscale serve --bg <port>` with `--tailscale`)
 */

import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataFolder } from "../server/src/dataFolder.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const args = new Set(process.argv.slice(2));
const JSON_MODE = args.has("--json");
const SKIP_BUILD = args.has("--skip-build");
const SKIP_INSTALL = args.has("--skip-install");
const ENABLE_TAILSCALE = args.has("--tailscale");
const PRINT_TOKEN = args.has("--print-token");

const PORT = Number(process.env.ZEUS_PORT || process.env.JOSHETTE_PORT || process.env.DUET_PORT || process.env.PORT || 4310);
let DATA_DIR;
try { DATA_DIR = dataFolder({ root: repoRoot }); } catch (err) {
  if (JSON_MODE) console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
  else console.error(`[Zeus Setup] Error: ${err.message}`);
  process.exit(1);
}
const AUTH_PATH = path.join(DATA_DIR, "auth.json");
const T3_HOME = process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");

function log(msg) {
  if (!JSON_MODE) console.log(msg);
}

function runNpm(npmArgs) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(npmCmd, npmArgs, {
    cwd: repoRoot,
    stdio: JSON_MODE ? "pipe" : "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    const stderr = res.stderr ? res.stderr.toString("utf8").trim() : "";
    throw new Error(`npm ${npmArgs.join(" ")} failed (exit ${res.status})${stderr ? `: ${stderr}` : ""}`);
  }
}

function checkNodeVersion() {
  const major = Number(process.versions.node.split(".")[0]);
  if (!Number.isFinite(major) || major < 20) {
    throw new Error(`Node.js 20+ is required (found v${process.versions.node}).`);
  }
  return process.versions.node;
}

function ensureAuthFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (fs.existsSync(AUTH_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(AUTH_PATH, "utf8"));
      if (typeof parsed.accessToken === "string" && parsed.accessToken.length >= 16) {
        return { created: false, accessToken: parsed.accessToken };
      }
    } catch {
      // regenerate cleanly below
    }
  }
  const fresh = {
    version: 1,
    accessToken: crypto.randomBytes(24).toString("base64url"),
    sessionSecret: crypto.randomBytes(32).toString("hex"),
    tokenVersion: 1,
    createdAt: new Date().toISOString(),
  };
  const tmp = `${AUTH_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(fresh, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, AUTH_PATH);
  try {
    fs.chmodSync(AUTH_PATH, 0o600);
  } catch {
    // no-op on Windows
  }
  return { created: true, accessToken: fresh.accessToken };
}

async function detectLocalT3() {
  const runtimePath = path.join(T3_HOME, "userdata", "server-runtime.json");
  if (!fs.existsSync(runtimePath)) {
    return { detected: false, reachable: false, origin: null, runtimePath };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
    const origin = typeof parsed.origin === "string" ? parsed.origin.replace(/\/+$/, "") : null;
    if (!origin) return { detected: false, reachable: false, origin: null, runtimePath };
    let reachable = false;
    try {
      const res = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`, {
        signal: AbortSignal.timeout(2500),
      });
      reachable = res.ok;
    } catch {
      reachable = false;
    }
    return { detected: true, reachable, origin, runtimePath };
  } catch {
    return { detected: false, reachable: false, origin: null, runtimePath };
  }
}

function detectOrConfigureTailscale() {
  try {
    if (ENABLE_TAILSCALE) {
      execFileSync("tailscale", ["serve", "--bg", String(PORT)], {
        timeout: 8000,
        stdio: "pipe",
      });
    }
    const out = execFileSync("tailscale", ["serve", "status"], {
      timeout: 4000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const match = out.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net/i);
    return {
      installed: true,
      httpsUrl: match ? match[0] : null,
    };
  } catch {
    // Check if tailscale binary exists even if serve isn't configured yet
    try {
      execFileSync("tailscale", ["version"], { timeout: 3000, stdio: "pipe" });
      return { installed: true, httpsUrl: null };
    } catch {
      return { installed: false, httpsUrl: null };
    }
  }
}

async function main() {
  const nodeVersion = checkNodeVersion();
  log(`[Zeus Setup] Node.js v${nodeVersion} OK`);

  const hasNodeModules = fs.existsSync(path.join(repoRoot, "node_modules"));
  if (!SKIP_INSTALL && !hasNodeModules) {
    log("[Zeus Setup] Installing npm dependencies...");
    runNpm(["install"]);
  }

  if (!SKIP_BUILD) {
    log("[Zeus Setup] Building frontend and server bundles...");
    runNpm(["run", "build"]);
  }

  const auth = ensureAuthFile();
  const envManaged = Boolean(
    (process.env.ZEUS_AUTH_TOKEN || process.env.JOSHETTE_AUTH_TOKEN || process.env.DUET_AUTH_TOKEN || "").trim(),
  );
  const t3 = await detectLocalT3();
  const tailscale = detectOrConfigureTailscale();

  const localUrl = `http://127.0.0.1:${PORT}`;
  const result = {
    ok: true,
    nodeVersion,
    port: PORT,
    localUrl,
    tailscaleInstalled: tailscale.installed,
    tailscaleHttpsUrl: tailscale.httpsUrl,
    t3Detected: t3.detected,
    t3Reachable: t3.reachable,
    t3Origin: t3.origin,
    authEnvManaged: envManaged,
    authFileCreated: auth.created,
    authFilePath: AUTH_PATH,
    ...(PRINT_TOKEN ? { accessToken: envManaged ? "(managed by ZEUS_AUTH_TOKEN)" : auth.accessToken } : {}),
    nextSteps: [
      `Start Zeus locally (loopback-only): npm start`,
      tailscale.httpsUrl
        ? `Open on phone via Tailscale HTTPS: ${tailscale.httpsUrl}`
        : tailscale.installed
          ? `Optional phone HTTPS via Tailscale: tailscale serve --bg ${PORT}`
          : `Open locally: ${localUrl}`,
      envManaged
        ? `Unlock using your ZEUS_AUTH_TOKEN environment variable.`
        : `Unlock once per device using accessToken from ${AUTH_PATH}`,
    ],
  };

  if (JSON_MODE) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  log("");
  log("============================================================");
  log("  Zeus for T3 — Setup Complete");
  log("============================================================");
  log(`  Local URL:        ${localUrl}`);
  if (tailscale.httpsUrl) {
    log(`  Tailscale HTTPS:  ${tailscale.httpsUrl}`);
  } else if (tailscale.installed) {
    log(`  Tailscale HTTPS:  Run 'tailscale serve --bg ${PORT}' for private phone HTTPS`);
  }
  log(
    `  T3 Code Local:    ${
      t3.reachable
        ? `Connected & ready (${t3.origin})`
        : t3.detected
          ? `Found config (${t3.origin}), start T3 Code to auto-pair`
          : "Not running yet (start T3 Code or pair remotely in Settings)"
    }`,
  );
  log(`  Auth Token File:  ${AUTH_PATH} (${auth.created ? "newly generated" : "existing"})`);
  if (PRINT_TOKEN && !envManaged) {
    log(`  Access Token:     ${auth.accessToken}`);
  }
  log("");
  log("  Next step: run `npm start` and unlock once in your browser.");
  log("============================================================");
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  if (JSON_MODE) {
    console.log(JSON.stringify({ ok: false, error: message }, null, 2));
  } else {
    console.error(`[Zeus Setup] Error: ${message}`);
  }
  process.exit(1);
});
