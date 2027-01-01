/**
 * Shared "How I work" proactive controls panel, mounted both in Tasks' controls subview
 * and in Settings (Alerts & briefs).
 *
 * Keeps every safety invariant intact: default Off, 2-tap Suggest confirmation showing
 * ALLOW_RULES_WARNING, 1-tap Pause/Resume kill switch, daily/concurrency/usage/time limits,
 * quiet hours, report alerts, locked "Never without you" rules, parked topics, and learned standing.
 */
import { ChevronDown, Lock, Pause, Play, RefreshCw, X } from "lucide-react";
import React, { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ProactiveSummary } from "../../../server/src/duet/proactive";
import { forYouApi, type ProactiveSettings, type ProactiveView } from "../forYouApi";

const MODES: Array<{ id: ProactiveSettings["mode"]; name: string; says: string }> = [
  { id: "off", name: "Off", says: "I notice nothing and start nothing." },
  { id: "suggest", name: "Suggest", says: "I notice and suggest. Nothing starts without your tap." },
];

const Label = ({ children }: { children: ReactNode }) => (
  <div className="mt-3.5 mb-1 text-[10.5px] font-semibold tracking-[0.09em] uppercase" style={{ color: "var(--text-muted)" }}>{children}</div>
);

function Btn({ tone = "plain", busy, children, ...rest }: { tone?: "primary" | "danger" | "plain" | "quiet"; busy?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const look = tone === "primary" ? { background: "var(--accent-solid)", color: "var(--accent-fg)", borderColor: "transparent" }
    : tone === "danger" ? { background: "var(--err-soft)", color: "var(--err)", borderColor: "transparent" }
    : tone === "quiet" ? { background: "transparent", color: "var(--text-muted)", borderColor: "transparent" }
    : { background: "var(--bg-surface)", color: "var(--text-primary)", borderColor: "var(--border-strong)" };
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy}
      className={`fy-btn inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-full border px-4 text-[13.5px] font-medium transition active:scale-[0.98] disabled:opacity-50 ${rest.className ?? ""}`}
      style={look}>
      {children}
    </button>
  );
}

function Stepper({ value, min, max, step = 1, unit = "", label, onChange }: { value: number; min: number; max: number; step?: number; unit?: string; label: string; onChange: (v: number) => void }) {
  const b = "flex h-8 w-8 items-center justify-center rounded-full border text-base leading-none disabled:opacity-35";
  const s = { borderColor: "var(--border-strong)", color: "var(--text-primary)", background: "var(--bg-surface)" };
  return (
    <div className="flex items-center gap-2" role="group" aria-label={label}>
      <button type="button" className={b} style={s} disabled={value <= min} aria-label={`${label}: less`} onClick={() => onChange(Math.max(min, value - step))}>−</button>
      <span className="min-w-[3.2rem] text-center text-[14px] font-medium tabular-nums">{value}{unit}</span>
      <button type="button" className={b} style={s} disabled={value >= max} aria-label={`${label}: more`} onClick={() => onChange(Math.min(max, value + step))}>+</button>
    </div>
  );
}

function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className="fy-switch" data-on={on || undefined}>
      <span />
    </button>
  );
}

const Row = ({ title, note, stack, children }: { title: string; note?: string; stack?: boolean; children: ReactNode }) => (
  <div className={`flex gap-x-3 gap-y-2 border-t py-3 ${stack ? "flex-col" : "items-center justify-between"}`} style={{ borderColor: "var(--border-subtle)" }}>
    <div className="min-w-0">
      <div className="text-[14px]">{title}</div>
      {note && <div className="text-[12px] leading-snug" style={{ color: "var(--text-muted)" }}>{note}</div>}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

export function ProactiveControlsPanel({
  summary,
  view: externalView,
  onViewChange,
  defaultExpanded = true,
  heading = "Background reviews",
}: {
  summary?: ProactiveSummary;
  view?: ProactiveView | null;
  onViewChange?: (v: ProactiveView) => void;
  defaultExpanded?: boolean;
  heading?: string;
}) {
  const [localView, setLocalView] = useState<ProactiveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showHow, setShowHow] = useState(defaultExpanded);
  /** The warning shown between a tap on Suggest and the switch itself. */
  const [confirmOn, setConfirmOn] = useState(false);
  const [parkWords, setParkWords] = useState("");
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const controlled = externalView !== undefined;
  const view = controlled ? externalView : localView;
  const rev = summary?.rev;

  useEffect(() => {
    if (controlled) return;
    let stale = false;
    forYouApi.get()
      .then((v) => { if (!stale && v && v.settings) { setLocalView(v); } })
      .catch((e: unknown) => { if (!stale) setError(e instanceof Error ? e.message : String(e)); });
    return () => { stale = true; };
  }, [controlled, rev]);

  const applyView = useCallback((v: ProactiveView) => {
    if (!v || !v.settings) return;
    if (!controlled) setLocalView(v);
    onViewChange?.(v);
  }, [controlled, onViewChange]);

  const run = useCallback(async (key: string, work: () => Promise<ProactiveView>) => {
    setBusy(key); setError(null);
    try { const v = await work(); if (alive.current) applyView(v); }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (alive.current) setBusy(null); }
  }, [applyView]);

  if (!view) {
    return (
      <div className="rounded-[20px] border px-4 py-4 text-[13px]" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-muted)" }} data-fy="controls">
        {error ? <span role="alert" style={{ color: "var(--err)" }}>{error}</span> : "Loading background review controls…"}
      </div>
    );
  }

  const set = view.settings, live = set.mode !== "off" && !set.paused;
  const save = (patch: Partial<ProactiveSettings> & { understood?: true }) => run("settings", () => forYouApi.set(patch));
  // Off to Suggest is two taps: the first shows what saved allow rules mean inside a job, the second switches.
  const pickMode = (id: ProactiveSettings["mode"]) => {
    if (id === "suggest" && set.mode === "off") { setConfirmOn(true); return; }
    setConfirmOn(false);
    if (id !== set.mode) void save({ mode: id });
  };

  const says = set.mode === "off" ? "I'm off. I notice nothing and start nothing."
    : set.paused ? "Paused. I start nothing, and I have asked T3 to stop what was running."
    : "I'm watching. I suggest; nothing starts without your tap.";

  return (
    <div className="space-y-3" data-fy="controls" data-mode={set.mode} data-paused={set.paused || undefined}>
      <div className="rounded-[22px] border px-4 py-3.5" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold leading-snug" style={{ color: "var(--text-primary)" }}>{heading}</div>
            <p className="mt-0.5 text-[13px] leading-snug" style={{ color: "var(--text-secondary)" }} data-fy="says">{says}</p>
          </div>
          {set.mode !== "off" && (
            <button type="button" role="switch" aria-checked={set.paused} data-fy="pause" disabled={busy === "settings"} onClick={() => void save({ paused: !set.paused })}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition active:scale-[0.98]"
              style={set.paused ? { background: "var(--accent-solid)", color: "var(--accent-fg)", borderColor: "transparent" } : { background: "var(--bg-surface)", color: "var(--text-primary)", borderColor: "var(--border-strong)" }}>
              {set.paused ? <><Play className="h-3.5 w-3.5" />Resume</> : <><Pause className="h-3.5 w-3.5" />Pause</>}
            </button>
          )}
        </div>

        {(set.mode !== "off" || live) && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
            {set.mode !== "off" && (
              <>
                <span className="rounded-full px-2.5 py-1" style={{ background: "var(--bg-subtle)" }}>Started today: {view.today.started}</span>
                <span className="rounded-full px-2.5 py-1" style={{ background: "var(--bg-subtle)" }}>{view.usage === null ? "Usage not read yet" : `Usage ${Math.round(view.usage)}%`}</span>
                <span className="rounded-full px-2.5 py-1" style={{ background: view.quietNow ? "var(--accent-soft)" : "var(--bg-subtle)", color: view.quietNow ? "var(--accent)" : undefined }}>{view.quietNow ? "Quiet hours now" : `Quiet ${set.quietFrom} to ${set.quietTo}`}</span>
              </>
            )}
            {live && (
              <button type="button" className="ml-auto inline-flex h-8 items-center gap-1 rounded-full px-2.5" style={{ color: "var(--text-muted)" }} disabled={busy === "look"} onClick={() => void run("look", forYouApi.look)} data-fy="look">
                <RefreshCw className={`h-3 w-3 ${busy === "look" ? "animate-spin" : ""}`} />Look now
              </button>
            )}
          </div>
        )}

        {!view.connected && set.mode !== "off" && (
          <p className="mt-3 rounded-xl px-3 py-2 text-[13px]" style={{ background: "var(--warn-soft)", color: "var(--warn)" }}>
            T3 is not reachable, so I can see and start nothing right now.
          </p>
        )}
        {error && <p role="alert" className="mt-3 rounded-xl px-3 py-2 text-[13px]" style={{ background: "var(--err-soft)", color: "var(--err)" }}>{error}</p>}

        <div className="mt-3 flex rounded-full p-1" style={{ background: "var(--bg-subtle)" }} role="radiogroup" aria-label="How much I do on my own">
          {MODES.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={set.mode === m.id} data-fy={`mode-${m.id}`} disabled={busy === "settings"} onClick={() => pickMode(m.id)}
              className="h-9 flex-1 rounded-full text-[13.5px] font-medium transition"
              style={set.mode === m.id ? { background: "var(--bg-surface)", color: "var(--accent)", boxShadow: "0 1px 3px rgba(30,20,38,0.12)" } : { color: "var(--text-secondary)" }}>
              {m.name}
            </button>
          ))}
        </div>
        <p className="mt-2 px-1 text-[13px] leading-snug" style={{ color: "var(--text-secondary)" }}>{MODES.find((m) => m.id === set.mode)!.says}</p>

        {confirmOn && set.mode === "off" && (
          <div className="mt-3 rounded-xl px-3 py-3" role="alertdialog" aria-labelledby="fy-confirm-title" style={{ background: "var(--warn-soft)", color: "var(--text-primary)" }} data-fy="confirm-suggest">
            <div id="fy-confirm-title" className="text-[13.5px] font-semibold">Before you switch me on</div>
            <p className="mt-1 text-[13px] leading-snug">{view.warning}</p>
            <p className="mt-1.5 text-[13px] leading-snug">What keeps a job in check is your tap on its card, and your tap on each request in T3. My own list is a second look, not a wall.</p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Btn tone="primary" busy={busy === "settings"} onClick={() => { setConfirmOn(false); void save({ mode: "suggest", understood: true }); }} data-fy="confirm-suggest-yes">I understand. Switch to Suggest</Btn>
              <Btn onClick={() => setConfirmOn(false)} data-fy="confirm-suggest-no">Stay off</Btn>
            </div>
          </div>
        )}
        {set.mode === "suggest" && (
          <p className="mt-1.5 px-1 text-[12px] leading-snug" style={{ color: "var(--text-muted)" }} data-fy="allow-note">
            Allow rules you have saved in Claude also apply inside these jobs: what they allow runs without your tap. T3's own tools may run without a tap too.
          </p>
        )}

        <button type="button" className="mt-3 flex min-h-[36px] w-full items-center justify-between border-t pt-2.5 text-left text-[12px] font-semibold tracking-[0.07em] uppercase" style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }} aria-expanded={showHow} onClick={() => setShowHow((v) => !v)} data-fy="how">
          <span>How I work · limits & safety</span>
          <ChevronDown className="h-4 w-4 transition-transform" style={{ transform: showHow ? "rotate(180deg)" : undefined }} />
        </button>

        {showHow && (
          <div data-fy="how-body">
            <div className="mt-1">
              <Row title="Warn me above" note="Shows a warning in Tasks. You can still choose to start a job."><Stepper label="Usage limit" value={set.usageLimit} min={10} max={95} step={5} unit="%" onChange={(v) => void save({ usageLimit: v })} /></Row>
              <Row title="Stop a job after" note={`Of running. Waiting for your tap in T3 is counted apart, up to ${Math.round(view.waitLimitMin / 60)} hours.`}><Stepper label="Minutes" value={set.maxMinutes} min={5} max={120} step={5} unit=" min" onChange={(v) => void save({ maxMinutes: v })} /></Row>
              <Row stack title="Quiet hours" note="I send no alert.">
                <span className="flex items-center gap-1.5 text-[13px]">
                  <input type="time" aria-label="Quiet from" className="fy-time" value={set.quietFrom} onChange={(e) => e.target.value && void save({ quietFrom: e.target.value })} />
                  <span style={{ color: "var(--text-muted)" }}>to</span>
                  <input type="time" aria-label="Quiet to" className="fy-time" value={set.quietTo} onChange={(e) => e.target.value && void save({ quietTo: e.target.value })} />
                </span>
              </Row>
              <Row title="Tell me when a report is ready" note="One alert, without details on the lock screen. Also when a job waits for your tap in T3."><Switch label="Alerts for reports" on={set.alerts} onChange={(v) => void save({ alerts: v })} /></Row>
            </div>

            <Label>Never without you</Label>
            <ul className="space-y-1 text-[13px] leading-snug" data-fy="never">
              {view.never.map((n) => <li key={n} className="flex items-start gap-2"><Lock className="mt-[3px] h-3 w-3 shrink-0" style={{ color: "var(--text-muted)" }} />{n}</li>)}
            </ul>
            <p className="mt-1.5 text-[12px] leading-snug" style={{ color: "var(--text-muted)" }}>
              Fixed. No setting changes these. {view.jobMode === "auto" ? "In T3's auto mode, harmless reads and checks run on their own. Risky actions still need your approval in T3." : "In T3's ask-first mode, jobs can read on their own. Commands and changes need your approval in T3."} I also read its steps and ask T3 to stop it if one matches this list. I cannot see inside scripts it runs, so my reading is not proof. After a job has ended I look at its session again for {view.watchHours} hours. If it starts working again by itself, I ask T3 to stop it. If you continue it yourself, it is yours: I leave it alone and never stop it. If I cannot tell which, I stop nothing and ask you.
            </p>

            <Label>Parked topics</Label>
            <div className="flex flex-wrap gap-1.5">
              {view.parked.map((p) => (
                <span key={p.id} className="inline-flex items-center gap-0.5 rounded-full py-0.5 pr-1 pl-3 text-[12.5px]" style={{ background: "var(--bg-subtle)" }}>
                  {p.words}
                  <button type="button" aria-label={`Unpark ${p.words}`} className="flex h-7 w-7 items-center justify-center rounded-full" onClick={() => void run("park", () => forYouApi.unpark(p.id))}><X className="h-3 w-3" /></button>
                </span>
              ))}
              {view.parked.length === 0 && <span className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>None. I also respect notes you saved that say something is parked.</span>}
            </div>
            <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); const w = parkWords.trim(); if (w) { setParkWords(""); void run("park", () => forYouApi.park(w)); } }}>
              <input value={parkWords} onChange={(e) => setParkWords(e.target.value)} placeholder="A topic to leave alone" aria-label="A topic to leave alone" maxLength={80}
                className="h-10 min-w-0 flex-1 rounded-full border px-4 text-[16px] outline-none" style={{ background: "var(--bg-canvas)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }} />
              <Btn type="submit" disabled={parkWords.trim().length < 3}>Park</Btn>
            </form>

            <Label>What I have learned</Label>
            <ul className="space-y-2" data-fy="learned">
              {view.learned.map((l) => (
                <li key={l.kind} className="flex items-center justify-between gap-3 text-[13px] leading-snug">
                  <span className="min-w-0">
                    <span className="font-medium capitalize">{l.plural}</span>
                    <span style={{ color: "var(--text-secondary)" }}> · {l.yes} yes, {l.no} no · {l.standing === "muted" ? "left alone for now" : "I suggest these"}</span>
                  </span>
                  {l.standing === "muted" && <Btn onClick={() => void run(`trust:${l.kind}`, () => forYouApi.offerAgain(l.kind))}>Offer again</Btn>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
