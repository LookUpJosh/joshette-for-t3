import crypto from "node:crypto";
import http2 from "node:http2";
import { redactSecrets } from "./commandSentence.js";

/**
 * Built-in direct HTTP/2 APNs sender for the open-source Bark iOS app (`me.fin.bark`).
 *
 * Uses Node's built-in `node:http2` and `node:crypto` with zero external dependencies.
 * Every notification body is end-to-end encrypted (AES-256-CBC with PKCS#7 padding and
 * a fresh random 16-byte ASCII IV per push) so Apple APNs only ever sees a generic
 * fallback alert plus ciphertext.
 *
 * The default APNs signing credentials below are `Finb/bark-server`'s intentionally
 * public open-source credentials for `me.fin.bark` (published in
 * https://github.com/Finb/bark-server/blob/master/apns/apns_certs.go).
 * All user-specific keys and tokens live strictly in `.duet-data/state.json`.
 */

export const BARK_APNS_TOPIC = "me.fin.bark";
export const BARK_APNS_WATCH_TOPIC = "me.fin.bark.watch";
export const BARK_APNS_KEY_ID = "LH4T9V5U4R";
export const BARK_APNS_TEAM_ID = "5U8LBRXG3A";
export const BARK_APNS_HOST = "https://api.push.apple.com";
export const APNS_MAX_PAYLOAD_BYTES = 4096;

// Intentionally public open-source signing key published by Finb/bark-server for me.fin.bark.
export const BARK_APNS_PRIVATE_KEY = [
  "-----BEGIN PRIVATE KEY-----",
  "MIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg4vtC3g5L5HgKGJ2+",
  "T1eA0tOivREvEAY2g+juRXJkYL2gCgYIKoZIzj0DAQehRANCAASmOs3JkSyoGEWZ",
  "sUGxFs/4pw1rIlSV2IC19M8u3G5kq36upOwyFWj9Gi3Ejc9d3sC7+SHRqXrEAJow",
  "8/7tRpV+",
  "-----END PRIVATE KEY-----",
].join("\n");

const ASCII_ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const APNS_JWT_TTL_MS = 50 * 60_000; // Refresh at 50 min (Apple requires < 60 min)
const DEFAULT_APNS_TIMEOUT_MS = 10_000;

export type BarkAlertKind = "question" | "secret" | "approval" | "finished" | "failed" | "reply" | "notice" | "test";
export type BarkInterruptionLevel = "active" | "timeSensitive" | "passive";

export interface BarkNoticeInput {
  id: string;
  title: string;
  body: string;
  threadId: string;
  failed: boolean;
  questionId?: string;
  kind?: BarkAlertKind;
  reply?: { channelId: string; messageId: string };
}

export interface BarkInnerPayload {
  title: string;
  body: string;
  level: BarkInterruptionLevel;
  group: string;
  url: string;
  icon?: string;
}

export interface BarkApnsEnvelope {
  aps: {
    alert: { title: string; body: string };
    "mutable-content": 1;
    sound: string;
    category: string;
  };
  ciphertext: string;
  iv: string;
}

export interface BarkSendRequest {
  deviceToken: string;
  deviceType?: "ios" | "watchos";
  envelope: BarkApnsEnvelope;
  ttlSec: number;
  collapseId?: string;
}

export interface BarkSendResult {
  statusCode: number;
  apnsId?: string;
}

export interface BarkApnsError extends Error {
  statusCode?: number;
  body?: string;
  reason?: string;
  headers?: Record<string, string>;
}

export type BarkSendFn = (req: BarkSendRequest) => Promise<BarkSendResult>;

export interface BarkSenderHandle {
  send: BarkSendFn;
  close: () => void;
  invalidateToken?: () => void;
}

export interface ApnsJwtConfig {
  keyId?: string;
  teamId?: string;
  privateKey?: string | crypto.KeyObject;
  now?: () => number;
  ttlMs?: number;
}

export interface BarkSenderOptions extends ApnsJwtConfig {
  host?: string;
  topic?: string;
  watchTopic?: string;
  timeoutMs?: number;
}

/** Generates a uniform random ASCII alphanumeric string using rejection sampling. */
function randomAlnum(length: number): string {
  const maxValid = Math.floor(256 / ASCII_ALNUM.length) * ASCII_ALNUM.length;
  let out = "";
  while (out.length < length) {
    const buf = crypto.randomBytes(Math.max(32, (length - out.length) * 2));
    for (let i = 0; i < buf.length && out.length < length; i++) {
      const b = buf[i];
      if (b < maxValid) out += ASCII_ALNUM[b % ASCII_ALNUM.length];
    }
  }
  return out;
}

/**
 * Generates a 32-character ASCII AES-256 key (32 UTF-8 bytes = 256 bits).
 * Matches Bark iOS `Algorithm.aes256` (`key.count == 32`).
 */
export function generateBarkAesKey(): string {
  return randomAlnum(32);
}

/**
 * Generates a fresh 16-character ASCII IV (16 UTF-8 bytes = 128 bits).
 * Sent per push in APNs `userInfo["iv"]`; matches Bark iOS `AESCryptoModel.iv(for:)`
 * at decryption time (`ivField.count == 16`, never contains `\r\n`).
 */
export function generateBarkIv(): string {
  return randomAlnum(16);
}

/** Generates a 192-bit URL-safe pairing token scoping `/api/bark/:pairToken/*`. */
export function generateBarkPairToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

/** Generates a random Bark `device_key` returned to the Bark app on `/register`. */
export function generateBarkDeviceKey(): string {
  return crypto.randomBytes(16).toString("base64url");
}

/** Validates an APNs device token accepted from Bark `/register` (hex-encoded, typically 64 chars). */
export function isValidBarkDeviceToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Fa-f0-9]{32,200}$/.test(token.trim());
}

/** Returns a safe masked suffix hint (e.g. `••••a1b2`) so full keys are never re-shown after saving. */
export function maskBarkSecret(secret?: string): string | undefined {
  if (!secret || secret.length < 4) return undefined;
  return `••••${secret.slice(-4)}`;
}

/** Validates a Bark AES-256-CBC key (must be exactly 32 single-byte ASCII characters). */
export function assertValidBarkAesKey(aesKey: string): void {
  if (typeof aesKey !== "string" || aesKey.length !== 32 || Buffer.byteLength(aesKey, "utf8") !== 32) {
    const err = new Error("Bark AES-256 key must be exactly 32 ASCII characters.") as BarkApnsError & { permanent?: boolean };
    err.permanent = true;
    throw err;
  }
}

/** Validates a Bark AES-CBC IV (must be exactly 16 single-byte ASCII characters without CR/LF). */
export function assertValidBarkIv(iv: string): void {
  if (typeof iv !== "string" || iv.length !== 16 || Buffer.byteLength(iv, "utf8") !== 16 || /[\r\n]/.test(iv)) {
    const err = new Error("Bark AES-CBC IV must be exactly 16 ASCII characters without line breaks.") as BarkApnsError & { permanent?: boolean };
    err.permanent = true;
    throw err;
  }
}

/**
 * Encrypts a Bark JSON payload using AES-256-CBC (PKCS#7 padding) with a fresh 16-byte IV.
 * Output matches `Finb/Bark`'s `CiphertextProcessor.swift` + `Algorithm.swift`.
 */
export function encryptBarkPayload(
  payload: BarkInnerPayload,
  aesKey: string,
  iv: string = generateBarkIv(),
): { ciphertext: string; iv: string } {
  assertValidBarkAesKey(aesKey);
  assertValidBarkIv(iv);
  const cipher = crypto.createCipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(iv, "utf8"));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return { ciphertext: encrypted.toString("base64"), iv };
}

/**
 * Decrypts a Bark AES-256-CBC payload back into its JSON object (mirrors Bark's iOS extension).
 */
export function decryptBarkPayload(ciphertext: string, aesKey: string, iv: string): Record<string, unknown> {
  assertValidBarkAesKey(aesKey);
  assertValidBarkIv(iv);
  if (!ciphertext || typeof ciphertext !== "string") throw new Error("Ciphertext is empty.");
  const raw = Buffer.from(ciphertext, "base64");
  if (!raw.length || raw.length % 16 !== 0) throw new Error("Invalid AES-CBC ciphertext length.");
  const decipher = crypto.createDecipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(iv, "utf8"));
  const plain = Buffer.concat([decipher.update(raw), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(plain) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted Bark payload must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Extra defense-in-depth scrubbing for common secret tokens in alert text. */
function scrubLockScreenText(text: string): string {
  return redactSecrets(text)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer [redacted]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16})\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
}

/** Resolves a notice into its canonical Zeus `AlertKind`. */
export function resolveBarkAlertKind(notice: BarkNoticeInput, test = false): BarkAlertKind {
  if (test || notice.kind === "test") return "test";
  if (notice.kind) return notice.kind;
  if (notice.questionId) return "question";
  if (notice.reply) return "reply";
  if (notice.failed) return "failed";
  if (notice.threadId) return "finished";
  return "notice";
}

/**
 * Builds the inner Bark payload for a Zeus notice while strictly enforcing lock-screen
 * privacy rules and omitting `badge` (unread counts stay exclusively on native Zeus).
 */
export function buildBarkPayload(
  notice: BarkNoticeInput,
  opts: { test?: boolean; iconUrl?: string } = {},
): BarkInnerPayload {
  const kind = resolveBarkAlertKind(notice, opts.test);
  let level: BarkInterruptionLevel = "active";
  let group = "zeus";
  let url = "zeus://open";
  let title: string;
  let body: string;

  switch (kind) {
    case "secret":
      level = "timeSensitive";
      group = "zeus-action";
      url = notice.questionId ? `zeus://open?question=${encodeURIComponent(notice.questionId)}` : "zeus://open";
      // Never put secret names, prompts, or thread names onto a lock screen.
      title = "A session needs a secret";
      body = "Open Zeus to see which session is waiting.";
      break;
    case "approval":
      level = "timeSensitive";
      group = "zeus-action";
      url = notice.questionId ? `zeus://open?question=${encodeURIComponent(notice.questionId)}` : "zeus://open";
      // Never put approval commands, arguments, or thread details onto a lock screen.
      title = "A session needs your approval";
      body = "Open Zeus to see which session is waiting.";
      break;
    case "question":
      level = "timeSensitive";
      group = "zeus-action";
      url = notice.questionId ? `zeus://open?question=${encodeURIComponent(notice.questionId)}` : "zeus://open";
      // Never put question prompts, options, or thread names onto a lock screen.
      title = "A session has a question";
      body = "Open Zeus to answer a pending question.";
      break;
    case "failed":
      level = "timeSensitive";
      group = notice.threadId ? "zeus-session" : "zeus";
      url = notice.threadId ? `zeus://open?session=${encodeURIComponent(notice.threadId)}` : "zeus://open";
      title = scrubLockScreenText(notice.title).slice(0, 120) || "Session stopped";
      body = scrubLockScreenText(notice.body).slice(0, 400) || "Open Zeus to inspect the session.";
      break;
    case "finished":
      level = "active";
      group = notice.threadId ? "zeus-session" : "zeus";
      url = notice.threadId ? `zeus://open?session=${encodeURIComponent(notice.threadId)}` : "zeus://open";
      title = scrubLockScreenText(notice.title).slice(0, 120) || "Session finished";
      body = scrubLockScreenText(notice.body).slice(0, 400) || "Open Zeus to view the result.";
      break;
    case "reply":
      level = "active";
      group = "zeus-chat";
      url = notice.reply?.channelId ? `zeus://open?channel=${encodeURIComponent(notice.reply.channelId)}` : "zeus://open";
      // Never leak chat reply text onto the lock screen.
      title = scrubLockScreenText(notice.title).slice(0, 80) || "New reply";
      body = "Open Zeus to read it.";
      break;
    case "notice":
      level = "active";
      group = notice.reply ? "zeus-chat" : "zeus";
      url = notice.reply?.channelId ? `zeus://open?channel=${encodeURIComponent(notice.reply.channelId)}` : "zeus://open";
      title = scrubLockScreenText(notice.title).slice(0, 120) || "Zeus";
      // Chat-backed notices never leak raw chat text; non-chat notices (e.g. Tasks alerts) keep their safe body.
      body = notice.reply
        ? "Open Zeus to read it."
        : scrubLockScreenText(notice.body).slice(0, 240) || "Open Zeus to read it.";
      break;
    case "test":
    default:
      level = "active";
      group = "zeus";
      url = "zeus://open";
      title = scrubLockScreenText(notice.title).slice(0, 120) || "Test alert";
      body = scrubLockScreenText(notice.body).slice(0, 240) || "Zeus can reach your iPhone via Bark.";
      break;
  }

  const inner: BarkInnerPayload = { title, body, level, group, url };
  if (opts.iconUrl && /^https:\/\/[^\s]+$/i.test(opts.iconUrl)) {
    inner.icon = opts.iconUrl;
  }
  return inner;
}

/**
 * Encrypts a Bark inner payload and wraps it in the minimal APNs JSON envelope.
 * Ensures the serialized APNs payload never exceeds Apple's 4096-byte ceiling.
 */
export function buildBarkApnsEnvelope(
  inner: BarkInnerPayload,
  aesKey: string,
  iv?: string,
): BarkApnsEnvelope {
  const wrap = (candidate: BarkInnerPayload): BarkApnsEnvelope => {
    const { ciphertext, iv: usedIv } = encryptBarkPayload(candidate, aesKey, iv);
    return {
      aps: {
        alert: { title: "Zeus", body: "New alert" },
        "mutable-content": 1,
        sound: "default",
        category: "myNotificationCategory",
      },
      ciphertext,
      iv: usedIv,
    };
  };

  const fits = (env: BarkApnsEnvelope) => Buffer.byteLength(JSON.stringify(env), "utf8") <= APNS_MAX_PAYLOAD_BYTES;

  let current = { ...inner };
  let envelope = wrap(current);
  while (!fits(envelope) && current.body.length > 24) {
    // Keep at most `length - 2` chars before adding "…" so length strictly decreases every iteration down to 24.
    const keep = Math.min(current.body.length - 2, Math.max(23, Math.floor(current.body.length * 0.75) - 1));
    current = { ...current, body: current.body.slice(0, keep) + "…" };
    envelope = wrap(current);
  }
  if (!fits(envelope)) {
    current = { ...current, title: current.title.slice(0, 60), body: "Open Zeus to view." };
    delete current.icon;
    envelope = wrap(current);
  }
  if (!fits(envelope)) {
    current = { ...current, url: "zeus://open", group: "zeus" };
    envelope = wrap(current);
  }
  return envelope;
}

/**
 * Signs and caches ES256 (IEEE P1363) JWTs for Apple APNs provider authentication.
 */
export class ApnsJwtSigner {
  private readonly keyId: string;
  private readonly teamId: string;
  private readonly keyObj: crypto.KeyObject;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private cached: { token: string; issuedAtMs: number } | null = null;

  constructor(config: ApnsJwtConfig = {}) {
    this.keyId = config.keyId ?? BARK_APNS_KEY_ID;
    this.teamId = config.teamId ?? BARK_APNS_TEAM_ID;
    this.now = config.now ?? (() => Date.now());
    this.ttlMs = config.ttlMs ?? APNS_JWT_TTL_MS;
    const rawKey = config.privateKey ?? BARK_APNS_PRIVATE_KEY;
    this.keyObj = typeof rawKey === "string" ? crypto.createPrivateKey(rawKey) : rawKey;
  }

  invalidate(): void {
    this.cached = null;
  }

  getToken(): string {
    const nowMs = this.now();
    if (this.cached && nowMs - this.cached.issuedAtMs < this.ttlMs) {
      return this.cached.token;
    }
    const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: this.keyId }), "utf8").toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({ iss: this.teamId, iat: Math.floor(nowMs / 1000) }),
      "utf8",
    ).toString("base64url");
    const signingInput = `${header}.${payload}`;
    // Apple APNs ES256 JWT requires raw IEEE P1363 (64-byte r||s), not DER.
    const signature = crypto
      .sign("sha256", Buffer.from(signingInput, "utf8"), { key: this.keyObj, dsaEncoding: "ieee-p1363" })
      .toString("base64url");
    const token = `${signingInput}.${signature}`;
    this.cached = { token, issuedAtMs: nowMs };
    return token;
  }
}

/** Extracts an APNs JSON error reason safely without exposing sensitive fields. */
export function parseApnsReason(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { reason?: unknown };
    return typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Returns true when APNs rejected the provider JWT and a single refresh+retry is appropriate. */
export function isProviderTokenAuthError(code?: number, reason?: string): boolean {
  return (
    code === 403 &&
    (!reason || reason === "ExpiredProviderToken" || reason === "InvalidProviderToken")
  );
}

/**
 * Creates a reusable direct HTTP/2 APNs sender backed by `node:http2`.
 * Reuses a single HTTP/2 connection when healthy and unrefs it while idle.
 */
export function createBarkApnsSender(options: BarkSenderOptions = {}): BarkSenderHandle {
  const host = (options.host ?? BARK_APNS_HOST).replace(/\/+$/, "");
  const defaultTopic = options.topic ?? BARK_APNS_TOPIC;
  const watchTopic = options.watchTopic ?? BARK_APNS_WATCH_TOPIC;
  const timeoutMs = options.timeoutMs ?? DEFAULT_APNS_TIMEOUT_MS;
  const signer = new ApnsJwtSigner(options);

  let session: http2.ClientHttp2Session | null = null;

  const dropSession = (target?: http2.ClientHttp2Session | null) => {
    const current = target ?? session;
    if (!current) return;
    if (session === current) session = null;
    try {
      if (!current.destroyed) current.destroy();
    } catch {
      // ignore teardown errors
    }
  };

  /** Detaches the session so new pushes open a fresh connection while in-flight streams finish cleanly. */
  const retireSession = (target?: http2.ClientHttp2Session | null) => {
    const current = target ?? session;
    if (!current) return;
    if (session === current) session = null;
    try {
      if (!current.closed && !current.destroyed) current.close();
    } catch {
      // ignore teardown errors
    }
  };

  const getSession = (): http2.ClientHttp2Session => {
    if (session && !session.closed && !session.destroyed) return session;
    const next = http2.connect(host);
    next.on("error", () => dropSession(next));
    next.on("close", () => { if (session === next) session = null; });
    next.on("goaway", () => retireSession(next));
    next.unref();
    session = next;
    return next;
  };

  const send: BarkSendFn = (req) =>
    new Promise<BarkSendResult>((resolve, reject) => {
      if (!isValidBarkDeviceToken(req.deviceToken)) {
        const err: BarkApnsError = new Error("Invalid Bark APNs device token.");
        err.statusCode = 400;
        err.reason = "BadDeviceToken";
        reject(err);
        return;
      }

      const bodyText = JSON.stringify(req.envelope);
      const bodyBytes = Buffer.byteLength(bodyText, "utf8");
      if (bodyBytes > APNS_MAX_PAYLOAD_BYTES) {
        const err: BarkApnsError = new Error(`APNs payload too large (${bodyBytes} bytes).`);
        err.statusCode = 413;
        err.reason = "PayloadTooLarge";
        reject(err);
        return;
      }

      let client: http2.ClientHttp2Session;
      let jwt: string;
      try {
        jwt = signer.getToken();
        client = getSession();
      } catch (e) {
        reject(e);
        return;
      }

      const nowSec = Math.floor((options.now?.() ?? Date.now()) / 1000);
      const expiration = nowSec + Math.max(1, Math.min(30 * 86400, Math.round(req.ttlSec)));
      const topic = req.deviceType === "watchos" ? watchTopic : defaultTopic;

      const headers: http2.OutgoingHttpHeaders = {
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(req.deviceToken.trim())}`,
        authorization: `bearer ${jwt}`,
        "apns-topic": topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(expiration),
        "content-type": "application/json",
        "content-length": String(bodyBytes),
      };
      if (req.collapseId) {
        const safeCollapse = req.collapseId.replace(/[^\x21-\x7E]/g, "").slice(0, 64);
        if (safeCollapse) headers["apns-collapse-id"] = safeCollapse;
      }

      let timer: NodeJS.Timeout | undefined;
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!client.destroyed) client.unref();
        fn();
      };

      client.ref();
      let stream: http2.ClientHttp2Stream;
      try {
        stream = client.request(headers);
      } catch (e) {
        dropSession(client);
        done(() => reject(e));
        return;
      }

      let statusCode = 0;
      let apnsId: string | undefined;
      const respHeaders: Record<string, string> = {};
      const chunks: Buffer[] = [];

      timer = setTimeout(() => {
        try { stream.close(http2.constants.NGHTTP2_CANCEL); } catch { /* ignore */ }
        dropSession(client);
        const err: BarkApnsError = new Error("APNs request timed out.");
        done(() => reject(err));
      }, timeoutMs);
      timer.unref?.();

      stream.on("response", (hdrs) => {
        statusCode = Number(hdrs[":status"]) || 0;
        const rawId = hdrs["apns-id"];
        if (typeof rawId === "string") apnsId = rawId;
        const retryAfter = hdrs["retry-after"];
        if (typeof retryAfter === "string") respHeaders["retry-after"] = retryAfter;
      });

      stream.on("data", (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });

      stream.on("error", (err) => {
        dropSession(client);
        done(() => reject(err));
      });

      stream.on("end", () => {
        const respBody = Buffer.concat(chunks).toString("utf8");
        if (statusCode === 200) {
          done(() => resolve({ statusCode, apnsId }));
          return;
        }
        const reason = parseApnsReason(respBody);
        if (isProviderTokenAuthError(statusCode, reason)) {
          signer.invalidate();
        }
        const err: BarkApnsError = new Error(`APNs rejected push (${statusCode || "network"}${reason ? ` ${reason}` : ""})`);
        err.statusCode = statusCode || undefined;
        err.body = respBody;
        err.reason = reason;
        err.headers = respHeaders;
        done(() => reject(err));
      });

      stream.on("close", () => {
        if (settled) return;
        const rstCode = stream.rstCode;
        const err: BarkApnsError = new Error(
          rstCode
            ? `APNs stream closed abruptly (RST_STREAM ${rstCode}).`
            : "APNs stream closed before completing response.",
        );
        done(() => reject(err));
      });

      stream.end(bodyText);
    });

  return {
    send,
    close: () => dropSession(),
    invalidateToken: () => signer.invalidate(),
  };
}

/** Test-safe no-op sender so automated runs never contact real Apple APNs. */
export const pretendBarkSend: BarkSendFn = async () => ({ statusCode: 200, apnsId: "fake-apns-id" });

export function defaultBarkSender(): BarkSenderHandle {
  if (process.env.ZEUS_PUSH_FAKE === "1" || process.env.NODE_TEST_CONTEXT) {
    return { send: pretendBarkSend, close: () => {} };
  }
  return createBarkApnsSender();
}

/** Builds a 1-tap `bark://addServer?address=...` URL for Bark iOS onboarding. */
export function buildBarkAddServerUrl(serverUrl: string): string {
  return `bark://addServer?address=${encodeURIComponent(serverUrl)}`;
}
