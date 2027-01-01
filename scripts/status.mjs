#!/usr/bin/env node
/**
 * Zeus for T3 — Health & Configuration Status Doctor
 * Supports `--json` for AI agents to verify a running installation cleanly.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lastBackup } from "./backup.mjs";
import { dataFolder, moveOutOf } from "../server/src/dataFolder.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const JSON_MODE = process.argv.includes("--json");
const PORT = Number(process.env.ZEUS_PORT || process.env.JOSHETTE_PORT || process.env.DUET_PORT || process.env.PORT || 4310);
let DATA_DIR;
try { DATA_DIR = dataFolder({ root: repoRoot }); } catch (err) {
  if (JSON_MODE) console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
  else console.error(`[Zeus Status] Error: ${err.message}`);
  process.exit(1);
}
const AUTH_PATH = path.join(DATA_DIR, "auth.json");
const T3_HOME = process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");

async function checkZeus() {
  const base = `http://127.0.0.1:${PORT}`;
  try {
    const healthRes = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2500) });
    if (!healthRes.ok) return { running: false, healthOk: false, t3Connected: null, projects: null, threads: null };

    // If local auth token exists, verify authenticated snapshot too
    let token = (process.env.ZEUS_AUTH_TOKEN || process.env.JOSHETTE_AUTH_TOKEN || process.env.DUET_AUTH_TOKEN || "").trim();
    if (!token && fs.existsSync(AUTH_PATH)) {
      try {
        token = JSON.parse(fs.readFileSync(AUTH_PATH, "utf8")).accessToken || "";
      } catch {
        token = "";
      }
    }
    if (!token) return { running: true, healthOk: true, t3Connected: null, projects: null, threads: null };

    const snapRes = await fetch(`${base}/api/snapshot`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!snapRes.ok) return { running: true, healthOk: true, t3Connected: null, projects: null, threads: null };
    const snap = await snapRes.json();
    return {
      running: true,
      healthOk: true,
      t3Connected: Boolean(snap.connected),
      t3Origin: snap.connection?.origin ?? null,
      projects: Array.isArray(snap.t3?.projects) ? snap.t3.projects.length : 0,
      threads: Array.isArray(snap.t3?.threads) ? snap.t3.threads.length : 0,
      channels: Array.isArray(snap.channels) ? snap.channels.length : 0,
      loops: Array.isArray(snap.loops) ? snap.loops.filter((l) => l.status !== "done").length : 0,
      httpsUrl: snap.httpsUrl ?? null,
    };
  } catch {
    return { running: false, healthOk: false, t3Connected: null, projects: null, threads: null };
  }
}

function checkTailscaleHttps() {
  try {
    const out = execFileSync("tailscale", ["serve", "status"], {
      timeout: 3000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const match = out.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net/i);
    return match ? match[0] : null;
  } catch {
    return null;
  }
}

async function main() {
  const status = await checkZeus();
  const tailscaleHttpsUrl = status.httpsUrl || checkTailscaleHttps();
  const built =
    fs.existsSync(path.join(repoRoot, "dist/server/index.js")) &&
    fs.existsSync(path.join(repoRoot, "dist/web/index.html"));
  const t3RuntimePresent = fs.existsSync(path.join(T3_HOME, "userdata", "server-runtime.json"));

  const report = {
    ok: status.running && status.healthOk,
    built,
    localUrl: `http://127.0.0.1:${PORT}`,
    tailscaleHttpsUrl,
    authFileExists: fs.existsSync(AUTH_PATH),
    dataDir: DATA_DIR,
    lastBackup: lastBackup(moveOutOf(path.join(repoRoot, ".duet-data"))?.backups),
    t3RuntimePresent,
    ...status,
  };

  if (JSON_MODE) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  console.log(`Zeus for T3 Status:`);
  console.log(`  Built:            ${built ? "Yes" : "No (run 'npm run setup')"}`);
  console.log(`  Server Running:   ${status.running ? `Yes (${report.localUrl})` : "No (run 'npm start')"}`);
  console.log(`  T3 Attached:      ${status.t3Connected === true ? `Yes (${status.t3Origin})` : status.t3Connected === false ? "Not yet" : "Unknown"}`);
  if (status.projects !== null) {
    console.log(`  Workspace:        ${status.projects} T3 projects, ${status.threads} sessions, ${status.channels} channels, ${status.loops ?? 0} open loops`);
  }
  console.log(`  Tailscale HTTPS:  ${tailscaleHttpsUrl || "Not configured"}`);
  console.log(`  Auth File:        ${report.authFileExists ? AUTH_PATH : "Not initialized"}`);
  console.log(`  Data Folder:      ${DATA_DIR}`);
  if (report.lastBackup) console.log(`  Last Backup:      ${report.lastBackup}`);
  process.exit(report.ok ? 0 : 1);
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  if (JSON_MODE) {
    console.log(JSON.stringify({ ok: false, error: message }, null, 2));
  } else {
    console.error(`[Zeus Status] Error: ${message}`);
  }
  process.exit(1);
});
