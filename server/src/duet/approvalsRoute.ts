/**
 * The only door through which a T3 approval is answered. It opens for a signed-in browser showing Zeus's own page:
 * the sign-in cookie, that page's Origin, and a header that neither a form nor another site can send. The access token
 * that scripts use is not enough. Nothing here writes a log line.
 */
import type { Request, RequestHandler, Router } from "express";
import { type AuthManager, getClientIp, SlidingWindowRateLimiter } from "../security.js";
import { ApprovalRefusal, type Approvals } from "./approvals.js";

const TAP_HEADER = "x-zeus-tap";

function ownPage(req: Request): boolean {
  try {
    return new URL(req.headers.origin ?? "").host === String(req.headers.host ?? "").toLowerCase();
  } catch {
    return false;
  }
}

export function registerApprovalRoutes(router: Router, approvals: Approvals, auth: AuthManager): void {
  const answers = new SlidingWindowRateLimiter(30, 60_000);
  const setups = new SlidingWindowRateLimiter(8, 10 * 60_000);

  const door = (limit: SlidingWindowRateLimiter, work: (body: Record<string, unknown>, id: string) => Promise<unknown>): RequestHandler => (req: Request, res) => {
    res.setHeader("Cache-Control", "no-store");
    const site = req.headers["sec-fetch-site"];
    // The guard in front of every route also lets a few configured origins in. Here only the page Zeus itself serves counts.
    if (!auth.verifySessionCookie(req) || !ownPage(req) || req.headers[TAP_HEADER] !== "1" || (site !== undefined && site !== "same-origin") || !req.is("application/json")) {
      res.status(403).json({ error: "This can only be done from Zeus itself, by the person signed in." });
      return;
    }
    const { allowed, retryAfterSec } = limit.check(getClientIp(req));
    if (!allowed) {
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({ error: "Too many tries. Wait a moment, or answer in T3." });
      return;
    }
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    Promise.resolve().then(() => work(body, String(req.params.id ?? ""))).then((answer) => { res.json(answer); }, (err: unknown) => {
      if (err instanceof ApprovalRefusal) res.status(err.status).json({ error: err.message, code: err.code });
      else res.status(500).json({ error: "Something went wrong in Zeus. Answer this one in T3.", code: "trouble" });
    });
  };

  router.get("/approvals", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(approvals.status());
  });
  router.post("/approvals/connect", door(setups, ({ code }) => {
    if (code !== undefined && (typeof code !== "string" || !/^[\x21-\x7e]{4,512}$/.test(code.trim()))) throw new ApprovalRefusal(400, "That doesn't look like a pairing code.");
    return approvals.connect(code);
  }));
  router.post("/approvals/disconnect", door(setups, () => approvals.disconnect()));
  router.post("/approvals/check", door(answers, () => approvals.check()));
  router.post("/approvals/cards/:id/review", door(answers, (_body, id) => approvals.review(id)));
  router.post("/approvals/cards/:id/answer", door(answers, ({ decision, seen }, id) => {
    if (decision !== "allow_once" && decision !== "deny") throw new ApprovalRefusal(400, "Say allow_once or deny.");
    if (typeof seen !== "string" || !/^[0-9a-f]{64}$/.test(seen)) throw new ApprovalRefusal(400, "Look at the command first.");
    return approvals.answer(id, decision, seen);
  }));
}
