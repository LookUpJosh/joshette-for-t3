#!/usr/bin/env node
/**
 * Generate a short-lived, single-use mobile pairing QR code + 8-char code
 * for Zeus for T3 without exposing your permanent workspace access token.
 *
 * Usage:
 *   npm run pair
 *   npm run pair -- --url https://your-host.ts.net --ttl 600 --out pairing-qr.png
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { dataFolder } from "../server/src/dataFolder.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);

function getArg(name) {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
}

const port = Number(getArg("--port") || process.env.ZEUS_PORT || process.env.JOSHETTE_PORT || process.env.PORT || 4310);
const outPath = getArg("--out");
const ttlArg = getArg("--ttl");
const ttlSec = ttlArg ? Number(ttlArg) : 300;
const quiet = args.includes("--quiet");
const jsonMode = args.includes("--json");

function detectTailscaleHttpsUrl() {
  try {
    const res = spawnSync("tailscale", ["serve", "status"], {
      encoding: "utf8",
      timeout: 4000,
    });
    if (res.status !== 0) return null;
    const match = (res.stdout || "").match(/https:\/\/[a-z0-9.-]+\.ts\.net/i);
    return match ? match[0] : null;
  } catch {
    return null;
  }
}

function readLocalAccessToken() {
  const envToken = (process.env.ZEUS_AUTH_TOKEN || process.env.JOSHETTE_AUTH_TOKEN || process.env.DUET_AUTH_TOKEN || "").trim();
  if (envToken) return envToken;
  const authPath = path.join(dataFolder({ root: ROOT }), "auth.json");
  if (!fs.existsSync(authPath)) {
    throw new Error(`No auth file found at ${authPath}. Start Zeus first (npm run setup).`);
  }
  const parsed = JSON.parse(fs.readFileSync(authPath, "utf8"));
  if (!parsed?.accessToken) {
    throw new Error(`Invalid auth file at ${authPath}.`);
  }
  return String(parsed.accessToken);
}

async function main() {
  const token = readLocalAccessToken();
  const baseUrl = getArg("--url") || detectTailscaleHttpsUrl() || `http://127.0.0.1:${port}`;

  const res = await fetch(`http://127.0.0.1:${port}/api/auth/pair`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ baseUrl, ttlSec }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Pairing request failed (${res.status}). Is Zeus running on port ${port}?`);
  }

  if (outPath) {
    const resolvedOut = path.resolve(outPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    await QRCode.toFile(resolvedOut, data.pairUrl, {
      errorCorrectionLevel: "M",
      margin: 3,
      width: 480,
      color: {
        dark: "#1E1426",
        light: "#FAF3E6",
      },
    });
  }

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          code: data.code,
          baseUrl,
          expiresAt: data.expiresAt,
          ttlSec: data.ttlSec,
          qrFile: outPath ? path.resolve(outPath) : null,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`\nZeus for T3 — One-Time Phone Pairing (expires in ${Math.round(data.ttlSec / 60)} min, single-use)\n`);
  console.log(`  URL:           ${baseUrl}`);
  console.log(`  One-Time Code: ${data.code}`);
  if (outPath) {
    console.log(`  QR Image:      ${path.resolve(outPath)}`);
  }
  if (!quiet) {
    console.log("");
    const ascii = await QRCode.toString(data.pairUrl, { type: "terminal", small: true });
    console.log(ascii);
  }
  console.log("Point your phone camera at the QR code above, or open the URL and type the 8-character code.\n");
}

main().catch((err) => {
  console.error(`\n[pair] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
