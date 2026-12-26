import React, { useEffect, useState } from "react";
import { draftKeys, unless, useField } from "../drafts";
import { AskFirst } from "./AskFirst";
import { useDocDraft } from "../docDraft";
import { useDocument } from "../documentText";
import { LostEdit } from "./LostEdit";
import { useCopy } from "../useCopy";
import ReactMarkdown from "react-markdown";
import { tableComponents } from "./MarkdownTable";
import remarkGfm from "remark-gfm";
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileText,
  Layers,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { DocumentSummary, MakeArtifact, MakeArtifactType } from "../../../server/src/types";

interface Props {
  artifacts: DocumentSummary[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onCreate: (payload: {
    title: string;
    type: MakeArtifactType;
    content?: string;
    generatePrompt?: string;
  }) => Promise<MakeArtifact>;
  /** Gives the saved document. `base` is the version on screen; the server refuses when there is a newer one. */
  onUpdate: (id: string, patch: Partial<MakeArtifact>, base?: string, began?: string) => Promise<MakeArtifact>;
  onDelete: (id: string) => Promise<void>;
}

export const MakeView: React.FC<Props> = ({
  artifacts,
  selectedId,
  onSelect,
  onCreate,
  onUpdate,
  onDelete,
}) => {
  // One that was deleted elsewhere is not swapped for another under the user's hands.
  const picked = (selectedId ? artifacts.find((a) => a.id === selectedId) : artifacts[0]) ?? null;
  const { doc: active, problem: notHere } = useDocument(picked);
  const [mode, setMode] = useState<"preview" | "edit">("preview");
  // Without an unsaved edit the document shows as it is now, also when Zeus has just changed it.
  const [draft, setDraft] = useDocDraft(picked?.id);
  const draftTitle = draft?.title ?? active?.title ?? "";
  const draftContent = draft?.content ?? active?.content ?? "";
  const changedUnderneath = Boolean(draft?.base && active && draft.base !== active.updatedAt);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, copy] = useCopy();
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [dropping, setDropping] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useField<string>("/api/artifacts", "title", "");
  const [newType, setNewType] = useField<MakeArtifactType>("/api/artifacts", "type", "doc");
  const [newPrompt, setNewPrompt] = useField<string>("/api/artifacts", "prompt", "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setProblem(null);
  }, [picked?.id]);

  const edit = (patch: { title?: string; content?: string }) => {
    if (!active) return;
    // From here on it is this document, also when another one becomes the newest.
    if (!selectedId) onSelect(active.id);
    setDraft((cur) => {
      const next = { title: active.title, content: active.content, type: active.type, base: active.updatedAt, ...cur, ...patch };
      return next.title === active.title && next.content === active.content ? null : next;
    });
  };
  /** Shows why something did not work. False when it failed. */
  const attempt = async (what: string, work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await work();
      return true;
    } catch (err) {
      setProblem(`${what} ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };
  const handleSave = async (over = false) => {
    if (!active || !draft || (changedUnderneath && !over)) return;
    const { title, content } = draft;
    await attempt("Not saved. Your text is still here.", async () => {
      const saved = await onUpdate(active.id, { title: title.trim() || active.title, content }, active.updatedAt, draft.base ?? undefined);
      // What was typed meanwhile goes on from the version just saved.
      setDraft((cur) => (!cur || (cur.title === title && cur.content === content) ? null : { ...cur, base: saved.updatedAt }));
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setBusy(true);
    await attempt("Not made.", async () => {
      await onCreate({
        title: newTitle.trim(),
        type: newType,
        generatePrompt: newPrompt.trim() || undefined,
      });
      setNewTitle(unless(newTitle, ""));
      setNewPrompt(unless(newPrompt, ""));
      setNewType(unless(newType, "doc"));
      setCreatingOpen(false);
    });
    setBusy(false);
  };

  const handleExport = () => {
    if (!active) return;
    const ext = active.type === "html" ? "html" : "md";
    const blob = new Blob([draftContent], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${active.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Artifact List Column */}
      <div
        className={`${selectedId ? "hidden lg:flex" : "flex"} w-full shrink-0 flex-col border-r bg-[var(--bg-canvas)] lg:w-72 lg:bg-[var(--bg-subtle)]`}
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div
          className="flex items-center justify-between border-b px-4 py-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <h1 className="font-serif-duet text-lg font-semibold">Documents</h1>
          </div>
          <button
            onClick={() => setCreatingOpen((v) => !v)}
            className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-white"
            style={{ background: "var(--accent)" }}
          >
            <Plus className="h-3.5 w-3.5" />
            New
          </button>
        </div>

        {creatingOpen && (
          <form
            onSubmit={handleCreate}
            className="space-y-2.5 border-b p-3"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
          >
            <input
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Artifact title…"
              className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
            />
            <select
              value={newType}
              onChange={(e) => setNewType(e.target.value as MakeArtifactType)}
              className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
            >
              <option value="doc">Living Doc (Markdown)</option>
              <option value="brief">Executive Brief</option>
              <option value="plan">Architecture Plan</option>
              <option value="digest">Session Digest</option>
              <option value="html">Interactive HTML Dashboard</option>
            </select>
            <textarea
              rows={2}
              value={newPrompt}
              onChange={(e) => setNewPrompt(e.target.value)}
              placeholder="Optional: ask Zeus to write this from your sessions…"
              className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setCreatingOpen(false)}
                className="rounded px-2 py-1 text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
                style={{ background: "var(--accent)" }}
              >
                {newPrompt.trim() && <Sparkles className="h-3 w-3" />}
                {busy ? "Building…" : newPrompt.trim() ? "Generate" : "Create"}
              </button>
            </div>
            {problem && <p role="alert" className="text-xs" style={{ color: "var(--err)" }}>{problem}</p>}
          </form>
        )}

        <div className="flex-1 space-y-1 overflow-y-auto p-2.5" style={{ paddingBottom: "calc(var(--nav-bottom) + var(--nav-space))" }}>
          {draftKeys("doc:").filter((id) => id !== "none" && id !== selectedId && !artifacts.some((a) => a.id === id)).map((id) => (
            <div key={id} className="rounded-xl border p-3" style={{ borderColor: "var(--border-subtle)" }}><LostEdit id={id} brief onKeep={onCreate} /></div>
          ))}
          {artifacts.map((art) => {
            const isSel = picked?.id === art.id;
            return (
              <button
                key={art.id}
                onClick={() => onSelect(art.id)}
                className="w-full rounded-xl border p-3 text-left transition"
                style={{
                  background: isSel ? "var(--bg-surface)" : "transparent",
                  borderColor: isSel ? "var(--border-strong)" : "transparent",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold">{art.title}</span>
                  {art.pinnedToSidebar && (
                    <Pin className="h-3 w-3 shrink-0" style={{ color: "var(--accent)" }} />
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                  <span className="uppercase">{art.type}</span>
                  <span>·</span>
                  <span>{new Date(art.updatedAt).toLocaleDateString()}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Editor / Preview */}
      {active ? (
        <div className={`${selectedId ? "flex" : "hidden lg:flex"} min-w-0 flex-1 flex-col`} style={{ paddingBottom: "calc(var(--nav-space) + min(var(--nav-bottom), var(--nav-space)))" }}>
          <header
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-6 py-3"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <input
              value={draftTitle}
              onChange={(e) => edit({ title: e.target.value })}
              aria-label="Title"
              onBlur={() => void handleSave()}
              className="font-serif-duet min-w-[10rem] flex-1 bg-transparent text-lg font-semibold outline-none"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                className="flex rounded-lg border p-0.5"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
              >
                <button
                  onClick={() => setMode("preview")}
                  className="flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium"
                  style={{
                    background: mode === "preview" ? "var(--bg-surface)" : "transparent",
                    color: mode === "preview" ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  <Eye className="h-3.5 w-3.5" />
                  Preview
                </button>
                <button
                  onClick={() => setMode("edit")}
                  className="flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium"
                  style={{
                    background: mode === "edit" ? "var(--bg-surface)" : "transparent",
                    color: mode === "edit" ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  Edit
                </button>
              </div>

              <button
                onClick={() => void attempt("Not changed.", () => onUpdate(active.id, { pinnedToSidebar: !active.pinnedToSidebar }))}
                className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-80"
                style={{
                  borderColor: active.pinnedToSidebar ? "var(--accent)" : "var(--border-subtle)",
                  background: active.pinnedToSidebar ? "var(--accent-soft)" : "var(--bg-surface)",
                  color: active.pinnedToSidebar ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                {active.pinnedToSidebar ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                {active.pinnedToSidebar ? "Pinned" : "Pin"}
              </button>

              <button
                onClick={() => void copy(draftContent)}
                className="rounded-lg border p-1.5 transition hover:opacity-80"
                style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                title={copied || "Copy contents"}
                aria-label={copied || "Copy contents"}
              >
                {copied === "Copied" ? <Check className="h-3.5 w-3.5" style={{ color: "var(--ok)" }} /> : <Copy className="h-3.5 w-3.5" />}
              </button>
              <button
                onClick={handleExport}
                className="rounded-lg border p-1.5 transition hover:opacity-80"
                style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                title="Download file"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setDropping(active.id)}
                className="rounded-lg border p-1.5 transition hover:opacity-80"
                style={{ borderColor: "var(--border-subtle)", color: "var(--err)" }}
                title="Delete artifact"
                aria-label="Delete artifact"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </header>

          {dropping === active.id && (
            <div className="px-6 pt-3">
              <AskFirst label={`Delete ${active.title}?`} ask="Delete this document and its earlier versions?" onKeep={() => setDropping(null)}
                onYes={async () => { await onDelete(active.id); setDraft(null); }} />
            </div>
          )}
          {copied && copied !== "Copied" && <p role="alert" className="px-6 pt-3 text-[13px]" style={{ color: "var(--err)" }}>{copied}</p>}
          {problem && !creatingOpen && <p role="alert" className="px-6 pt-3 text-[13px]" style={{ color: "var(--err)" }}>{problem}</p>}
          {changedUnderneath && (
            <div role="alert" className="mx-6 mt-3 flex flex-wrap items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13px]" style={{ background: "var(--accent-soft)", color: "var(--text-primary)" }}>
              <span className="min-w-0 flex-1">This changed while you were editing, so your text is not saved yet.</span>
              <button type="button" className="font-semibold underline" onClick={() => void handleSave(true)}>Save mine</button>
              <button type="button" className="font-semibold underline" onClick={() => setDraft(null)}>Use the new text</button>
            </div>
          )}

          {mode === "edit" ? (
            <div className="flex flex-1 flex-col p-6">
              <textarea
                value={draftContent}
                onChange={(e) => edit({ content: e.target.value })}
                aria-label="Document text"
                onBlur={() => void handleSave()}
                className="font-mono-duet h-full w-full flex-1 resize-none rounded-xl border p-4 text-xs leading-relaxed outline-none"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          ) : active.type === "html" ? (
            <iframe
              title={active.title}
              srcDoc={draftContent}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              className="h-full w-full flex-1 border-0 bg-white"
            />
          ) : (
            <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">
              <article
                className="duet-prose mx-auto max-w-3xl rounded-2xl border p-8 shadow-xs"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
              >
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={tableComponents}>{draftContent}</ReactMarkdown>
              </article>
            </div>
          )}
        </div>
      ) : picked ? (
        <div role="status" className={`${selectedId ? "flex" : "hidden lg:flex"} flex-1 items-center justify-center p-8 text-center text-[13px]`} style={{ color: "var(--text-muted)" }}>{notHere ?? "Loading…"}</div>
      ) : selectedId ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center" style={{ color: "var(--text-muted)" }}><LostEdit key={selectedId} id={selectedId} onKeep={onCreate} /></div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <FileText className="mb-3 h-8 w-8" style={{ color: "var(--text-muted)" }} />
          <div className="font-serif-duet text-lg font-semibold">No artifacts yet</div>
          <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
            Write a brief, a plan or a dashboard, or ask Zeus to write one for you.
          </p>
        </div>
      )}
    </div>
  );
};
