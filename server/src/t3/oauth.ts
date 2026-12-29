import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { assertSafeHttpOrigin } from "../security.js";
import type { T3ConnectionConfig } from "../types.js";

const execFileAsync = promisify(execFile);

const REDIRECT_URI = "http://127.0.0.1/duet-t3-callback";

export interface LocalT3RuntimeInfo {
  origin: string;
  port: number;
  pid: number;
  serverVersion?: string;
}

export function getT3HomeDir(): string {
  return process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");
}

export async function discoverLocalT3Server(): Promise<LocalT3RuntimeInfo | null> {
  const runtimePath = path.join(getT3HomeDir(), "userdata", "server-runtime.json");
  try {
    const raw = await fs.readFile(runtimePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<LocalT3RuntimeInfo>;
    if (!parsed.origin || typeof parsed.origin !== "string") return null;

    // Verify server is actively answering
    const probe = await fetch(`${parsed.origin.replace(/\/+$/, "")}/.well-known/oauth-protected-resource/mcp`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!probe.ok) return null;

    return {
      origin: parsed.origin.replace(/\/+$/, ""),
      port: parsed.port ?? 3773,
      pid: parsed.pid ?? 0,
      serverVersion: parsed.serverVersion,
    };
  } catch {
    return null;
  }
}

async function resolveT3CliPath(): Promise<string> {
  const candidates: string[] = [];
  if (process.env.T3CODE_CLI_PATH) candidates.push(process.env.T3CODE_CLI_PATH);
  const t3Home = getT3HomeDir();
  if (process.platform === "win32") {
    candidates.push(path.join(t3Home, "bin", "t3.cmd"));
    candidates.push(path.join(t3Home, "bin", "t3.exe"));
  } else {
    candidates.push(path.join(t3Home, "bin", "t3"));
  }

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // continue
    }
  }
  return "t3";
}

/** Runs T3's own command line on this computer. Its errors can quote what it printed, so callers must not show them. */
async function runT3Cli(args: string[]): Promise<string> {
  const cli = await resolveT3CliPath();
  const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(cli);
  if (isWinCmd && [cli, ...args].some((part) => /[&|<>^%"\r\n]/.test(part))) {
    throw new Error("Refusing to execute T3 CLI path containing unsafe shell metacharacters.");
  }
  const { stdout } = isWinCmd
    ? await execFileAsync("cmd.exe", ["/d", "/s", "/c", cli, ...args], { timeout: 15_000, windowsHide: true })
    : await execFileAsync(cli, args, { timeout: 15_000 });
  return stdout;
}

/** A one-time code. With `scopes` it can be exchanged for those and nothing more. */
export async function createLocalPairingCode(label = "Zeus for T3", scopes: readonly string[] = []): Promise<string> {
  const stdout = await runT3Cli(["auth", "pairing", "create", ...scopes.flatMap((s) => ["--scope", s]), "--ttl", "5m", "--label", label, "--json"]);

  const trimmed = stdout.trim();
  try {
    const data = JSON.parse(trimmed) as Record<string, unknown>;
    const token =
      (typeof data.token === "string" && data.token) ||
      (typeof data.code === "string" && data.code) ||
      (typeof data.credential === "string" && data.credential) ||
      (typeof data.secret === "string" && data.secret);
    if (token) return token;
  } catch {
    // Fall back to line-based extraction
  }

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) {
    throw new Error("t3 auth pairing create returned empty output");
  }
  return last;
}

/** The ids of the signed-in clients T3 lists under this label with exactly these scopes. */
export async function localT3Sessions(label: string, scopes: readonly string[]): Promise<string[]> {
  const listed = JSON.parse(await runT3Cli(["auth", "session", "list", "--json"])) as unknown;
  const wanted = [...scopes].sort().join(" ");
  return (Array.isArray(listed) ? listed : []).flatMap((entry) => {
    const s = entry as { sessionId?: unknown; scopes?: unknown; client?: { label?: unknown } } | null;
    return typeof s?.sessionId === "string" && /^\w[\w:.-]{0,199}$/.test(s.sessionId) && s.client?.label === label
      && Array.isArray(s.scopes) && [...s.scopes].sort().join(" ") === wanted ? [s.sessionId] : [];
  });
}

export async function revokeLocalT3Session(sessionId: string): Promise<void> {
  await runT3Cli(["auth", "session", "revoke", sessionId]);
}

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export type T3McpAccessLevel =
  | "read-only"
  | "approval-required"
  | "auto-accept-edits"
  | "auto"
  | "full-access";

export async function exchangePairingCodeForMcpToken(params: {
  origin: string;
  pairingCode: string;
  access?: T3McpAccessLevel;
  clientName?: string;
}): Promise<{ accessToken: string; expiresAt: string; scope: string }> {
  const origin = assertSafeHttpOrigin(params.origin);
  const resource = `${origin}/mcp`;
  const access = params.access ?? "full-access";
  const clientName = params.clientName ?? "Zeus for T3";

  // 1. Dynamic client registration (stateless signed client_id on T3 Code)
  const regRes = await fetch(`${origin}/oauth/mcp/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!regRes.ok) {
    const errText = await regRes.text().catch(() => "");
    throw new Error(`T3 OAuth client registration failed (HTTP ${regRes.status}): ${errText}`);
  }
  const reg = (await regRes.json()) as { client_id?: string };
  if (!reg.client_id) {
    throw new Error("T3 OAuth registration did not return client_id");
  }

  // 2. PKCE S256 verifier + challenge
  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());

  // 3. Submit pairing-code approval decision
  const decisionRes = await fetch(`${origin}/oauth/mcp/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      authorization: {
        response_type: "code",
        client_id: reg.client_id,
        redirect_uri: REDIRECT_URI,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        resource,
      },
      decision: {
        _tag: "pairing-code",
        access,
        code: params.pairingCode.trim(),
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!decisionRes.ok) {
    const errText = await decisionRes.text().catch(() => "");
    throw new Error(`T3 OAuth pairing approval failed (HTTP ${decisionRes.status}): ${errText}`);
  }
  const decisionJson = (await decisionRes.json()) as { redirectTo?: string };
  if (!decisionJson.redirectTo) {
    throw new Error("T3 OAuth decision did not return redirectTo");
  }

  const redirectUrl = new URL(decisionJson.redirectTo);
  if (!redirectUrl.href.startsWith(REDIRECT_URI)) {
    throw new Error("T3 OAuth redirect URI mismatch");
  }
  const authError = redirectUrl.searchParams.get("error");
  if (authError) {
    throw new Error(`T3 OAuth denied: ${authError} ${redirectUrl.searchParams.get("error_description") ?? ""}`.trim());
  }
  const authCode = redirectUrl.searchParams.get("code");
  if (!authCode) {
    throw new Error("T3 OAuth redirect did not include authorization code");
  }

  // 4. Exchange authorization code + PKCE verifier for 30-day Bearer token
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: authCode,
    redirect_uri: REDIRECT_URI,
    client_id: reg.client_id,
    code_verifier: codeVerifier,
    resource,
  });
  const tokenRes = await fetch(`${origin}/oauth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => "");
    throw new Error(`T3 OAuth token exchange failed (HTTP ${tokenRes.status}): ${errText}`);
  }
  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!tokenJson.access_token) {
    throw new Error("T3 OAuth token exchange did not return access_token");
  }

  const expiresInSec = tokenJson.expires_in ?? 30 * 24 * 3600;
  const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();

  return {
    accessToken: tokenJson.access_token,
    expiresAt,
    scope: tokenJson.scope ?? "",
  };
}

export async function autoConnectLocalT3(): Promise<T3ConnectionConfig> {
  const runtime = await discoverLocalT3Server();
  if (!runtime) {
    throw new Error(
      `No running local T3 Code server found at ${path.join(getT3HomeDir(), "userdata", "server-runtime.json")}. Make sure T3 Code is running, or connect remotely with a URL and pairing code.`,
    );
  }
  const pairingCode = await createLocalPairingCode();
  const token = await exchangePairingCodeForMcpToken({
    origin: runtime.origin,
    pairingCode,
    access: "full-access",
  });

  return {
    mode: "local",
    origin: runtime.origin,
    accessToken: token.accessToken,
    expiresAt: token.expiresAt,
    serverVersion: runtime.serverVersion,
    connectedAt: new Date().toISOString(),
  };
}

export async function connectRemoteT3(params: {
  origin: string;
  pairingCode: string;
  access?: T3McpAccessLevel;
}): Promise<T3ConnectionConfig> {
  const cleanOrigin = assertSafeHttpOrigin(params.origin);
  const token = await exchangePairingCodeForMcpToken({
    origin: cleanOrigin,
    pairingCode: params.pairingCode,
    access: params.access ?? "full-access",
  });
  return {
    mode: "remote",
    origin: cleanOrigin,
    accessToken: token.accessToken,
    expiresAt: token.expiresAt,
    connectedAt: new Date().toISOString(),
  };
}
