import fs from "node:fs";
import path from "node:path";
import { windowApplies } from "./usageRules.js";

/**
 * What T3 Code itself recorded about usage on this computer: the limits each provider reported, and the
 * tokens of every turn. Read only. The limit files also hold account details, so only the named fields
 * below are ever taken out of them. Nothing here is an estimate; what T3 does not know is left out.
 */

export interface UsageWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt?: string;
  /** The reset time has passed since T3 last asked, so the percentage belongs to the period before. */
  lapsed: boolean;
}
export type UsageGroup = "chat" | "calls" | "background";
export interface UsageAccount {
  id: string;
  name: string;
  plan?: string;
  /** When T3 last asked the provider. */
  checkedAt?: string;
  windows: UsageWindow[];
}
export interface UsageTotals {
  /** Turns the model took. */
  turns: number;
  /** Tokens newly read: instructions, files, messages. Text re-read from the provider's cache is apart. */
  read: number;
  written: number;
  reread: number;
  /** Turns T3 has no complete token count for. */
  uncounted: number;
}
export type UsageSplit = Record<UsageGroup, UsageTotals>;
export interface UsageReport {
  computedAt: string;
  accounts: UsageAccount[];
  chat: { accountId: string | null; model: string | null };
  calls: { accountId: string | null; model: string | null };
  /** Null when T3's records cannot be read. */
  activity: { today: UsageSplit; week: UsageSplit } | null;
  /** Why something is missing, in words for the page. */
  notes: string[];
}

export const WARN_LEVELS = [75, 90, 100] as const;

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : undefined);
const time = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined);

function windowLabel(raw: Record<string, unknown>): string {
  const label = text(raw.label) ?? "Limit";
  const mins = Number(raw.windowDurationMins);
  return /^session\b/i.test(label) && mins > 0 && mins % 60 === 0 ? label.replace(/^session/i, `${mins / 60}-hour`) : label;
}

export function readAccount(id: string, raw: Record<string, any>, now: number): UsageAccount | null {
  if (raw?.enabled !== true) return null;
  const limits = raw.usageLimits ?? {};
  const windows: UsageWindow[] = [];
  for (const w of Array.isArray(limits.windows) ? limits.windows : []) {
    if (typeof w?.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) continue;
    const resetsAt = time(w.resetsAt);
    windows.push({ id: String(w.id ?? w.label), label: windowLabel(w), usedPercent: Math.max(0, Math.round(w.usedPercent)),
      ...(resetsAt ? { resetsAt } : {}), lapsed: Boolean(resetsAt && Date.parse(resetsAt) <= now) });
  }
  return { id, name: text(raw.displayName) ?? id, plan: text(raw.auth?.label), checkedAt: time(limits.checkedAt), windows };
}

const none = (): UsageTotals => ({ turns: 0, read: 0, written: 0, reread: 0, uncounted: 0 });
export const emptySplit = (): UsageSplit => ({ chat: none(), calls: none(), background: none() });

export interface TurnRow { thread_id: string; title: string | null; started_at: string; usage: string | null }

export function addTurns(rows: TurnRow[], groupOf: (threadId: string, title: string | null) => UsageGroup, since: number): UsageSplit {
  const split = emptySplit();
  for (const row of rows) {
    if (Date.parse(row.started_at) < since) continue;
    const total = split[groupOf(row.thread_id, row.title)];
    total.turns++;
    let u: Record<string, any> | null = null;
    try { u = row.usage ? JSON.parse(row.usage) : null; } catch { /* counted as unknown */ }
    if (!u || u.usageStatus !== "complete") total.uncounted++;
    if (!u) continue;
    const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);
    const cached = n(u.cachedInputTokens);
    total.read += Math.max(0, n(u.inputTokens) - cached);
    total.reread += cached;
    total.written += n(u.outputTokens);
  }
  return split;
}

async function readTurns(home: string, since: number): Promise<TurnRow[]> {
  const file = path.join(home, "userdata", "statev2.sqlite");
  if (!fs.existsSync(file)) throw new Error("missing");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    // T3 is writing to this file. Never make it, or a call, wait.
    db.exec("PRAGMA busy_timeout = 100");
    return db.prepare(`SELECT t.thread_id, h.title, t.started_at, json_extract(t.payload_json, '$.turnTokenUsage') AS usage
      FROM orchestration_v2_projection_provider_turns t
      LEFT JOIN orchestration_v2_projection_threads h ON h.thread_id = t.thread_id
      WHERE t.started_at >= ?`).all(new Date(since).toISOString()) as unknown as TurnRow[];
  } finally {
    db.close();
  }
}

export interface UsageSource {
  home: string;
  /** T3 runs on this computer, so its files describe the T3 that Zeus uses. */
  local: boolean;
  chat: UsageReport["chat"];
  calls: UsageReport["calls"];
  groupOf: (threadId: string, title: string | null) => UsageGroup;
  /** Start of the user's day. */
  dayStart: number;
  now?: number;
}

export async function readUsage(src: UsageSource): Promise<UsageReport> {
  const now = src.now ?? Date.now();
  const report: UsageReport = { computedAt: new Date(now).toISOString(), accounts: [], chat: src.chat, calls: src.calls, activity: null, notes: [] };
  if (!src.local) {
    report.notes.push("Zeus is connected to T3 on another computer. Usage can only be read when T3 runs on the same computer as Zeus.");
    return report;
  }
  const dir = path.join(src.home, "caches");
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { /* said below */ }
  for (const name of names) {
    try {
      const account = readAccount(name.slice(0, -5), JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")), now);
      if (account) report.accounts.push(account);
    } catch { /* being rewritten, or not an account */ }
  }
  if (!report.accounts.length) report.notes.push("T3 hasn't saved any account limits on this computer.");
  const used = [src.chat.accountId, src.calls.accountId];
  const rank = (a: UsageAccount) => { const i = used.indexOf(a.id); return i < 0 ? used.length : i; };
  report.accounts.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const week = now - 7 * 86_400_000;
  try {
    const rows = await readTurns(src.home, Math.min(week, src.dayStart));
    report.activity = { today: addTurns(rows, src.groupOf, src.dayStart), week: addTurns(rows, src.groupOf, week) };
  } catch {
    report.notes.push("T3's activity records couldn't be read, so the breakdown is missing.");
  }
  return report;
}

/** Levels already announced, by account and window. */
export type UsageWarned = Record<string, { level: number; resetsAt?: string }>;
export interface UsageWarning { key: string; level: number; account: UsageAccount; window: UsageWindow; uses: string }

const levelOf = (percent: number) => [...WARN_LEVELS].reverse().find((l) => percent >= l) ?? 0;

/** New warnings for the accounts Zeus itself uses. Each level is announced once per period; `warned` is updated. */
export function dueWarnings(report: UsageReport, warned: UsageWarned): UsageWarning[] {
  const due: UsageWarning[] = [];
  for (const account of report.accounts) {
    const uses = [{ who: "chat", ...report.chat }, { who: "calls", ...report.calls }].filter((u) => u.accountId === account.id);
    for (const window of account.windows) {
      const who = uses.filter((u) => windowApplies(window.label, u.model)).map((u) => u.who);
      if (!who.length || window.lapsed) continue;
      const key = `${account.id}/${window.id}`, level = levelOf(window.usedPercent), before = warned[key];
      // Providers move the reset time by seconds between checks. A new period is hours away.
      const samePeriod = before && Math.abs(Date.parse(before.resetsAt ?? "") - Date.parse(window.resetsAt ?? "")) < 3_600_000 ||
        before && !before.resetsAt && !window.resetsAt;
      if (!level) { delete warned[key]; continue; }
      if (samePeriod && before.level >= level) continue;
      warned[key] = { level, ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}) };
      due.push({ key, level, account, window, uses: who.join(" and ") });
    }
  }
  return due;
}

const when = (iso: string | undefined, now: number) => {
  if (!iso) return "";
  const d = new Date(iso), sameDay = d.toDateString() === new Date(now).toDateString();
  return d.toLocaleString("en-US", { ...(sameDay ? {} : { weekday: "long" }), hour: "numeric", minute: "2-digit" });
};

export function warningText(w: UsageWarning, now = Date.now()): { title: string; body: string } {
  const reset = when(w.window.resetsAt, now), used = w.uses === "calls" ? "Calls use" : w.uses === "chat" ? "The chat uses" : "The chat and calls use";
  if (w.level >= 100) return { title: `${w.account.name}: ${w.window.label} limit reached`,
    body: `${used} this account, so replies may fail until ${reset ? `it resets ${reset}` : "it resets"}. You can pick another account in Settings, under Zeus's model, or in the call's voice settings.` };
  return { title: `${w.account.name}: ${w.window.usedPercent}% of the ${w.window.label} limit used`,
    body: `${used} this account.${reset ? ` It resets ${reset}.` : ""}` };
}

const ago = (iso: string | undefined, now: number) => {
  const mins = iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)) : NaN;
  return Number.isNaN(mins) ? "at an unknown time" : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
};
export const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} million` : n >= 1000 ? `${Math.round(n / 1000)} thousand` : String(n));

/** The report in a few lines, for Zeus to answer from. */
export function usageText(r: UsageReport, now = Date.now()): string {
  const lines = r.accounts.map((a) => {
    const uses = [a.id === r.chat.accountId && "chat", a.id === r.calls.accountId && "calls"].filter(Boolean).join(" and ");
    const limits = a.windows.map((w) => `${w.label} ${w.lapsed ? `was ${w.usedPercent}% before it reset, no newer figure` : `${w.usedPercent}% used${w.resetsAt ? `, resets ${when(w.resetsAt, now)}` : ""}`}`);
    return `- ${a.name}${uses ? ` (used by ${uses})` : ""}: ${limits.join("; ") || "limits not available"}${limits.length ? ` (checked ${ago(a.checkedAt, now)})` : ""}`;
  });
  if (r.activity) for (const [name, s] of [["Today", r.activity.today], ["Last 7 days", r.activity.week]] as const) {
    lines.push(`- ${name}: ` + (["chat", "calls", "background"] as const).map((g) =>
      `${g === "background" ? "other T3 sessions" : g} ${s[g].turns} turns, ${short(s[g].read + s[g].written)} tokens`).join("; "));
  }
  return [...lines, ...r.notes.map((n) => `- ${n}`)].join("\n");
}

/** The user is asking about account usage, not about memory or disk usage. */
export function asksAboutUsage(message: string): boolean {
  const m = message.toLowerCase();
  if (/\b(memory|cpu|gpu|disk|ram|storage|battery|data|bandwidth)\s+usage\b/.test(m)) return false;
  return /\b(my|our|your|zeus|claude|codex|account|plan|weekly|session|token|t3)('s)? usage\b|\busage (limit|page|cap|left|today|this week)|\b(usage|session|weekly|rate|plan|token|claude|codex|five.hour|5.hour) (limit|cap|quota|allowance)s?\b|\bquota\b|\btokens? (left|used|remaining|have (we|i|you))\b|\bhow (much|many) .*\b(tokens|usage)\b|\b(close|near)( (am|are) (i|we|you))? to (the|my|a|our|your) (limit|cap)\b/.test(m);
}
