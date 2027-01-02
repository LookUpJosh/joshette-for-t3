import { MadePage } from "./MadePage";
import React, { useEffect, useRef, useState } from "react";
import { CalendarDays, Check, Clock, FileText, Pencil, RotateCcw, X } from "lucide-react";
import { useEscape } from "../useEscape";
import type { DocumentSummary, MakeArtifact } from "../../../server/src/types";
import { api, type DocumentVersionRow } from "../api";
import { useDocDraft } from "../docDraft";
import { useKeepPlace } from "../docPlace";
import { useDocument } from "../documentText";
import { DocMarkdown } from "./DocMarkdown";
import { LostEdit, type NewDocument } from "./LostEdit";

interface Props {
  /** Which document, also when it is gone. */
  id?: string;
  /** Saves an edit whose document is gone as a new one. */
  onKeep?: (doc: NewDocument) => Promise<unknown>;
  /** The document as the app has it now. It changes when Zeus edits it. Undefined once it is gone. */
  artifact: MakeArtifact | undefined;
  /** It exists, but its text is not here yet: what to say meanwhile. */
  waiting?: string;
  listedVersion?: string;
  onClose: () => void;
  /** `base` is the version on screen. The server refuses when there is a newer one. */
  onSave: (id: string, patch: { title: string; content: string }, base: string, began?: string) => Promise<unknown>;
  onRestore: (id: string, versionId: string) => Promise<void>;
}

const ago = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const WHO = { zeus: "Zeus", user: "You", restore: "A restore" } as const;

const glass = "duet-glass flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition active:scale-95";

/**
 * A document, over the chat. The chat stays where it was underneath, so closing returns to the same place.
 * Reading is the main thing; editing and earlier versions are one tap away, and nothing is saved by accident.
 */
export const DocumentSheet: React.FC<Props> = ({ id, artifact, waiting, listedVersion, onClose, onSave, onRestore, onKeep }) => {
  const openedInSheet = React.useMemo(() => ({ current: false }), [id]);
  const [mode, setMode] = useState<"read" | "edit" | "history">("read");
  // Kept until it is saved or cancelled, also when the sheet is closed by accident.
  const [draft, setDraft] = useDocDraft(artifact?.id ?? id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [versions, setVersions] = useState<DocumentVersionRow[] | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const ours = useRef(false);
  const seen = useRef(artifact?.updatedAt);

  useKeepPlace(scroller, body, `${artifact?.title}\n${artifact?.content}`);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, []);
  useEscape(true, onClose);

  // Zeus (or another device) changed the document while it is open: the text updates, the reader keeps their line.
  const updatedAt = artifact?.updatedAt;
  useEffect(() => {
    if (!updatedAt || updatedAt === seen.current) return;
    // The text has only just loaded: nothing was updated.
    if (!seen.current) { seen.current = updatedAt; return; }
    seen.current = updatedAt;
    if (ours.current) return;
    setNotice("Updated");
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [updatedAt]);

  const count = artifact?.versionCount ?? 0;
  useEffect(() => {
    if (mode !== "history" || !artifact) return;
    let live = true;
    api.artifactVersions(artifact.id).then((r) => live && setVersions(r.versions)).catch(() => live && setError("Could not load the earlier versions."));
    return () => { live = false; };
  }, [mode, artifact?.id, count]);

  if (!artifact) {
    return (
      <Frame onClose={onClose} closeRef={closeRef} label="Document">
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center" style={{ color: "var(--text-muted)" }}>
          <FileText className="h-8 w-8" />
          {waiting || !onKeep ? <p role="status" className="text-[15px]">{waiting ?? "This document is gone."}</p> : <LostEdit id={id} onKeep={onKeep} />}
        </div>
      </Frame>
    );
  }

  const { title, content: text, base } = draft ?? { title: artifact.title, content: artifact.content, base: artifact.updatedAt };
  const changedUnderneath = mode === "edit" && base !== null && artifact.updatedAt !== base;
  const edit = (patch: { title?: string; content?: string }) => setDraft((cur) => {
    const next = { title: artifact.title, content: artifact.content, type: artifact.type, base: artifact.updatedAt, ...cur, ...patch };
    return next.title === artifact.title && next.content === artifact.content ? null : next;
  });
  const startEdit = () => {
    setError(null);
    setMode("edit");
  };
  const act = async (work: () => Promise<unknown>, done: () => void) => {
    setBusy(true);
    setError(null);
    ours.current = true;
    try {
      await work();
      done();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      // The new text arrives a moment later, and is not news to the one who just wrote it.
      window.setTimeout(() => { ours.current = false; }, 1200);
      setBusy(false);
    }
  };
  const save = () => void act(
    () => onSave(artifact.id, { title: title.trim() || artifact.title, content: text }, artifact.updatedAt, base ?? undefined),
    () => { setDraft(null); setMode("read"); },
  );
  const restore = (versionId: string) => void act(
    () => onRestore(artifact.id, versionId),
    () => { setSure(null); setMode("read"); setNotice("Restored"); window.setTimeout(() => setNotice(null), 3000); },
  );

  return (
    <Frame
      onClose={onClose}
      closeRef={closeRef}
      label={artifact.title}
      actions={mode === "edit" ? (
        <>
          <button type="button" onClick={() => { setDraft(null); setMode("read"); }} disabled={busy} className="h-10 rounded-full px-3.5 text-[14px] font-medium" style={{ color: "var(--text-secondary)" }}>Cancel</button>
          <button type="button" onClick={save} disabled={busy} className="flex h-10 items-center gap-1.5 rounded-full px-4 text-[14px] font-semibold disabled:opacity-60" style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}>
            <Check className="h-4 w-4" />{busy ? "Saving…" : "Save"}
          </button>
        </>
      ) : (
        <>
          <button type="button" onClick={() => { setError(null); setSure(null); setMode(mode === "history" ? "read" : "history"); }} className={glass} aria-label={mode === "history" ? "Back to the document" : "Earlier versions"} aria-pressed={mode === "history"} title="Earlier versions" style={{ color: mode === "history" ? "var(--accent)" : "var(--text-primary)" }}>
            <Clock className="h-[19px] w-[19px]" strokeWidth={1.9} />
          </button>
          <button type="button" onClick={startEdit} className={glass} aria-label="Edit" title="Edit" style={{ color: "var(--text-primary)" }}>
            <Pencil className="h-[18px] w-[18px]" strokeWidth={1.9} />
          </button>
        </>
      )}
    >
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2 sm:px-10" style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 56px)" }}>
        <div className="mx-auto max-w-[40rem]">
          {mode === "edit" ? (
            <input
              value={title}
              readOnly={busy}
              onChange={(e) => edit({ title: e.target.value })}
              aria-label="Title"
              className="duet-doc-title w-full bg-transparent outline-none"
              style={{ color: "var(--text-primary)" }}
            />
          ) : (
            <h1 className="duet-doc-title" style={{ color: "var(--text-primary)" }}>{artifact.title}</h1>
          )}
          <div className="mb-6 mt-3 flex flex-wrap items-center gap-2 text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
            <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1" style={{ background: "var(--bg-subtle)" }}>
              <CalendarDays className="h-3.5 w-3.5" />{new Date(artifact.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
            </span>
            <span className="rounded-full px-2.5 py-1 capitalize" style={{ background: "var(--bg-subtle)" }}>{artifact.type}</span>
            {notice && <span role="status" className="rounded-full px-2.5 py-1 font-medium" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>{notice}</span>}
          </div>

          {error && <p role="alert" className="mb-4 rounded-xl px-3.5 py-2.5 text-[13.5px]" style={{ background: "var(--bg-subtle)", color: "var(--err)" }}>{error}</p>}

          {mode === "read" && draft && (
            <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13.5px]" style={{ background: "var(--accent-soft)", color: "var(--text-primary)" }}>
              <span className="min-w-0 flex-1">You have changes here that are not saved.</span>
              <button type="button" className="font-semibold underline" onClick={startEdit}>Keep editing</button>
              <button type="button" className="font-semibold underline" onClick={() => setDraft(null)}>Drop them</button>
            </div>
          )}

          {mode === "edit" ? (
            <>
              {changedUnderneath && (
                <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-[13.5px]" style={{ background: "var(--accent-soft)", color: "var(--text-primary)" }}>
                  <span>This changed while you were editing. Saving replaces it, and the changed text stays in the earlier versions.</span>
                  <button type="button" className="shrink-0 font-semibold underline" onClick={() => setDraft(null)}>Use the new text</button>
                </div>
              )}
              <textarea
                value={text}
                readOnly={busy}
                onChange={(e) => edit({ content: e.target.value })}
                aria-label="Document text"
                className="duet-doc-edit rounded-2xl border p-4 outline-none"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
              />
            </>
          ) : mode === "history" ? (
            <History
              versions={versions}
              sure={sure}
              busy={busy}
              onAsk={setSure}
              onRestore={restore}
            />
          ) : artifact.type === "html" ? (
            <MadePage key={artifact.id} openedInSheet={openedInSheet}
              current={!listedVersion || artifact.updatedAt === listedVersion}
              title={artifact.title}
              srcDoc={artifact.content}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              className="h-[70vh] w-full rounded-2xl border-0 bg-white"
            />
          ) : (
            <div ref={body} className="duet-prose duet-doc-body" style={{ color: "var(--text-primary)" }}>
              <DocMarkdown text={artifact.content} />
            </div>
          )}
        </div>
      </div>
    </Frame>
  );
};

/** The sheet for a document the state lists. Its text comes when it is opened. */
export const ListedDocumentSheet: React.FC<Omit<Props, "artifact" | "waiting"> & { listed: DocumentSummary | undefined }> = ({ listed, ...rest }) => {
  const { doc, problem } = useDocument(listed);
  return <DocumentSheet {...rest} listedVersion={listed?.updatedAt}
    artifact={doc ?? undefined} waiting={listed && (problem ?? "Loading…")} />;
};

/** The sheet itself: dimmed chat behind it, rounded top corners, a close button at the top left. */
const Frame: React.FC<{
  children: React.ReactNode;
  actions?: React.ReactNode;
  onClose: () => void;
  closeRef: React.RefObject<HTMLButtonElement | null>;
  label: string;
}> = ({ children, actions, onClose, closeRef, label }) => (
  <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={label}>
    <div className="duet-doc-backdrop absolute inset-0" style={{ background: "rgba(20, 12, 30, 0.42)" }} onClick={onClose} />
    <div
      className="duet-doc-sheet absolute inset-x-0 bottom-0 flex flex-col overflow-hidden shadow-2xl"
      style={{ top: "calc(var(--bar-top) + 10px)", borderRadius: "28px 28px 0 0", background: "var(--bg-canvas)", color: "var(--text-primary)" }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-3.5">
        <button ref={closeRef} type="button" onClick={onClose} className={glass} aria-label="Close document" title="Close" style={{ color: "var(--text-primary)" }}>
          <X className="h-[20px] w-[20px]" strokeWidth={2} />
        </button>
        <div className="flex items-center gap-2">{actions}</div>
      </div>
      {children}
    </div>
  </div>
);

const History: React.FC<{
  versions: DocumentVersionRow[] | null;
  sure: string | null;
  busy: boolean;
  onAsk: (id: string | null) => void;
  onRestore: (id: string) => void;
}> = ({ versions, sure, busy, onAsk, onRestore }) => (
  <section aria-label="Earlier versions">
    <h2 className="mb-1 text-[15px] font-semibold">Earlier versions</h2>
    <p className="mb-4 text-[13px]" style={{ color: "var(--text-muted)" }}>Every change keeps the text it replaced. Putting one back keeps today's text here too.</p>
    {versions === null ? (
      <p className="text-[13.5px]" style={{ color: "var(--text-muted)" }}>Loading…</p>
    ) : versions.length === 0 ? (
      <p className="text-[13.5px]" style={{ color: "var(--text-muted)" }}>No changes yet. The first one will be kept here.</p>
    ) : (
      <ul className="flex flex-col gap-2.5">
        {versions.map((v) => (
          <li key={v.id} className="rounded-2xl border p-3.5" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
            <div className="flex items-center justify-between gap-3 text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
              <span>{ago(v.at)} · replaced by {WHO[v.by]}</span>
              <span>{v.chars.toLocaleString()} characters</span>
            </div>
            <p className="mt-1.5 line-clamp-2 text-[14px]" style={{ color: "var(--text-primary)" }}>{v.title}{v.preview ? ` — ${v.preview}` : ""}</p>
            {sure === v.id ? (
              <div className="mt-3 flex items-center gap-2">
                <button type="button" disabled={busy} onClick={() => onRestore(v.id)} className="flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-semibold disabled:opacity-60" style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}>
                  <RotateCcw className="h-3.5 w-3.5" />{busy ? "Restoring…" : "Put this back"}
                </button>
                <button type="button" disabled={busy} onClick={() => onAsk(null)} className="h-9 rounded-full px-3 text-[13.5px] font-medium" style={{ color: "var(--text-secondary)" }}>Keep what is here</button>
              </div>
            ) : (
              <button type="button" onClick={() => onAsk(v.id)} className="mt-2.5 flex h-9 items-center gap-1.5 rounded-full px-3 text-[13.5px] font-medium" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
                <RotateCcw className="h-3.5 w-3.5" />Restore
              </button>
            )}
          </li>
        ))}
      </ul>
    )}
  </section>
);
