import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import fs from "node:fs";
import path from "node:path";

const SESSION_COOKIE_NAME = "zeus_session";
const LEGACY_SESSION_COOKIE_NAME = "joshette_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MIN_TOKEN_LENGTH = 16;

export const SAFE_INLINE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

interface PersistedAuthState {
  version: 1;
  accessToken: string;
  sessionSecret: string;
  tokenVersion: number;
  createdAt: string;
  rotatedAt?: string;
}

interface SessionPayload {
  v: number;
  iat: number;
  exp: number;
}

function sha256(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ha = sha256(a);
  const hb = sha256(b);
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

export function getClientIp(req: Request): string {
  const remote = req.socket.remoteAddress || "unknown";
  // Only trust X-Forwarded-For when proxied from loopback (e.g. Tailscale Serve / local reverse proxy)
  if (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1") {
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (forwarded) return forwarded;
  }
  return remote;
}

export interface PairingGrant {
  code: string;
  qrToken: string;
  expiresAt: number;
  ttlSec: number;
}

interface StoredPairingGrant {
  normalizedCode: string;
  qrToken: string;
  expiresAt: number;
  remainingUses: number;
}

const PAIRING_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 32 unambiguous chars -> 40 bits across 8 chars
const MAX_ACTIVE_PAIRING_GRANTS = 5;
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEFAULT_PAIRING_USES = 5; // Allows Safari + iOS Home Screen PWA (separate cookie jars) within the short TTL

function generatePairingCode(): string {
  const bytes = crypto.randomBytes(8);
  let chars = "";
  for (let i = 0; i < 8; i++) {
    chars += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

function normalizePairingCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

export class AuthManager {
  private readonly authPath: string;
  private readonly envToken: string | null;
  private state: PersistedAuthState;
  private pairingGrants: StoredPairingGrant[] = [];

  constructor(dataDir?: string) {
    const dir = dataDir || path.resolve(process.cwd(), ".duet-data");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.authPath = path.join(dir, "auth.json");

    const envRaw = (process.env.ZEUS_AUTH_TOKEN || process.env.JOSHETTE_AUTH_TOKEN || process.env.DUET_AUTH_TOKEN || "").trim();
    if (envRaw && envRaw.length < MIN_TOKEN_LENGTH) {
      throw new Error(`ZEUS_AUTH_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters long.`);
    }
    this.envToken = envRaw || null;
    this.state = this.loadOrCreate();
  }

  private loadOrCreate(): PersistedAuthState {
    try {
      if (fs.existsSync(this.authPath)) {
        const raw = fs.readFileSync(this.authPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<PersistedAuthState>;
        if (
          typeof parsed.accessToken === "string" &&
          parsed.accessToken.length >= MIN_TOKEN_LENGTH &&
          typeof parsed.sessionSecret === "string" &&
          parsed.sessionSecret.length >= 32
        ) {
          return {
            version: 1,
            accessToken: parsed.accessToken,
            sessionSecret: parsed.sessionSecret,
            tokenVersion: typeof parsed.tokenVersion === "number" ? parsed.tokenVersion : 1,
            createdAt: parsed.createdAt || new Date().toISOString(),
            rotatedAt: parsed.rotatedAt,
          };
        }
      }
    } catch {
      // recreate clean auth file if unreadable
    }
    const fresh: PersistedAuthState = {
      version: 1,
      accessToken: crypto.randomBytes(24).toString("base64url"),
      sessionSecret: crypto.randomBytes(32).toString("hex"),
      tokenVersion: 1,
      createdAt: new Date().toISOString(),
    };
    this.save(fresh);
    return fresh;
  }

  private save(state: PersistedAuthState): void {
    const tmp = `${this.authPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.authPath);
    try {
      fs.chmodSync(this.authPath, 0o600);
    } catch {
      // chmod is a no-op on Windows
    }
  }

  private pruneExpiredPairingGrants(): void {
    const now = Date.now();
    this.pairingGrants = this.pairingGrants.filter((g) => g.expiresAt > now && g.remainingUses > 0);
  }

  createPairingGrant(ttlMs = DEFAULT_PAIRING_TTL_MS): PairingGrant {
    this.pruneExpiredPairingGrants();
    const clampedTtl = Math.min(15 * 60 * 1000, Math.max(60 * 1000, ttlMs));
    const code = generatePairingCode();
    const qrToken = crypto.randomBytes(24).toString("base64url");
    const expiresAt = Date.now() + clampedTtl;

    this.pairingGrants.push({
      normalizedCode: normalizePairingCode(code),
      qrToken,
      expiresAt,
      remainingUses: DEFAULT_PAIRING_USES,
    });
    if (this.pairingGrants.length > MAX_ACTIVE_PAIRING_GRANTS) {
      this.pairingGrants = this.pairingGrants.slice(-MAX_ACTIVE_PAIRING_GRANTS);
    }
    return {
      code,
      qrToken,
      expiresAt,
      ttlSec: Math.round(clampedTtl / 1000),
    };
  }

  redeemPairingGrant(candidate: string): boolean {
    if (!candidate || typeof candidate !== "string") return false;
    const trimmed = candidate.trim();
    if (trimmed.length < 8 || trimmed.length > 256) return false;

    this.pruneExpiredPairingGrants();
    const normalized = normalizePairingCode(trimmed);
    let matchedIndex = -1;

    for (let i = 0; i < this.pairingGrants.length; i++) {
      const grant = this.pairingGrants[i];
      const matchesQr = trimmed.length >= 20 && constantTimeEqual(trimmed, grant.qrToken);
      const matchesCode = normalized.length === 8 && constantTimeEqual(normalized, grant.normalizedCode);
      if (matchesQr || matchesCode) {
        matchedIndex = i;
      }
    }

    if (matchedIndex < 0) return false;
    const matched = this.pairingGrants[matchedIndex];
    matched.remainingUses -= 1;
    if (matched.remainingUses <= 0) {
      this.pairingGrants.splice(matchedIndex, 1);
    }
    return true;
  }

  getActiveToken(): string {
    return this.envToken ?? this.state.accessToken;
  }

  isEnvManaged(): boolean {
    return this.envToken !== null;
  }

  verifyToken(candidate: string): boolean {
    if (!candidate || typeof candidate !== "string") return false;
    const trimmed = candidate.trim();
    if (trimmed.length < MIN_TOKEN_LENGTH || trimmed.length > 256) return false;
    return constantTimeEqual(trimmed, this.getActiveToken());
  }

  private signPayload(payloadB64: string): string {
    return crypto
      .createHmac("sha256", this.state.sessionSecret)
      .update(payloadB64, "utf8")
      .digest("base64url");
  }

  issueSessionCookie(req: Request, res: Response): void {
    const now = Date.now();
    const payload: SessionPayload = {
      v: this.state.tokenVersion,
      iat: now,
      exp: now + SESSION_TTL_MS,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = this.signPayload(payloadB64);
    const cookieVal = `${payloadB64}.${sig}`;

    const parts = [
      `${SESSION_COOKIE_NAME}=${cookieVal}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (isHttpsRequest(req)) {
      parts.push("Secure");
    }
    res.setHeader("Set-Cookie", parts.join("; "));
  }

  clearSessionCookie(req: Request, res: Response): void {
    const secure = isHttpsRequest(req);
    const buildClear = (name: string) => {
      const parts = [
        `${name}=`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=0",
      ];
      if (secure) parts.push("Secure");
      return parts.join("; ");
    };
    res.setHeader("Set-Cookie", [buildClear(SESSION_COOKIE_NAME), buildClear(LEGACY_SESSION_COOKIE_NAME)]);
  }

  verifySessionCookie(req: Request): boolean {
    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies[SESSION_COOKIE_NAME] || cookies[LEGACY_SESSION_COOKIE_NAME];
    if (!raw) return false;
    const dot = raw.indexOf(".");
    if (dot <= 0) return false;
    const payloadB64 = raw.slice(0, dot);
    const providedSig = raw.slice(dot + 1);
    if (!payloadB64 || !providedSig) return false;

    const expectedSig = this.signPayload(payloadB64);
    if (!constantTimeEqual(providedSig, expectedSig)) return false;

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Partial<SessionPayload>;
      if (parsed.v !== this.state.tokenVersion) return false;
      if (typeof parsed.exp !== "number" || Date.now() >= parsed.exp) return false;
      return true;
    } catch {
      return false;
    }
  }

  verifyBearerHeader(req: Request): boolean {
    const auth = req.headers.authorization;
    if (!auth || typeof auth !== "string") return false;
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (!match) return false;
    return this.verifyToken(match[1]);
  }

  isAuthenticated(req: Request): boolean {
    return this.verifySessionCookie(req) || this.verifyBearerHeader(req);
  }

  rotateToken(): string {
    if (this.envToken) {
      throw new Error("Access token is managed by ZEUS_AUTH_TOKEN environment variable.");
    }
    const nextToken = crypto.randomBytes(24).toString("base64url");
    this.state = {
      ...this.state,
      accessToken: nextToken,
      sessionSecret: crypto.randomBytes(32).toString("hex"),
      tokenVersion: this.state.tokenVersion + 1,
      rotatedAt: new Date().toISOString(),
    };
    this.pairingGrants = [];
    this.save(this.state);
    return nextToken;
  }
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
  ) {}

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const existing = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (existing.length >= this.maxAttempts) {
      const oldest = existing[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, existing);
      return { allowed: false, retryAfterSec };
    }
    existing.push(now);
    this.buckets.set(key, existing);
    if (this.buckets.size > 2000) {
      for (const [k, v] of this.buckets) {
        if (v.every((ts) => ts <= cutoff)) this.buckets.delete(k);
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}

function isAllowedHostHeader(hostHeader: string | undefined, extraHosts: Set<string>): boolean {
  if (!hostHeader) return false;
  const cleaned = hostHeader.trim().toLowerCase();
  // Strip optional :port (handling IPv6 brackets)
  let hostname = cleaned;
  if (cleaned.startsWith("[")) {
    const end = cleaned.indexOf("]");
    if (end < 0) return false;
    hostname = cleaned.slice(0, end + 1);
  } else {
    const colon = cleaned.indexOf(":");
    hostname = colon >= 0 ? cleaned.slice(0, colon) : cleaned;
  }
  if (!hostname) return false;

  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") return true;
  if (extraHosts.has(hostname) || extraHosts.has(cleaned)) return true;

  // Tailscale MagicDNS (*.ts.net)
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(hostname)) return true;

  // Private RFC1918 IPv4 and Tailscale CGNAT 100.64.0.0/10
  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map(Number);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function createHostAndOriginGuard() {
  const extraHosts = new Set(
    (process.env.ZEUS_ALLOWED_HOSTS || process.env.JOSHETTE_ALLOWED_HOSTS || process.env.DUET_ALLOWED_HOSTS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const extraOrigins = new Set(
    (process.env.ZEUS_ALLOWED_ORIGINS || process.env.JOSHETTE_ALLOWED_ORIGINS || process.env.DUET_ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
      .filter(Boolean),
  );
  const devOrigins =
    process.env.NODE_ENV !== "production"
      ? new Set(["http://127.0.0.1:5173", "http://localhost:5173"])
      : new Set<string>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const hostHeader = req.headers.host;
    if (!isAllowedHostHeader(hostHeader, extraHosts)) {
      res.status(403).json({ error: "Forbidden host header" });
      return;
    }

    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (originHeader) {
      const normalizedOrigin = originHeader.toLowerCase().replace(/\/+$/, "");
      let originAllowed = false;
      try {
        const parsed = new URL(originHeader);
        const sameHost = parsed.host.toLowerCase() === String(hostHeader || "").toLowerCase();
        if (sameHost && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
          originAllowed = true;
        }
      } catch {
        originAllowed = false;
      }

      if (!originAllowed && (extraOrigins.has(normalizedOrigin) || devOrigins.has(normalizedOrigin))) {
        originAllowed = true;
      }

      if (!originAllowed) {
        res.status(403).json({ error: "Cross-origin request blocked" });
        return;
      }

      res.setHeader("Access-Control-Allow-Origin", originHeader);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
      res.setHeader("Vary", "Origin");
    }

    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }

    next();
  };
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob:",
      "media-src 'self' blob: data:",
      "connect-src 'self'",
      "frame-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; "),
  );
  if (isHttpsRequest(req)) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

export function sanitizeHeaderFilename(name: string): string {
  const clean = name
    .replace(/[\r\n"\\;]+/g, "_")
    .replace(/[^\x20-\x7E]/g, "_")
    .trim()
    .slice(0, 120);
  return clean || "download";
}

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/(ghp|github_pat|sk|xoxb)_[A-Za-z0-9_]+/g, "[REDACTED]")
    .slice(0, 400);
}

export function assertSafeHttpOrigin(rawOrigin: string): string {
  const trimmed = rawOrigin.trim().replace(/\/+$/, "").replace(/\/mcp$/i, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid origin URL. Must be a valid http:// or https:// URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Origin URL must use http:// or https:// protocol.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Origin URL must not contain embedded credentials.");
  }
  return parsed.origin;
}

export function stripDangerousKeys<T extends object = Record<string, unknown>>(obj: unknown): Partial<T> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = v;
  }
  return out as Partial<T>;
}
