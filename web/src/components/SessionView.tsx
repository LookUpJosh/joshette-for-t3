import { capabilitiesFor, howOld, otherComputer, placeOf } from "../computers";
import { idForModel } from "../../../server/src/t3/computerIds";
import { JumpToLatest } from "./JumpToLatest";
import { DuetCardView } from "./DuetCardView";
import { QuestionForm } from "./QuestionForm";
import { canHand, HandedStatus, ZeusAnswer } from "./ZeusAnswer";
import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { liveComponents, tableComponents } from "./MarkdownTable";
import remarkGfm from "remark-gfm";
import {
  Activity,
  ArrowUp,
  Camera,
  Cpu,
  ExternalLink,
  File as FileIcon,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import type {
  DuetAttachment,
  DuetQuote,
  DuetWorkspaceSnapshot,
  T3PendingRequest,
  T3Thread,
  T3TimelineItem,
} from "../../../server/src/types";
import { api, newId } from "../api";
import { useFollowLatest } from "../followLatest";
import { useSelectScroll } from "../selectScroll";
import { returnKeyHint, sendsMessage, useGrowingBox } from "../messageBox";
import { giveBack, holdSending, keptNow, setKept, useDraft, withoutSent } from "../drafts";
import { addFiles, dropFile, pasted, readyFiles, takeFiles, useFiles } from "../files";
import { useEscape } from "../useEscape";
import { splitQuotes } from "../../../server/src/duet/quotes";
import { dropArrivedDraft, freshKey, holdQuotes, showMessage, triedBefore, useQuotes, useSteadyWords } from "../cite";
import { CiteButton, QuoteDrafts, SentQuotes } from "./Quotes";


interface OptimisticTurn {
  id: string;
  text: string;
  quotes: DuetQuote[];
  attachments: Array<{ name: string; type: "image" | "file"; previewUrl?: string }>;
  /** The newest message on screen when this was sent. Anything of the user's after it is this one. */
  after: number;
}

const lastPosition = (items: T3TimelineItem[]) => items.reduce((max, it, i) => Math.max(max, it.position ?? i), -1);

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  threadId: string;
  /** A call is live, and has the mic. */
  onCall: boolean;
  onAskDuet: (prompt: string) => void;
  onAfterMutation: () => Promise<void>;
  /** A message could not be sent, and this session is no longer on screen to say so. */
  onSendFailed: (title: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A reply in the session. It may still be growing while the user highlights part of it. */
const Reply: React.FC<{ id?: string; text: string; status?: string }> = ({ id, text, status }) => {
  const ref = useRef<HTMLDivElement>(null);
  const live = ["running", "working", "in_progress", "streaming"].includes(status ?? "");
  const words = useSteadyWords(ref, { content: text, live }, true);
  return (
    <div ref={ref} data-cite={id ?? ""} data-cite-by="assistant" className="duet-prose min-w-0">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={words.live ? liveComponents : tableComponents}>{words.content}</ReactMarkdown>
    </div>
  );
};

export const SessionView: React.FC<Props> = ({ snapshot, threadId, onCall, onAskDuet, onAfterMutation, onSendFailed }) => {
  const [view, setView] = useState<"messages" | "activity">("messages");
  const [thread, setThread] = useState<T3Thread | null>(
    snapshot.t3.threads.find((t) => t.threadId === threadId) ?? null,
  );
  const [items, setItems] = useState<T3TimelineItem[]>([]);
  const [pending, setPending] = useState<T3PendingRequest[]>([]);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Why the last thing the user did here failed. It stays until they do something else. */
  const [actionError, setActionError] = useState<string | null>(null);
  const [earlier, setEarlier] = useState("");
  const [input, setInput] = useDraft(`session:${threadId}`);
  const [fresh, setFresh] = useDraft(freshKey(`session:${threadId}`));
  const freshSession = Boolean(fresh), setFreshSession = (on: boolean) => setFresh(on ? "1" : "");
  const [sending, setSending] = useState(false);
  const [awaitingReply, setAwaitingReply] = useState(false);
  const [optimisticTurn, setOptimisticTurn] = useState<OptimisticTurn | null>(null);

  // Attachment & "+" popover state
  const [menuOpen, setMenuOpen] = useState(false);
  const box = `session:${threadId}`;
  const [pendingAttachments] = useFiles(box);
  const [listening, setListening] = useState(false);

  const timelineRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<any>(null);
  const dictationBaseRef = useRef("");
  const loadReqIdRef = useRef(0);
  // A second tap on Send lands on Stop, or on the microphone, which take its place.
  const sentAtRef = useRef(0);
  const justSent = () => Date.now() - sentAtRef.current < 1000;
  const goneRef = useRef(false);
  useEffect(() => { goneRef.current = false; return () => { goneRef.current = true; }; }, []);

  const SpeechRecognitionCtor =
    typeof window !== "undefined"
      ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      : null;

  const { followingRef, away, onScroll, follow } = useFollowLatest(timelineRef, `${threadId}:${view}`);
  useSelectScroll(timelineRef, followingRef);

  const loadingSinceRef = useRef(0);
  /** By the clock. On a slow line the answer to the last one is still coming, and asking again would throw it away. */
  const refresh = () => { if (!loadingSinceRef.current || Date.now() - loadingSinceRef.current > 20_000) void load(true); };
  const load = async (silent = false) => {
    const reqId = ++loadReqIdRef.current;
    loadingSinceRef.current = Date.now();
    if (!silent) setLoading(true);
    try {
      const data = await api.getThreadDetail(threadId, view);
      if (reqId !== loadReqIdRef.current) return;
      setThread(data.thread);
      setItems(data.items);
      const before = (data.totalItems ?? 0) - data.items.length, what = view === "messages" ? "messages" : "steps";
      setEarlier(data.moreBefore ? `Earlier ${what} are not shown here.` : before > 0 ? `${before} earlier ${what} not shown here.` : "");
      // Answered elsewhere: an answer typed here and not sent goes to the message box.
      for (const { requestId } of pendingRef.current) {
        if (data.pendingRequests.some((r) => r.requestId === requestId)) continue;
        const key = `answer:${threadId}/${requestId}`, typed = Object.values(keptNow<Record<string, string>>(key, {})).filter((x) => x.trim()).join("\n");
        setKept(key, {}, {});
        if (typed) giveBack(`session:${threadId}`, typed);
      }
      setPending(data.pendingRequests);
      setError(null);
      // What is in the session was sent, whatever T3 answered.
      if (dropArrivedDraft(`session:${threadId}`, (id) => data.items.some((it) => `${it.itemId} ${(it.raw as { messageId?: string } | undefined)?.messageId}`.includes(id)))) setActionError(null);
      setOptimisticTurn((prev) => {
        if (!prev) return null;
        return data.items.some((it, i) => it.role === "user" && (it.position ?? i) > prev.after) ? null : prev;
      });
      const st = (data.thread?.status || "").toLowerCase();
      const runningNow = st === "running" || st === "working" || st === "in_progress" || st === "streaming";
      if (!runningNow && data.items.length > 0 && data.items[data.items.length - 1]?.role === "assistant") {
        setAwaitingReply(false);
      }
    } catch (err) {
      if (reqId !== loadReqIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === loadReqIdRef.current) loadingSinceRef.current = 0;
      if (!silent && reqId === loadReqIdRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    setOptimisticTurn(null);
    setAwaitingReply(false);
    setThread(snapshot.t3.threads.find((t) => t.threadId === threadId) ?? null);
    setItems([]);
    setPending([]);
    setError(null);
    setActionError(null);
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, view]);

  const summaryThread = snapshot.t3.threads.find((t) => t.threadId === threadId) ?? thread;
  const computer = otherComputer(snapshot, threadId);
  const capabilities = capabilitiesFor(snapshot, threadId);
  const isRunning = ["running", "working", "in_progress", "streaming"].includes(
    (summaryThread?.status || "").toLowerCase(),
  );
  const needsUser = pending.length > 0 || Boolean(summaryThread?.hasPendingRequest);
  const isThinking = isRunning || sending || awaitingReply;
  // The strip under the header says why, so the messages below do not say it again.
  const computerGone = Boolean(computer?.problem && computer.problem !== "Checking");
  const showThinking = isThinking && !needsUser && !error;
  const stoppedBadly = !isThinking && ["failed", "error", "errored"].includes((thread?.status || summaryThread?.status || "").toLowerCase());

  // Auto-poll live transcript (2s while active/thinking, 6s while idle so external T3 updates appear promptly)
  useEffect(() => {
    const intervalMs = isThinking ? 2000 : 6000;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      refresh();
    }, intervalMs);
    const onVisibility = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, view, isThinking]);

  // Auto-clear awaitingReply safety timer if backend finishes without emitting a new assistant item
  useEffect(() => {
    if (!awaitingReply || isRunning) return;
    const id = window.setTimeout(() => setAwaitingReply(false), 12000);
    return () => window.clearTimeout(id);
  }, [awaitingReply, isRunning]);

  useGrowingBox(textareaRef, input, { scrollRef: timelineRef, nearBottomRef: followingRef });

  const { quotes, note: quoteNote, cite, take: takeQuotes, giveBack: giveQuotesBack, remove: removeQuote } = useQuotes(textareaRef, `session:${threadId}`);
  const showQuoted = ({ messageId }: DuetQuote) => {
    const list = timelineRef.current, el = list?.querySelector<HTMLElement>(`[data-cite="${CSS.escape(messageId!)}"]`);
    if (!list) return;
    if (!el) return setActionError("The original message is not in what Zeus shows of this session. Open the session in T3 to see it.");
    followingRef.current = false;
    showMessage(list, el);
  };

  // Close "+" popover when clicking outside
  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    const id = window.setTimeout(() => window.addEventListener("click", close), 0);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("click", close);
    };
  }, [menuOpen]);

  useEscape(menuOpen, () => setMenuOpen(false));

  // Cleanup dictation on unmount
  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const queueFiles = (list: FileList | File[]) => { const note = addFiles(box, list); if (note) setActionError(note); };
  const removePending = (localId: string) => dropFile(box, localId);

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const { files, words } = pasted(e.clipboardData);
    if (!files.length) return;
    if (!words) e.preventDefault();
    queueFiles(files);
  };

  const toggleVoice = () => {
    if (!SpeechRecognitionCtor || justSent()) return;
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }

    const rec = new SpeechRecognitionCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";
    dictationBaseRef.current = input.trim();

    rec.onresult = (event: any) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      const base = dictationBaseRef.current;
      setInput(base ? `${base} ${transcript.trim()}` : transcript.trim());
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);

    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const hasUploading = pendingAttachments.some((p) => p.uploading);
  const hasDraft = Boolean(input.trim() || pendingAttachments.length > 0 || quotes.length > 0);
  const canSend = !sending && !hasUploading && hasDraft;

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    sentAtRef.current = Date.now();

    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
    }

    const trimmed = input.trim();
    setActionError(null);
    setSending(true);
    const missing = await readyFiles(box);
    if (missing) {
      setSending(false);
      setActionError(missing);
      return;
    }
    // The same message tried again carries the same id, also after a reload, so an answer that got lost cannot send it twice.
    const before = triedBefore(box, trimmed), id = before ?? newId();
    const taken = takeFiles(box, id), attachmentsToSend = taken.files, cited = takeQuotes();
    const previewSnapshots = attachmentsToSend.map((p) => ({ name: p.name, type: p.type, previewUrl: p.url }));
    setAwaitingReply(true);
    follow();
    setOptimisticTurn({
      id: `opt_${Date.now()}`,
      text: trimmed,
      quotes: cited,
      attachments: previewSnapshots,
      after: lastPosition(items),
    });
    setInput((cur) => withoutSent(cur, trimmed));
    setFreshSession(false);
    const settled = holdSending(box, trimmed, id), quotesSettled = holdQuotes(box, cited, id);
    const freshSettled = holdSending(freshKey(box), freshSession ? "1" : "", id);
    try {
      await api.sendToThread(
        threadId,
        trimmed,
        freshSession,
        attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
        cited,
        id,
        Boolean(before),
      );
      await load(true);
      // It was sent, whatever happens to this refresh.
      await onAfterMutation().catch(() => undefined);
    } catch (err) {
      if (goneRef.current) onSendFailed(thread?.title || "a session");
      const lost = (err as { unsure?: boolean }).unsure;
      const why = (err instanceof Error ? err.message : String(err)).replace(/^Not sent[.:]\s*/, "").replace(/^./, (c) => c.toUpperCase());
      setActionError(lost ? "Zeus isn't reachable, so this may not have been sent. Try again: it will not go twice." : `Not sent. ${why}`);
      setOptimisticTurn(null);
      setAwaitingReply(false);
      // Not sent, so give the words and files back, ahead of anything typed since.
      giveBack(box, trimmed, id);
      taken.giveBack();
      giveQuotesBack(cited, id);
      giveBack(freshKey(box), freshSession ? "1" : "", id);
    } finally {
      settled();
      quotesSettled();
      freshSettled();
      taken.settled();
      sentAtRef.current = Date.now();
      setSending(false);
    }
  };

  const handleInterrupt = async () => {
    if (justSent()) return;
    try {
      await api.interruptThread(threadId, "Stopped from Zeus Session Inspector");
      setAwaitingReply(false);
      await load(true);
      await onAfterMutation();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleModelChange = async (value: string) => {
    const [instanceId, model] = value.split("::");
    if (!instanceId || !model) return;
    try {
      await api.configureThread(threadId, { instanceId, model });
      await load(true);
      await onAfterMutation();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  // Find last user item index so we show a crisp "Seen" receipt directly below it (Claude Duet style)
  let lastUserIdx = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
    >
      {/* Hidden File Inputs for Photos, Camera, and General Files */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void queueFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void queueFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void queueFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {/* Compact Session Controls Strip */}
      <header
        data-controls
        className="flex shrink-0 flex-col gap-1.5 border-b px-4 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex min-w-0 items-center gap-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
          <span className="truncate font-medium" style={{ color: "var(--text-secondary)" }}>
            {placeOf(summaryThread, "No project")}
          </span>
          {summaryThread?.branch && (
            <>
              <span>·</span>
              <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono-duet">
                <GitBranch className="h-3 w-3 shrink-0" />
                <span className="truncate">{summaryThread.branch}</span>
              </span>
            </>
          )}
          {summaryThread?.runtimeMode && (
            <>
              <span>·</span>
              <span className="shrink-0 font-mono-duet">{summaryThread.runtimeMode}</span>
            </>
          )}
        </div>

        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:gap-2 sm:overflow-visible sm:pb-0">
          {/* Live Provider/Model Switcher */}
          {capabilities.length > 0 && (
            <div
              className="flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-xs"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
            >
              <Cpu className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
              <select
                value={
                  summaryThread?.providerInstanceId && summaryThread?.model
                    ? `${summaryThread.providerInstanceId}::${summaryThread.model}`
                    : ""
                }
                onChange={(e) => void handleModelChange(e.target.value)}
                className="max-w-[155px] bg-transparent font-mono-duet text-[11px] outline-none sm:max-w-none"
                style={{ color: "var(--text-primary)" }}
                title="Switch provider/model on this T3 thread"
              >
                <option value="">
                  {summaryThread?.model
                    ? `${summaryThread.providerInstanceId || "t3"} · ${summaryThread.model}`
                    : "Default model"}
                </option>
                {capabilities
                  .filter((c) => c.models.length > 0)
                  .map((cap) => (
                    <optgroup key={cap.instanceId} label={cap.label || cap.instanceId}>
                      {cap.models.map((m) => (
                        <option key={`${cap.instanceId}::${m.slug}`} value={`${cap.instanceId}::${m.slug}`}>
                          {cap.label || cap.instanceId} · {m.name || m.slug}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </select>
            </div>
          )}

          {/* View Toggle */}
          <div
            className="flex shrink-0 rounded-lg border p-0.5"
            style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
          >
            <button
              type="button"
              onClick={() => setView("messages")}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
              style={{
                background: view === "messages" ? "var(--bg-surface)" : "transparent",
                color: view === "messages" ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              <MessageSquare className="h-3 w-3" />
              Messages
            </button>
            <button
              type="button"
              onClick={() => setView("activity")}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
              style={{
                background: view === "activity" ? "var(--bg-surface)" : "transparent",
                color: view === "activity" ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              <Activity className="h-3 w-3" />
              Activity
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onAskDuet(
                `Inspect T3 session "${summaryThread?.title || threadId}" (id: ${idForModel(threadId)}) and give me a concise summary + recommended next step.`,
              )
            }
            className="flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Ask Zeus
          </button>

          <button
            type="button"
            onClick={() => void load(false)}
            className="shrink-0 rounded-lg border p-1.5"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
            title="Refresh session"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          {summaryThread?.link && (
            <a
              href={summaryThread.link}
              target="_blank"
              rel="noreferrer"
              className="flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
              style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
            >
              Open on computer
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </header>

      {computerGone && computer && (
        <div role="status" className="shrink-0 border-b px-4 py-2 text-xs sm:px-5" style={{ background: "var(--warn-soft)", borderColor: "var(--border-subtle)", color: "var(--warn)" }}>
          {computer.label}: {computer.problem}. {howOld(computer)}.
        </div>
      )}

      {/* Pending Question Banner */}
      {pending.length > 0 && (
        <div
          className="max-h-[55vh] shrink-0 overflow-y-auto border-b px-4 py-3 sm:px-6"
          style={{ background: "var(--warn-soft)", borderColor: "var(--warn)" }}
        >
          {pending.map((req) => (
            <div key={req.requestId} className="mx-auto max-w-3xl space-y-2">
              <div className="text-xs font-semibold" style={{ color: "var(--warn)" }}>
                Session is waiting for your answer: {req.title}
              </div>
              <QuestionForm key={JSON.stringify([threadId, req.requestId])} id={`${threadId}/${req.requestId}`} questions={req.questions ?? []}
                onSend={async answers => {
                  await api.respondPendingRequest(threadId, req.requestId, answers);
                  setPending(prev => prev.filter(r => r.requestId !== req.requestId));
                  setAwaitingReply(true);
                  void load(true);
                  void onAfterMutation();
                }} />
              {snapshot.pendingCards.filter(c => c.threadId === threadId && c.requestId === req.requestId).slice(0, 1).map(card => (
                <React.Fragment key={card.id}><HandedStatus card={card} />{canHand(card) && <ZeusAnswer card={card} />}</React.Fragment>
              ))}
            </div>
          ))}
        </div>
      )}

      {snapshot.pendingCards.filter(c => c.wait && c.threadId === threadId).map(card => (
        <div key={card.id} className="max-h-[55vh] shrink-0 overflow-y-auto px-4 py-3 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <DuetCardView card={card} onOpenArtifact={() => {}} onOpenSession={() => void load(true)}
              onResolveCard={async (cardId, decision, answers) => {
                await api.resolveCard(cardId, decision, answers);
                await onAfterMutation();
                void load(true);
              }} />
          </div>
        </div>
      ))}

      {/* Timeline */}
      <div
        ref={timelineRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-5 sm:px-6 sm:py-6"
      >
        <div className="mx-auto w-full min-w-0 max-w-3xl space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs" style={{ color: "var(--text-muted)" }}>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading live T3 Code transcript…
            </div>
          ) : error && computerGone && items.length === 0 ? (
            <p className="py-6 text-center text-[13px]" style={{ color: "var(--text-muted)" }}>Its messages show again when Zeus can reach {computer?.label}.</p>
          ) : error && items.length === 0 ? (
            <div
              className="rounded-xl border p-4 text-xs break-words"
              style={{ background: "var(--err-soft)", borderColor: "var(--err)", color: "var(--err)" }}
            >
              {error}
            </div>
          ) : items.length === 0 && !optimisticTurn ? (
            <div
              className="rounded-xl border p-6 text-center text-xs"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
            >
              Nothing in this session yet. Send a message or a photo below to start it.
            </div>
          ) : (
            <>
              {earlier && (
                <p className="text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                  {earlier} Open the session in T3 to see them.
                </p>
              )}
              {items.map((it, idx) => {
                if (it.role === "user") {
                  const showSeen = idx === lastUserIdx && !optimisticTurn;
                  const { quotes: cited, words } = splitQuotes(it.text ?? "");
                  return (
                    <div key={it.itemId || idx} className="flex min-w-0 flex-col items-end gap-1">
                      <SentQuotes quotes={cited} other="Session" onShow={showQuoted} />
                      {(words || !cited.length) && <div
                        data-cite={it.itemId ?? ""}
                        data-cite-by="user"
                        className="min-w-0 max-w-[85%] rounded-[22px] px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                        style={{
                          background: "var(--bg-user-bubble)",
                          border: "1px solid var(--border-user-bubble)",
                          color: "var(--text-user-bubble)",
                        }}
                      >
                        {words}
                      </div>}
                      {showSeen && (
                        <div className="pr-1.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                          Seen
                        </div>
                      )}
                    </div>
                  );
                }
                if (it.role === "assistant") {
                  return (
                    <div
                      key={it.itemId || idx}
                      className="min-w-0 overflow-hidden rounded-[22px] p-4"
                      style={{ background: "var(--bg-assistant-card)" }}
                    >
                      <div
                        className="mb-1.5 flex items-center justify-between gap-2 text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span className="truncate font-mono-duet font-medium">
                          {summaryThread?.model || "T3 Agent"}
                        </span>
                        {it.createdAt && <span className="shrink-0">{new Date(it.createdAt).toLocaleTimeString()}</span>}
                      </div>
                      <Reply id={it.itemId} text={it.text || ""} status={it.status} />
                    </div>
                  );
                }
                return (
                  <div
                    key={it.itemId || idx}
                    className="min-w-0 rounded-lg border px-3 py-2 text-xs break-words [overflow-wrap:anywhere]"
                    style={{
                      background: "var(--bg-subtle)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span className="font-mono-duet font-semibold">{it.title || it.toolName || it.kind}</span>
                    {it.text && <span className="ml-2 opacity-80">{it.text.slice(0, 260)}</span>}
                  </div>
                );
              })}

              {/* Optimistic User Bubble right after sending */}
              {optimisticTurn && (
                <div className="flex min-w-0 flex-col items-end gap-1.5">
                  {optimisticTurn.attachments.length > 0 && (
                    <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
                      {optimisticTurn.attachments.map((att, i) =>
                        att.type === "image" && att.previewUrl ? (
                          <img
                            key={`${optimisticTurn.id}_att_${i}`}
                            src={att.previewUrl}
                            alt={att.name}
                            className="max-h-40 rounded-2xl border object-cover"
                            style={{ borderColor: "var(--border-subtle)" }}
                          />
                        ) : (
                          <div
                            key={`${optimisticTurn.id}_att_${i}`}
                            className="flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs"
                            style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                          >
                            <FileIcon className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                            <span className="max-w-[180px] truncate">{att.name}</span>
                          </div>
                        ),
                      )}
                    </div>
                  )}
                  <SentQuotes quotes={optimisticTurn.quotes} other="Session" />
                  {optimisticTurn.text && (
                    <div
                      className="min-w-0 max-w-[85%] rounded-[22px] px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                      style={{
                        background: "var(--bg-user-bubble)",
                        border: "1px solid var(--border-user-bubble)",
                        color: "var(--text-user-bubble)",
                      }}
                    >
                      {optimisticTurn.text}
                    </div>
                  )}
                  <div className="pr-1.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {sending ? "Sending…" : "Seen"}
                  </div>
                </div>
              )}

              {/* Claude Duet iMessage-style 3-Dot Typing Bubble while model is thinking */}
              {stoppedBadly && (
                <p role="status" className="px-1 text-[13px]" style={{ color: "var(--err)" }}>This session stopped with a problem.</p>
              )}
              {showThinking && (
                <div className="flex items-center gap-2.5 pt-1">
                  <div
                    className="inline-flex h-10 items-center gap-1.5 rounded-full px-4"
                    style={{ background: "var(--bg-assistant-card)" }}
                    aria-label="Model is thinking it through"
                  >
                    <span className="duet-typing-dot" />
                    <span className="duet-typing-dot" />
                    <span className="duet-typing-dot" />
                  </div>
                  <span
                    className="duet-thinking-subtitle text-[12.5px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Thinking it through
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <CiteButton listRef={timelineRef} onCite={cite} />

      {/* Bottom Floating Liquid-Glass Composer Pill (with "+" photo/file attachments, voice mic, Stop/Send) */}
      <div
        data-controls
        className="relative z-10 shrink-0 px-3 pt-2.5 sm:px-6"
        style={{
          background: "linear-gradient(to top, var(--bg-canvas) 72%, transparent 100%)",
          paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
        }}
      >
        <JumpToLatest visible={away} onJump={follow} padTop={10} solid="72%" maxWidth="max-w-3xl" />
        <div data-composer className="relative mx-auto max-w-3xl">
          {(actionError || (error && items.length > 0)) && (
            <p role="alert" className="mb-2 rounded-xl px-3.5 py-2 text-[13px] break-words" style={{ background: "var(--err-soft)", color: "var(--err)" }}>
              {actionError ?? `${computerGone ? "" : `${error} `}These are the last messages Zeus could load.`}
            </p>
          )}

          {/* Fresh Context Indicator Chip (when enabled) */}
          {freshSession && (
            <div className="mb-2 flex items-center gap-1.5 px-1">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <RotateCcw className="h-3 w-3" />
                Next message starts a fresh session context
                <button
                  type="button"
                  onClick={() => setFreshSession(false)}
                  className="ml-0.5 rounded-full p-0.5 hover:opacity-75"
                  aria-label="Disable fresh session"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            </div>
          )}

          {/* Pending Photo & File Previews */}
          {pendingAttachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2 px-1">
              {pendingAttachments.map((item) => (
                <div
                  key={item.localId}
                  className="relative overflow-hidden rounded-2xl border shadow-xs"
                  style={{
                    background: "var(--bg-elevated)",
                    borderColor: item.error ? "var(--err)" : "var(--border-subtle)",
                  }}
                >
                  {item.type === "image" && item.previewUrl ? (
                    <div className="relative h-16 w-16">
                      <img src={item.previewUrl} alt={item.name} className="h-full w-full object-cover" />
                      {item.uploading && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                          <Loader2 className="h-4 w-4 animate-spin text-white" />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 py-2 pr-8 pl-3">
                      {item.uploading ? (
                        <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                      ) : (
                        <FileIcon className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                      )}
                      <div className="max-w-[160px]">
                        <div className="truncate text-xs font-medium">{item.name}</div>
                        <div className="text-[10px]" style={{ color: item.error ? "var(--err)" : "var(--text-muted)" }}>
                          {item.error ? "Upload failed" : formatBytes(item.sizeBytes)}
                        </div>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => removePending(item.localId)}
                    className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-white transition hover:bg-black"
                    aria-label={`Remove ${item.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <QuoteDrafts quotes={quotes} note={quoteNote} other="Session" onRemove={removeQuote} />

          {/* Frosted Liquid-Glass Composer Pill */}
          <form
            onSubmit={(e) => void handleSend(e)}
            className="duet-composer-pill relative flex min-h-[48px] items-end gap-1 rounded-[26px] px-1.5 py-1.5 pl-2"
          >
            {/* Floating "+" Attachment Popover */}
            {menuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="duet-glass absolute bottom-full left-0 z-40 mb-2 w-56 rounded-2xl p-1.5 shadow-xl"
                style={{ background: "var(--bg-surface)" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    photoInputRef.current?.click();
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium transition"
                  style={{ color: "var(--text-primary)" }}
                >
                  <span
                    className="flex h-7 w-7 items-center justify-center rounded-lg"
                    style={{ background: "var(--tint-plum-bg)", color: "var(--tint-plum-fg)" }}
                  >
                    <ImageIcon className="h-4 w-4" />
                  </span>
                  <span>Photo Library</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    cameraInputRef.current?.click();
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium transition"
                  style={{ color: "var(--text-primary)" }}
                >
                  <span
                    className="flex h-7 w-7 items-center justify-center rounded-lg"
                    style={{ background: "var(--tint-blue-bg)", color: "var(--tint-blue-fg)" }}
                  >
                    <Camera className="h-4 w-4" />
                  </span>
                  <span>Take Photo</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium transition"
                  style={{ color: "var(--text-primary)" }}
                >
                  <span
                    className="flex h-7 w-7 items-center justify-center rounded-lg"
                    style={{ background: "var(--tint-amber-bg)", color: "var(--tint-amber-fg)" }}
                  >
                    <Paperclip className="h-4 w-4" />
                  </span>
                  <span>Add Files</span>
                </button>

                <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setFreshSession(!freshSession);
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
                  style={{ color: freshSession ? "var(--accent)" : "var(--text-secondary)" }}
                >
                  <RotateCcw className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>{freshSession ? "Disable Fresh Context" : "Fresh Session Context"}</span>
                </button>
              </div>
            )}

            {/* Left "+" Attachment Button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((v) => !v);
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title="Attach photos, camera, or files"
              aria-label="Add photo or file"
            >
              <Plus className={`h-5 w-5 transition-transform ${menuOpen ? "rotate-45" : ""}`} strokeWidth={1.9} />
            </button>

            {/* Center Text Input */}
            <textarea
              ref={textareaRef}
              rows={1}
              enterKeyHint={returnKeyHint()}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (sendsMessage(e)) {
                  e.preventDefault();
                  void handleSend(e);
                }
              }}
              placeholder="Reply"
              className="duet-composer-input min-h-[36px] flex-1 resize-none border-0 bg-transparent px-1 py-1.5 text-base leading-6 shadow-none outline-none focus:border-0 focus:shadow-none focus:ring-0 focus:outline-none sm:text-[15.5px]"
              style={{ color: "var(--text-primary)" }}
            />

            {/* Right Voice Dictation Button. Typed text gets the room instead. */}
            {!onCall && (listening || !input.trim()) && <button
              type="button"
              onClick={toggleVoice}
              disabled={!SpeechRecognitionCtor}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-35"
              style={{
                color: listening ? "var(--accent)" : "var(--text-primary)",
                background: listening ? "var(--accent-soft)" : "transparent",
              }}
              title={
                SpeechRecognitionCtor
                  ? listening
                    ? "Stop dictation"
                    : "Voice dictation"
                  : "Voice dictation requires HTTPS or desktop browser"
              }
              aria-label="Voice dictation"
            >
              {listening ? <MicOff className="h-[19px] w-[19px]" /> : <Mic className="h-[19px] w-[19px]" strokeWidth={1.85} />}
            </button>}

            {/* Right Action Button: Stop (■) when thinking with empty draft, else Send (↑) */}
            {isRunning && !hasDraft && !hasUploading ? (
              <button
                type="button"
                onClick={() => void handleInterrupt()}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95"
                style={{ background: "var(--orb-bg)", color: "var(--orb-fg)" }}
                title="Stop running session"
                aria-label="Stop session"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!canSend}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-35"
                style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
                title="Send"
                aria-label="Send"
              >
                {hasUploading || sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowUp className="h-[19px] w-[19px]" strokeWidth={2.2} />
                )}
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  );
};
