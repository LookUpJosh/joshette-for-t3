/**
 * The For you tab's routes. They sit behind the same sign-in as everything else, and are the only way anything
 * reaches the engine's "behind a tap" actions.
 */
import type { Request, Response, Router } from "express";
import type { ItemAction, Proactive } from "./proactive.js";
import type { Kind } from "./proactiveRules.js";

type Wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => void;
const ACTIONS = new Set<ItemAction>(["start", "dismiss", "never", "stop", "useful", "not_useful", "undo", "choose"]);
const SETTINGS = ["mode", "paused", "perDay", "atOnce", "quietFrom", "quietTo", "usageLimit", "stalledMin", "maxMinutes", "alerts"] as const;

export function registerProactiveRoutes(router: Router, proactive: Proactive, wrap: Wrap): void {
  const send = (res: Response) => { res.setHeader("Cache-Control", "no-store"); res.json(proactive.view()); };

  router.get("/proactive", wrap(async (_req, res) => send(res)));

  router.post("/proactive/settings", wrap(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Off to Suggest needs `understood: true`: the screen has shown what saved allow rules mean inside a job.
    await proactive.set(Object.fromEntries(SETTINGS.filter((k) => Object.hasOwn(body, k)).map((k) => [k, body[k]])), { understood: body.understood });
    send(res);
  }));

  router.post("/proactive/items/:id", wrap(async (req, res) => {
    const { action, choice } = (req.body ?? {}) as { action?: unknown; choice?: unknown };
    if (typeof action !== "string" || !ACTIONS.has(action as ItemAction)) throw new Error("Unknown action.");
    await proactive.act(String(req.params.id), action as ItemAction, choice);
    send(res);
  }));

  router.post("/proactive/parked", wrap(async (req, res) => {
    proactive.park((req.body as { words?: unknown } | undefined)?.words);
    send(res);
  }));
  router.delete("/proactive/parked/:id", wrap(async (req, res) => {
    proactive.unpark(String(req.params.id));
    send(res);
  }));

  // Only "offer these again" is left here. Nothing a request can say makes a kind of work start by itself.
  router.post("/proactive/trust/:kind", wrap(async (req, res) => {
    const what = (req.body as { what?: unknown } | undefined)?.what;
    if (what !== "reset") throw new Error("This version only suggests. Nothing starts without your tap.");
    proactive.forget(String(req.params.kind) as Kind);
    send(res);
  }));

  // "Look now": the same look the watch loop takes. It can add suggestions and start nothing.
  router.post("/proactive/look", wrap(async (_req, res) => {
    await proactive.tick(true);
    send(res);
  }));
}
