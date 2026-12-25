import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileText, Hash, Layers, Search, Terminal, X } from "lucide-react";
import type { ChatHit } from "../../../server/src/store/history";
import type { DuetWorkspaceSnapshot, T3Thread } from "../../../server/src/types";
import { api } from "../api";
import { markWords, whenSaid } from "../searchText";
import { useEscape } from "../useEscape";

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  /** Sessions the sidebar would list, so Zeus's own threads never show. */
  sessions: T3Thread[];
  onClose: () => void;
  onShowMessage: (hit: ChatHit) => void;
  onOpenChannel: (channelId: string) => void;
  onOpenSession: (threadId: string) => void;
  onOpenDocument: (artifactId: string) => void;
}

const TYPING_MS = 180;
const MOST_PLACES = 5;

/** Finds anything said in any chat, and opens channels, sessions and documents by name. */
export const SearchSheet: React.FC<Props> = ({ snapshot, sessions, onClose, onShowMessage, onOpenChannel, onOpenSession, onOpenDocument }) => {
  const [query, setQuery] = useState("");
  /** The results and the words they are for. */
  const [found, setFound] = useState<{ q: string; hits: ChatHit[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const box = useRef<HTMLInputElement>(null);
  const q = query.trim();
  useEscape(true, onClose);

  // In the tap itself, or the iPhone does not bring up the keyboard.
  useLayoutEffect(() => { box.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    setFailed(false);
    if (!q) { setFound(null); return; }
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      api.search(q, stop.signal).then(({ hits }) => setFound({ q, hits }), () => { if (!stop.signal.aborted) setFailed(true); });
    }, TYPING_MS);
    return () => { window.clearTimeout(timer); stop.abort(); };
  }, [q, again]);

  const places = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const named = (name: string) => words.every((w) => name.toLowerCase().includes(w));
    return [
      ...snapshot.channels.filter((c) => named(c.name)).map((c) => ({ key: c.id, name: c.name, kind: "Channel", icon: c.id === "everything" ? Layers : Hash, open: () => onOpenChannel(c.id) })),
      ...sessions.filter((s) => named(s.title)).map((s) => ({ key: s.threadId, name: s.title, kind: ["Session", s.computer].filter(Boolean).join(" · "), icon: Terminal, open: () => onOpenSession(s.threadId) })),
      ...snapshot.artifacts.filter((a) => named(a.title)).map((a) => ({ key: a.id, name: a.title, kind: "Document", icon: FileText, open: () => onOpenDocument(a.id) })),
    ].slice(0, MOST_PLACES);
  }, [q, snapshot.channels, snapshot.artifacts, sessions, onOpenChannel, onOpenSession, onOpenDocument]);

  const hits = found?.hits ?? [];
  const channelName = (id: string) => (id === "everything" ? null : snapshot.channels.find((c) => c.id === id)?.name ?? null);
  const nothing = found?.q === q && !hits.length && !places.length;

  return (
    <div role="dialog" aria-modal="true" aria-label="Search" data-controls
      className="fixed top-0 left-0 z-50 flex h-[var(--app-height,var(--screen-height))] w-screen flex-col"
      style={{ background: "var(--bg-canvas)", color: "var(--text-primary)", paddingTop: "calc(var(--bar-top) + 6px)" }}>
      <form role="search" className="mx-auto flex w-full max-w-2xl shrink-0 items-center gap-2 px-4 pb-3"
        onSubmit={(e) => { e.preventDefault(); box.current?.blur(); }}>
        <div className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-full px-4" style={{ background: "var(--bg-subtle)" }}>
          <Search className="h-[18px] w-[18px] shrink-0" style={{ color: "var(--text-muted)" }} />
          <input ref={box} type="search" value={query} onChange={(e) => setQuery(e.target.value)} enterKeyHint="search" autoComplete="off" autoCorrect="off"
            placeholder="Search your chats" aria-label="Search your chats"
            className="duet-search-box min-w-0 flex-1 bg-transparent text-[16px] outline-none" />
          {query && (
            <button type="button" aria-label="Clear" className="-mr-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
              style={{ color: "var(--text-muted)" }} onClick={() => { setQuery(""); box.current?.focus(); }}>
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button type="button" onClick={onClose} className="h-12 shrink-0 px-1.5 text-[15px] font-medium" style={{ color: "var(--accent)" }}>Cancel</button>
      </form>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 24px)" }}
        // Putting the keyboard away shows more results, as in Messages.
        onTouchMove={() => { if (document.activeElement === box.current) box.current?.blur(); }}>
        <div className="mx-auto max-w-2xl">
          {!q && <p className="px-2 pt-6 text-center text-[14px]" style={{ color: "var(--text-muted)" }}>Everything you and Zeus have said, on calls too.</p>}
          {places.length > 0 && (
            <div className="mb-2">
              {places.map(({ key, name, kind, icon: Icon, open }) => (
                <button key={key} type="button" onClick={open} className="duet-hover-subtle flex min-h-12 w-full items-center gap-3 rounded-2xl px-2 py-1.5 text-left">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}><Icon className="h-[17px] w-[17px]" /></span>
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{name}</span>
                  <span className="max-w-[50%] shrink-0 truncate text-[12px]" style={{ color: "var(--text-muted)" }}>{kind}</span>
                </button>
              ))}
            </div>
          )}
          <p role="status" className={nothing || failed ? "px-2 pt-6 text-center text-[14px]" : "sr-only"} style={{ color: "var(--text-muted)" }}>
            {failed ? <>Zeus can't be reached. <button type="button" className="underline" onClick={() => setAgain((n) => n + 1)}>Try again</button></>
              : nothing ? `Nothing found for “${q}”.` : found ? `${hits.length} messages` : ""}
          </p>
          {hits.map((hit) => {
            const channel = channelName(hit.channelId);
            return (
              <button key={hit.id} type="button" onClick={() => onShowMessage(hit)} data-hit={hit.id}
                className="duet-hover-subtle block w-full rounded-2xl px-2 py-3 text-left">
                <span className="flex items-baseline gap-2 text-[13px]">
                  <span className="font-semibold">{hit.role === "user" ? "You" : "Zeus"}</span>
                  <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text-muted)" }}>{[channel && `#${channel}`, hit.source === "voice" && "on a call"].filter(Boolean).join(" · ")}</span>
                  <time dateTime={hit.createdAt} className="shrink-0" style={{ color: "var(--text-muted)" }}>{whenSaid(hit.createdAt)}</time>
                </span>
                <span className="mt-0.5 line-clamp-3 text-[14.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>
                  {markWords(hit.excerpt, found!.q).map((part, i) => part.hit
                    ? <mark key={i} className="rounded-[3px] font-semibold" style={{ background: "var(--accent-soft)", color: "var(--text-primary)" }}>{part.text}</mark>
                    : part.text)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
