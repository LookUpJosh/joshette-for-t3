import type { T3ScheduledTask } from "../types.js";

type Schedule = NonNullable<T3ScheduledTask["schedule"]>;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A schedule T3 can run, or null. Nothing is guessed: a wrong time is worse than none. */
export function readSchedule(raw: unknown): Schedule | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (s.type === "interval") return typeof s.everyMs === "number" && s.everyMs >= 60_000 ? { type: "interval", everyMs: Math.round(s.everyMs) } : null;
  if (s.type === "fixed_time") {
    const time = /^(\d{1,2}):(\d{2})$/.exec(String(s.timeOfDay ?? "").trim());
    if (!time || Number(time[1]) > 23 || Number(time[2]) > 59) return null;
    if (s.weekdays !== undefined && !(Array.isArray(s.weekdays) && s.weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) return null;
    const weekdays = [...new Set((s.weekdays ?? []) as number[])].sort();
    return { type: "fixed_time", timeOfDay: `${time[1].padStart(2, "0")}:${time[2]}`, ...(weekdays.length ? { weekdays } : {}) };
  }
  if (s.type === "once") return typeof s.runAt === "string" && !Number.isNaN(Date.parse(s.runAt)) ? { type: "once", runAt: s.runAt } : null;
  return null;
}

/** A single run whose moment has passed. */
export const isOver = (s: T3ScheduledTask["schedule"] | null): boolean => s?.type === "once" && Date.parse(s.runAt ?? "") < Date.now() - 60_000;

/** When it runs, in words. Empty when that is not known. */
export function sayWhen(s: T3ScheduledTask["schedule"]): string {
  if (!s) return "";
  if (s.type === "interval" && s.everyMs) {
    const min = Math.round(s.everyMs / 60_000);
    const [n, unit] = min % 1440 === 0 ? [min / 1440, "day"] : min % 60 === 0 ? [min / 60, "hour"] : [min, "minute"];
    return n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  }
  if (s.type === "fixed_time" && s.timeOfDay) {
    const days = s.weekdays?.length && s.weekdays.length < 7 ? s.weekdays : null;
    const which = !days ? "Every day" : days.join() === "1,2,3,4,5" ? "Every weekday" : `Every ${days.map((d) => DAYS[d]).join(", ").replace(/, ([^,]*)$/, " and $1")}`;
    return `${which} at ${s.timeOfDay}`;
  }
  if (s.type === "once" && s.runAt) return `Once, ${new Date(s.runAt).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    ...(new Date(s.runAt).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) })}`;
  return s.type === "webhook" ? "When its web address is called" : "";
}
