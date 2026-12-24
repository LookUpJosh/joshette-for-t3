import React, { useCallback, useEffect, useState } from "react";
import { api, type CalendarExtras } from "../api";
import type { CalendarStatus } from "../../../server/src/duet/calendarStore";
import { agoText } from "../usageText";

type View = CalendarStatus & CalendarExtras;

/**
 * Settings > Calendar: Google Calendar, the main source, with the account it is read through and a Check now button;
 * and below it the optional iPhone upload, off until a key is made.
 */
export const CalendarPanel: React.FC<{ httpsUrl?: string | null }> = ({ httpsUrl }) => {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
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

  const checkNow = async () => {
    setChecking(true);
    setError("");
    try {
      setView(await api.calendarGoogleCheck());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
      setNow(Date.now());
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

  const g = view.google;
  const reading = checking || view.googleBusy;
  const gTone = g.freshness === "fresh" ? "var(--ok)" : g.freshness === "aging" ? "var(--warn)" : g.freshness === "stale" ? "var(--err)" : "var(--text-muted)";
  const gLine = !g.enabled ? "Turned off."
    : g.receivedAt ? `${g.lastProblem ? "Last good read" : "Last read"} ${agoText(g.receivedAt, now)} · ${g.eventCount} upcoming event${g.eventCount === 1 ? "" : "s"}${g.calendars ? ` from ${g.calendars} calendar${g.calendars === 1 ? "" : "s"}` : ""}`
    : "Not read yet.";

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border p-4" style={box} aria-labelledby="cal-google">
        <h3 id="cal-google" className="text-sm font-semibold">Google Calendar <span className="ml-1 text-[11px] font-normal" style={muted}>main source</span></h3>
        <p className="text-xs" style={muted}>
          Before each morning brief, Zeus asks a small hidden T3 session to read your Google Calendar. It only reads, and Zeus keeps just each
          event's title, days and calendar name, on this computer.
        </p>
        <p className="text-sm font-medium" role="status" style={{ color: gTone }}>{reading ? "Reading Google Calendar…" : gLine}</p>
        {g.enabled && g.receivedAt && g.checked === "replies" && <p className="text-xs" style={muted}>Checked against Google's own replies.</p>}
        {g.enabled && g.receivedAt && g.checked === "calls" && <p className="text-xs" style={muted}>The session's reads were confirmed, but its replies were too long to compare.</p>}
        {g.enabled && g.freshness === "aging" && <p className="text-xs" style={muted}>This is yesterday's read. The brief will say so.</p>}
        {g.enabled && g.freshness === "stale" && <p className="text-xs" style={{ color: "var(--err)" }}>Too old to use. The brief will say it could not read your calendar.</p>}
        {g.enabled && g.lastProblem && !reading && (
          <p role="alert" className="text-xs" style={{ color: "var(--warn)" }} data-testid="google-problem">
            Couldn't read Google Calendar {agoText(g.lastProblem.at, now)}. {g.lastProblem.message}{g.receivedAt ? " Zeus is using the last copy it has." : ""}
          </p>
        )}
        <label className="block space-y-1 text-xs" style={muted}>
          <span>Account that has the Google connector</span>
          <select
            value={g.account}
            disabled={busy || reading}
            onChange={(e) => void run(() => api.calendarGoogle({ account: e.target.value }))}
            className="w-full rounded-lg border px-3 py-2 text-sm"
            style={{ ...box, color: "var(--text)" }}
          >
            {view.accounts.map((a) => <option key={a.id} value={a.id}>{a.label === a.id ? a.label : `${a.label} (${a.id})`}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!g.enabled || reading || busy} className="rounded-lg px-3 py-2 text-xs font-medium text-white disabled:opacity-50" style={{ background: "var(--accent)" }}
            onClick={() => void checkNow()}>
            {reading ? "Checking…" : "Check now"}
          </button>
          <button type="button" disabled={busy || reading} className="rounded-lg border px-3 py-2 text-xs font-medium disabled:opacity-50"
            onClick={() => void run(() => api.calendarGoogle({ enabled: !g.enabled }))}>
            {g.enabled ? "Turn off" : "Turn on"}
          </button>
        </div>
        {reading && <p className="text-xs" style={muted}>This can take a minute.</p>}
      </section>

      <section className="space-y-2 rounded-xl border p-4" style={box}>
        <h3 className="text-sm font-semibold">Optional: calendar from your iPhone <span className="ml-1 text-[11px] font-normal" style={muted}>second source</span></h3>
        <p className="text-xs" style={muted}>
          Off until you make a key below. A Shortcut on your iPhone can then send your upcoming events here each morning, and Zeus uses them alongside Google's.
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
