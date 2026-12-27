/**
 * "For you": what Zeus noticed, the jobs the user started from it with a tap, and the decisions that are the user's.
 * The design is in PROACTIVE.md. Everything a job wrote is shown as plain text; buttons come from the server.
 * There are two settings, Off and Suggest, and Off is where it starts. Switching to Suggest shows one warning first and
 * takes a second tap. Nothing on this screen makes Zeus start work by itself.
 */
import { Check, ChevronDown, Lock, Pause, Play, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ProactiveSummary } from "../../../server/src/duet/proactive";
import { forYouApi, type ItemView, type Kind, type OptionId, type ProactiveSettings, type ProactiveView } from "../forYouApi";

const OFFER: Record<Kind, string> = { review: "Check its work", diagnose: "Find the cause", prepare: "Prepare a head start", stalled: "Look at it" };
const TINT: Record<Kind, string> = { review: "plum", diagnose: "rose", prepare: "sage", stalled: "amber" };
const MODES: Array<{ id: ProactiveSettings["mode"]; name: string; says: string }> = [
  { id: "off", name: "Off", says: "I notice nothing and start nothing." },
  { id: "suggest", name: "Suggest", says: "I notice and suggest. Nothing starts without your tap." },
];

function ago(iso: string | undefined, now: number): string {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "";
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  if (m < 60 * 48) return "yesterday";
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

const Label = ({ children }: { children: ReactNode }) => (
  <div className="mt-3.5 mb-1 text-[10.5px] font-semibold tracking-[0.09em] uppercase" style={{ color: "var(--text-muted)" }}>{children}</div>
);

/** Stands above words that are a job's: whose they are, and that a login may still be in them. */
const Caution = ({ children }: { children: ReactNode }) => (
  <p className="mt-3 rounded-xl px-3 py-2 text-[11.5px] leading-snug" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }} data-fy="caution">{children}</p>
);

const Chip = ({ kind, children }: { kind: Kind; children: ReactNode }) => (
  <span className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium" style={{ background: `var(--tint-${TINT[kind]}-bg)`, color: `var(--tint-${TINT[kind]}-fg)` }}>{children}</span>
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

const card = "rounded-[22px] border px-4 py-3.5";
const cardStyle = { background: "var(--bg-surface)", borderColor: "var(--border-subtle)" };

export function ForYouView({ summary, onOpenSession, onOpenArtifact }: {
  summary: ProactiveSummary | undefined;
  onOpenSession: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const [view, setView] = useState<ProactiveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null);
  const [showLeft, setShowLeft] = useState(false);
  const [showHow, setShowHow] = useState(false);
  /** The warning shown between a tap on Suggest and the switch itself. */
  const [confirmOn, setConfirmOn] = useState(false);
  const [parkWords, setParkWords] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t); }, []);

  const rev = summary?.rev;
  useEffect(() => {
    let stale = false;
    forYouApi.get().then((v) => { if (!stale) { setView(v); setNow(Date.now()); } }).catch((e: unknown) => { if (!stale) setError(e instanceof Error ? e.message : String(e)); });
    return () => { stale = true; };
  }, [rev]);

  const run = useCallback(async (key: string, work: () => Promise<ProactiveView>) => {
    setBusy(key); setError(null);
    try { const v = await work(); if (alive.current) { setView(v); setNow(Date.now()); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (alive.current) setBusy(null); }
  }, []);

  if (!view) {
    return (
      <div className="flex h-full items-center justify-center px-8 text-center text-[13px]" style={{ background: "var(--bg-canvas)", color: "var(--text-muted)" }}>
        {error ? <span role="alert">{error}</span> : "One moment…"}
      </div>
    );
  }

  const set = view.settings, live = set.mode !== "off" && !set.paused;
  const act = (i: ItemView, action: Parameters<typeof forYouApi.act>[1], choice?: OptionId) => run(`${i.id}:${choice ?? action}`, () => forYouApi.act(i.id, action, choice));
  const save = (patch: Partial<ProactiveSettings> & { understood?: true }) => run("settings", () => forYouApi.set(patch));
  // Off to Suggest is two taps: the first shows what saved allow rules mean inside a job, the second switches.
  const pickMode = (id: ProactiveSettings["mode"]) => {
    if (id === "suggest" && set.mode === "off") { setConfirmOn(true); return; }
    setConfirmOn(false);
    if (id !== set.mode) void save({ mode: id });
  };

  // A start T3 never confirmed, whose session I could not find: it may be running, so it stays in front of the user.
  const lostStart = (i: ItemView) => i.status === "failed" && Boolean(i.lost) && !i.job;
  // A job that worked again after it had ended, where I could not tell who started that: not stopped, and asked here.
  const asksYou = (i: ItemView) => Boolean(i.ask && !i.yours);
  const calls = view.items.filter((i) => i.status === "suggested" || i.status === "asking" || lostStart(i) || asksYou(i));
  const working = view.items.filter((i) => i.status === "running" || i.status === "starting" || i.status === "stopping");
  const done = view.items.filter((i) => i.report && (i.status === "done" || i.status === "failed" || i.status === "stopped"));
  const left = view.items.filter((i) => !calls.includes(i) && !working.includes(i) && !done.includes(i));
  // What happened to a job's session after it had ended, under the reason it first ended with.
  // A job that was stopped, or that I could not stop: what came after stands out. One the user took over does not.
  const sinceBad = (i: ItemView) => !i.yours && (i.status === "stopped" || i.status === "failed");
  const since = (i: ItemView) => [...(i.yours && i.why && !i.report?.failed.includes(i.why) ? [i.why] : []), ...i.after];
  const says = set.mode === "off" ? "I'm off. I notice nothing and start nothing."
    : set.paused ? "Paused. I start nothing, and I have asked T3 to stop what was running."
    : "I'm watching. I suggest; nothing starts without your tap.";

  const title = (i: ItemView) => <span className="break-words">{i.subject.title}</span>;
  const who = (i: ItemView) => (i.startedBy === "user" ? "You asked for this" : "");

  const report = (i: ItemView) => {
    const r = i.report!, isOpen = open[i.id] ?? done.indexOf(i) === 0;
    const bad = i.status !== "done" || Boolean(r.problem);
    // A job that had finished and was stopped afterwards: folded, the card leads with that and not with a finding.
    const mine = r.problem ?? (sinceBad(i) && !i.why ? i.after[0] : undefined);
    // Among what failed stand lines of my own too, such as why I stopped the job. A report saved before they were marked has the reason in `why`.
    const wroteMyself = (line: string) => Boolean(r.ownFailed?.includes(line)) || line === i.why;
    // Folded, the card leads with one line. Where that line is the job's, it says so.
    const lead = mine ?? r.found[0]?.claim ?? r.failed[0] ?? r.did;
    const jobSaysIt = !mine && (r.found.length > 0 || !r.failed.length || !wroteMyself(r.failed[0]));
    const jobWords = Boolean(r.did || r.found.length || r.recommend || r.decision || r.uncertain.length || r.failed.some((f) => !wroteMyself(f)));
    return (
      <article key={i.id} data-fy="report" data-status={i.status} className={card} style={{ ...cardStyle, borderColor: bad ? "var(--border-strong)" : "var(--border-subtle)" }}>
        <button type="button" className="flex w-full items-start gap-2.5 text-left" aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [i.id]: !isOpen }))}>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Chip kind={i.kind}>{i.label}</Chip>
              {i.status === "stopped" && <span className="rounded-full px-2.5 py-0.5 text-[11px] font-medium" style={{ background: "var(--err-soft)", color: "var(--err)" }}>Stopped</span>}
              {i.yours && <span className="rounded-full px-2.5 py-0.5 text-[11px] font-medium" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }} data-fy="yours">Yours now</span>}
              {i.status === "failed" && <span className="rounded-full px-2.5 py-0.5 text-[11px] font-medium" style={{ background: "var(--warn-soft)", color: "var(--warn)" }}>Did not finish</span>}
              <span className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>{ago(i.endedAt, now)}</span>
            </div>
            <div className="font-serif-duet mt-1.5 text-[17px] leading-snug font-semibold">{title(i)}</div>
            {!isOpen && lead && <div className="fy-clamp mt-1 text-[13px] leading-snug" style={{ color: "var(--text-secondary)" }} data-fy="lead">{jobSaysIt && <span style={{ color: "var(--text-muted)" }}>The job says: </span>}{lead}</div>}
          </div>
          <ChevronDown className="mt-1 h-4 w-4 shrink-0 transition-transform" style={{ color: "var(--text-muted)", transform: isOpen ? "rotate(180deg)" : undefined }} />
        </button>

        {isOpen && (
          <div data-fy="report-body">
            <Label>I noticed</Label>
            <p className="text-[14px] leading-relaxed">{i.noticed}</p>

            {since(i).length > 0 && (
              <div data-fy="since">
                <Label>What happened since</Label>
                <ul className={`space-y-1 text-[13px] leading-snug ${sinceBad(i) ? "rounded-xl px-3 py-2" : ""}`} style={{ color: "var(--text-primary)", background: sinceBad(i) ? "var(--err-soft)" : undefined }}>{since(i).map((t, n) => <li key={n}>{t}</li>)}</ul>
              </div>
            )}

            {r.problem && <p className="mt-3 rounded-xl px-3 py-2 text-[13px] leading-snug" style={{ background: "var(--warn-soft)", color: "var(--warn)" }}>{r.problem}</p>}

            {jobWords && <Caution>{view.reportCaution}</Caution>}

            {r.did && (<><Label>What the job says it did</Label><p className="text-[14px] leading-relaxed">{r.did}</p></>)}

            {r.found.length > 0 && (
              <>
                <Label>What I found</Label>
                <ol className="space-y-2.5">
                  {r.found.map((f, n) => (
                    <li key={n} className="flex gap-2.5">
                      <span className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>{n + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[14px] leading-snug">
                          {f.claim}
                          {f.sure !== "yes" && <span className="ml-1.5 text-[11.5px] whitespace-nowrap" style={{ color: f.sure === "no" ? "var(--warn)" : "var(--text-muted)" }}>{f.sure === "no" ? "not sure" : "fairly sure"}</span>}
                        </div>
                        {f.evidence && <div className="fy-evidence mt-1 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-snug break-words" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>{f.evidence}</div>}
                      </div>
                    </li>
                  ))}
                </ol>
              </>
            )}

            {r.recommend && (
              <>
                <Label>I recommend</Label>
                <p className="font-serif-duet border-l-2 pl-3 text-[15.5px] leading-snug" style={{ borderColor: "var(--accent)" }}>{r.recommend}</p>
              </>
            )}

            {(r.uncertain.length > 0 || r.failed.length > 0) && (
              <>
                <Label>Not sure, or failed</Label>
                <ul className="space-y-1 rounded-xl px-3 py-2 text-[13px] leading-snug" style={{ background: r.failed.length ? "var(--err-soft)" : "var(--warn-soft)", color: "var(--text-primary)" }}>
                  {r.failed.map((t, n) => <li key={`f${n}`}><span className="font-medium" style={{ color: "var(--err)" }}>Failed: </span>{t}</li>)}
                  {r.uncertain.map((t, n) => <li key={`u${n}`}><span className="font-medium" style={{ color: "var(--warn)" }}>Not checked: </span>{t}</li>)}
                </ul>
              </>
            )}

            {(r.decision || (!asksYou(i) && i.options.length > 0) || i.chosen) && (
              <div className="mt-4 rounded-2xl px-3.5 py-3" style={{ background: "var(--accent-soft)" }} data-fy="decision">
                <div className="text-[10.5px] font-semibold tracking-[0.09em] uppercase" style={{ color: "var(--accent)" }}>Your call</div>
                {r.decision && <p className="mt-1 text-[14.5px] leading-snug font-medium">{r.decision}</p>}
                {(asksYou(i) ? [] : i.options).map((o) => (
                  <div key={o.id} className="mt-2.5">
                    <Btn tone={o.tone === "danger" ? "danger" : "primary"} className="w-full" busy={busy === `${i.id}:${o.id}`} onClick={() => void act(i, "choose", o.id)}>{o.label}</Btn>
                    {o.note && <div className="mt-1 px-1 text-[11.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>{o.note}</div>}
                  </div>
                ))}
                {i.chosen && <p className="mt-1.5 flex items-center gap-1.5 text-[13px]" style={{ color: "var(--text-secondary)" }}><Check className="h-3.5 w-3.5" />{i.chosen.id === "send_findings" ? "Sent to the session." : "Done."}</p>}
              </div>
            )}

            {r.checked.length > 0 && (
              <>
                <Label>What I read of its steps</Label>
                <ul className="space-y-0.5 text-[12.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>{r.checked.map((t, n) => <li key={n}>{t}</li>)}</ul>
              </>
            )}
            {(r.unseen?.length ?? 0) > 0 && (
              <div data-fy="unseen">
                <Label>What I could not see</Label>
                <ul className="space-y-1 rounded-xl px-3 py-2 text-[12.5px] leading-snug" style={{ background: "var(--warn-soft)", color: "var(--text-primary)" }}>{r.unseen!.map((t, n) => <li key={n}>{t}</li>)}</ul>
              </div>
            )}
            {r.printed && <p className="mt-2 text-[11.5px] leading-snug" style={{ color: "var(--text-muted)" }} data-fy="printed">{r.printed}</p>}

            <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3 text-[12.5px]" style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}>
              {i.artifactId && !i.undone && (confirmUndo === i.id ? (
                <span className="flex flex-wrap items-center gap-2">
                  Delete the draft?
                  <Btn tone="danger" busy={busy === `${i.id}:undo`} onClick={() => { setConfirmUndo(null); void act(i, "undo"); }}>Yes, delete it</Btn>
                  <Btn onClick={() => setConfirmUndo(null)}>Keep it</Btn>
                </span>
              ) : (
                <>
                  <Btn tone="primary" onClick={() => onOpenArtifact(i.artifactId!)}>Open the draft</Btn>
                  <Btn onClick={() => setConfirmUndo(i.id)}>Undo</Btn>
                </>
              ))}
              {i.undone && <span>Draft deleted.</span>}
              {!i.feedback ? (
                <span className="flex items-center gap-2">
                  Useful?
                  <Btn busy={busy === `${i.id}:useful`} onClick={() => void act(i, "useful")}>Yes</Btn>
                  <Btn busy={busy === `${i.id}:not_useful`} onClick={() => void act(i, "not_useful")}>No</Btn>
                </span>
              ) : <span>{i.feedback === "useful" ? "Noted: useful." : "Noted: not useful."}</span>}
              <span className="grow" />
              {who(i) && <span>{who(i)}</span>}
              {i.job && <button type="button" className="min-h-[32px] underline underline-offset-2" onClick={() => onOpenSession(i.job!.threadId)}>Open its session</button>}
            </div>
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="h-full overflow-y-auto" style={{ background: "var(--bg-canvas)", color: "var(--text-primary)", paddingBottom: "calc(var(--nav-bottom) + var(--nav-space) + 2rem)" }} data-fy="view" data-mode={set.mode} data-paused={set.paused || undefined}>
      <div className="mx-auto max-w-2xl px-4 pt-1 sm:px-6">
        <header className="flex items-start justify-between gap-3 px-1">
          <div className="min-w-0">
            <h1 className="font-serif-duet text-[30px] leading-tight font-medium tracking-tight">For you</h1>
            <p className="mt-0.5 text-[13.5px] leading-snug" style={{ color: "var(--text-secondary)" }} data-fy="says">{says}</p>
          </div>
          {set.mode !== "off" && (
            <button type="button" role="switch" aria-checked={set.paused} data-fy="pause" disabled={busy === "settings"} onClick={() => void save({ paused: !set.paused })}
              className="mt-1 inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[13.5px] font-medium transition active:scale-[0.98]"
              style={set.paused ? { background: "var(--accent-solid)", color: "var(--accent-fg)", borderColor: "transparent" } : { background: "var(--bg-surface)", color: "var(--text-primary)", borderColor: "var(--border-strong)" }}>
              {set.paused ? <><Play className="h-3.5 w-3.5" />Resume</> : <><Pause className="h-3.5 w-3.5" />Pause</>}
            </button>
          )}
        </header>

        <div className="mt-3 flex flex-wrap items-center gap-1.5 px-1 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
          {set.mode !== "off" && (
            <>
              <span className="rounded-full px-2.5 py-1" style={{ background: "var(--bg-subtle)" }}>Started today: {view.today.started} of {view.today.limit}</span>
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

        {!view.connected && set.mode !== "off" && <p className="mt-3 rounded-xl px-3 py-2 text-[13px]" style={{ background: "var(--warn-soft)", color: "var(--warn)" }}>T3 is not reachable, so I can see and start nothing right now.</p>}
        {error && <p role="alert" className="mt-3 rounded-xl px-3 py-2 text-[13px]" style={{ background: "var(--err-soft)", color: "var(--err)" }}>{error}</p>}

        {calls.length > 0 && (
          <section className="mt-6" aria-label="Your call">
            <h2 className="fy-h2">Your call</h2>
            <div className="space-y-2.5">
              {calls.map((i) => (
                <article key={i.id} className={card} style={cardStyle} data-fy="call" data-kind={i.kind}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip kind={i.kind}>{i.label}</Chip>
                    <span className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>{ago(i.createdAt, now)}</span>
                  </div>
                  {asksYou(i) ? (
                    <>
                      <div className="mt-2 text-[14.5px] leading-snug font-medium">{i.label}: {title(i)}</div>
                      <p className="mt-1 text-[14px] leading-snug" data-fy="ask">{i.ask!.what}</p>
                    </>
                  ) : (
                    <>
                      <p className="mt-2 text-[14.5px] leading-snug">{i.noticed}</p>
                      {i.why && <p className="mt-1 text-[12.5px] leading-snug" style={{ color: lostStart(i) ? "var(--warn)" : "var(--text-secondary)" }}>{i.why}</p>}
                    </>
                  )}
                  {i.terms && <p className="mt-1 text-[12.5px] leading-snug" style={{ color: "var(--text-muted)" }} data-fy="terms">{i.terms}</p>}
                  {i.look && i.look.steps.length > 0 && (
                    <div className="mt-2">
                      <div className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>Its last steps, {i.look.silentMin} minutes ago:</div>
                      <ul className="fy-evidence mt-1 space-y-0.5 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-snug break-words" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                        {i.look.steps.map((s, n) => <li key={n}>{s}</li>)}
                      </ul>
                    </div>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {i.status === "suggested" ? (
                      <>
                        <Btn tone="primary" busy={busy === `${i.id}:start`} onClick={() => void act(i, "start")}>{OFFER[i.kind]}</Btn>
                        <Btn busy={busy === `${i.id}:dismiss`} onClick={() => void act(i, "dismiss")}>Not now</Btn>
                        <Btn tone="quiet" busy={busy === `${i.id}:never`} onClick={() => void act(i, "never")}>Not this again</Btn>
                      </>
                    ) : lostStart(i) ? (
                      <Btn busy={busy === `${i.id}:start`} onClick={() => void act(i, "start")}>Try again</Btn>
                    ) : i.options.map((o) => (
                      <Btn key={o.id} tone={o.tone === "danger" ? "danger" : "plain"} busy={busy === `${i.id}:${o.id}`} onClick={() => void act(i, "choose", o.id)}>{o.label}</Btn>
                    ))}
                    {asksYou(i) ? <button type="button" className="ml-auto min-h-[32px] text-[12.5px] underline underline-offset-2" style={{ color: "var(--text-muted)" }} onClick={() => onOpenSession(i.job!.threadId)}>Open its session</button>
                      : i.subject.type === "session" && <button type="button" className="ml-auto min-h-[32px] text-[12.5px] underline underline-offset-2" style={{ color: "var(--text-muted)" }} onClick={() => onOpenSession(i.subject.id)}>Open it</button>}
                  </div>
                  {i.status === "asking" && !asksYou(i) && i.options.find((o) => o.note) && <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>{i.options.find((o) => o.note)!.note}</p>}
                  {asksYou(i) && i.options.map((o) => o.note && <p key={o.id} className="mt-1.5 text-[11.5px] leading-snug" style={{ color: "var(--text-muted)" }}><span className="font-medium">{o.label}:</span> {o.note}</p>)}
                </article>
              ))}
            </div>
          </section>
        )}

        {working.length > 0 && (
          <section className="mt-6" aria-label="Working on now">
            <h2 className="fy-h2">Working on now</h2>
            <div className="space-y-2.5">
              {working.map((i) => (
                <article key={i.id} className={card} style={cardStyle} data-fy="working" data-state={i.status === "stopping" ? "stopping" : i.job?.waiting ? "waiting" : i.status}>
                  <div className="flex items-start gap-3">
                    <span className="fy-pulse mt-1.5" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[14.5px] leading-snug font-medium">{i.label}: {title(i)}</div>
                      {i.status === "stopping" ? (
                        <div className="mt-0.5 text-[12.5px] leading-snug" style={{ color: "var(--warn)" }}>{i.why ?? "I asked T3 to stop it. Waiting for T3 to confirm."}</div>
                      ) : i.status === "running" && i.job?.waiting ? (
                        <div className="mt-0.5 text-[12.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>
                          <span className="font-medium" style={{ color: "var(--accent)" }}>Waiting for your tap in T3.</span>{" "}
                          {i.job.asks ? <><Caution>{view.reportCaution}</Caution><span className="mt-1.5 block">It asks: <span className="fy-evidence break-words">{i.job.asks}</span>.</span></> : null}
                          I stop it if nobody answers within {Math.round(view.waitLimitMin / 60)} hours.
                        </div>
                      ) : (
                        <div className="mt-0.5 text-[12.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>
                          {i.status === "starting" ? (i.why ?? "Starting…") : `${ago(i.job?.startedAt ?? i.startedAt, now).replace(" ago", "")} in, ${i.job?.steps ?? 0} step${i.job?.steps === 1 ? "" : "s"} read so far.`} {who(i)}.
                        </div>
                      )}
                      {i.status === "running" && i.job?.waiting && <button type="button" className="mt-1 min-h-[32px] text-[12.5px] underline underline-offset-2" style={{ color: "var(--accent)" }} onClick={() => onOpenSession(i.job!.threadId)}>Open its session in T3</button>}
                    </div>
                    <Btn busy={busy === `${i.id}:stop`} onClick={() => void act(i, "stop")}>{i.status === "stopping" ? "Ask again" : "Stop"}</Btn>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {done.length > 0 && (
          <section className="mt-6" aria-label="Done for you">
            <h2 className="fy-h2">Done for you</h2>
            <div className="space-y-2.5">{done.map(report)}</div>
          </section>
        )}

        {calls.length + working.length + done.length === 0 && (
          <div className="mt-10 px-6 text-center" data-fy="empty">
            <div className="font-serif-duet text-[19px] font-medium">{set.mode === "off" ? "I'm switched off" : set.paused ? "Paused" : "Nothing yet"}</div>
            <p className="mx-auto mt-1.5 max-w-[19rem] text-[13.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {set.mode === "off" ? "Switch me to Suggest below and I will point out work I could take off your hands, without starting any of it."
                : set.paused ? "I will start nothing and notice nothing until you resume."
                : "When a session finishes, a check goes red, something stands still or a due date gets close, it shows up here with what I would do about it."}
            </p>
          </div>
        )}

        {left.length > 0 && (
          <section className="mt-6">
            <button type="button" className="fy-h2 flex min-h-[32px] w-full items-center gap-1.5 text-left" aria-expanded={showLeft} onClick={() => setShowLeft((v) => !v)}>
              Left alone ({left.length})<ChevronDown className="h-3.5 w-3.5 transition-transform" style={{ transform: showLeft ? "rotate(180deg)" : undefined }} />
            </button>
            {showLeft && (
              <ul className={`${card} space-y-2.5`} style={cardStyle}>
                {left.slice(0, 20).map((i) => (
                  <li key={i.id} className="text-[13px] leading-snug">
                    <span className="font-medium">{title(i)}</span>
                    <span style={{ color: "var(--text-secondary)" }}> · {[i.why ?? (i.status === "dismissed" ? "You said not now." : i.status === "stopped" ? "Stopped." : "Closed."), ...i.after].join(" ")}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section className="mt-7">
          <button type="button" className="fy-h2 flex min-h-[32px] w-full items-center gap-1.5 text-left" aria-expanded={showHow} onClick={() => setShowHow((v) => !v)} data-fy="how">
            How I work<ChevronDown className="h-3.5 w-3.5 transition-transform" style={{ transform: showHow ? "rotate(180deg)" : undefined }} />
          </button>
          <div className={card} style={cardStyle}>
            <div className="flex rounded-full p-1" style={{ background: "var(--bg-subtle)" }} role="radiogroup" aria-label="How much I do on my own">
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
              <p className="mt-1.5 px-1 text-[12px] leading-snug" style={{ color: "var(--text-muted)" }} data-fy="allow-note">Allow rules you have saved in Claude also apply inside these jobs: what they allow runs without your tap. T3's own tools may run without a tap too.</p>
            )}

            {showHow && (
              <div data-fy="how-body">
                <div className="mt-3">
                  <Row title="Jobs per day, at most" note="Counts the jobs you start with a tap."><Stepper label="Per day" value={set.perDay} min={0} max={12} onChange={(v) => void save({ perDay: v })} /></Row>
                  <Row title="At the same time"><Stepper label="At once" value={set.atOnce} min={1} max={3} onChange={(v) => void save({ atOnce: v })} /></Row>
                  <Row title="Warn me above" note="Of your usage limit. Above it, a suggestion says that starting it spends more."><Stepper label="Usage limit" value={set.usageLimit} min={10} max={95} step={5} unit="%" onChange={(v) => void save({ usageLimit: v })} /></Row>
                  <Row title="Stop a job after" note={`Of running. Waiting for your tap in T3 is counted apart, up to ${Math.round(view.waitLimitMin / 60)} hours.`}><Stepper label="Minutes" value={set.maxMinutes} min={5} max={120} step={5} unit=" min" onChange={(v) => void save({ maxMinutes: v })} /></Row>
                  <Row stack title="Quiet hours" note="I send no alert.">
                    <span className="flex items-center gap-1 text-[13px]">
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
                <p className="mt-1.5 text-[12px] leading-snug" style={{ color: "var(--text-muted)" }}>Fixed. No setting changes these. A job runs in T3's ask-first mode, where what it wants to run or change waits for your tap in T3. I also read its steps and ask T3 to stop it if one matches this list. I cannot see inside scripts it runs, so my reading is not proof. After a job has ended I look at its session again for {view.watchHours} hours. If it starts working again by itself, I ask T3 to stop it. If you continue it yourself, it is yours: I leave it alone and never stop it. If I cannot tell which, I stop nothing and ask you.</p>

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
                    className="h-10 min-w-0 flex-1 rounded-full border px-4 text-[14px] outline-none" style={{ background: "var(--bg-canvas)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }} />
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
        </section>
      </div>
    </div>
  );
}
