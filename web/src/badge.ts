import { useEffect } from "react";
import type { IconBadge } from "../../server/src/types";

type BadgeNavigator = {
  setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void>;
  locks?: { request: (name: string, work: () => Promise<void>) => Promise<unknown> };
};

/** Where a browser has no locks, this page's own changes still take turns. */
let turn: Promise<void> = Promise.resolve();

/**
 * Puts Zeus's number on the app's icon, or takes it off at zero. Zeus works the number out; nothing is counted here.
 * The newest `rev` is kept where the alert worker (push-worker.js) keeps it too, so that an alert arriving late
 * cannot bring back a number from before this one. Looking that up, comparing, keeping the new one and setting the
 * icon are one step, under a lock shared with the worker. A browser without icon numbers does nothing at all.
 */
export async function showBadge(badge: IconBadge | undefined, nav: BadgeNavigator = navigator,
  store: CacheStorage | undefined = typeof caches === "undefined" ? undefined : caches): Promise<void> {
  try {
    if (!badge || !Number.isInteger(badge.count) || badge.count < 0 || !nav.setAppBadge || !nav.clearAppBadge) return;
    const step = async () => {
      const kept = await store?.open("zeus-badge").catch(() => null);
      const last = Number(await kept?.match("/badge-rev").then((r) => r?.text()).catch(() => 0)) || 0;
      if (badge.rev < last) return;
      await kept?.put("/badge-rev", new Response(String(badge.rev))).catch(() => {});
      await (badge.count ? nav.setAppBadge!(badge.count) : nav.clearAppBadge!());
    };
    if (nav.locks?.request) await nav.locks.request("zeus-badge", step);
    else await (turn = turn.then(step, step));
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
    const say = () => tell(client, document.hidden ? null : channelId);
    say();
    const timer = window.setInterval(() => { if (!document.hidden) say(); }, VIEWING_MS);
    document.addEventListener("visibilitychange", say);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", say);
      tell(client, null);
    };
  }, [channelId, on, tell]);
}
