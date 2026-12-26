import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { UsageAccount, UsageReport, UsageSplit, UsageWindow } from "../../../server/src/duet/usage";
import { api } from "../api";
import { agoText, amountText, meterTone, nearLimit, resetText } from "../usageText";

const GROUPS = [
  { id: "chat", label: "Chat", hint: "Messages, briefs and check-ins" },
  { id: "calls", label: "Voice calls", hint: "" },
  { id: "background", label: "Background work", hint: "All other T3 sessions, including ones you start in T3" },
] as const;

const Meter: React.FC<{ window: UsageWindow; checkedAt?: string; now: number; large?: boolean }> = ({ window: w, checkedAt, now, large }) => {
  const lapsed = w.lapsed || Boolean(w.resetsAt && Date.parse(w.resetsAt) <= now);
  const reset = resetText(w.resetsAt, now);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className={large ? "text-sm font-medium" : "text-xs font-medium"}>{w.label} limit</span>
        <span className={large ? "text-lg font-semibold" : "text-xs font-semibold"}>
          {lapsed ? "Has reset" : `${w.usedPercent}% used`}
        </span>
      </div>
      <div role="meter" aria-label={`${w.label} limit`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={lapsed ? 0 : Math.min(100, w.usedPercent)}
        aria-valuetext={lapsed ? "Has reset, no newer figure yet" : `${w.usedPercent}% used`}
        className={`mt-1.5 w-full overflow-hidden rounded-full ${large ? "h-3" : "h-1.5"}`} style={{ background: "var(--border-strong)" }}>
        {!lapsed && <div className="h-full rounded-full" style={{ width: `${Math.min(100, w.usedPercent)}%`, background: meterTone(w.usedPercent) }} />}
      </div>
      <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
        {lapsed ? `It was ${w.usedPercent}% before the reset. T3 has no newer figure yet.`
          : [w.usedPercent >= 100 ? "Limit reached" : `${100 - w.usedPercent}% left`, reset ? `resets ${reset}` : "reset time not given"].join(", ")}
        {large && checkedAt ? `. Checked ${agoText(checkedAt, now)}.` : ""}
      </p>
    </div>
  );
};

export const UsagePanel: React.FC = () => {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<"today" | "week">("week");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setReport(await api.usage());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setNow(Date.now());
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    const fresh = window.setInterval(() => { if (!document.hidden) void load(); }, 120_000);
    return () => { window.clearInterval(clock); window.clearInterval(fresh); };
  }, [load]);

  const card = { background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" };
  const muted = { color: "var(--text-muted)" };
  if (!report) return <p className="py-6 text-center text-xs" role="status" style={muted}>{error || "Reading T3's records…"}</p>;

  const usesOf = (a: UsageAccount) => [a.id === report.chat.accountId && "chat", a.id === report.calls.accountId && "calls"].filter(Boolean).join(" and ");
  const mine = report.accounts.filter(usesOf), others = report.accounts.filter((a) => !usesOf(a));
  const split: UsageSplit | undefined = report.activity?.[period];
  const amount = (id: keyof UsageSplit) => (split ? split[id].read + split[id].written : 0);
  const total = amount("chat") + amount("calls") + amount("background");
  const uncounted = split ? split.chat.uncounted + split.calls.uncounted + split.background.uncounted : 0;

  const accountCard = (a: UsageAccount, large: boolean) => {
    const model = a.id === report.chat.accountId ? report.chat.model : report.calls.model;
    const main = large ? nearLimit(a, model, now) : undefined;
    return (
      <section key={a.id} className="space-y-3 rounded-xl border p-4" style={card}>
        <div>
          <h3 className="text-sm font-semibold">{a.name}{large && <span className="font-normal" style={muted}>, used by {usesOf(a)}</span>}</h3>
          {a.plan && <p className="text-xs" style={muted}>{a.plan}</p>}
        </div>
        {main && <Meter window={main} checkedAt={a.checkedAt} now={now} large />}
        {a.windows.filter((w) => w !== main).map((w) => <Meter key={w.id} window={w} now={now} />)}
        {!a.windows.length && <p className="text-xs" style={muted}>This provider doesn't report a limit to T3.</p>}
        {!main && a.checkedAt && <p className="text-xs" style={muted}>Checked {agoText(a.checkedAt, now)}.</p>}
      </section>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs" role="status" style={error ? { color: "var(--err)" } : muted}>
          {error ? `Couldn't update: ${error}` : `Updated ${agoText(report.computedAt, now)}`}
        </p>
        <button type="button" onClick={() => void load()} disabled={loading} aria-label="Update usage"
          className="flex h-11 w-11 items-center justify-center rounded-full border disabled:opacity-50" style={{ borderColor: "var(--border-subtle)" }}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {report.notes.map((n) => <p key={n} className="rounded-xl border p-3 text-xs" style={card}>{n}</p>)}
      {mine.map((a) => accountCard(a, true))}

      {split && (
        <section className="space-y-3 rounded-xl border p-4" style={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Where it went</h3>
            <div className="flex gap-1" role="group" aria-label="Period">
              {(["today", "week"] as const).map((p) => (
                <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)} className="min-h-9 rounded-full border px-3 text-xs font-medium"
                  style={{ background: period === p ? "var(--accent-soft)" : "transparent", borderColor: period === p ? "var(--accent)" : "var(--border-subtle)" }}>
                  {p === "today" ? "Today" : "Last 7 days"}
                </button>
              ))}
            </div>
          </div>
          {GROUPS.map((g) => (
            <div key={g.id}>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="font-medium">{g.label}</span>
                <span>{split[g.id].turns} {split[g.id].turns === 1 ? "reply" : "replies"}, {amountText(amount(g.id))} tokens</span>
              </div>
              <div aria-hidden className="mt-1.5 h-1.5 overflow-hidden rounded-full" style={{ background: "var(--border-strong)" }}>
                <div className="h-full rounded-full" style={{ width: `${total ? (100 * amount(g.id)) / total : 0}%`, background: "var(--accent)" }} />
              </div>
              {g.hint && <p className="mt-1 text-xs" style={muted}>{g.hint}</p>}
            </div>
          ))}
          <p className="text-xs" style={muted}>
            Tokens are pieces of words the model read or wrote, across all accounts. Text it re-read from earlier in a conversation isn't included.
            {uncounted > 0 && ` T3 has no full count for ${uncounted} ${uncounted === 1 ? "reply" : "replies"}, so the real total is higher.`}
          </p>
        </section>
      )}

      {others.length > 0 && <h3 className="pt-1 text-sm font-semibold">Other accounts</h3>}
      {others.map((a) => accountCard(a, false))}

      <section className="space-y-2 text-xs" style={{ color: "var(--text-secondary)" }}>
        <p>Providers report limits as a percentage only, so there's no number of messages or tokens to show. T3 checks them from time to time, and Zeus can't make it check sooner.</p>
        <p>Zeus tells you in the chat at 75% and 90% on the accounts it uses.</p>
        <p>At 100%, chat and calls stop answering on that account until it resets or you pick another one, under Zeus's model for chat or in the call's voice settings. Work running in a T3 project may move to another account by itself, and Zeus tells you when it does.</p>
      </section>
    </div>
  );
};

/** Before launching work: says so when the chosen account is close to a limit. */
export const LimitNotice: React.FC<{ accountId?: string; model?: string }> = ({ accountId, model }) => {
  const [accounts, setAccounts] = useState<UsageAccount[]>([]);
  useEffect(() => {
    let live = true;
    api.usage().then((r) => { if (live) setAccounts(r.accounts); }, () => {});
    return () => { live = false; };
  }, []);
  const account = accounts.find((a) => a.id === accountId), now = Date.now();
  const w = account && nearLimit(account, model, now);
  if (!account || !w || w.usedPercent < 75) return null;
  const reset = resetText(w.resetsAt, now);
  return (
    <p role="status" className="rounded-xl border px-3 py-2 text-xs" style={{ background: "var(--warn-soft)", borderColor: "var(--warn)" }}>
      {w.usedPercent >= 100 ? `${account.name} has reached its ${w.label} limit` : `${account.name} has used ${w.usedPercent}% of its ${w.label} limit`}
      {reset ? `. It resets ${reset}.` : "."} A big job may not finish on it.
    </p>
  );
};
