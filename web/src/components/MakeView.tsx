import { MadePage } from "./MadePage";
import React, { useEffect, useRef, useState } from "react";
import { draftKeys, unless, useField } from "../drafts";
import { BriefPreview } from "./BriefPreview";
import { PagePicture } from "./PagePicture";
import { MakeComposer } from "./MakeComposer";
import { AskFirst } from "./AskFirst";
import { useDocDraft } from "../docDraft";
import { useDocument } from "../documentText";
import { LostEdit } from "./LostEdit";
import { useCopy } from "../useCopy";
import ReactMarkdown from "react-markdown";
import { tableComponents } from "./MarkdownTable";
import remarkGfm from "remark-gfm";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  Eye,
  LayoutGrid,
  List,
  Search,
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
  onBack: () => void;
  onCreate: (payload: {
    /** Left out when Zeus is to name it. */
    title?: string;
    type: MakeArtifactType;
    content?: string;
    generatePrompt?: string;
  }) => Promise<MakeArtifact>;
  /** Gives the saved document. `base` is the version on screen; the server refuses when there is a newer one. */
  onUpdate: (id: string, patch: Partial<MakeArtifact>, base?: string, began?: string) => Promise<MakeArtifact>;
  onDelete: (id: string) => Promise<void>;
}

const formats: Record<MakeArtifactType, string> = {
  doc: "Document", brief: "Brief", plan: "Plan", digest: "Digest", dashboard: "Dashboard", html: "Web page",
};

const starterTemplates = [
  { title: "Daily priorities", description: "A checklist from your open tasks.", type: "doc", prompt: "Make a checklist of today's open tasks. Put urgent work first and include deadlines when known." },
  { title: "Session roundup", description: "Decisions, blockers, and next steps.", type: "digest", prompt: "Summarize recent workspace sessions. Group decisions, blockers, and next steps by project." },
  { title: "Project dashboard", description: "A web page for tracking milestones.", type: "html", prompt: "Build a responsive project dashboard with milestones, owners, and blockers. Use workspace context where available." },
] as const;

function ArtifactThumbnail({ artifact }: { artifact: DocumentSummary }) {
  return artifact.type === "html" ? <PagePicture artifact={artifact} /> : <BriefPreview artifact={artifact} />;
}

export const MakeView: React.FC<Props> = ({
  artifacts,
  selectedId,
  onSelect,
  onBack,
  onCreate,
  onUpdate,
  onDelete,
}) => {
  // One that was deleted elsewhere is not swapped for another under the user's hands.
  const picked = artifacts.find((artifact) => artifact.id === selectedId) ?? null;
  const recent = [...artifacts].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const today = new Date().toDateString();
  const changedToday = recent.filter((artifact) => new Date(artifact.updatedAt).toDateString() === today);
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
  const newButton = useRef<HTMLButtonElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useField<string>("/api/artifacts", "title", "");
  const [newType, setNewType] = useField<MakeArtifactType>("/api/artifacts", "type", "doc");
  const [newPrompt, setNewPrompt] = useField<string>("/api/artifacts", "prompt", "");
  const [busy, setBusy] = useState(false);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<MakeArtifactType | "all">("all");
  const [sort, setSort] = useState<"recent" | "title">("recent");
  const [grid, setGrid] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [quickOpen, setQuickOpen] = useState(true);
  const [quickPrompt, setQuickPrompt] = useField<string>("/api/artifacts", "quickPrompt", "");
  const [quickType, setQuickType] = useState<MakeArtifactType>("html");
  const term = query.trim().toLowerCase();
  const filtered = recent.filter((item) =>
    (filter === "all" || item.type === filter) &&
    (!term || [item.title, item.summary].some((value) => value?.toLowerCase().includes(term))),
  );
  if (sort === "title") filtered.sort((a, b) => a.title.localeCompare(b.title));
  const visible = showAll || term ? filtered : filtered.slice(0, 6);

  useEffect(() => {
    setProblem(null);
  }, [picked?.id]);

  useEffect(() => {
    if (creatingOpen) titleInput.current?.focus();
  }, [creatingOpen]);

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
    if (busy || !newTitle.trim()) return;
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

  const generateQuick = async () => {
    const prompt = quickPrompt.trim();
    if (busy || !prompt) return;
    setBusy(true);
    await attempt("Not made.", async () => {
      await onCreate({ type: quickType, generatePrompt: prompt });
      setQuickPrompt(unless(quickPrompt, ""));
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
    <div className="make-workspace flex h-full min-w-0 flex-1 overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Artifact List Column */}
      <div
        className={`${selectedId ? "hidden lg:flex" : "flex"} w-full shrink-0 flex-col border-r bg-[var(--bg-canvas)] ${selectedId ? "lg:w-80 lg:bg-[var(--bg-subtle)]" : ""}`}
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div
          className="make-header"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <h1 className="make-title font-serif-duet">Make</h1>
          </div>
          <button
            ref={newButton}
            onClick={() => setCreatingOpen((v) => !v)}
            className="make-new"
            aria-expanded={creatingOpen}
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
              ref={titleInput}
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
              <option value="dashboard">Dashboard (Markdown)</option>
              <option value="html">Web page (HTML)</option>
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

        <div className="make-scroll flex-1 overflow-y-auto" style={{ paddingBottom: "calc(var(--nav-bottom) + var(--nav-space))" }}>
          {draftKeys("doc:").filter((id) => id !== "none" && id !== selectedId && !artifacts.some((a) => a.id === id)).map((id) => (
            <div key={id} className="rounded-xl border p-3" style={{ borderColor: "var(--border-subtle)" }}><LostEdit id={id} brief onKeep={onCreate} /></div>
          ))}
          {!selectedId && quickOpen && (
            <MakeComposer formats={formats} prompt={quickPrompt} onPrompt={setQuickPrompt} type={quickType} onType={setQuickType}
              busy={busy} problem={creatingOpen ? null : problem} onMake={() => void generateQuick()} onHide={() => { setQuickOpen(false); newButton.current?.focus(); }} onNeedsRoom={() => setCreatingOpen(false)} />
          )}
          {changedToday.length > 0 && (
            <section className="make-section mx-auto max-w-4xl" aria-labelledby="make-today">
              <h2 id="make-today" className="make-section-title">Changed today <span className="ml-1 font-normal text-[var(--text-muted)]">{changedToday.length}</span></h2>
              <div className="make-carousel">
                {changedToday.map((artifact) => (
                  <button key={artifact.id} type="button" onClick={() => onSelect(artifact.id)}
                    className="make-feature" data-type={artifact.type}>
                    <ArtifactThumbnail artifact={artifact} />
                    {artifact.type === "html" && <div className="make-card-title">{artifact.title}</div>}
                    <div className="make-card-type">{formats[artifact.type]}</div>
                  </button>
                ))}
              </div>
            </section>
          )}
          <section className="mx-auto max-w-4xl" aria-labelledby="make-recent">
            <div className="make-library-tools">
              <h2 id="make-recent" className="make-section-title mr-auto">Library</h2>
              <label className="make-filter-wrap">
                <select aria-label="Sort artifacts" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="make-filter">
                <option value="recent">Recent</option><option value="title">Title A-Z</option>
              </select>
                <ChevronDown size={13} aria-hidden="true" />
              </label>
              <label className="make-filter-wrap">
                <select aria-label="Filter by type" value={filter} onChange={(e) => { setFilter(e.target.value as typeof filter); setShowAll(false); }} className="make-filter">
                <option value="all">All types</option>
                {Object.entries(formats).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
              </select>
                <ChevronDown size={13} aria-hidden="true" />
              </label>
              <button type="button" aria-label={grid ? "Show list" : "Show grid"} onClick={() => setGrid(!grid)} className="make-icon-button text-[var(--accent)]">
                {grid ? <List size={18} /> : <LayoutGrid size={18} />}
              </button>
              <label className="make-search">
                <Search size={15} aria-hidden="true" />
                <input type="search" aria-label="Search artifacts" placeholder="Search Make" value={query} onChange={(e) => setQuery(e.target.value)} className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)]" />
              </label>
            </div>
            {visible.length === 0 && <p className="px-2 py-3 text-sm text-[var(--text-muted)]">{artifacts.length ? "No matching artifacts." : "No documents yet."}</p>}
            <div className={grid ? "grid grid-cols-2 gap-2 sm:grid-cols-3" : "space-y-1"}>
              {visible.map((art) => (
                <div key={art.id} className={`make-library-item ${picked?.id === art.id ? "bg-[var(--bg-surface)]" : ""}`}>
                  <button type="button" onClick={() => { setMode("preview"); onSelect(art.id); }}
                    className={`flex min-w-0 flex-1 gap-3 p-2.5 text-left ${grid ? "flex-col" : "items-center"}`}>
                    <div className={grid ? "w-full" : "w-32 shrink-0"}>
                      {grid || art.type === "html" ? <ArtifactThumbnail artifact={art} /> : <BriefPreview artifact={art} compact />}
                    </div>
                    <div className="min-w-0">
                      <div className="make-row-title">{art.title}</div>
                      <div className="text-xs text-[var(--text-muted)]">{formats[art.type]} {"\u00b7"} {new Date(art.updatedAt).toLocaleDateString()}</div>
                    </div>
                  </button>
                  <button type="button" aria-label={`${art.pinnedToSidebar ? "Unpin" : "Pin"} ${art.title}`}
                    title={art.pinnedToSidebar ? "Unpin from sidebar" : "Pin to sidebar"} className="shrink-0 p-2 text-[var(--accent)]"
                    onClick={() => void attempt("Not changed.", () => onUpdate(art.id, { pinnedToSidebar: !art.pinnedToSidebar }))}>
                    {art.pinnedToSidebar ? <PinOff size={15} /> : <Pin size={15} />}
                  </button>
                </div>
              ))}
            </div>
            {!selectedId && !creatingOpen && !quickOpen && problem && <p role="alert" className="px-2 py-2 text-sm text-[var(--err)]">{problem}</p>}
            {visible.length < filtered.length && <button type="button" className="px-2 py-3 text-sm text-[var(--accent)]" onClick={() => setShowAll(true)}>See all {filtered.length}</button>}
          </section>
          {!selectedId && (
            <section className="mx-auto max-w-4xl px-2 pt-5" aria-labelledby="make-templates">
              <h2 id="make-templates" className="mb-3 text-sm font-semibold">Templates</h2>
              <div className="grid gap-2 sm:grid-cols-3">
                {starterTemplates.map((template) => (
                  <button type="button" key={template.title}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-left hover:border-[var(--accent)]"
                    onClick={() => {
                      if (newTitle.trim() || newPrompt.trim()) {
                        setProblem("You have a creation draft. Finish it or clear its fields before loading a template.");
                      } else {
                        setNewTitle(template.title);
                        setNewType(template.type);
                        setNewPrompt(template.prompt);
                        setProblem(null);
                      }
                      setCreatingOpen(true);
                    }}>
                    <span className="mb-1 flex items-center justify-between gap-2 text-sm font-semibold">{template.title}<Plus size={15} className="shrink-0 text-[var(--accent)]" /></span>
                    <span className="text-xs text-[var(--text-muted)]">{template.description}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Main Editor / Preview */}
      {active ? (
        <div className={`${selectedId ? "flex" : "hidden lg:flex"} min-w-0 flex-1 flex-col`} style={{ paddingBottom: "calc(var(--nav-space) + min(var(--nav-bottom), var(--nav-space)))" }}>
          <header
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-6 py-3"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <button type="button" onClick={onBack} aria-label="Back to Make" className="rounded-lg p-2 lg:hidden">
              <ArrowLeft className="h-5 w-5" />
            </button>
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
            <MadePage key={active.id} current={!!draft || active.updatedAt === picked?.updatedAt}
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
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center" style={{ color: "var(--text-muted)" }}><button type="button" onClick={onBack} className="mb-4 text-sm underline">Back to Make</button><LostEdit key={selectedId} id={selectedId} onKeep={onCreate} /></div>
      ) : null}
    </div>
  );
};
