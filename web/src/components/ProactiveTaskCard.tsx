/**
 * Duet-style status-first proactive cards for the unified Tasks tab.
 *
 * Visual language: color-coded SVG status ring on the left (green Ready for review,
 * amber Needs input, pulsing accent Working, rose/amber Stopped / Did not finish),
 * subtle vertical connector line, compact preview snippet card, explicit actor labels
 * (Original coding session vs Independent reviewer vs Zeus), and a consistent 3-button
 * bar (Send fixes · Open details · Dismiss) on every finished review.
 */
import { Check, ChevronDown, FileText } from "lucide-react";
import type { DocumentSummary } from "../../../server/src/types";
import { BriefPreview } from "./BriefPreview";
import React, { useState, type ReactNode } from "react";
import type { ItemAction, ItemView, Kind, OptionId } from "../forYouApi";

const OFFER: Record<Kind, string> = {
  review: "Check its work",
  diagnose: "Find the cause",
  prepare: "Prepare a head start",
  stalled: "Look at it",
};

/** A start T3 never confirmed, whose session Zeus could not find: it may be running, so it stays in front of the user. */
export const lostStart = (i: ItemView): boolean => i.status === "failed" && Boolean(i.lost) && !i.job;

/** A job that worked again after it had ended, where Zeus could not tell who started that: not stopped, and asked here. */
export const asksYou = (i: ItemView): boolean => Boolean(i.ask && !i.yours);

/** Finished job with a report that has not yet been dismissed or acted on, and is not currently asking about a wake-up. */
export const isActiveReport = (i: ItemView): boolean =>
  !asksYou(i) &&
  !lostStart(i) &&
  Boolean(i.report) &&
  (i.status === "done" || i.status === "failed" || i.status === "stopped") &&
  !i.dismissedAt &&
  !i.outdatedAt &&
  !i.chosen;

export function shortAgo(iso: string | undefined, now: number): string {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "";
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h`;
  if (m < 60 * 48) return "1d";
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

type RingKind = "ready" | "needs_input" | "working" | "stopped";

function StatusRing({ kind }: { kind: RingKind }) {
  if (kind === "ready") {
    return (
      <span className="dt-ring dt-ring-ready" aria-hidden="true">
        <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.5 10.3 8.5 13.3 14.8 7" />
        </svg>
      </span>
    );
  }
  if (kind === "needs_input") {
    return (
      <span className="dt-ring dt-ring-needs" aria-hidden="true">
        <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
          <path d="M10 5.5v5.2" />
          <circle cx="10" cy="14" r="1" fill="currentColor" stroke="none" />
        </svg>
      </span>
    );
  }
  if (kind === "stopped") {
    return (
      <span className="dt-ring dt-ring-stopped" aria-hidden="true">
        <svg viewBox="0 0 20 20" className="h-3 w-3" fill="currentColor">
          <rect x="5" y="5" width="10" height="10" rx="2" />
        </svg>
      </span>
    );
  }
  return (
    <span className="dt-ring dt-ring-working" aria-hidden="true">
      <span className="fy-pulse" />
    </span>
  );
}

const Label = ({ children }: { children: ReactNode }) => (
  <div className="mt-3.5 mb-1 text-[10.5px] font-semibold tracking-[0.09em] uppercase" style={{ color: "var(--text-muted)" }}>
    {children}
  </div>
);

/** Stands above words that are a job's: whose they are, and that a login may still be in them. */
const Caution = ({ children }: { children: ReactNode }) => (
  <p className="mt-2.5 rounded-xl px-3 py-2 text-[11.5px] leading-snug" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }} data-fy="caution">
    {children}
  </p>
);

function Btn({
  tone = "plain",
  busy,
  children,
  ...rest
}: { tone?: "primary" | "danger" | "plain" | "quiet"; busy?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const look =
    tone === "primary"
      ? { background: "var(--accent-solid)", color: "var(--accent-fg)", borderColor: "transparent" }
      : tone === "danger"
        ? { background: "var(--err-soft)", color: "var(--err)", borderColor: "transparent" }
        : tone === "quiet"
          ? { background: "transparent", color: "var(--text-muted)", borderColor: "transparent" }
          : { background: "var(--bg-surface)", color: "var(--text-primary)", borderColor: "var(--border-strong)" };
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={`fy-btn inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 ${rest.className ?? ""}`}
      style={look}
    >
      {children}
    </button>
  );
}

const sinceBad = (i: ItemView) => !i.yours && (i.status === "stopped" || i.status === "failed");
const since = (i: ItemView) => [...(i.yours && i.why && !i.report?.failed.includes(i.why) ? [i.why] : []), ...i.after];
const who = (i: ItemView) => (i.startedBy === "user" ? "You asked for this" : "");
const actorLabel = (i: ItemView) => (i.kind === "prepare" ? "Background job" : "Independent reviewer");
const actorSessionLabel = (i: ItemView) => (i.kind === "prepare" ? "Open background job session" : "Open independent reviewer session");

function disabledSendReason(i: ItemView): string {
  if (i.chosen?.id === "send_findings") return "Fixes sent to original coding session";
  if (i.outdatedAt) return "Outdated";
  if (i.dismissedAt) return "Dismissed";
  if (i.status === "stopped") return "Review stopped";
  if (i.status === "failed" || i.report?.problem) return "Review did not finish";
  if (i.kind !== "review") return "Nothing to send";
  return "No fixes to send";
}

interface CardSharedProps {
  item: ItemView;
  now: number;
  busy: string | null;
  reportCaution: string;
  waitLimitMin: number;
  onAct: (item: ItemView, action: ItemAction, choice?: OptionId) => void;
  onOpenSession: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
}

/** Full expanded report body shared between active review cards and expandable history rows. */
function ReportDetails({
  item: i,
  busy,
  reportCaution,
  onAct,
  onOpenSession,
  onOpenArtifact,
}: Pick<CardSharedProps, "item" | "busy" | "reportCaution" | "onAct" | "onOpenSession" | "onOpenArtifact">) {
  const [confirmUndo, setConfirmUndo] = useState(false);
  const r = i.report!;
  const wroteMyself = (line: string) => Boolean(r.ownFailed?.includes(line)) || line === i.why;
  const jobWords = Boolean(r.did || r.found.length || r.recommend || r.decision || r.uncertain.length || r.failed.some((f) => !wroteMyself(f)));
  const sendOption = asksYou(i) ? undefined : i.options.find((o) => o.id === "send_findings");
  const actor = actorLabel(i);

  return (
    <div data-fy="report-body" className="mt-2.5 border-t pt-1" style={{ borderColor: "var(--border-subtle)" }}>
      <Label>Why Zeus suggested this</Label>
      <p className="text-[13.5px] leading-relaxed" style={{ color: "var(--text-primary)" }}>{i.noticed}</p>

      {since(i).length > 0 && (
        <div data-fy="since">
          <Label>What happened since</Label>
          <ul
            className={`space-y-1 text-[13px] leading-snug ${sinceBad(i) ? "rounded-xl px-3 py-2" : ""}`}
            style={{ color: "var(--text-primary)", background: sinceBad(i) ? "var(--err-soft)" : undefined }}
          >
            {since(i).map((t, n) => <li key={n}>{t}</li>)}
          </ul>
        </div>
      )}

      {r.problem && (
        <p className="mt-3 rounded-xl px-3 py-2 text-[13px] leading-snug" style={{ background: "var(--warn-soft)", color: "var(--warn)" }}>
          {r.problem}
        </p>
      )}

      {jobWords && <Caution>{reportCaution}</Caution>}

      {r.did && (
        <>
          <Label>{i.kind === "prepare" ? "What the background job says it did" : "What the independent reviewer says it did"}</Label>
          <p className="text-[13.5px] leading-relaxed" style={{ color: "var(--text-primary)" }}>{r.did}</p>
        </>
      )}

      {r.found.length > 0 && (
        <>
          <Label>{actor}&apos;s findings</Label>
          <ol className="space-y-2.5">
            {r.found.map((f, n) => (
              <li key={n} className="flex gap-2.5">
                <span
                  className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  {n + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] leading-snug" style={{ color: "var(--text-primary)" }}>
                    {f.claim}
                    {f.sure !== "yes" && (
                      <span className="ml-1.5 text-[11.5px] whitespace-nowrap" style={{ color: f.sure === "no" ? "var(--warn)" : "var(--text-muted)" }}>
                        {f.sure === "no" ? "not sure" : "fairly sure"}
                      </span>
                    )}
                  </div>
                  {f.evidence && (
                    <div className="fy-evidence mt-1 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-snug break-words" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                      {f.evidence}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}

      {r.recommend && (
        <>
          <Label>{actor}&apos;s recommendation</Label>
          <p className="font-serif-duet border-l-2 pl-3 text-[15px] leading-snug" style={{ borderColor: "var(--accent)", color: "var(--text-primary)" }}>
            {r.recommend}
          </p>
        </>
      )}

      {(r.uncertain.length > 0 || r.failed.length > 0) && (
        <>
          <Label>Not checked or failed</Label>
          <ul
            className="space-y-1 rounded-xl px-3 py-2 text-[13px] leading-snug"
            style={{ background: r.failed.length ? "var(--err-soft)" : "var(--warn-soft)", color: "var(--text-primary)" }}
          >
            {r.failed.map((t, n) => <li key={`f${n}`}><span className="font-medium" style={{ color: "var(--err)" }}>Failed: </span>{t}</li>)}
            {r.uncertain.map((t, n) => <li key={`u${n}`}><span className="font-medium" style={{ color: "var(--warn)" }}>Not checked: </span>{t}</li>)}
          </ul>
        </>
      )}

      {(r.decision || sendOption?.note || i.chosen) && (
        <div className="mt-3.5 rounded-2xl px-3.5 py-2.5" style={{ background: "var(--accent-soft)" }} data-fy="decision">
          <div className="text-[10.5px] font-semibold tracking-[0.09em] uppercase" style={{ color: "var(--accent)" }}>Your call</div>
          {r.decision && <p className="mt-1 text-[14px] leading-snug font-medium" style={{ color: "var(--text-primary)" }}>{r.decision}</p>}
          {sendOption?.note && <p className="mt-1 text-[11.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>{sendOption.note}</p>}
          {i.chosen && (
            <p className="mt-1.5 flex items-center gap-1.5 text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
              <Check className="h-3.5 w-3.5" />
              {i.chosen.id === "send_findings" ? "Fixes sent to the original coding session." : "Done."}
            </p>
          )}
        </div>
      )}

      {r.checked.length > 0 && (
        <>
          <Label>What Zeus audited of the {i.kind === "review" ? "reviewer" : "job"}&apos;s steps</Label>
          <ul className="space-y-0.5 text-[12.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>
            {r.checked.map((t, n) => <li key={n}>{t}</li>)}
          </ul>
        </>
      )}

      {(r.unseen?.length ?? 0) > 0 && (
        <div data-fy="unseen">
          <Label>What Zeus could not see</Label>
          <ul className="space-y-1 rounded-xl px-3 py-2 text-[12.5px] leading-snug" style={{ background: "var(--warn-soft)", color: "var(--text-primary)" }}>
            {r.unseen!.map((t, n) => <li key={n}>{t}</li>)}
          </ul>
        </div>
      )}

      {r.printed && (
        <p className="mt-2 text-[11.5px] leading-snug" style={{ color: "var(--text-muted)" }} data-fy="printed">
          {r.printed}
        </p>
      )}

      <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3 text-[12.5px]" style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}>
        {i.artifactId && !i.undone && (confirmUndo ? (
          <span className="flex flex-wrap items-center gap-2">
            Delete the draft?
            <Btn tone="danger" busy={busy === `${i.id}:undo`} onClick={() => { setConfirmUndo(false); onAct(i, "undo"); }}>Yes, delete it</Btn>
            <Btn onClick={() => setConfirmUndo(false)}>Keep it</Btn>
          </span>
        ) : (
          <>
            <Btn tone="primary" onClick={() => onOpenArtifact(i.artifactId!)}>Open the draft</Btn>
            <Btn onClick={() => setConfirmUndo(true)}>Undo</Btn>
          </>
        ))}
        {i.undone && <span>Draft deleted.</span>}
        {!i.feedback ? (
          <span className="flex items-center gap-2">
            Useful?
            <Btn busy={busy === `${i.id}:useful`} onClick={() => onAct(i, "useful")}>Yes</Btn>
            <Btn busy={busy === `${i.id}:not_useful`} onClick={() => onAct(i, "not_useful")}>No</Btn>
          </span>
        ) : (
          <span>{i.feedback === "useful" ? "Noted: useful." : "Noted: not useful."}</span>
        )}
        <span className="grow" />
        {who(i) && <span>{who(i)}</span>}
      </div>

      {(i.subject.type === "session" || i.job) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]" style={{ color: "var(--accent)" }}>
          {i.subject.type === "session" && (
            <button type="button" className="min-h-[32px] underline underline-offset-2" onClick={() => onOpenSession(i.subject.id)}>
              Open original coding session
            </button>
          )}
          {i.job && (
            <button type="button" className="min-h-[32px] underline underline-offset-2" onClick={() => onOpenSession(i.job!.threadId)}>
              {actorSessionLabel(i)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Duet-style card for calls (suggestions, stalled sessions, lost starts, post-end wake-ups). */
export function ProactiveCallCard({ item: i, now, busy, onAct, onOpenSession }: Omit<CardSharedProps, "reportCaution" | "waitLimitMin" | "onOpenArtifact">) {
  const isAsk = asksYou(i);
  const isLost = lostStart(i);
  const statusText = isAsk ? "Needs input" : isLost ? "Start not confirmed" : "Needs input";

  return (
    <article className="dt-card" data-fy="call" data-kind={i.kind}>
      <div className="dt-card-grid">
        <div className="dt-rail">
          <StatusRing kind="needs_input" />
          <span className="dt-connector" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-[15.5px] leading-snug font-semibold break-words" style={{ color: "var(--text-primary)" }}>
              {i.subject.title}
            </div>
            <span className="shrink-0 text-[12px] tabular-nums" style={{ color: "var(--text-muted)" }}>
              {shortAgo(isAsk ? i.ask?.at ?? i.endedAt : i.createdAt, now)}
            </span>
          </div>
          <div className="mt-0.5 text-[13px] leading-snug">
            <span className="font-medium" style={{ color: "var(--warn)" }}>{statusText}</span>
            <span style={{ color: "var(--text-muted)" }}> · {isAsk ? `${actorLabel(i)} woke up` : `Zeus suggests · ${i.label}`}</span>
          </div>

          <div className="dt-preview mt-2">
            {isAsk ? (
              <p className="text-[13.5px] leading-snug" style={{ color: "var(--text-primary)" }} data-fy="ask">{i.ask!.what}</p>
            ) : (
              <>
                <p className="text-[13.5px] leading-snug" style={{ color: "var(--text-primary)" }}>{i.noticed}</p>
                {i.why && (
                  <p className="mt-1 text-[12.5px] leading-snug" style={{ color: isLost ? "var(--warn)" : "var(--text-secondary)" }}>
                    {i.why}
                  </p>
                )}
              </>
            )}
            {i.terms && (
              <p className="mt-1 text-[12px] leading-snug" style={{ color: "var(--text-muted)" }} data-fy="terms">
                {i.terms}
              </p>
            )}
            {i.look && i.look.steps.length > 0 && (
              <div className="mt-2">
                <div className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                  Original session&apos;s last steps, {i.look.silentMin} minutes ago:
                </div>
                <ul className="fy-evidence mt-1 space-y-0.5 rounded-lg px-2.5 py-1.5 text-[11.5px] leading-snug break-words" style={{ background: "var(--bg-canvas)", color: "var(--text-secondary)" }}>
                  {i.look.steps.map((s, n) => <li key={n}>{s}</li>)}
                </ul>
              </div>
            )}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {i.status === "suggested" ? (
              <>
                <Btn tone="primary" busy={busy === `${i.id}:start`} onClick={() => onAct(i, "start")}>{OFFER[i.kind]}</Btn>
                <Btn busy={busy === `${i.id}:dismiss`} onClick={() => onAct(i, "dismiss")}>Not now</Btn>
                <Btn tone="quiet" busy={busy === `${i.id}:never`} onClick={() => onAct(i, "never")}>Not this again</Btn>
              </>
            ) : isLost ? (
              <Btn tone="primary" busy={busy === `${i.id}:start`} onClick={() => onAct(i, "start")}>Try again</Btn>
            ) : (
              i.options.map((o) => (
                <Btn key={o.id} tone={o.tone === "danger" ? "danger" : "plain"} busy={busy === `${i.id}:${o.id}`} onClick={() => onAct(i, "choose", o.id)}>
                  {o.label}
                </Btn>
              ))
            )}
            {isAsk && i.job ? (
              <button type="button" className="ml-auto min-h-[32px] text-[12px] underline underline-offset-2" style={{ color: "var(--text-muted)" }} onClick={() => onOpenSession(i.job!.threadId)}>
                {actorSessionLabel(i)}
              </button>
            ) : i.subject.type === "session" ? (
              <button type="button" className="ml-auto min-h-[32px] text-[12px] underline underline-offset-2" style={{ color: "var(--text-muted)" }} onClick={() => onOpenSession(i.subject.id)}>
                Open original coding session
              </button>
            ) : null}
          </div>

          {i.status === "asking" && !isAsk && i.options.find((o) => o.note) && (
            <p className="mt-1.5 text-[11.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
              {i.options.find((o) => o.note)!.note}
            </p>
          )}
          {isAsk && i.options.map((o) => o.note && (
            <p key={o.id} className="mt-1 text-[11.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
              <span className="font-medium">{o.label}:</span> {o.note}
            </p>
          ))}
        </div>
      </div>
    </article>
  );
}

/** Duet-style card for running / starting / stopping background jobs. */
export function ProactiveWorkingCard({ item: i, now, busy, reportCaution, waitLimitMin, onAct, onOpenSession }: Omit<CardSharedProps, "onOpenArtifact">) {
  const isWaiting = i.status === "running" && Boolean(i.job?.waiting);
  const isStopping = i.status === "stopping";
  const ring: RingKind = isWaiting ? "needs_input" : isStopping ? "stopped" : "working";
  const statusLabel = isStopping ? "Stopping" : isWaiting ? "Needs input" : i.status === "starting" ? "Starting" : "Working";
  const statusColor = isStopping ? "var(--warn)" : isWaiting ? "var(--warn)" : "var(--accent)";

  return (
    <article className="dt-card" data-fy="working" data-state={isStopping ? "stopping" : isWaiting ? "waiting" : i.status}>
      <div className="dt-card-grid">
        <div className="dt-rail">
          <StatusRing kind={ring} />
          <span className="dt-connector" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-[15.5px] leading-snug font-semibold break-words" style={{ color: "var(--text-primary)" }}>
              {i.subject.title}
            </div>
            <span className="shrink-0 text-[12px] tabular-nums" style={{ color: "var(--text-muted)" }}>
              {shortAgo(i.job?.startedAt ?? i.startedAt ?? i.createdAt, now)}
            </span>
          </div>
          <div className="mt-0.5 text-[13px] leading-snug">
            <span className="font-medium" style={{ color: statusColor }}>{statusLabel}</span>
            <span style={{ color: "var(--text-muted)" }}> · {actorLabel(i)} · {i.label}</span>
          </div>

          <div className="dt-preview mt-2">
            {isStopping ? (
              <div className="text-[13px] leading-snug" style={{ color: "var(--warn)" }}>
                {i.why ?? "I asked T3 to stop it. Waiting for T3 to confirm."}
              </div>
            ) : isWaiting ? (
              <div className="text-[13px] leading-snug" style={{ color: "var(--text-secondary)" }}>
                <span className="font-medium" style={{ color: "var(--accent)" }}>Waiting for your tap in T3.</span>{" "}
                {i.job?.asks ? (
                  <>
                    <Caution>{reportCaution}</Caution>
                    <span className="mt-1.5 block">
                      {actorLabel(i)} asks: <span className="fy-evidence break-words">{i.job.asks}</span>.
                    </span>
                  </>
                ) : null}
                <span className="mt-1 block">Zeus stops it if nobody answers within {Math.round(waitLimitMin / 60)} hours.</span>
              </div>
            ) : (
              <div className="text-[13px] leading-snug" style={{ color: "var(--text-secondary)" }}>
                {i.status === "starting"
                  ? (i.why ?? "Starting…")
                  : `${i.job?.steps ?? 0} step${i.job?.steps === 1 ? "" : "s"} audited so far.`} {who(i)}.
              </div>
            )}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Btn busy={busy === `${i.id}:stop`} onClick={() => onAct(i, "stop")}>
              {isStopping ? "Ask again" : "Stop"}
            </Btn>
            {isWaiting && i.job && (
              <button type="button" className="min-h-[32px] text-[12.5px] underline underline-offset-2" style={{ color: "var(--accent)" }} onClick={() => onOpenSession(i.job!.threadId)}>
                {actorSessionLabel(i)}
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

/**
 * Duet-style card for finished reviews / jobs with a report.
 * Always shows the consistent 3-button bar: Send fixes · Open details · Dismiss.
 * Send fixes is visibly disabled with a concise reason whenever the server does not authorize send_findings.
 */
export function ProactiveReportCard({
  item: i,
  artifact,
  now,
  busy,
  reportCaution,
  onAct,
  onOpenSession,
  onOpenArtifact,
}: Omit<CardSharedProps, "waitLimitMin"> & { artifact?: DocumentSummary }) {
  const [isOpen, setIsOpen] = useState(false);
  const r = i.report!;
  const mine = r.problem ?? (sinceBad(i) && !i.why ? i.after[0] : undefined);
  const wroteMyself = (line: string) => Boolean(r.ownFailed?.includes(line)) || line === i.why;
  const lead = mine ?? r.found[0]?.claim ?? r.failed[0] ?? r.did;
  const jobSaysIt = !mine && (r.found.length > 0 || !r.failed.length || !wroteMyself(r.failed[0]));

  const sendOption = asksYou(i) ? undefined : i.options.find((o) => o.id === "send_findings");
  const canSend = Boolean(sendOption);
  const sendDisabledReason = canSend ? null : disabledSendReason(i);

  const ring: RingKind = i.status === "stopped" || i.status === "failed" || Boolean(r.problem) ? "stopped" : "ready";
  const statusText = i.status === "stopped" ? "Stopped" : i.status === "failed" || r.problem ? "Did not finish" : "Ready for review";
  const statusColor = i.status === "stopped" ? "var(--err)" : i.status === "failed" || r.problem ? "var(--warn)" : "var(--ok)";

  return (
    <article
      className="dt-card dt-report-row"
      data-fy="report"
      data-status={i.status}
    >
      <div className="dt-card-grid">
        <div className="dt-rail">
          <StatusRing kind={ring} />
          {artifact && <span className="dt-connector" aria-hidden="true" />}
        </div>
        <div className="min-w-0 flex-1">
          <button type="button" className="dt-report-heading" aria-expanded={isOpen} data-fy="toggle-details"
            onClick={() => setIsOpen((value) => !value)}>
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-[15.5px] leading-snug font-semibold break-words" style={{ color: "var(--text-primary)" }}>
              {i.subject.title}
            </div>
            <span className="shrink-0 text-[12px] tabular-nums" style={{ color: "var(--text-muted)" }}>
              {shortAgo(i.endedAt ?? i.createdAt, now)}
            </span>
            <ChevronDown size={15} className={`shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden="true" />
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[13px] leading-snug">
            <span className="font-medium" style={{ color: statusColor }}>{statusText}</span>
            <span style={{ color: "var(--text-muted)" }}>· {i.label}</span>
            {i.yours && (
              <span className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }} data-fy="yours">
                Yours now
              </span>
            )}
          </div>

          {!isOpen && lead && (
            <div className="dt-report-lead mt-1" data-fy="lead">
              <div className="fy-clamp text-[13px] leading-snug" style={{ color: "var(--text-secondary)" }}>
                {jobSaysIt && <span className="font-medium" style={{ color: "var(--text-muted)" }}>{actorLabel(i)}: </span>}
                {lead}
              </div>
            </div>
          )}

          </button>
          {artifact && !isOpen && (
            <button type="button" className="dt-report-artifact" aria-label={`Open ${artifact.title}`} onClick={() => onOpenArtifact(artifact.id)}>
              {artifact.type === "html" ? (
                <span className="dt-report-file"><FileText size={15} aria-hidden="true" /> {artifact.title}</span>
              ) : <BriefPreview artifact={artifact} />}
            </button>
          )}

          {isOpen && <>
          <div className="dt-actions-3 mt-2.5" data-fy="review-actions">
            <Btn
              tone={canSend ? "primary" : "plain"}
              disabled={!canSend}
              title={sendDisabledReason ?? sendOption?.note}
              busy={busy === `${i.id}:send_findings`}
              data-fy="send-fixes"
              onClick={() => canSend && onAct(i, "choose", "send_findings")}
            >
              Send fixes
            </Btn>
            <Btn
              tone="quiet"
              busy={busy === `${i.id}:dismiss`}
              data-fy="dismiss-report"
              onClick={() => onAct(i, "dismiss")}
            >
              Dismiss
            </Btn>
          </div>

          <div
            className="mt-1 px-0.5 text-[11.5px] leading-snug"
            style={{ color: "var(--text-secondary)" }}
            data-fy={canSend ? "send-warning" : "send-disabled-reason"}
          >
            {sendDisabledReason ?? "Restarts the original session with its own permissions."}
          </div>

            <ReportDetails
              item={i}
              busy={busy}
              reportCaution={reportCaution}
              onAct={onAct}
              onOpenSession={onOpenSession}
              onOpenArtifact={onOpenArtifact}
            />
          </>}
        </div>
      </div>
    </article>
  );
}

function historyOutcome(i: ItemView): string {
  if (i.chosen?.id === "send_findings") return "Fixes sent";
  if (i.chosen?.id === "stop_session") return "Stopped session";
  if (i.chosen?.id === "leave") return "Left running";
  if (i.outdatedAt) return "Outdated";
  if (i.dismissedAt) return "Dismissed";
  if (i.status === "dismissed") return "Not now";
  if (i.status === "expired") return "Expired";
  if (i.status === "held") return "Left alone";
  if (i.status === "stopped") return "Stopped";
  if (i.status === "failed") return "Did not finish";
  return "Done";
}

/** Quiet 1-line expandable row for answered / dismissed / expired / left-alone proactive items inside History & done. */
export function ProactiveHistoryRow({
  item: i,
  now,
  busy,
  reportCaution,
  onAct,
  onOpenSession,
  onOpenArtifact,
}: Omit<CardSharedProps, "waitLimitMin">) {
  const [open, setOpen] = useState(false);
  const outcome = historyOutcome(i);
  const summaryNote = [
    i.outdatedAt ? "The reviewed change has moved on. The original findings are available here." : i.why ?? (i.dismissedAt ? "Dismissed from active tasks." : i.status === "dismissed" ? "You said not now." : i.status === "stopped" ? "Stopped." : ""),
    ...i.after,
  ].filter(Boolean).join(" ");

  return (
    <div className="zt-row" data-fy="history-row" data-status={i.status}>
      <button type="button" className="dt-history-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="dt-history-dot" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium" style={{ color: "var(--text-primary)" }}>
          {i.subject.title}
        </span>
        <span className="shrink-0 text-[12px]" style={{ color: "var(--text-muted)" }}>
          {outcome}
        </span>
        <span className="shrink-0 text-[12px] tabular-nums" style={{ color: "var(--text-muted)" }}>
          {shortAgo(i.dismissedAt ?? i.chosen?.at ?? i.endedAt ?? i.createdAt, now)}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} style={{ color: "var(--text-muted)" }} />
      </button>

      {open && (
        <div className="px-4 pb-3.5 text-[13px]" style={{ color: "var(--text-secondary)" }}>
          {i.report ? (
            <ReportDetails
              item={i}
              busy={busy}
              reportCaution={reportCaution}
              onAct={onAct}
              onOpenSession={onOpenSession}
              onOpenArtifact={onOpenArtifact}
            />
          ) : (
            <div className="space-y-1.5 border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
              <p className="leading-snug">{i.noticed}</p>
              {summaryNote && <p className="text-[12.5px] leading-snug" style={{ color: "var(--text-muted)" }}>{summaryNote}</p>}
              {(i.subject.type === "session" || i.job) && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[12px]" style={{ color: "var(--accent)" }}>
                  {i.subject.type === "session" && (
                    <button type="button" className="min-h-[32px] underline underline-offset-2" onClick={() => onOpenSession(i.subject.id)}>
                      Open original coding session
                    </button>
                  )}
                  {i.job && (
                    <button type="button" className="min-h-[32px] underline underline-offset-2" onClick={() => onOpenSession(i.job!.threadId)}>
                      {actorSessionLabel(i)}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
