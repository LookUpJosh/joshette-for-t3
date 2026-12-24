/**
 * The one door the phone's calendar comes in by, and the Settings calls that manage it.
 *
 * The upload route must be mounted before the app's JSON parser, so that its small size limit holds and its
 * own key, not the sign-in, is what it asks for. It never writes a log line: nothing about a request, its key or
 * its events reaches the console.
 */
import express, { type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response, type Router } from "express";
import { getClientIp, SlidingWindowRateLimiter } from "../security.js";
import { CALENDAR_LIMITS, parseUpload } from "./calendarEvents.js";
import type { GoogleReader } from "./calendarGoogle.js";
import type { CalendarStore } from "./calendarStore.js";

export const CALENDAR_UPLOAD_PATH = "/api/calendar/upload";

/** The key from `Authorization: Bearer <key>` or `X-Zeus-Calendar-Key`. */
function keyOf(req: Request): string {
  const auth = typeof req.headers.authorization === "string" ? /^Bearer\s+(\S+)$/i.exec(req.headers.authorization.trim()) : null;
  const header = req.headers["x-zeus-calendar-key"];
  return (auth?.[1] ?? (typeof header === "string" ? header.trim() : "")).slice(0, 300);
}

export function calendarUploadHandlers(calendar: CalendarStore): Array<RequestHandler | ErrorRequestHandler> {
  const wrongKey = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
  const uploads = new SlidingWindowRateLimiter(12, 60 * 60 * 1000);
  const reply = (res: Response, status: number, body: Record<string, unknown>) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(status).json(body);
  };

  const gate: RequestHandler = (req, res, next) => {
    if (req.method !== "POST") return reply(res, 405, { error: "Use POST." });
    const state = calendar.verify(keyOf(req));
    if (state === "bad") {
      const limit = wrongKey.check(getClientIp(req));
      if (!limit.allowed) {
        res.setHeader("Retry-After", String(limit.retryAfterSec));
        return reply(res, 429, { error: "Too many wrong keys. Try later." });
      }
      return reply(res, 401, { error: "Wrong or missing calendar key." });
    }
    if (state === "off") return reply(res, 403, { error: "Calendar upload is turned off in Zeus Settings." });
    const length = Number(req.headers["content-length"]);
    if (Number.isFinite(length) && length > CALENDAR_LIMITS.bodyBytes) return reply(res, 413, { error: "Too much data. Ask for a shorter stretch of days." });
    const limit = uploads.check("upload");
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfterSec));
      return reply(res, 429, { error: "Too many uploads this hour." });
    }
    next();
  };

  const body = express.raw({ type: () => true, limit: CALENDAR_LIMITS.bodyBytes, inflate: false });

  const tooBig: ErrorRequestHandler = (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err) return next();
    const type = (err as { type?: string }).type;
    // The text of a body-parser error can quote the body, so only a fixed sentence goes back.
    if (type === "entity.too.large") return reply(res, 413, { error: "Too much data. Ask for a shorter stretch of days." });
    return reply(res, 400, { error: "The request could not be read." });
  };

  const receive: RequestHandler = (req, res) => {
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = parseUpload(bytes, { nowMs: Date.now() });
    if (!result.ok) {
      calendar.reject(result.code, result.error);
      return reply(res, result.status, { ok: false, error: result.error, kept: "Zeus kept its last copy of your calendar." });
    }
    let copy;
    try {
      copy = calendar.accept(result.upload);
    } catch {
      return reply(res, 500, { ok: false, error: "Zeus could not save the calendar. Its last copy was kept." });
    }
    reply(res, 200, { ok: true, stored: copy.events.length, dropped: copy.dropped, receivedAt: copy.receivedAt });
  };

  return [gate, body, tooBig, receive];
}

/** Settings calls. These sit behind the normal sign-in. Event text never leaves through any of them. */
export function registerCalendarSettingsRoutes(
  router: Router,
  calendar: CalendarStore,
  wrap: (fn: (req: Request, res: Response) => Promise<void>) => RequestHandler,
  google?: { reader: GoogleReader; accounts: () => Array<{ id: string; label: string }> },
): void {
  const view = () => ({ ...calendar.status(), uploadPath: CALENDAR_UPLOAD_PATH, googleBusy: google?.reader.running ?? false, accounts: google?.accounts() ?? [] });
  router.get("/calendar/status", wrap(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(view());
  }));
  router.post("/calendar/key", wrap(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ key: calendar.createKey(), uploadPath: CALENDAR_UPLOAD_PATH, status: calendar.status() });
  }));
  router.post("/calendar/enabled", wrap(async (req, res) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== "boolean") throw new Error("Say whether to turn it on or off.");
    calendar.setEnabled(enabled);
    res.setHeader("Cache-Control", "no-store");
    res.json(calendar.status());
  }));
  if (google) {
    router.post("/calendar/google", wrap(async (req, res) => {
      const { enabled, account } = (req.body ?? {}) as { enabled?: unknown; account?: unknown };
      if (enabled !== undefined && typeof enabled !== "boolean") throw new Error("Say whether to turn it on or off.");
      if (account !== undefined && typeof account !== "string") throw new Error("Pick an account.");
      calendar.setGoogle({ ...(enabled === undefined ? {} : { enabled }), ...(account === undefined ? {} : { account }) });
      res.setHeader("Cache-Control", "no-store");
      res.json(view());
    }));
    // Reads now and waits for the answer. A failure is part of the status, not an error.
    router.post("/calendar/google/check", wrap(async (_req, res) => {
      await google.reader.refresh("manual");
      res.setHeader("Cache-Control", "no-store");
      res.json(view());
    }));
  }
  router.delete("/calendar", wrap(async (_req, res) => {
    calendar.clear();
    res.setHeader("Cache-Control", "no-store");
    res.json(calendar.status());
  }));
}
