import { JumpToLatest } from "./JumpToLatest";
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Download,
  File as FileIcon,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mic,
  MicOff,
  Moon,
  Paperclip,
  Plus,
  Square,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import type {
  DuetAttachment,
  DuetChannel,
  DuetMessage,
  DuetWorkspaceSnapshot,
} from "../../../server/src/types";
import { api } from "../api";
import { sharedVoicePlayer } from "../voiceAudio";
import { mentionedThread } from "../spokenReply";
import { AssistantBubble } from "./AssistantBubble";
import { DuetCardView } from "./DuetCardView";
import { WaveformIcon } from "./DuetEmblem";
import { returnKeyHint, sendsMessage, useGrowingBox } from "../messageBox";

interface PendingAttachment {
  localId: string;
  name: string;
  type: "image" | "file";
  sizeBytes: number;
  previewUrl?: string;
  uploading: boolean;
  uploaded?: DuetAttachment;
  error?: string;
}

/** Attachments leaving the composer with a call turn. `settle(false)` puts them back. */
export interface CallAttachments { attachments: DuetAttachment[]; settle: (sent: boolean) => void }
/** The longest a spoken turn waits for a photo that is still uploading. */
const CALL_UPLOAD_WAIT_MS = 10_000;

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  channel: DuetChannel;
  messages: DuetMessage[];
  onSend: (
    content: string,
    source?: "chat" | "voice",
    attachments?: DuetAttachment[],
  ) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onRunMorningBrief: () => Promise<void>;
  onRunEndOfDayWrapUp: () => Promise<void>;
  onRunCheckIn: () => Promise<void>;
  onResolveCard: (
    cardId: string,
    decision: "allow_once" | "always_allow" | "deny" | "respond",
    answers?: Record<string, unknown>,
  ) => Promise<void>;
  onOpenSession: (threadId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
  onPinArtifact: (artifactId: string) => void;
  onOpenNewSession: () => void;
  onOpenMake: () => void;
  onOpenBrainSettings: () => void;
  onToggleRightPanel: () => void;
  onOpenVoiceMode: () => void;
  /** A call is live in this channel. */
  inCall: boolean;
  /** Where the call puts its indicator and its mic and end buttons. */
  callIndicatorRef: (el: HTMLElement | null) => void;
  callControlsRef: (el: HTMLElement | null) => void;
  /** Sends text through the live call, so the answer comes from the same conversation. */
  onSendInCall: (content: string) => Promise<void>;
  /** Lets the call take what is waiting in the composer, so a pasted picture goes with the next thing said. */
  callAttachmentsRef: React.MutableRefObject<(() => Promise<CallAttachments | null>) | null>;
}

/** Posts whose text only repeats the card below it. */
function isCardOnly(msg: DuetMessage): boolean {
  return msg.source === "proactive" && Boolean(msg.cards?.length) &&
    msg.cards!.every((c) => c.kind === "session_event" || c.kind === "t3_question");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const FeedView: React.FC<Props> = ({
  snapshot,
  channel,
  messages,
  onSend,
  onInterrupt,
  onRunMorningBrief,
  onRunEndOfDayWrapUp,
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onPinArtifact,
  onOpenNewSession,
  onOpenMake,
  onOpenVoiceMode,
  inCall,
  callIndicatorRef,
  callControlsRef,
  onSendInCall,
  callAttachmentsRef,
}) => {
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const pendingRef = useRef(pendingAttachments);
  pendingRef.current = pendingAttachments;
  const uploadsRef = useRef(new Map<string, Promise<DuetAttachment | null>>());
  const [dragging, setDragging] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<any>(null);
  const dictationBaseRef = useRef("");

  const SpeechRecognitionCtor =
    typeof window !== "undefined"
      ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      : null;

  const [showScrollDown, setShowScrollDown] = useState(false);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distFromBottom < 140;
    isNearBottomRef.current = nearBottom;
    setShowScrollDown(!nearBottom && el.scrollHeight > el.clientHeight + 220);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (el && isNearBottomRef.current) {
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (still) el.scrollTop = el.scrollHeight;
      else el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
  }, [messages.length, messages[messages.length - 1]?.content, messages[messages.length - 1]?.activities?.length, inCall]);

  // Always snap to bottom when switching channels
  useEffect(() => {
    isNearBottomRef.current = true;
    setShowScrollDown(false);
    const el = scrollRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
    }
  }, [channel.id]);

  useGrowingBox(textareaRef, input, { scrollRef, nearBottomRef: isNearBottomRef, overlayRef: composerRef });

  // Close popover menu when clicking outside
  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    const id = window.setTimeout(() => window.addEventListener("click", close), 0);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("click", close);
    };
  }, [menuOpen]);

  // Cleanup object URLs & dictation on unmount
  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort?.();
      } catch {
        // ignore
      }
      for (const p of pendingAttachments) {
        if (p.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(p.previewUrl);
      }
    };
  }, []);

  const handleSpeakMessage = (msg: DuetMessage) => {
    if (speakingMsgId === msg.id) {
      sharedVoicePlayer.stop();
      setSpeakingMsgId(null);
      return;
    }
    sharedVoicePlayer.unlock();
    setSpeakingMsgId(msg.id);
    void sharedVoicePlayer.speak(msg.content, {
      voiceId: snapshot.settings.voiceId,
      rate: snapshot.settings.voiceRate ?? 1.04,
      onEnd: () => {
        setSpeakingMsgId((cur) => (cur === msg.id ? null : cur));
      },
    });
  };

  const handleCopyMessage = (msg: DuetMessage) => {
    void navigator.clipboard.writeText([msg.content, msg.detail].filter(Boolean).join("\n\n"));
    setCopiedMsgId(msg.id);
    window.setTimeout(() => {
      setCopiedMsgId((cur) => (cur === msg.id ? null : cur));
    }, 1800);
  };

  useEffect(() => {
    if (!inCall) return;
    const take = async (): Promise<CallAttachments | null> => {
      const items = pendingRef.current.filter((p) => !p.error);
      if (!items.length) return null;
      const late = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), CALL_UPLOAD_WAIT_MS));
      const uploaded = await Promise.all(items.map((p) => p.uploaded ?? Promise.race([uploadsRef.current.get(p.localId) ?? null, late])));
      // Removed while uploading, failed or too slow: leave those out.
      const sent = items.flatMap((p, i) => uploaded[i] && pendingRef.current.some((x) => x.localId === p.localId)
        ? [{ ...p, uploading: false, uploaded: uploaded[i]! }] : []);
      if (!sent.length) return null;
      const ids = new Set(sent.map((p) => p.localId));
      setPendingAttachments((prev) => prev.filter((p) => !ids.has(p.localId)));
      return {
        attachments: sent.map((p) => p.uploaded),
        settle: (ok) => {
          if (!ok) return setPendingAttachments((prev) => [...sent, ...prev]);
          for (const p of sent) if (p.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(p.previewUrl);
        },
      };
    };
    callAttachmentsRef.current = take;
    return () => { if (callAttachmentsRef.current === take) callAttachmentsRef.current = null; };
  }, [inCall, callAttachmentsRef]);

  const addFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, 8 - pendingAttachments.length);
    if (files.length === 0) return;

    const newEntries: PendingAttachment[] = files.map((file) => {
      const isImg = file.type.startsWith("image/");
      return {
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name || (isImg ? "photo.png" : "file"),
        type: isImg ? "image" : "file",
        sizeBytes: file.size,
        previewUrl: isImg ? URL.createObjectURL(file) : undefined,
        uploading: true,
      };
    });

    setPendingAttachments((prev) => [...prev, ...newEntries]);

    await Promise.all(
      files.map(async (file, idx) => {
        const localId = newEntries[idx].localId;
        try {
          const upload = api.uploadFile(file);
          uploadsRef.current.set(localId, upload.catch(() => null));
          const uploaded = await upload;
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, uploading: false, uploaded } : item,
            ),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, uploading: false, error: msg } : item,
            ),
          );
        }
      }),
    );
  };

  const removePending = (localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((p) => p.localId === localId);
      if (target?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.localId !== localId);
    });
  };

  const hasUploading = pendingAttachments.some((p) => p.uploading);
  const readyAttachments = pendingAttachments
    .map((p) => p.uploaded)
    .filter((a): a is DuetAttachment => Boolean(a));
  const canSend =
    snapshot.connected &&
    !sending &&
    !hasUploading &&
    (Boolean(input.trim()) || readyAttachments.length > 0);

  const handleSubmit = async (e?: React.FormEvent, source: "chat" | "voice" = "chat") => {
    e?.preventDefault();
    if (!canSend) return;
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
    }
    const text = input.trim();
    const atts = readyAttachments.length > 0 ? [...readyAttachments] : undefined;

    if (inCall) {
      setSending(true);
      setDictationError(null);
      setInput("");
      try {
        await onSendInCall(text || "Take a look at this.");
      } catch (err) {
        setInput((cur) => cur || text);
        setDictationError(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
      return;
    }

    isNearBottomRef.current = true;
    setInput("");
    for (const p of pendingAttachments) {
      if (p.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(p.previewUrl);
    }
    setPendingAttachments([]);
    setSending(true);
    try {
      await onSend(text, source, atts);
    } finally {
      setSending(false);
    }
  };

  const toggleVoice = () => {
    if (!SpeechRecognitionCtor) return;
    setDictationError(null);
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }

    // Capture existing composer text ONCE so interim results cleanly replace only the spoken tail
    dictationBaseRef.current = input.trim();

    const rec = new SpeechRecognitionCtor();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    rec.onresult = (ev: any) => {
      let spoken = "";
      for (let i = 0; i < ev.results.length; i++) {
        spoken += ev.results[i][0].transcript;
      }
      const cleanSpoken = spoken.replace(/\s+/g, " ").trim();
      const base = dictationBaseRef.current;
      setInput(base ? (cleanSpoken ? `${base} ${cleanSpoken}` : base) : cleanSpoken);
    };
    rec.onerror = (ev: any) => {
      const code = String(ev?.error || "");
      if (code === "not-allowed" || code === "service-not-allowed") {
        setDictationError("Mic permission blocked in browser settings.");
      }
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };
    recognitionRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        const file = items[i].getAsFile();
        if (file) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void addFiles(pastedFiles);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files?.length) {
      void addFiles(e.dataTransfer.files);
    }
  };

  const quickPrompts = [
    "Give me a Morning Brief across all my active T3 Code sessions.",
    "Which T3 Code sessions are currently running or waiting for my input?",
    "Launch a T3 Code session in a new worktree to audit tests.",
    "Create a Make dashboard summarizing my active T3 Code projects.",
  ];

  const typing = Boolean(input.trim());
  const composerPlaceholder = snapshot.connected
    ? channel.id === "everything"
      ? inCall ? "Message" : "Message Zeus"
      : `Message #${channel.name}`
    : "Connect to T3 Code in Plugins…";

  return (
    <div
      className="relative flex h-full flex-col"
      style={{ background: "var(--bg-canvas)" }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      {/* Drag & Drop Overlay */}
      {dragging && (
        <div
          className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center rounded-3xl border-2 border-dashed"
          style={{
            background: "rgba(250, 243, 230, 0.92)",
            borderColor: "var(--accent)",
          }}
        >
          <ImageIcon className="h-9 w-9" style={{ color: "var(--accent)" }} />
          <div className="mt-2 text-base font-semibold">Drop photos or files to attach</div>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>
            Sent directly to Zeus &amp; your T3 Code coordinator thread
          </div>
        </div>
      )}

      {/* Hidden File Inputs */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void addFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void addFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {/* Scrollable Main Feed Canvas */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-x-hidden overflow-y-auto px-4 sm:px-8"
        style={{
          paddingTop: "calc(max(0.75rem, env(safe-area-inset-top)) + 4.75rem)",
          paddingBottom: `calc(var(--composer-height, ${inCall ? 170 : 80}px + var(--nav-bottom) + var(--nav-space)) + 12px)`,
        }}
      >
        <div className="mx-auto max-w-2xl space-y-[18px]">
          {/* Subtle Channel Banner when in a sub-channel */}
          {channel.id !== "everything" && (
            <div className="pb-1 text-center">
              <div className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                <span>#{channel.name}</span>
              </div>
              {channel.description && (
                <p className="mt-1.5 text-xs" style={{ color: "var(--text-muted)" }}>
                  {channel.description}
                </p>
              )}
            </div>
          )}

          {/* Empty State */}
          {messages.length === 0 && (
            <div className="pt-6 text-center">
              <h2 className="font-serif-duet text-2xl font-medium tracking-tight">
                {channel.id === "everything" ? "What can I orchestrate?" : `Start in #${channel.name}`}
              </h2>
              <p
                className="mx-auto mt-1.5 max-w-md text-[13.5px] leading-relaxed"
                style={{ color: "var(--text-muted)" }}
              >
                Message Zeus, attach photos or files, or spin up parallel T3 Code sessions across any provider.
              </p>
              <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    onClick={() => void onSend(prompt)}
                    className="rounded-2xl border p-3.5 text-left text-[13px] transition hover:shadow-xs"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Messages */}
          {messages.map((msg, index) => {
            const latest = index === messages.length - 1;
            if (msg.role === "user") {
              const imageAtts = (msg.attachments ?? []).filter((a) => a.type === "image");
              const fileAtts = (msg.attachments ?? []).filter((a) => a.type === "file");

              return (
                <div key={msg.id} className="flex flex-col items-end gap-2">
                  {/* Right-aligned rounded photo previews */}
                  {imageAtts.length > 0 && (
                    <div className="flex w-full flex-col items-end gap-2">
                      {imageAtts.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          onClick={() => setLightboxImage({ url: img.url, name: img.name })}
                          className="group relative max-w-[84%] overflow-hidden rounded-[26px] border shadow-xs transition active:scale-[0.99] sm:max-w-[380px]"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          <img
                            src={img.url}
                            alt={img.name}
                            className="block max-h-[380px] w-full object-cover"
                            loading="lazy"
                          />
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Right-aligned file attachment chips */}
                  {fileAtts.length > 0 && (
                    <div className="flex max-w-[86%] flex-col items-end gap-1.5 sm:max-w-[400px]">
                      {fileAtts.map((f) => (
                        <a
                          key={f.id}
                          href={f.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left transition hover:opacity-85"
                          style={{
                            background: "var(--bg-surface)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <div
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                          >
                            <FileIcon className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13.5px] font-medium">{f.name}</div>
                            <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                              {formatBytes(f.sizeBytes)}
                            </div>
                          </div>
                          <Download className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
                        </a>
                      ))}
                    </div>
                  )}

                  {/* User Text Bubble */}
                  {msg.content && (
                    <div
                      className={`duet-bubble duet-user-bubble max-w-[86%] whitespace-pre-wrap break-words sm:max-w-[78%] ${msg.source === "voice" ? "duet-spoken-text" : ""}`}
                      style={{ background: "var(--bg-user-bubble)", color: "var(--text-user-bubble)" }}
                    >
                      {msg.source === "voice" && <span className="sr-only">Spoken: </span>}
                      {msg.content}
                    </div>
                  )}

                  {/* Subtle right-aligned delivery status */}
                  {!inCall && index >= messages.length - 2 && !messages.slice(index + 1).some((m) => m.role === "user" || m.content) && (
                    <div className="pr-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                      {msg.deliveryStatus === "delivered" ? "Delivered" : "Seen"}
                    </div>
                  )}
                </div>
              );
            }

            // Assistant Message
            const activePill = msg.activities?.find((a) => a.status === "running") ?? msg.activities?.[msg.activities.length - 1];

            return (
              <div key={msg.id} className="space-y-3">
                {/* Claude Duet iMessage-style 3-Dot Typing Bubble while thinking/streaming */}
                {msg.streaming && (
                  <div className="flex items-center gap-2">
                    <div
                      className="inline-flex h-10 items-center gap-1.5 rounded-full px-4"
                      style={{ background: "var(--bg-assistant-card)" }}
                      aria-label="Zeus is thinking"
                    >
                      <span className="duet-typing-dot" />
                      <span className="duet-typing-dot" />
                      <span className="duet-typing-dot" />
                    </div>
                    {activePill?.label && activePill.label !== "Getting ready" && (
                      <span
                        className="duet-thinking-subtitle truncate text-[12.5px] font-medium"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {activePill.label}
                      </span>
                    )}
                  </div>
                )}

                {/* Morning Brief Card */}
                {msg.cards
                  ?.filter((c) => c.kind === "morning_brief")
                  .map((card) => (
                    <DuetCardView
                      key={card.id}
                      card={card}
                      onResolveCard={onResolveCard}
                      onOpenSession={onOpenSession}
                      onOpenArtifact={onOpenArtifact}
                      onPinArtifact={onPinArtifact}
                    />
                  ))}

                {/* A post that only repeats its card shows the card alone. */}
                {msg.content && !isCardOnly(msg) && (
                  <AssistantBubble
                    msg={msg}
                    latest={latest}
                    thread={index >= messages.length - 12 && !msg.streaming && (msg.source === "chat" || msg.source === "voice")
                      ? mentionedThread(`${msg.content}\n${msg.detail ?? ""}`, snapshot.t3.threads,
                          [snapshot.settings.coordinatorThreadId, snapshot.settings.voiceCoordinatorThreadId])
                      : null}
                    showActions={!inCall}
                    speaking={speakingMsgId === msg.id}
                    copied={copiedMsgId === msg.id}
                    onSpeak={() => handleSpeakMessage(msg)}
                    onCopy={() => handleCopyMessage(msg)}
                    onOpenSession={onOpenSession}
                    onSuggest={snapshot.connected && !sending ? (text) => {
                      isNearBottomRef.current = true;
                      void (inCall ? onSendInCall(text) : onSend(text)).catch((err) =>
                        setDictationError(err instanceof Error ? err.message : String(err)));
                    } : undefined}
                  />
                )}

                {/* Action / Approval / Question / Session / Artifact Cards */}
                {msg.cards
                  ?.filter((c) => c.kind !== "morning_brief")
                  .map((card) => (
                    <DuetCardView
                      key={card.id}
                      card={card}
                      onResolveCard={onResolveCard}
                      onOpenSession={onOpenSession}
                      onOpenArtifact={onOpenArtifact}
                      onPinArtifact={onPinArtifact}
                      onAskAboutSession={(tid, title) =>
                        void onSend(
                          card.status === "failed"
                            ? `Diagnose why "${title}" (${tid}) failed${card.prNumber ? ` on PR #${card.prNumber}` : ""}, propose the root cause, and tell me the fastest fix.`
                            : `Summarize what happened in "${title}" (${tid}) and recommend next steps.`,
                        )
                      }
                    />
                  ))}
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Floating Bottom Pill Composer (sleek, hugs mobile keyboard cleanly) */}
      <div
        ref={composerRef}
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 sm:px-6"
        style={{
          paddingTop: inCall ? 0 : 26,
          paddingBottom: "calc(var(--nav-bottom) + var(--nav-space))",
          background: `linear-gradient(to bottom, transparent 0, var(--bg-canvas) ${inCall ? 64 : 26}px)`,
        }}
      >
        <JumpToLatest visible={showScrollDown} scrollRef={scrollRef} padTop={16} solid="66%" maxWidth="max-w-2xl" cloud={false} />
        {inCall && <div ref={callIndicatorRef} className="mx-auto flex h-[116px] max-w-2xl flex-col items-center pt-5" />}
        <div className="pointer-events-auto relative mx-auto max-w-2xl">
          {/* Live Dictation Pill or Error Notice */}
          {(listening || dictationError) && (
            <div className="mb-2 flex items-center justify-between px-1">
              <div
                className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium shadow-xs"
                style={{
                  background: dictationError ? "var(--err-soft)" : "var(--bg-surface)",
                  borderColor: dictationError ? "var(--err)" : "var(--accent)",
                  color: dictationError ? "var(--err)" : "var(--accent)",
                }}
              >
                {listening && (
                  <span
                    className="h-2 w-2 animate-pulse rounded-full"
                    style={{ background: "var(--accent)" }}
                  />
                )}
                <span>{dictationError || "Dictating… tap mic to finish"}</span>
                {dictationError && (
                  <button
                    type="button"
                    onClick={() => setDictationError(null)}
                    className="ml-1 opacity-75 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}
          {/* Pending Attachment Thumbnails & File Chips Strip */}
          {pendingAttachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2 px-1">
              {pendingAttachments.map((item) => (
                <div
                  key={item.localId}
                  className="relative flex items-center gap-2 overflow-hidden rounded-2xl border shadow-xs"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: item.error ? "var(--err)" : "var(--border-subtle)",
                  }}
                >
                  {item.type === "image" && item.previewUrl ? (
                    <div className="relative h-16 w-16">
                      <img
                        src={item.previewUrl}
                        alt={item.name}
                        className="h-full w-full object-cover"
                      />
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

          {inCall && pendingAttachments.some((p) => !p.error) && (
            <p className="mb-2 px-2 text-xs" style={{ color: "var(--text-muted)" }}>Goes with the next thing you say.</p>
          )}

          {/* Main Frosted Composer Pill */}
          <div className="flex items-end gap-2">
          <form
            onSubmit={(e) => void handleSubmit(e, "chat")}
            className="duet-composer-pill relative flex min-h-[54px] min-w-0 flex-1 items-end gap-1 rounded-[27px] px-2 py-[8px] pl-2.5"
          >
            {/* Floating "+" Attachment & Quick-Action Popover */}
            {menuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="duet-glass absolute bottom-full left-0 z-30 mb-2.5 w-60 overflow-hidden rounded-2xl p-1.5 shadow-xl"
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
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    <ImageIcon className="h-4 w-4" />
                  </span>
                  <span>Add Photos</span>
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
                    onOpenNewSession();
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Terminal className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>Launch T3 Session</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void onRunMorningBrief();
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Sun className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>Run Morning Brief</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void onRunEndOfDayWrapUp();
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Moon className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>Run EOD Wrap-Up</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenMake();
                  }}
                  className="duet-hover-subtle flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Layers className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>Open Make Studio</span>
                </button>
              </div>
            )}

            {/* Left "+" Button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((v) => !v);
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title="Attach photos, files, or quick actions"
              aria-label="Add attachment or action"
            >
              <Plus className={`h-5 w-5 transition-transform ${menuOpen ? "rotate-45" : ""}`} strokeWidth={1.9} />
            </button>

            {/* Center Text Input (no focus outline/box inside pill) */}
            <textarea
              ref={textareaRef}
              rows={1}
              enterKeyHint={returnKeyHint()}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setDictationError(null);
              }}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (sendsMessage(e)) {
                  e.preventDefault();
                  void handleSubmit(undefined, "chat");
                }
              }}
              placeholder={composerPlaceholder}
              className="duet-composer-input min-h-[36px] flex-1 resize-none border-0 bg-transparent px-1 py-1.5 text-[16.5px] leading-6 shadow-none outline-none focus:border-0 focus:shadow-none focus:ring-0 focus:outline-none"
              style={{ color: "var(--text-primary)" }}
            />

            {/* Dictation. In a call the call's own mic button replaces it; typed text gets the room instead. */}
            {!inCall && (listening || !typing) && <button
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
              {listening ? <MicOff className="h-[20px] w-[20px]" /> : <Mic className="h-[20px] w-[20px]" strokeWidth={1.8} />}
            </button>}

            {(input.trim() || readyAttachments.length > 0 || hasUploading) && (
              <button
                type="submit"
                disabled={!canSend}
                className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-40"
                style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
                title="Send message"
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
          {inCall ? (
            <div ref={callControlsRef} className="flex shrink-0 gap-2" />
          ) : snapshot.coordinator.busy ? (
            <button
              type="button"
              onClick={() => void onInterrupt()}
              className="duet-glass-flat flex h-[54px] w-[54px] shrink-0 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title="Stop coordinator turn"
              aria-label="Stop"
            >
              <Square className="h-4 w-4 fill-current" />
            </button>
          ) : typing ? null : (
            <button
              type="button"
              onClick={() => {
                if (listening) {
                  try {
                    recognitionRef.current?.stop();
                  } catch {
                    // ignore
                  }
                  setListening(false);
                }
                setSpeakingMsgId(null);
                sharedVoicePlayer.unlock();
                onOpenVoiceMode();
              }}
              className="duet-glass-flat flex h-[54px] w-[54px] shrink-0 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title="Talk to Zeus (live voice mode)"
              aria-label="Talk to Zeus"
            >
              <WaveformIcon className="h-[23px] w-[23px]" />
            </button>
          )}
          </div>
        </div>
      </div>

      {/* Full-Screen Photo Lightbox */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/88 p-4 backdrop-blur-sm"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="absolute top-4 right-4 flex items-center gap-2"
            style={{ top: "max(1rem, env(safe-area-inset-top))" }}
          >
            <a
              href={lightboxImage.url}
              download={lightboxImage.name}
              onClick={(e) => e.stopPropagation()}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-md transition hover:bg-white/25"
              title="Download image"
            >
              <Download className="h-5 w-5" />
            </a>
            <button
              onClick={() => setLightboxImage(null)}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-md transition hover:bg-white/25"
              aria-label="Close preview"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <img
            src={lightboxImage.url}
            alt={lightboxImage.name}
            className="max-h-[85vh] max-w-[94vw] rounded-2xl object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
          <div className="mt-3 text-xs text-white/75">{lightboxImage.name}</div>
        </div>
      )}
    </div>
  );
};
