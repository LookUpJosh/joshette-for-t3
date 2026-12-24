import React, { createContext, useContext, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { liveComponents, tableComponents } from "./MarkdownTable";
import remarkGfm from "remark-gfm";
import { Check, ChevronDown, Copy, CornerDownRight, MessageCircle, Volume2, VolumeX } from "lucide-react";
import type { DuetMessage, T3Thread } from "../../../server/src/types";
import { ReactButton } from "./Reactions";
import { useSteadyWords } from "../cite";
import { splitSpoken, threadStatusLabel } from "../spokenReply";

interface Props {
  msg: DuetMessage;
  /** The newest message in the feed. */
  latest: boolean;
  thread: T3Thread | null;
  showActions: boolean;
  speaking: boolean;
  copied: boolean;
  onSpeak: () => void;
  onCopy: () => void;
  onOpenSession: (threadId: string) => void;
  onSuggest?: (text: string) => void;
  /** The reaction badges, laid over the bubble's lower corner. */
  badges: React.ReactNode;
  /** The words under them. */
  status: React.ReactNode;
  onReact: (el: HTMLElement) => void;
}

/** The chevron ends a spoken reply's paragraph. One fixed component, so no redraw replaces text the user has highlighted. */
const Chevron = createContext<React.ReactNode>(null);
const SpokenLine: Components["p"] = ({ children }) => {
  const chevron = useContext(Chevron);
  return <p>{children}{chevron && <> {chevron}</>}</p>;
};
const spokenComponents: Components = { ...tableComponents, p: SpokenLine };
const liveSpokenComponents: Components = { ...liveComponents, p: SpokenLine };

export const AssistantBubble: React.FC<Props> = ({
  msg, latest, thread, showActions, speaking, copied, onSpeak, onCopy, onOpenSession, onSuggest,
  badges, status, onReact,
}) => {
  const spoken = msg.source === "voice";
  const textRef = useRef<HTMLDivElement>(null);
  const words = useSteadyWords(textRef, { content: msg.content, detail: msg.detail, live: Boolean(msg.streaming) }, !spoken);
  const { lead, detail } = useMemo(
    () => (spoken ? splitSpoken(words) : { lead: words.content, detail: words.detail ?? "" }),
    [spoken, words.content, words.detail],
  );
  // Text that was on screen while it streamed must not fold away under the reader.
  const [open, setOpen] = useState(() => Boolean(msg.streaming) || (latest && Boolean(msg.detail)));
  const [tapped, setTapped] = useState(false);
  const components = words.live ? liveComponents : tableComponents;
  const leadComponents = !spoken ? components : words.live ? liveSpokenComponents : spokenComponents;

  const actions = !msg.streaming && showActions && (latest || tapped || speaking);

  const chevron = detail && !msg.streaming ? (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      aria-expanded={open}
      aria-label={open ? "Hide full reply" : "Show full reply"}
      className="duet-chevron"
    >
      <ChevronDown className="h-3 w-3" strokeWidth={2.4} style={{ rotate: open ? "180deg" : "0deg" }} />
    </button>
  ) : null;

  return (
    <div className="flex flex-col items-start">
      {thread && (
        <button
          type="button"
          onClick={() => onOpenSession(thread.threadId)}
          className="mb-1 flex max-w-full items-center gap-1.5 py-1 pr-3 pl-3.5 text-[13.5px]"
          style={{ color: "var(--text-secondary)" }}
          title={`Open ${thread.title}`}
        >
          <span aria-hidden className="duet-thread-hook" />
          <MessageCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          <span className="truncate">{thread.title}</span>
          <span className="shrink-0">· {threadStatusLabel(thread)}</span>
        </button>
      )}
      <div className="flex w-fit max-w-full flex-col">
      <div
        ref={textRef}
        data-cite={msg.id}
        data-cite-by="assistant"
        className={`duet-prose duet-bubble w-fit max-w-full ${spoken ? "duet-spoken" : ""}`}
        style={{ background: "var(--bg-assistant-card)" }}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest("a,button") && !window.getSelection()?.toString()) setTapped((v) => !v);
        }}
      >
        <Chevron.Provider value={chevron}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={leadComponents}>{lead}</ReactMarkdown>
        </Chevron.Provider>
        {!spoken && chevron}
        {detail && open && (
          <div className="duet-detail">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{detail}</ReactMarkdown>
          </div>
        )}
      </div>
      {badges}
      </div>
      {status}
      {!msg.streaming && (
        <div className="mt-1 flex min-h-[30px] items-center gap-1 pl-1.5">
          <ReactButton onOpen={onReact} />
          {actions && <>
          <button
            type="button"
            onClick={onSpeak}
            className="duet-hover-subtle inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-medium transition active:scale-95"
            style={{ color: speaking ? "var(--accent)" : "var(--text-muted)", background: speaking ? "var(--accent-soft)" : "transparent" }}
            title={speaking ? "Stop reading aloud" : "Listen to Zeus"}
          >
            {speaking ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            <span>{speaking ? "Stop" : "Listen"}</span>
          </button>
          <button
            type="button"
            onClick={onCopy}
            className="duet-hover-subtle inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-medium transition active:scale-95"
            style={{ color: copied ? "var(--ok)" : "var(--text-muted)" }}
            title="Copy reply"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          </>}
        </div>
      )}
      {latest && !msg.streaming && onSuggest && Boolean(msg.suggestions?.length) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {msg.suggestions!.map((s) => (
            <button key={s} type="button" onClick={() => onSuggest(s)} className="duet-suggest">
              <CornerDownRight className="h-4 w-4 shrink-0" strokeWidth={1.9} />
              <span>{s}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
