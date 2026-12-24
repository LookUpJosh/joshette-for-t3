import type { UsageAccount, UsageWindow } from "../../server/src/duet/usage";
import { windowApplies } from "../../server/src/duet/usageRules";

export function agoText(iso: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (mins < 1) return "just now";
  const [n, unit] = mins < 60 ? [mins, "minute"] : mins < 2880 ? [Math.round(mins / 60), "hour"] : [Math.round(mins / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/** In the phone's own time zone. */
export function resetText(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const at = new Date(iso), mins = Math.round((at.getTime() - now) / 60_000);
  const clock = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (mins < 60) return `in ${Math.max(1, mins)} min, at ${clock}`;
  if (at.toDateString() === new Date(now).toDateString()) return `today at ${clock}`;
  const day = at.toLocaleDateString(undefined, mins < 6 * 1440 ? { weekday: "long" } : { weekday: "short", month: "short", day: "numeric" });
  return `${day} at ${clock}`;
}

export const amountText = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} million` : (n >= 1000 ? Math.round(n / 1000) * 1000 : n).toLocaleString();

export const meterTone = (percent: number) => (percent >= 90 ? "var(--err)" : percent >= 75 ? "var(--warn)" : "var(--accent)");

/** The limit this account will meet first. One that has reset since the last check says nothing about now. */
export function nearLimit(account: UsageAccount, model: string | null | undefined, now: number): UsageWindow | undefined {
  return account.windows.filter((w) => !w.lapsed && !(w.resetsAt && Date.parse(w.resetsAt) <= now) && windowApplies(w.label, model))
    .sort((a, b) => b.usedPercent - a.usedPercent)[0];
}
