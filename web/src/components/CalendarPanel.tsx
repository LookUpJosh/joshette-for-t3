import React, { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { CalendarStatus } from "../../../server/src/duet/calendarStore";
import { agoText } from "../usageText";

type View = CalendarStatus & { uploadPath: string };

/** Settings > Calendar: when the phone's calendar last arrived, and the key that lets the phone send it. */
export const CalendarPanel: React.FC<{ httpsUrl?: string | null }> = ({ httpsUrl }) => {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      setView(await api.calendarStatus());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setNow(Date.now());
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const box = { background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" };
  const muted = { color: "var(--text-muted)" };
  if (!view) return <p className="py-6 text-center text-xs" role="status" style={muted}>{error || "Reading the calendar status…"}</p>;

  const base = httpsUrl || window.location.origin;
  const url = `${base.replace(/\/+$/, "")}${view.uploadPath}`;
  const arrived = view.receivedAt
    ? `${agoText(view.receivedAt, now)} · ${view.eventCount} upcoming event${view.eventCount === 1 ? "" : "s"}`
    : "Nothing has arrived yet.";
  const tone = view.freshness === "fresh" ? "var(--ok)" : view.freshness === "aging" ? "var(--warn)" : view.freshness === "stale" ? "var(--err)" : "var(--text-muted)";
  const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {});

  return (
    <div className="space-y-4">
      <section className="space-y-2 rounded-xl border p-4" style={box}>
        <h3 className="text-sm font-semibold">Calendar from your iPhone</h3>
        <p className="text-xs" style={muted}>
          A Shortcut on your iPhone sends your upcoming events here each morning, and Zeus uses them for the morning brief.
          Zeus only keeps each event's title, days and calendar name, and only on this computer. Notes, guests and places are never read.
        </p>
        <p className="text-sm font-medium" style={{ color: tone }}>
          {view.freshness === "none" ? arrived : `Last arrived ${arrived}`}
        </p>
        {view.freshness === "aging" && <p className="text-xs" style={muted}>This is yesterday's copy. The brief will say so.</p>}
        {view.freshness === "stale" && <p className="text-xs" style={{ color: "var(--err)" }}>Too old to use. The brief will say it could not read your calendar.</p>}
        {view.dropped > 0 && <p className="text-xs" style={muted}>{view.dropped} event{view.dropped === 1 ? "" : "s"} in the last copy had dates Zeus could not read.</p>}
        {view.lastProblem && (
          <p role="status" className="text-xs" style={{ color: "var(--warn)" }}>
            The last upload ({agoText(view.lastProblem.at, now)}) was not used: {view.lastProblem.message}
          </p>
        )}
      </section>

      <section className="space-y-3 rounded-xl border p-4" style={box}>
        <h3 className="text-sm font-semibold">Upload key</h3>
        <p className="text-xs" style={muted}>
          The key can send a calendar to Zeus and do nothing else. It is stored here only as a fingerprint, so it is shown once.
          {view.hasKey ? ` Made ${agoText(view.keyCreatedAt!, now)}.` : ""}
        </p>
        {shown && (
          <div className="space-y-2 rounded-lg border p-3" style={{ borderColor: "var(--accent)" }}>
            <p className="text-xs font-medium">Copy these into the Shortcut now. The key will not be shown again.</p>
            <code className="block break-all rounded bg-black/5 p-2 text-[11px]" data-testid="calendar-key">{shown}</code>
            <button type="button" className="rounded-lg border px-3 py-1.5 text-xs" onClick={() => copy(shown)}>Copy key</button>
            <code className="block break-all rounded bg-black/5 p-2 text-[11px]">{url}</code>
            <button type="button" className="rounded-lg border px-3 py-1.5 text-xs" onClick={() => copy(url)}>Copy address</button>
            {!/^https:/.test(url) && <p className="text-xs" style={{ color: "var(--warn)" }}>This address is not your phone's. Open Zeus on your phone, or use your tailscale address.</p>}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className="rounded-lg px-3 py-2 text-xs font-medium text-white disabled:opacity-50" style={{ background: "var(--accent)" }}
            onClick={() => {
              if (view.hasKey && !window.confirm("Replace the key? The Shortcut will stop working until you paste the new one in.")) return;
              void run(async () => setShown((await api.calendarNewKey()).key));
            }}>
            {view.hasKey ? "Replace key" : "Make key"}
          </button>
          {view.hasKey && (
            <button type="button" disabled={busy} className="rounded-lg border px-3 py-2 text-xs font-medium disabled:opacity-50"
              onClick={() => void run(() => api.calendarEnabled(!view.enabled))}>
              {view.enabled ? "Turn off" : "Turn on"}
            </button>
          )}
          {view.receivedAt && (
            <button type="button" disabled={busy} className="rounded-lg border px-3 py-2 text-xs font-medium disabled:opacity-50"
              onClick={() => { if (window.confirm("Forget the calendar Zeus has stored?")) void run(() => api.calendarForget()); }}>
              Forget stored calendar
            </button>
          )}
        </div>
        {view.hasKey && !view.enabled && <p className="text-xs" style={{ color: "var(--warn)" }}>Upload is off. Your iPhone's uploads are refused.</p>}
      </section>
      {error && <p role="alert" className="text-xs" style={{ color: "var(--err)" }}>{error}</p>}
    </div>
  );
};
