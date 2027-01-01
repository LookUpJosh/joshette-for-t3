import { useEffect } from "react";
import type { IconBadge } from "../../server/src/types";
import { IDLE_MS, onComeBack, present } from "./presence";

type BadgeNavigator = {
  setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void>;
  locks?: { request: (name: string, options: { signal?: AbortSignal }, work: () => Promise<void>) => Promise<unknown> };
};

export type NativeBadgeHandler = {
  postMessage: (message: { count: number; rev: number }) => void;
};

type WebKitWindow = Window & {
  webkit?: { messageHandlers?: { zeusBadge?: NativeBadgeHandler } };
};

function defaultNativeBadgeHandler(): NativeBadgeHandler | undefined {
  if (typeof window === "undefined") return undefined;
  const handler = (window as WebKitWindow).webkit?.messageHandlers?.zeusBadge;
  return typeof handler?.postMessage === "function" ? handler : undefined;
}

/** How long the lock may keep a change waiting before it is made without it. */
export const LOCK_WAIT_MS = 4000;

/** Where a browser has no locks, this page's own changes still take turns. */
let turn: Promise<void> = Promise.resolve();

/**
 * Puts Zeus's number on the app's icon, or takes it off at zero. Zeus works the number out; nothing is counted here.
 * The newest `rev` is kept where the alert worker (push-worker.js) keeps it too, so that an alert arriving late
 * cannot bring back a number from before this one. Looking that up, comparing, keeping the new one and setting the
 * icon are one step, under a lock shared with the worker. A lock that refuses, or that is never given, must not
 * leave the number stuck: after `waitMs` the step is done without it, and never twice.
 * Also forwards `{ count, rev }` to the native iOS WKWebView `zeusBadge` bridge when present.
 * A browser without icon numbers or a native bridge does nothing at all.
 */
export async function showBadge(badge: IconBadge | undefined, nav: BadgeNavigator = navigator,
  store: CacheStorage | undefined = typeof caches === "undefined" ? undefined : caches, waitMs = LOCK_WAIT_MS,
  nativeHandler: NativeBadgeHandler | undefined = defaultNativeBadgeHandler()): Promise<void> {
  try {
    const hasWebBadge = Boolean(nav.setAppBadge && nav.clearAppBadge);
    const hasNativeBadge = typeof nativeHandler?.postMessage === "function";
    if (!badge || !Number.isInteger(badge.count) || badge.count < 0 || (!hasWebBadge && !hasNativeBadge)) return;
    const step = async () => {
      const kept = await store?.open("zeus-badge").catch(() => null);
      const last = Number(await kept?.match("/badge-rev").then((r) => r?.text()).catch(() => 0)) || 0;
      if (badge.rev < last) return;
      await kept?.put("/badge-rev", new Response(String(badge.rev))).catch(() => {});
      if (hasNativeBadge) {
        try {
          nativeHandler!.postMessage({ count: badge.count, rev: badge.rev });
        } catch {
          // Ignore native bridge errors so web badge behavior stays unaffected.
        }
      }
      if (hasWebBadge) {
        await (badge.count ? nav.setAppBadge!(badge.count) : nav.clearAppBadge!());
      }
    };
    const inTurn = () => (turn = turn.then(step, step));
    if (!nav.locks?.request) return void await inTurn();
    let work: Promise<void> | undefined;
    const once = () => (work ??= inTurn());
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((r) => { timer = setTimeout(r, waitMs, "late"); });
    try {
      // Given the lock, the step runs inside it. Refused, or kept waiting too long, it runs without.
      const how = await Promise.race([Promise.resolve().then(() => nav.locks!.request("zeus-badge", { signal: stop.signal }, once)), late]);
      if (how === "late" && !work) stop.abort();
    } catch { /* refused */ } finally {
      clearTimeout(timer);
    }
    await once();
  } catch {
    // Not allowed, or not an installed app: the icon stays as it is.
  }
}

export function useBadge(badge: IconBadge | undefined): void {
  const count = badge?.count, rev = badge?.rev;
  useEffect(() => {
    if (count !== undefined && rev !== undefined) void showBadge({ count, rev });
  }, [count, rev]);
}

/** How often a visible page says again which chat it shows. Zeus forgets one that has been quiet for 45 s. */
const VIEWING_MS = 20_000;

/**
 * Tells Zeus which chat is on screen here, so a reply read as it arrives sends no alert. Not while
 * "Alert me when Zeus replies" is turned off. A hidden page says it shows nothing.
 */
export function useViewing(channelId: string | null, on: boolean, tell: (client: string, channelId: string | null) => void): void {
  useEffect(() => {
    if (!on) return;
    const client = Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, "0")).join("");
    // A screen nobody is at shows the chat to nobody: see presence.ts.
    let said: string | null | undefined;
    const say = (again = true) => {
      const now = document.hidden || !present() ? null : channelId;
      if (!again && now === said) return;
      tell(client, said = now);
    };
    say();
    // While someone is there it is said again and again. That they have gone is said once.
    const timer = window.setInterval(() => { if (!document.hidden) say(present()); }, Math.min(VIEWING_MS, IDLE_MS));
    const changed = () => say();
    document.addEventListener("visibilitychange", changed);
    const stop = onComeBack(changed);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", changed);
      stop();
      tell(client, null);
    };
  }, [channelId, on, tell]);
}
