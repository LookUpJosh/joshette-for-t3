import fs from "node:fs";
import path from "node:path";
import { renderVoicePcm } from "../voicePcm.js";
import { json, Router, urlencoded, type NextFunction, type Request, type Response } from "express";
import QRCode from "qrcode";
import { registerApprovalRoutes } from "../duet/approvalsRoute.js";
import { registerCalendarSettingsRoutes } from "../duet/calendarRoute.js";
import { registerProactiveRoutes } from "../duet/proactiveRoute.js";
import type { DuetService, SseEvent } from "../duet/service.js";
import {
  assertSafeHttpOrigin,
  type AuthManager,
  getClientIp,
  isHttpsRequest,
  SAFE_INLINE_IMAGE_MIMES,
  sanitizeErrorMessage,
  sanitizeHeaderFilename,
  SlidingWindowRateLimiter,
  stripDangerousKeys,
} from "../security.js";
import type { T3McpAccessLevel } from "../t3/oauth.js";
import { ARTIFACT_TYPES } from "../types.js";
import type { DuetAttachment, DuetSettings, DuetWorkspaceSnapshot, MakeArtifact, MakeArtifactType, StandingRule } from "../types.js";
import { impossibleDay } from "../duet/dueDate.js";
import { withoutVersions } from "../duet/documents.js";
import { eventWriter } from "../compress.js";
import { readQuotes, withQuotes } from "../duet/quotes.js";
import { COMPARE_LABELS, VoiceCompare } from "../voiceCompare.js";
import { DEFAULT_VOICE_ID, getVoiceConfig, resolveVoiceId, synthesizeSpeech, transcribeAudio, warmVoiceTts } from "../voice.js";

const MAX_SSE_CLIENTS = 32;
const VALID_ARTIFACT_TYPES = new Set<MakeArtifactType>(ARTIFACT_TYPES);
const VALID_RULE_MODES = new Set<StandingRule["mode"]>(["auto_allow", "always_ask"]);
const VALID_RULE_ACTIONS = new Set<StandingRule["actionType"]>([
  "launch_session",
  "send_message",
  "interrupt_session",
  "schedule_task",
  "respond_t3_question",
  "custom",
  "any",
]);
const VALID_MEMORY_CATEGORIES = new Set(["preference", "project", "workflow", "fact"]);
const VALID_LOOP_STATUSES = new Set(["open", "waiting", "done"]);
const VALID_LOOP_PRIORITIES = new Set(["high", "normal", "low"]);
const VALID_LOOP_OWNERS = new Set(["user", "zeus", "t3_session"]);
const VALID_ACCESS_LEVELS = new Set<T3McpAccessLevel>([
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]);

function pickSettingsPatch(raw: unknown): Partial<DuetSettings> {
  const clean = stripDangerousKeys<DuetSettings>(raw);
  const out: Partial<DuetSettings> = {};
  if (clean.theme === "system" || clean.theme === "light" || clean.theme === "dark") out.theme = clean.theme;
  if (typeof clean.userInitials === "string") out.userInitials = clean.userInitials.trim().slice(0, 4);
  if (typeof clean.coordinatorThreadId === "string" || clean.coordinatorThreadId === null) {
    out.coordinatorThreadId = clean.coordinatorThreadId;
  }
  if (typeof clean.coordinatorProjectId === "string" || clean.coordinatorProjectId === null) {
    out.coordinatorProjectId = clean.coordinatorProjectId;
  }
  if (typeof clean.coordinatorProviderInstanceId === "string" || clean.coordinatorProviderInstanceId === null) {
    out.coordinatorProviderInstanceId = clean.coordinatorProviderInstanceId;
  }
  if (typeof clean.coordinatorModel === "string" || clean.coordinatorModel === null) {
    out.coordinatorModel = clean.coordinatorModel;
  }
  if (typeof clean.morningBriefEnabled === "boolean") out.morningBriefEnabled = clean.morningBriefEnabled;
  if (typeof clean.morningBriefTime === "string" && /^\d{2}:\d{2}$/.test(clean.morningBriefTime)) {
    out.morningBriefTime = clean.morningBriefTime;
  }
  if (typeof clean.eodWrapEnabled === "boolean") out.eodWrapEnabled = clean.eodWrapEnabled;
  if (typeof clean.eodWrapTime === "string" && /^\d{2}:\d{2}$/.test(clean.eodWrapTime)) {
    out.eodWrapTime = clean.eodWrapTime;
  }
  if (typeof clean.proactiveCheckInEnabled === "boolean") {
    out.proactiveCheckInEnabled = clean.proactiveCheckInEnabled;
  }
  if (typeof clean.proactiveCheckInIntervalMin === "number" && Number.isFinite(clean.proactiveCheckInIntervalMin)) {
    out.proactiveCheckInIntervalMin = Math.min(240, Math.max(1, Math.round(clean.proactiveCheckInIntervalMin)));
  }
  if (typeof clean.sessionWatchIntervalSec === "number" && Number.isFinite(clean.sessionWatchIntervalSec)) {
    out.sessionWatchIntervalSec = Math.min(60, Math.max(2, Math.round(clean.sessionWatchIntervalSec)));
  }
  if (typeof clean.notifyOnSessionComplete === "boolean") out.notifyOnSessionComplete = clean.notifyOnSessionComplete;
  if (typeof clean.notifyOnSessionError === "boolean") out.notifyOnSessionError = clean.notifyOnSessionError;
  if (typeof clean.notifyOnNeedsInput === "boolean") out.notifyOnNeedsInput = clean.notifyOnNeedsInput;
  if (typeof clean.notifyOnPrChecks === "boolean") out.notifyOnPrChecks = clean.notifyOnPrChecks;
  if (typeof clean.answerRoutine === "boolean") out.answerRoutine = clean.answerRoutine;
  if (typeof clean.notifyOnReply === "boolean") out.notifyOnReply = clean.notifyOnReply;
  if (typeof clean.browserNotifications === "boolean") out.browserNotifications = clean.browserNotifications;
  const voiceId = resolveVoiceId(clean.voiceId);
  if (voiceId) out.voiceId = voiceId;
  if (typeof clean.voiceRate === "number" && Number.isFinite(clean.voiceRate)) {
    out.voiceRate = Math.min(1.4, Math.max(0.75, Math.round(clean.voiceRate * 100) / 100));
  }
  if (typeof clean.voicePauseMs === "number" && Number.isFinite(clean.voicePauseMs)) {
    out.voicePauseMs = Math.min(4000, Math.max(800, Math.round(clean.voicePauseMs)));
  }
  if (typeof clean.voiceGrouping === "boolean") out.voiceGrouping = clean.voiceGrouping;
  if (typeof clean.voiceShadow === "boolean") out.voiceShadow = clean.voiceShadow;
  if (typeof clean.voiceAutoListen === "boolean") out.voiceAutoListen = clean.voiceAutoListen;
  if (typeof clean.voiceCoordinatorProviderInstanceId === "string" || clean.voiceCoordinatorProviderInstanceId === null) {
    out.voiceCoordinatorProviderInstanceId = clean.voiceCoordinatorProviderInstanceId;
  }
  if (typeof clean.voiceCoordinatorModel === "string" || clean.voiceCoordinatorModel === null) {
    out.voiceCoordinatorModel = clean.voiceCoordinatorModel;
  }
  return out;
}

/** Trimmed words, or a refusal: cutting them would lose their end without a word. */
const fits = (text: string, max: number, what: string): string => {
  const clean = text.trim();
  if (clean.length > max) throw new Error(`${what} can have up to ${max.toLocaleString("en-US")} characters, and this has ${clean.length.toLocaleString("en-US")}.`);
  return clean;
};

function pickArtifactPatch(raw: unknown): Partial<MakeArtifact> {
  const clean = stripDangerousKeys<MakeArtifact>(raw);
  const out: Partial<MakeArtifact> = {};
  if (typeof clean.title === "string" && clean.title.trim()) out.title = fits(clean.title, 200, "A title");
  if (typeof clean.summary === "string") out.summary = clean.summary.slice(0, 1000);
  if (typeof clean.content === "string") { fits(clean.content, 500_000, "A document"); out.content = clean.content; }
  if (typeof clean.pinnedToSidebar === "boolean") out.pinnedToSidebar = clean.pinnedToSidebar;
  if (clean.type && VALID_ARTIFACT_TYPES.has(clean.type)) out.type = clean.type;
  return out;
}

function pickRulePatch(raw: unknown): Partial<StandingRule> {
  const clean = stripDangerousKeys<StandingRule>(raw);
  const out: Partial<StandingRule> = {};
  if (typeof clean.name === "string" && clean.name.trim()) out.name = fits(clean.name, 120, "A rule name");
  if (typeof clean.description === "string") out.description = fits(clean.description, 500, "A description");
  if (clean.actionType && VALID_RULE_ACTIONS.has(clean.actionType)) out.actionType = clean.actionType;
  if (typeof clean.matchPattern === "string") out.matchPattern = fits(clean.matchPattern, 120, "The words to look for") || undefined;
  if (clean.mode && VALID_RULE_MODES.has(clean.mode)) out.mode = clean.mode;
  if (typeof clean.enabled === "boolean") out.enabled = clean.enabled;
  return out;
}

/** Cutting a message would lose its end without a word. */
const realDay = (text: string) => {
  if (impossibleDay(text)) throw new Error(`${text.trim().slice(0, 40)} is not in the calendar.`);
  return text;
};
const refuseTooLong = (text: string) => {
  if (text.length > 64_000) throw new Error(`This message has ${text.length.toLocaleString("en-US")} characters and Zeus can send 64,000 at most. Split it, or attach it as a file.`);
};

/** Node's own words for a T3 that is off or does not answer say nothing to the user. */
const plainReason = (err: unknown) =>
  err instanceof Error && (err.name === "TimeoutError" || (err.name === "TypeError" && /fetch failed/i.test(err.message)))
    ? "T3 Code isn't answering right now." : sanitizeErrorMessage(err);

export function createApiRouter(duet: DuetService, auth: AuthManager): Router {
  const router = Router();
  const loginFailLimiter = new SlidingWindowRateLimiter(8, 15 * 60 * 1000);
  const barkPairFailLimiter = new SlidingWindowRateLimiter(12, 15 * 60 * 1000);
  const generalApiLimiter = new SlidingWindowRateLimiter(300, 60 * 1000);
  const uploadLimiter = new SlidingWindowRateLimiter(30, 60 * 1000);
  const barkJsonParser = json({ limit: "16kb" });
  const barkFormParser = urlencoded({ extended: false, limit: "16kb" });
  let activeSseClients = 0;

  const wrap =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response): void => {
      fn(req, res).catch((err) => {
        res.status(400).json({ error: plainReason(err) });
      });
    };

  const ownChannel = (id: unknown) =>
    typeof id === "string" && id !== "everything" && duet.store.getState().channels.some((c) => c.id === id) ? { channelId: id } : {};

  // Turns run in the background. Report an immediate refusal (busy, disconnected) to the
  // sender, and never let a later one become an unhandled rejection, which ends the process.
  const startTurn = async (turn: Promise<unknown>) => {
    turn.catch((err) => console.warn("[Zeus for T3] Turn failed:", sanitizeErrorMessage(err)));
    await Promise.race([turn, new Promise((resolve) => setImmediate(resolve))]);
  };

  // Global lightweight API rate limiter
  router.use((req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const { allowed, retryAfterSec } = generalApiLimiter.check(ip);
    if (!allowed) {
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({ error: "Too many requests. Please slow down." });
      return;
    }
    next();
  });

  // ============================================================
  // Authentication Endpoints (public, strictly rate-limited)
  // ============================================================

  router.get("/auth/status", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      authenticated: auth.isAuthenticated(req),
      envManaged: auth.isEnvManaged(),
    });
  });

  router.post("/auth/login", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ip = getClientIp(req);
    const { token } = (req.body ?? {}) as { token?: unknown };

    const valid =
      typeof token === "string" &&
      (auth.verifyToken(token) || auth.redeemPairingGrant(token));

    if (!valid) {
      const limit = loginFailLimiter.check(ip);
      if (!limit.allowed) {
        res.setHeader("Retry-After", String(limit.retryAfterSec));
        res.status(429).json({
          error: `Too many failed unlock attempts. Try again in ${limit.retryAfterSec}s.`,
        });
        return;
      }
      res.status(401).json({ error: "Invalid access token or expired pairing code." });
      return;
    }

    loginFailLimiter.reset(ip);
    auth.issueSessionCookie(req, res);
    res.json({ authenticated: true });
  });

  router.post("/auth/logout", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    auth.clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // ============================================================
  // Scoped Bark Push Pairing Endpoints (constant-time pairToken)
  // ============================================================

  const barkNow = () => Math.floor(Date.now() / 1000);

  const requireBarkPairToken = (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("Cache-Control", "no-store");
    const ip = getClientIp(req);
    const token = typeof req.params.pairToken === "string" ? req.params.pairToken : "";
    if (!duet.push.verifyBarkPairToken(token)) {
      const limit = barkPairFailLimiter.check(ip);
      if (!limit.allowed) {
        res.setHeader("Retry-After", String(limit.retryAfterSec));
        res.status(429).json({
          code: 429,
          message: `too many invalid pairing attempts; retry in ${limit.retryAfterSec}s`,
          timestamp: barkNow(),
        });
        return;
      }
      res.status(401).json({ code: 401, message: "invalid pairing token", timestamp: barkNow() });
      return;
    }
    barkPairFailLimiter.reset(ip);
    next();
  };

  const pickBarkParam = (req: Request, ...keys: string[]): string => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const query = (req.query && typeof req.query === "object" ? req.query : {}) as Record<string, unknown>;
    for (const k of keys) {
      const fromBody = body[k];
      if (typeof fromBody === "string" && fromBody.trim()) return fromBody.trim();
      const fromQuery = query[k];
      if (typeof fromQuery === "string" && fromQuery.trim()) return fromQuery.trim();
    }
    return "";
  };

  const handleBarkRegister = (req: Request, res: Response): void => {
    const deviceToken = pickBarkParam(req, "device_token", "devicetoken");
    const deviceKey = pickBarkParam(req, "device_key", "key") || undefined;
    const deviceType = pickBarkParam(req, "device_type") || undefined;
    if (!deviceToken) {
      res.status(400).json({ code: 400, message: "device token is empty", timestamp: barkNow() });
      return;
    }
    try {
      const registered = duet.push.registerBarkDevice({ deviceToken, deviceKey, deviceType });
      res.json({
        code: 200,
        message: "success",
        data: {
          key: registered.deviceKey,
          device_key: registered.deviceKey,
          device_token: registered.deviceToken,
          device_type: registered.deviceType,
        },
        timestamp: barkNow(),
      });
    } catch (err) {
      res.status(400).json({ code: 400, message: sanitizeErrorMessage(err), timestamp: barkNow() });
    }
  };

  const handleBarkBodyError = (err: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if (!err) return next();
    const e = err as { status?: number; statusCode?: number; type?: string };
    const status = e.type === "entity.too.large" ? 413 : (e.status ?? e.statusCode ?? 400);
    const message = status === 413 ? "payload too large" : "invalid request body";
    res.status(status).json({ code: status, message, timestamp: barkNow() });
  };

  router.get("/bark/:pairToken/ping", requireBarkPairToken, (_req, res) => {
    res.json({ code: 200, message: "pong", timestamp: barkNow() });
  });

  router.get("/bark/:pairToken/register", requireBarkPairToken, handleBarkRegister);
  router.post(
    "/bark/:pairToken/register",
    requireBarkPairToken,
    barkJsonParser,
    barkFormParser,
    handleBarkBodyError,
    // Keys may have rotated while the request body was arriving.
    requireBarkPairToken,
    handleBarkRegister,
  );

  router.get("/bark/:pairToken/register/:deviceKey", requireBarkPairToken, (req, res) => {
    const key = typeof req.params.deviceKey === "string" ? req.params.deviceKey : "";
    if (duet.push.verifyBarkDeviceKey(key)) {
      res.json({ code: 200, message: "success", timestamp: barkNow() });
      return;
    }
    res.status(400).json({ code: 400, message: "device not registered", timestamp: barkNow() });
  });

  // ============================================================
  // Authentication Gate — All Routes Below Require Valid Session
  // ============================================================

  router.use((req: Request, res: Response, next: NextFunction) => {
    if (!auth.isAuthenticated(req)) {
      res.setHeader("Cache-Control", "no-store");
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    next();
  });

  // Issue a short-lived, single-use mobile pairing code + QR code (never exposes permanent access token)
  router.post(
    "/auth/pair",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const { baseUrl, ttlSec } = (req.body ?? {}) as { baseUrl?: unknown; ttlSec?: unknown };

      let origin: string;
      if (typeof baseUrl === "string" && baseUrl.trim()) {
        origin = assertSafeHttpOrigin(baseUrl);
      } else {
        const proto = isHttpsRequest(req) ? "https" : "http";
        const host = req.headers.host || "127.0.0.1:4310";
        origin = assertSafeHttpOrigin(`${proto}://${host}`);
      }

      const ttlMs =
        typeof ttlSec === "number" && Number.isFinite(ttlSec) ? Math.round(ttlSec * 1000) : undefined;
      const grant = auth.createPairingGrant(ttlMs);
      const pairUrl = `${origin}/#token=${encodeURIComponent(grant.qrToken)}`;
      const qrDataUrl = await QRCode.toDataURL(pairUrl, {
        errorCorrectionLevel: "M",
        margin: 2,
        width: 320,
        color: {
          dark: "#1E1426",
          light: "#FAF3E6",
        },
      });

      res.json({
        code: grant.code,
        qrToken: grant.qrToken,
        pairUrl,
        qrDataUrl,
        expiresAt: grant.expiresAt,
        ttlSec: grant.ttlSec,
      });
    }),
  );

  // Rotate workspace access token (revokes all other sessions immediately)
  router.post(
    "/auth/rotate",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      duet.push.remove();
      const newToken = auth.rotateToken();
      auth.issueSessionCookie(req, res);
      res.json({ token: newToken });
    }),
  );

  router.get("/push/key", (_req, res) => res.json({ key: duet.push.publicKey }));
  router.post("/push/status", (req, res) => {
    if (req.body?.mine === true) duet.push.seen(req.body?.endpoint);
    res.json(duet.push.status(req.body?.endpoint));
  });
  router.post("/push/displayed", (req, res) => {
    duet.push.acknowledge(req.body);
    res.json({ ok: true });
  });
  router.post("/push/test", wrap(async (req, res) => {
    res.json(await duet.push.test(req.body?.endpoint));
  }));
  router.post("/push", (req, res) => {
    try {
      const moved = duet.push.subscribe(req.body, req.body);
      res.json({ ...duet.push.status(req.body.endpoint), moved });
    } catch {
      res.status(400).json({ error: "Could not register this push subscription." });
    }
  });
  // Which chat a device has on screen right now, so that a reply read as it arrives sends no alert.
  router.post("/viewing", (req, res) => {
    const { client, channelId } = (req.body ?? {}) as { client?: unknown; channelId?: unknown };
    if (typeof client === "string" && /^[\w-]{6,40}$/.test(client)) {
      duet.setViewing(client, typeof channelId === "string" && channelId.length <= 100 ? channelId : null);
    }
    res.json({ ok: true });
  });
  router.delete("/push", (req, res) => {
    if (!req.body?.endpoint || typeof req.body.endpoint !== "string") return res.sendStatus(400);
    duet.push.remove(req.body.endpoint);
    res.json({ ok: true });
  });

  const resolveBarkOrigin = (req: Request): string => {
    const httpsUrl = duet.getSnapshot().httpsUrl;
    if (httpsUrl) return assertSafeHttpOrigin(httpsUrl);
    const proto = isHttpsRequest(req) ? "https" : "http";
    const host = req.headers.host || "127.0.0.1:4310";
    return assertSafeHttpOrigin(`${proto}://${host}`);
  };

  router.get(
    "/push/bark/setup",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const origin = resolveBarkOrigin(req);
      res.json(duet.push.barkStatus(origin, false));
    }),
  );

  router.post(
    "/push/bark/setup",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const origin = resolveBarkOrigin(req);
      const rotate = (req.body as { rotate?: unknown } | undefined)?.rotate === true;
      res.json(duet.push.getOrCreateBarkSetup(origin, rotate));
    }),
  );

  router.post(
    "/push/bark/enabled",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const { enabled } = (req.body ?? {}) as { enabled?: unknown };
      if (typeof enabled !== "boolean") throw new Error("Say whether to turn Bark alerts on or off.");
      res.json(duet.push.setBarkEnabled(enabled, resolveBarkOrigin(req)));
    }),
  );

  router.post(
    "/push/bark/test",
    wrap(async (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json(await duet.push.testBark());
    }),
  );

  router.delete("/push/bark", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    duet.push.removeBark();
    res.json({ ok: true, configured: false, paired: false, enabled: false });
  });

  // Live SSE stream for real-time updates
  router.get("/events", (req, res) => {
    if (activeSseClients >= MAX_SSE_CLIENTS) {
      res.status(429).json({ error: "Too many concurrent event streams" });
      return;
    }
    activeSseClients += 1;
    duet.setActiveSseClients(activeSseClients);
    console.log(`[Zeus for T3] Client connected: ${req.headers["user-agent"] ?? "unknown"}`);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    const stream = eventWriter(req, res);
    res.flushHeaders?.();

    const writeEvent = (event: SseEvent) => {
      // A snapshot says which one it is. A phone that comes back names the one it still shows.
      const id = event.type === "snapshot" ? `id: ${duet.snapshotId(event.payload as DuetWorkspaceSnapshot)}\n` : "";
      stream.write(`${id}event: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`);
    };

    // A browser that retries by itself asks for the same address again, whatever the screen has shown since. It does
    // send the last id it got, so every answer carries one.
    const now = duet.getSnapshot(), have = req.headers["last-event-id"] ? undefined : req.query.have;
    if (typeof have === "string" && have === duet.snapshotId(now)) stream.write(`id: ${have}\nevent: snapshot_same\ndata: {}\n\n`);
    else writeEvent({ type: "snapshot", payload: now });
    for (const payload of duet.sentencesAgain()) writeEvent({ type: "voice_sentence", payload });

    const onEvent = (event: SseEvent) => writeEvent(event);
    duet.events.on("event", onEvent);

    const heartbeat = setInterval(() => {
      stream.write(`event: heartbeat\ndata: ${JSON.stringify({ t: Date.now() })}\n\n`);
    }, 20_000);

    req.on("close", () => {
      activeSseClients = Math.max(0, activeSseClients - 1);
      duet.setActiveSseClients(activeSseClients);
      clearInterval(heartbeat);
      duet.events.off("event", onEvent);
      stream.end();
    });
  });

  registerCalendarSettingsRoutes(router, duet.calendar, wrap, { reader: duet.googleCalendar, accounts: () => duet.calendarAccounts() });
  registerProactiveRoutes(router, duet.proactive, wrap);
  registerApprovalRoutes(router, duet.approvals, auth);

  router.get(
    "/usage",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json(await duet.usage(Number(req.query.dayStart) || undefined));
    }),
  );

  router.get(
    "/channels/:id/older",
    wrap(async (req, res) => {
      const id = (name: string) => { const v = req.query[name]; return typeof v === "string" ? v.slice(0, 80) : undefined; };
      const channel = String(req.params.id), around = id("around"), after = id("after");
      res.setHeader("Cache-Control", "no-store");
      res.json(around ? duet.messagesNear(channel, around) : after ? duet.messagesNear(channel, after, true) : duet.olderMessages(channel, id("before")));
    }),
  );

  router.get(
    "/search",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      // Whoever types on has no use for the results of the words before.
      let gone = false;
      res.once("close", () => { gone = true; });
      const hits = await duet.searchChats(String(req.query.q ?? "").slice(0, 200), () => gone);
      if (!gone) res.json({ hits });
    }),
  );

  // Full snapshot
  router.get("/snapshot", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(duet.getSnapshot());
  });

  // Connection management
  router.post(
    "/connection/local",
    wrap(async (_req, res) => {
      const ok = await duet.tryAutoConnectLocal();
      if (!ok) {
        res.status(400).json({ error: duet.getSnapshot().connectionError || "Could not connect to local T3 Code" });
        return;
      }
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/connection/remote",
    wrap(async (req, res) => {
      const { origin, pairingCode, access } = (req.body ?? {}) as {
        origin?: string;
        pairingCode?: string;
        access?: T3McpAccessLevel;
      };
      if (typeof origin !== "string" || !origin.trim() || typeof pairingCode !== "string" || !pairingCode.trim()) {
        throw new Error("origin and pairingCode are required");
      }
      const safeAccess: T3McpAccessLevel | undefined =
        access && VALID_ACCESS_LEVELS.has(access) ? access : undefined;
      await duet.connectRemote(origin, pairingCode, safeAccess);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/connection/disconnect",
    wrap(async (_req, res) => {
      await duet.disconnect();
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/sync",
    wrap(async (_req, res) => {
      await duet.syncFromT3(true);
      res.json(duet.getSnapshot());
    }),
  );

  // Settings & Coordinator brain
  router.patch(
    "/settings",
    wrap(async (req, res) => {
      const patch = pickSettingsPatch(req.body);
      duet.store.updateSettings(patch);
      // Each voice has its own warm Edge socket; open the new one before the first sentence needs it
      if (patch.voiceId) warmVoiceTts(patch.voiceId);
      if (patch.voiceShadow === false) duet.shadowVoiceOff();
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/coordinator/model",
    wrap(async (req, res) => {
      const { providerInstanceId, model } = (req.body ?? {}) as { providerInstanceId?: string; model?: string };
      if (typeof providerInstanceId !== "string" || !providerInstanceId || typeof model !== "string" || !model) {
        throw new Error("providerInstanceId and model are required");
      }
      await duet.configureCoordinatorModel(providerInstanceId, model);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/coordinator/bind",
    wrap(async (req, res) => {
      const { threadId } = (req.body ?? {}) as { threadId?: string | null };
      if (threadId !== null && threadId !== undefined && typeof threadId !== "string") {
        throw new Error("threadId must be a string or null");
      }
      await duet.bindCoordinatorThread(threadId ?? null);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/coordinator/interrupt",
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { target?: unknown; silent?: unknown };
      const safeTarget = body.target === "voice" || body.target === "text" ? body.target : "auto";
      const silent = body.silent === true;
      await duet.interruptCoordinator(safeTarget, silent);
      res.json({ ok: true });
    }),
  );

  // Photo & File Uploads
  router.post(
    "/uploads",
    wrap(async (req, res) => {
      const ip = getClientIp(req);
      const limit = uploadLimiter.check(ip);
      if (!limit.allowed) {
        res.setHeader("Retry-After", String(limit.retryAfterSec));
        res.status(429).json({ error: "Upload rate limit exceeded. Please try again shortly." });
        return;
      }

      const { name, mimeType, dataBase64 } = (req.body ?? {}) as {
        name?: string;
        mimeType?: string;
        dataBase64?: string;
      };
      if (!dataBase64 || typeof dataBase64 !== "string") {
        throw new Error("dataBase64 is required");
      }
      // Strip optional data URL prefix (e.g. data:image/png;base64,...)
      const commaIdx = dataBase64.indexOf(",");
      const rawB64 = dataBase64.startsWith("data:") && commaIdx >= 0 ? dataBase64.slice(commaIdx + 1) : dataBase64;
      const buffer = Buffer.from(rawB64, "base64");
      const attachment = duet.saveUpload({
        name: typeof name === "string" ? name : "attachment",
        mimeType: typeof mimeType === "string" ? mimeType : "application/octet-stream",
        buffer,
      });
      res.json(attachment);
    }),
  );

  router.get("/uploads/:id/:filename", (req, res) => {
    const found = duet.findUpload(String(req.params.id || ""));
    if (!found) {
      res.status(404).json({ error: "Attachment not found" });
      return;
    }

    const normalizedMime = (found.mimeType || "").toLowerCase().split(";")[0].trim();
    const allowInline = found.type === "image" && SAFE_INLINE_IMAGE_MIMES.has(normalizedMime);
    const safeFilename = sanitizeHeaderFilename(found.name);

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");

    if (allowInline) {
      res.setHeader("Content-Type", normalizedMime);
      res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`);
    } else {
      // Force non-raster files (including SVG/HTML/JS) to download as opaque bytes — prevents Stored XSS
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
    }

    res.sendFile(found.filePath, { dotfiles: "allow" });
  });

  // Chat & Proactive triggers
  router.post(
    "/chat",
    wrap(async (req, res) => {
      const { channelId, content, source, attachments, quotes, clientId, typed } = (req.body ?? {}) as {
        /** The user wrote it in the message box and pressed Send. Only such words can be a command on reviews. */
        typed?: unknown;
        quotes?: unknown;
        clientId?: unknown;
        channelId?: string;
        content?: string;
        source?: "chat" | "voice";
        attachments?: Array<{ id?: string }>;
      };
      const cleanContent = typeof content === "string" ? content.trim() : "";
      refuseTooLong(cleanContent);

      // Strictly verify every attachment ID against real server-stored uploads (blocks forged URLs)
      const verifiedAttachments: DuetAttachment[] = [];
      if (Array.isArray(attachments)) {
        for (const item of attachments.slice(0, 8)) {
          if (!item || typeof item.id !== "string") continue;
          const stored = duet.findUpload(item.id);
          if (!stored) throw new Error("Zeus no longer has one of the files. Remove it and attach it again.");
          verifiedAttachments.push({
            id: item.id,
            type: stored.type,
            name: stored.name,
            mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes,
            url: `/api/uploads/${encodeURIComponent(item.id)}/${encodeURIComponent(stored.name)}`,
          });
        }
      }

      const cited = readQuotes(quotes, (id) => duet.store.findMessage(id)?.message);
      if (!cleanContent && verifiedAttachments.length === 0 && cited.length === 0) {
        throw new Error("Message content or at least one attachment is required");
      }
      // Run asynchronously so the UI immediately receives streaming SSE updates
      const id = typeof clientId === "string" && clientId ? clientId.slice(0, 64) : undefined;
      if (id && duet.hasClientMessage(id)) {
        res.json({ accepted: true });
        return;
      }
      const message = {
        clientId: id,
        channelId: typeof channelId === "string" && channelId ? channelId : "everything",
        content: cleanContent,
        attachments: verifiedAttachments.length > 0 ? verifiedAttachments : undefined,
        quotes: cited,
      };
      await startTurn(source === "voice" ? duet.sendChatMessage({ ...message, source }) : duet.postChatMessage({ ...message, typed: typed === true }));
      res.json({ accepted: true });
    }),
  );

  router.post(
    "/proactive/morning-brief",
    wrap(async (_req, res) => {
      await startTurn(duet.runMorningBrief());
      res.json({ accepted: true });
    }),
  );

  router.post(
    "/proactive/eod-wrap",
    wrap(async (_req, res) => {
      await startTurn(duet.runEndOfDayWrapUp());
      res.json({ accepted: true });
    }),
  );

  router.post(
    "/proactive/checkin",
    wrap(async (_req, res) => {
      await startTurn(duet.runProactiveCheckIn());
      res.json({ accepted: true });
    }),
  );

  // Approval / Question cards
  router.post(
    "/cards/:cardId/resolve",
    wrap(async (req, res) => {
      const { decision, answers, ruleName } = (req.body ?? {}) as {
        decision: "allow_once" | "always_allow" | "deny" | "respond";
        answers?: Record<string, unknown>;
        ruleName?: string;
      };
      if (decision !== "allow_once" && decision !== "always_allow" && decision !== "deny" && decision !== "respond") {
        throw new Error("Invalid decision value");
      }
      const card = await duet.resolveCard({
        cardId: String(req.params.cardId),
        decision,
        answers: answers && typeof answers === "object" ? stripDangerousKeys(answers) : undefined,
        ruleName: typeof ruleName === "string" ? ruleName.slice(0, 120) : undefined,
      });
      res.json({ card });
    }),
  );

  // One tap on a question card: held for a few seconds, then sent once.
  router.post(
    "/cards/:cardId/answer",
    wrap(async (req, res) => {
      const { id, answers, label } = (req.body ?? {}) as { id?: unknown; answers?: unknown; label?: unknown };
      const card = duet.answerCard(String(req.params.cardId), id, answers && typeof answers === "object" ? stripDangerousKeys(answers) : answers, label);
      res.json({ card, waitMs: card.answer?.state === "waiting" ? Math.max(0, Date.parse(card.answer.sendAt) - Date.now()) : 0 });
    }),
  );

  router.post(
    "/cards/:cardId/answer/undo",
    wrap(async (req, res) => {
      const { id, again } = (req.body ?? {}) as { id?: unknown; again?: unknown };
      res.json(duet.undoCardAnswer(String(req.params.cardId), id, again === true));
    }),
  );

  // "Zeus, answer": one tap hands the question to Zeus. The same three steps as an answer of the user's own.
  router.post(
    "/cards/:cardId/zeus",
    wrap(async (req, res) => {
      res.json({ card: await duet.handToZeus(String(req.params.cardId), (req.body as { id?: unknown } | undefined)?.id) });
    }),
  );

  router.post(
    "/cards/:cardId/zeus/undo",
    wrap(async (req, res) => {
      res.json(await duet.sealHand(String(req.params.cardId), (req.body as { id?: unknown } | undefined)?.id));
    }),
  );

  router.get(
    "/cards/:cardId/zeus/:tapId",
    wrap(async (req, res) => {
      res.json(await duet.handState(String(req.params.cardId), String(req.params.tapId)));
    }),
  );

  // What became of a tap whose reply never reached the phone.
  router.get(
    "/cards/:cardId/answer/:answerId",
    wrap(async (req, res) => {
      res.json(duet.answerState(String(req.params.cardId), String(req.params.answerId)));
    }),
  );

  router.get(
    "/cards/:cardId/reply",
    wrap(async (req, res) => {
      const reply = duet.cardReply(String(req.params.cardId));
      if (reply === null) return void res.status(404).json({ error: "The full reply was not kept. See the session." });
      res.json({ reply });
    }),
  );

  router.post(
    "/cards/:cardId/later",
    wrap(async (req, res) => {
      res.json({ card: duet.setCardLater(String(req.params.cardId), (req.body as { later?: unknown } | undefined)?.later !== false) });
    }),
  );

  router.post(
    "/messages/:messageId/reactions",
    wrap(async (req, res) => {
      const { emoji, on } = (req.body ?? {}) as { emoji?: unknown; on?: unknown };
      if (typeof on !== "boolean") throw new Error("Invalid reaction.");
      res.json(duet.react(String(req.params.messageId), emoji, on));
    }),
  );

  // Channels & Groups
  router.post(
    "/groups",
    wrap(async (req, res) => {
      const { name } = (req.body ?? {}) as { name?: string };
      if (typeof name !== "string" || !name.trim()) throw new Error("Group name is required");
      const group = duet.store.createGroup(fits(name, 80, "A group name"));
      res.json({ group, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/groups/:groupId/toggle",
    wrap(async (req, res) => {
      duet.store.toggleGroupCollapsed(String(req.params.groupId));
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/channels",
    wrap(async (req, res) => {
      const { name, icon, description, groupId, linkedProjectId, systemInstructions } = (req.body ?? {}) as {
        name?: string;
        icon?: string;
        description?: string;
        groupId?: string | null;
        linkedProjectId?: string | null;
        systemInstructions?: string;
      };
      if (typeof name !== "string" || !name.trim()) throw new Error("Channel name is required");
      if (duet.store.getState().channels.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase())) throw new Error(`There is already a channel called “${name.trim().slice(0, 80)}”.`);
      const channel = duet.store.createChannel({
        name: fits(name, 80, "A channel name"),
        icon: typeof icon === "string" ? icon.slice(0, 40) : undefined,
        description: typeof description === "string" ? fits(description, 400, "A description") : undefined,
        groupId: typeof groupId === "string" ? groupId : null,
        linkedProjectId: typeof linkedProjectId === "string" ? linkedProjectId : null,
        systemInstructions: typeof systemInstructions === "string" ? fits(systemInstructions, 4000, "Instructions") : undefined,
      });
      res.json({ channel, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/channels/:channelId/read",
    wrap(async (req, res) => {
      const channelId = String(req.params.channelId);
      const { messageId } = (req.body ?? {}) as { messageId?: unknown };
      duet.store.markChannelRead(channelId);
      if (typeof messageId === "string" && messageId.length <= 100) duet.markRead(channelId, messageId);
      res.json({ ok: true });
    }),
  );

  router.delete(
    "/channels/:channelId",
    wrap(async (req, res) => {
      duet.deleteChannel(String(req.params.channelId));
      res.json(duet.getSnapshot());
    }),
  );

  // Make Artifacts
  router.post(
    "/artifacts",
    wrap(async (req, res) => {
      const { title, type, content, summary, pinnedToSidebar, generatePrompt } = (req.body ?? {}) as {
        title?: string;
        type?: MakeArtifactType;
        content?: string;
        summary?: string;
        pinnedToSidebar?: boolean;
        generatePrompt?: string;
      };
      const named = typeof title === "string" && title.trim() ? fits(title, 200, "A title") : undefined;
      const safeType: MakeArtifactType = type && VALID_ARTIFACT_TYPES.has(type) ? type : "doc";
      if (typeof generatePrompt === "string" && generatePrompt.trim()) {
        const artifact = await duet.once(req.body?.formId, () => duet.generateMakeArtifact({
          title: named,
          type: safeType,
          prompt: fits(generatePrompt, 4000, "What to write"),
        }));
        res.json({ artifact: withoutVersions(artifact), snapshot: duet.getSnapshot() });
        return;
      }
      if (!named) throw new Error("Artifact title is required");
      const artifact = await duet.once(req.body?.formId, async () => duet.store.createArtifact({
        title: named,
        type: safeType,
        content: typeof content === "string" ? (fits(content, 500_000, "A document"), content) : `# ${named}\n\n`,
        summary: typeof summary === "string" ? summary.slice(0, 1000) : "",
        pinnedToSidebar: Boolean(pinnedToSidebar),
      }));
      res.json({ artifact: withoutVersions(artifact), snapshot: duet.getSnapshot() });
    }),
  );

  router.patch(
    "/artifacts/:id",
    wrap(async (req, res) => {
      const current = duet.store.getState().artifacts.find((a) => a.id === req.params.id);
      // A title from before there was a limit is not in the way of a change to the text.
      const { title, ...rest } = (req.body ?? {}) as Record<string, unknown>;
      const patch = pickArtifactPatch(current && title === current.title ? rest : req.body), base: unknown = req.body?.base, began: unknown = req.body?.began;
      // A phone that was away does not know yet that the text is no longer the one it shows.
      if (current && typeof base === "string" && base !== current.updatedAt && (patch.content !== undefined || patch.title !== undefined)) {
        throw new Error("This document has changed since. Look at the new text first, then save again.");
      }
      const artifact = duet.store.updateArtifact(String(req.params.id), patch, "user", typeof began === "string" && began !== current?.updatedAt);
      if (!artifact) throw new Error("Artifact not found");
      res.json({ artifact: withoutVersions(artifact), snapshot: duet.getSnapshot() });
    }),
  );

  router.get(
    "/artifacts/:id",
    wrap(async (req, res) => {
      const artifact = duet.store.getState().artifacts.find((a) => a.id === req.params.id);
      if (!artifact) throw new Error("Artifact not found");
      res.setHeader("Cache-Control", "no-store");
      res.json({ artifact: withoutVersions(artifact) });
    }),
  );

  // The picture on a web page's card. Its name changes with the page, so a phone keeps it.
  router.get("/artifacts/:id/picture/:name", (req, res) => {
    const file = duet.pagePictures?.file(String(req.params.id), String(req.params.name), req.query.dark !== undefined);
    if (!file) { res.status(404).setHeader("Cache-Control", "no-store").end(); return; }
    res.setHeader("Content-Type", "image/webp");
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.sendFile(file, { dotfiles: "allow", cacheControl: false });
  });

  router.get(
    "/artifacts/:id/versions",
    wrap(async (req, res) => {
      res.json({ versions: duet.documentVersions(String(req.params.id)) });
    }),
  );

  router.post(
    "/artifacts/:id/restore",
    wrap(async (req, res) => {
      const { versionId } = (req.body ?? {}) as { versionId?: unknown };
      if (typeof versionId !== "string" || !versionId) throw new Error("Which version?");
      const artifact = duet.restoreDocument(String(req.params.id), versionId);
      res.json({ artifact, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/artifacts/:id",
    wrap(async (req, res) => {
      duet.store.deleteArtifact(String(req.params.id));
      duet.pagePictures?.tidy();
      res.json(duet.getSnapshot());
    }),
  );

  // Standing Rules
  router.post(
    "/rules",
    wrap(async (req, res) => {
      const body = stripDangerousKeys<Omit<StandingRule, "id" | "createdAt"> & { formId?: unknown }>(req.body);
      if (typeof body.name !== "string" || !body.name.trim()) throw new Error("Rule name is required");
      const rule = await duet.once(body.formId, async () => duet.store.addRule({
        name: fits(String(body.name), 120, "A rule name"),
        description: typeof body.description === "string" ? fits(body.description, 500, "A description") : "",
        actionType: body.actionType && VALID_RULE_ACTIONS.has(body.actionType) ? body.actionType : "any",
        matchPattern: typeof body.matchPattern === "string" ? fits(body.matchPattern, 120, "The words to look for") || undefined : undefined,
        mode: body.mode && VALID_RULE_MODES.has(body.mode) ? body.mode : "auto_allow",
        enabled: body.enabled !== false,
      }));
      res.json({ rule, snapshot: duet.getSnapshot() });
    }),
  );

  router.patch(
    "/rules/:id",
    wrap(async (req, res) => {
      const rule = duet.store.updateRule(String(req.params.id), pickRulePatch(req.body));
      if (!rule) throw new Error("Rule not found");
      res.json({ rule, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/rules/:id",
    wrap(async (req, res) => {
      duet.store.deleteRule(String(req.params.id));
      res.json(duet.getSnapshot());
    }),
  );

  // Shared Memory
  router.post(
    "/memories",
    wrap(async (req, res) => {
      const { category, content, pinned, channelId, formId } = (req.body ?? {}) as {
        formId?: unknown;
        channelId?: unknown;
        category?: string;
        content?: string;
        pinned?: boolean;
      };
      if (typeof content !== "string" || !content.trim()) throw new Error("Memory content is required");
      const only = ["subject", "sourceRef", "endedAt", "replacedBy", "replaces", "end"].find((k) => k in (req.body as object));
      if (only) throw new Error(`A memory added here can't have "${only}". Ask Zeus in the chat to replace or end a note.`);
      const safeCategory = (
        typeof category === "string" && VALID_MEMORY_CATEGORIES.has(category) ? category : "fact"
      ) as "preference" | "project" | "workflow" | "fact";
      const memory = await duet.once(formId, async () => duet.store.addMemory({
        category: safeCategory,
        content: fits(content, 2000, "A memory"),
        pinned: Boolean(pinned),
        ...ownChannel(channelId),
      }));
      res.json({ memory, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/memories/:id",
    wrap(async (req, res) => {
      duet.store.deleteMemory(String(req.params.id));
      res.json(duet.getSnapshot());
    }),
  );

  // Open Loops & Commitments (Master Chief of Staff ledger)
  router.post(
    "/loops",
    wrap(async (req, res) => {
      const body = stripDangerousKeys<Record<string, unknown>>(req.body);
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title) throw new Error("Loop title is required");
      if (title.length > 200) throw new Error("A title can have up to 200 characters. Put the rest in the notes.");
      const status =
        typeof body.status === "string" && VALID_LOOP_STATUSES.has(body.status)
          ? (body.status as "open" | "waiting" | "done")
          : "open";
      const priority =
        typeof body.priority === "string" && VALID_LOOP_PRIORITIES.has(body.priority)
          ? (body.priority as "high" | "normal" | "low")
          : "normal";
      const owner =
        typeof body.owner === "string" && VALID_LOOP_OWNERS.has(body.owner)
          ? (body.owner as "user" | "zeus" | "t3_session")
          : "user";
      const inChannel = ownChannel(body.channelId) as { channelId?: string };
      const loop = await duet.once(body.formId, async () => {
        if (duet.store.getState().loops.some((l) => l.status !== "done" && l.channelId === inChannel.channelId && l.title.trim().toLowerCase() === title.toLowerCase())) {
          throw new Error(`“${title.slice(0, 80)}” is already on your list.`);
        }
        return duet.store.addLoop({
          title,
          notes: typeof body.notes === "string" ? fits(body.notes, 800, "Notes") : undefined,
          status,
          priority,
          owner,
          dueAt: typeof body.dueAt === "string" ? fits(realDay(body.dueAt), 80, "A due date") : undefined,
          threadId: typeof body.threadId === "string" ? body.threadId.trim().slice(0, 240) : undefined,
          projectId: typeof body.projectId === "string" ? body.projectId.trim().slice(0, 240) : undefined,
          ...inChannel,
          source: "manual",
        });
      });
      res.json({ loop, snapshot: duet.getSnapshot() });
    }),
  );

  router.patch(
    "/loops/:id",
    wrap(async (req, res) => {
      const body = stripDangerousKeys<Record<string, unknown>>(req.body);
      const patch: Record<string, unknown> = {};
      // What the form showed when it was filled in. Something newer is not written over unseen.
      const was = (body.was ?? {}) as Record<string, unknown>, before = duet.store.getState().loops.find((l) => l.id === req.params.id);
      for (const [k, name] of [["title", "title"], ["notes", "notes"], ["dueAt", "due date"]] as const) {
        if (before && typeof was[k] === "string" && was[k] !== (before[k] ?? "") && typeof body[k] === "string" && body[k] !== (before[k] ?? "")) {
          throw new Error(`The ${name} changed meanwhile${before[k] ? ` to “${before[k]!.slice(0, 200)}”` : ""}. Save again to use yours.`);
        }
      }
      if (typeof body.title === "string" && body.title.trim()) {
        const title = fits(body.title, 200, "A title"), { loops } = duet.store.getState(), self = loops.find((l) => l.id === req.params.id);
        if (self && self.status !== "done" && loops.some((l) => l !== self && l.status !== "done" && l.channelId === self.channelId && l.title.trim().toLowerCase() === title.toLowerCase())) {
          throw new Error(`“${title.slice(0, 80)}” is already on your list.`);
        }
        patch.title = title;
      }
      const closed = duet.store.getState().loops.find((l) => l.id === req.params.id && l.status === "done");
      if (closed && typeof body.status === "string" && body.status !== "done" && duet.store.getState().loops.some((l) => l !== closed && l.status !== "done" && l.channelId === closed.channelId && l.title.trim().toLowerCase() === closed.title.trim().toLowerCase())) {
        throw new Error("There is already an open task with this name.");
      }
      if (typeof body.notes === "string") {
        if (body.notes.trim().length > 800) throw new Error("Notes can have up to 800 characters.");
        patch.notes = body.notes.trim() || undefined;
      }
      if (typeof body.status === "string" && VALID_LOOP_STATUSES.has(body.status)) patch.status = body.status;
      if (typeof body.priority === "string" && VALID_LOOP_PRIORITIES.has(body.priority)) patch.priority = body.priority;
      if (typeof body.owner === "string" && VALID_LOOP_OWNERS.has(body.owner)) patch.owner = body.owner;
      if (typeof body.dueAt === "string") patch.dueAt = fits(realDay(body.dueAt), 80, "A due date") || undefined;
      const loop = duet.store.updateLoop(String(req.params.id), patch);
      if (!loop) throw new Error("That task is not there any more.");
      res.json({ loop, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/loops/:id",
    wrap(async (req, res) => {
      duet.store.deleteLoop(String(req.params.id));
      res.json(duet.getSnapshot());
    }),
  );

  // Direct T3 Code Sessions API
  router.get(
    "/t3/threads/:threadId",
    wrap(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const view = req.query.view === "activity" ? "activity" : "messages";
      const detail = await duet.getThreadDetail(String(req.params.threadId), view);
      res.json(detail);
    }),
  );

  router.post(
    "/t3/threads/launch",
    wrap(async (req, res) => {
      const launched = await duet.launchSession(stripDangerousKeys(req.body) as any);
      res.json({ launched, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/t3/threads/:threadId/send",
    wrap(async (req, res) => {
      const { message, freshSession, attachments, quotes, id, again } = (req.body ?? {}) as {
        id?: unknown;
        again?: unknown;
        quotes?: unknown;
        message?: string;
        freshSession?: boolean;
        attachments?: Array<{ id?: string }>;
      };
      const typed = typeof message === "string" ? message.trim() : "";
      refuseTooLong(typed);
      const cleanMessage = withQuotes(typed, readQuotes(quotes));

      const verifiedAttachments: DuetAttachment[] = [];
      if (Array.isArray(attachments)) {
        for (const item of attachments.slice(0, 8)) {
          if (!item || typeof item.id !== "string") continue;
          const stored = duet.findUpload(item.id);
          if (!stored) throw new Error("Zeus no longer has one of the files. Remove it and attach it again.");
          verifiedAttachments.push({
            id: item.id,
            type: stored.type,
            name: stored.name,
            mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes,
            url: `/api/uploads/${encodeURIComponent(item.id)}/${encodeURIComponent(stored.name)}`,
          });
        }
      }

      if (!cleanMessage && verifiedAttachments.length === 0) {
        throw new Error("Message or at least one attachment is required");
      }

      const result = await duet.sendToSession(
        String(req.params.threadId),
        cleanMessage,
        Boolean(freshSession),
        verifiedAttachments.length > 0 ? verifiedAttachments : undefined,
        typeof id === "string" && /^[\w.-]{8,64}$/.test(id) ? id : undefined,
        again === true,
      );
      res.json({ result });
    }),
  );

  router.post(
    "/t3/threads/:threadId/interrupt",
    wrap(async (req, res) => {
      const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 400) : undefined;
      const result = await duet.interruptSession(String(req.params.threadId), reason);
      res.json({ result });
    }),
  );

  router.post(
    "/t3/threads/:threadId/configure",
    wrap(async (req, res) => {
      const result = await duet.configureSession(String(req.params.threadId), stripDangerousKeys(req.body) as any);
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/t3/threads/:threadId/requests/:requestId/respond",
    wrap(async (req, res) => {
      const answers =
        req.body?.answers && typeof req.body.answers === "object" ? stripDangerousKeys(req.body.answers) : {};
      const result = await duet.respondToPendingRequest(
        String(req.params.threadId),
        String(req.params.requestId),
        answers,
      );
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  // T3 Scheduled Tasks API
  router.post(
    "/t3/scheduled-tasks",
    wrap(async (req, res) => {
      const { formId, ...task } = stripDangerousKeys<Record<string, unknown>>(req.body);
      const result = await duet.once(formId, () => duet.createScheduledTask({ ...task, ...(typeof formId === "string" ? { clientRequestId: `zeus-form-${formId}` } : {}) } as any));
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/t3/scheduled-tasks/:id",
    wrap(async (req, res) => {
      await duet.deleteScheduledTask(String(req.params.id));
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/t3/scheduled-tasks/:id/run",
    wrap(async (req, res) => {
      const result = await duet.runScheduledTaskNow(String(req.params.id));
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  // ============================================================
  // Neural Voice Conversation API (TTS + Optional Whisper STT)
  // ============================================================

  router.get("/voice/config", (_req, res) => {
    res.json(getVoiceConfig());
  });

  // The user's own call-start sound. It stays in the data folder, so its license never matters to this repo.
  router.get("/voice/start-sound", (_req, res) => {
    const file = path.join(duet.store.dataDir, "sounds", "call-start.mp3");
    if (!fs.existsSync(file)) { res.status(204).end(); return; }
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "private, no-cache");
    res.sendFile(file, { dotfiles: "allow" });
  });

  router.post(
    "/voice/model",
    wrap(async (req, res) => {
      const { providerInstanceId, model } = (req.body ?? {}) as {
        providerInstanceId?: unknown;
        model?: unknown;
      };
      if (typeof providerInstanceId !== "string" || !providerInstanceId || typeof model !== "string" || !model) {
        throw new Error("providerInstanceId and model are required");
      }
      await duet.configureVoiceCoordinatorModel(providerInstanceId, model);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/voice/warm",
    wrap(async (_req, res) => {
      const snapshot = await duet.prewarmVoiceSession();
      res.json(snapshot);
    }),
  );

  router.post(
    "/voice/event",
    wrap(async (req, res) => {
      const clean = (v: unknown, max: number) => String(v ?? "").replace(/[^\x20-\x7e]/g, " ").slice(0, max);
      duet.logVoiceEvent(clean(req.body?.event, 40), clean(req.body?.detail, 300));
      res.json({ ok: true });
    }),
  );

  // Shadow test of a faster reply (docs/voice-shadow.md). It answers the phone only; nothing is spoken, shown or sent to T3.
  router.post(
    "/voice/shadow",
    wrap(async (req, res) => {
      const said = typeof req.body?.said === "string" ? req.body.said : "";
      const dropped = new AbortController();
      // The user went on talking, and the phone hung up on this question.
      res.on("close", () => { if (!res.writableEnded) dropped.abort(); });
      const result = await duet.shadowVoice({
        said,
        channelId: typeof req.body?.channelId === "string" ? req.body.channelId : undefined,
        n: Number.isFinite(req.body?.n) ? Math.round(Number(req.body.n)) : undefined,
        signal: dropped.signal,
      });
      if (dropped.signal.aborted) return;
      if (!result) { res.status(404).json({ error: "The shadow test is off." }); return; }
      res.json(result);
    }),
  );

  const handleVoiceTts = wrap(async (req, res) => {
    const startedAt = Date.now();
    const { text, voiceId, rate } = (req.body ?? {}) as {
      text?: unknown;
      voiceId?: unknown;
      rate?: unknown;
    };
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "Text is required" });
      return;
    }
    const settings = duet.getSnapshot().settings;
    const chosenVoice = resolveVoiceId(voiceId) ?? settings.voiceId;
    const chosenRate =
      typeof rate === "number" && Number.isFinite(rate) ? rate : settings.voiceRate ?? 1.04;

    const { buffer, mimeType } = await synthesizeSpeech({
      text: text.slice(0, 3000),
      voiceId: chosenVoice,
      rate: chosenRate,
    });

    const hz = req.body?.playbackHz;
    const pcm = hz === 44100 || hz === 48000
      ? await renderVoicePcm(buffer, hz, req.body?.compact === true).catch(() => null) : null;
    res.setHeader("Content-Type", pcm ? "application/octet-stream" : mimeType);
    res.setHeader("Content-Length", String((pcm ?? buffer).length));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Voice-Ms", String(Date.now() - startedAt));
    res.send(pcm ?? buffer);
  });

  const compare = new VoiceCompare(duet.store.dataDir);
  const compareLabel = (v: unknown) => COMPARE_LABELS.find((l) => l === v);
  const prepareCompare = () => compare.prepare((clip) => synthesizeSpeech({ ...clip, voiceId: DEFAULT_VOICE_ID }));
  router.get("/voice/compare", wrap(async (_req, res) => {
    // The page waits for this, so play buttons appear only once every clip is ready.
    if (!compare.view().pick) await prepareCompare().catch(() => {});
    res.json(compare.view());
  }));
  router.get("/voice/compare/:line/:label", wrap(async (req, res) => {
    const line = Number(req.params.line), label = compareLabel(req.params.label);
    if (!label || !compare.view().lines[line]) { res.status(404).json({ error: "Unknown clip" }); return; }
    res.setHeader("Cache-Control", "no-store");
    res.json(compare.clip(line, label));
  }));
  router.post("/voice/compare", wrap(async (req, res) => {
    const label = compareLabel(req.body?.pick);
    if (req.body?.reset === true) compare.reset();
    else if (label) {
      compare.pick(label);
      duet.logVoiceEvent("listening-test", `picked ${label}`);
    } else { res.status(400).json({ error: "Pick A, B or C" }); return; }
    res.json(compare.view());
  }));
  router.post("/voice/compare/use", wrap(async (_req, res) => {
    const patch = compare.settings();
    if (!patch) { res.status(400).json({ error: "Pick A, B or C first" }); return; }
    duet.store.updateSettings(patch);
    res.json({ snapshot: duet.getSnapshot() });
  }));

  router.post("/voice/speak", handleVoiceTts);
  router.post("/voice/tts", handleVoiceTts);

  router.post(
    "/voice/transcribe",
    wrap(async (req, res) => {
      const ip = getClientIp(req);
      const { allowed, retryAfterSec } = uploadLimiter.check(ip);
      if (!allowed) {
        res.setHeader("Retry-After", String(retryAfterSec));
        res.status(429).json({ error: `Rate limited. Try again in ${retryAfterSec}s.` });
        return;
      }
      const { dataBase64, mimeType, filename } = (req.body ?? {}) as {
        dataBase64?: unknown;
        mimeType?: unknown;
        filename?: unknown;
      };
      if (typeof dataBase64 !== "string" || !dataBase64.trim()) {
        res.status(400).json({ error: "Audio payload is required" });
        return;
      }
      const rawB64 = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
      const buffer = Buffer.from(rawB64, "base64");
      if (buffer.length === 0 || buffer.length > 15 * 1024 * 1024) {
        res.status(400).json({ error: "Audio clip must be between 1 byte and 15 MB" });
        return;
      }
      const text = await transcribeAudio({
        buffer,
        mimeType: typeof mimeType === "string" ? mimeType : "audio/webm",
        filename: typeof filename === "string" ? filename : undefined,
      });
      res.json({ text });
    }),
  );

  return router;
}
