import type { DuetLoop } from "../../server/src/types";

// The Tasks tab's order and its dates in words. A due date is whatever was written; only one that starts with a real date
// (2026-12-26) is placed in time. Anything else ("after the holidays") is shown as written, under "No date".

export type DueTone = "late" | "today" | "plain";
export interface DueWords { text: string; tone: DueTone }

const dayNumber = (day: string) => Math.round(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000);
/** The phone's own day, as 2026-12-26. */
export const todayOf = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
/** The day a due date starts with, if it is a real one: 2026-02-30 is not. */
const realDay = (due: string | undefined) => {
  if (!due || !/^\d{4}-\d\d-\d\d(?!\d)/.test(due)) return null;
  const day = due.slice(0, 10), at = new Date(dayNumber(day) * 86_400_000);
  return at.toISOString().slice(0, 10) === day ? day : null;
};

/** "2 days late", "Today", "Tomorrow", "Fri", "Jan 4"; with what was written after the date, like a time. */
export function dueWords(due: string | undefined, today: string): DueWords | null {
  if (!due?.trim()) return null;
  const day = realDay(due);
  if (!day) return { text: due.trim(), tone: "plain" };
  const ahead = dayNumber(day) - dayNumber(today), rest = due.slice(10).replace(/^T/, " ").trim();
  const withRest = (text: string) => (rest ? `${text} ${rest}` : text);
  if (ahead < 0) return { text: ahead === -1 ? "1 day late" : `${-ahead} days late`, tone: "late" };
  if (ahead === 0) return { text: withRest("Today"), tone: "today" };
  if (ahead === 1) return { text: withRest("Tomorrow"), tone: "plain" };
  const at = new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  if (ahead < 7) return { text: withRest(at.toLocaleDateString("en-US", { weekday: "short" })), tone: "plain" };
  return { text: withRest(at.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(ahead < 300 ? {} : { year: "numeric" }) })), tone: "plain" };
}

/** The date itself in words, for a task's details: "Wed, Dec 23", with the year when it is not this one. */
export function dueDate(due: string | undefined, today: string): string {
  const day = realDay(due);
  if (!due || !day) return due?.trim() ?? "";
  const at = new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)), rest = due.slice(10).replace(/^T/, " ").trim();
  const text = at.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
  return rest ? `${text} ${rest}` : text;
}

export type GroupKey = "overdue" | "today" | "week" | "later" | "none";
export interface TaskGroup { key: GroupKey; label: string; tasks: DuetLoop[] }
const LABELS: Record<GroupKey, string> = { overdue: "Overdue", today: "Today", week: "This week", later: "Later", none: "No date" };

/** Open tasks by how soon they are due: late first. In a group the high ones lead, then the earlier date, then the older task. */
export function groupTasks(loops: DuetLoop[], today: string): TaskGroup[] {
  const rank = { high: 0, normal: 1, low: 2 } as const;
  const groups: Record<GroupKey, DuetLoop[]> = { overdue: [], today: [], week: [], later: [], none: [] };
  for (const loop of loops) {
    if (loop.status === "done") continue;
    const day = realDay(loop.dueAt), ahead = day ? dayNumber(day) - dayNumber(today) : null;
    groups[ahead === null ? "none" : ahead < 0 ? "overdue" : ahead === 0 ? "today" : ahead < 7 ? "week" : "later"].push(loop);
  }
  const order = (a: DuetLoop, b: DuetLoop) => (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1)
    || (realDay(a.dueAt) ?? "").localeCompare(realDay(b.dueAt) ?? "") || a.createdAt.localeCompare(b.createdAt);
  return (Object.keys(groups) as GroupKey[]).filter((key) => groups[key].length).map((key) => ({ key, label: LABELS[key], tasks: groups[key].sort(order) }));
}
