import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp,
  Check,
  Copy,
  Download,
  File as FileIcon,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  Plus,
  Square,
  Sun,
  Terminal,
  Volume2,
  VolumeX,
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
import { DuetCardView } from "./DuetCardView";
import { WaveformIcon } from "./DuetEmblem";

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
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onPinArtifact,
  onOpenNewSession,
  onOpenMake,
  onOpenVoiceMode,
}) => {
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<any>(null);
  const dictationBaseRef = useRef("");

  const SpeechRecognitionCtor =
    typeof window !== "undefined"
      ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      : null;

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distFromBottom < 140;
  };

  useEffect(() => {
    if (isNearBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, messages[messages.length - 1]?.content, messages[messages.length - 1]?.activities?.length]);

  // Always snap to bottom when switching channels
  useEffect(() => {
    isNearBottomRef.current = true;
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [channel.id]);

  // Auto-grow textarea height smoothly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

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
    void navigator.clipboard.writeText(msg.content);
    setCopiedMsgId(msg.id);
    window.setTimeout(() => {
      setCopiedMsgId((cur) => (cur === msg.id ? null : cur));
    }, 1800);
  };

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
          const uploaded = await api.uploadFile(file);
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

  const composerPlaceholder = snapshot.connected
    ? channel.id === "everything"
      ? "Message Joshette"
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
            Sent directly to Joshette &amp; your T3 Code coordinator thread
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
          paddingTop: "calc(max(0.75rem, env(safe-area-inset-top)) + 4.5rem)",
          paddingBottom: "7.5rem",
        }}
      >
        <div className="mx-auto max-w-2xl space-y-5">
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
                Message Joshette, attach photos or files, or spin up parallel T3 Code sessions across any provider.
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
          {messages.map((msg) => {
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
                          style={{ borderColor: "rgba(26, 25, 24, 0.08)" }}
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

                  {/* Creamy Plum-Vanilla User Text Bubble (#E5D4F6) */}
                  {msg.content && (
                    <div
                      className="max-w-[84%] rounded-[24px] px-4 py-2.5 text-[15.5px] leading-relaxed sm:max-w-[78%]"
                      style={{
                        background: "var(--bg-user-bubble)",
                        border: "1px solid var(--border-user-bubble)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {msg.source === "voice" && (
                        <div
                          className="mb-1 inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
                          style={{ color: "var(--accent)" }}
                        >
                          <Mic className="h-3 w-3" /> Voice
                        </div>
                      )}
                      <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                    </div>
                  )}

                  {/* Subtle right-aligned delivery status */}
                  <div className="pr-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                    {msg.deliveryStatus === "delivered" ? "Delivered" : "Seen"}
                  </div>
                </div>
              );
            }

            // Assistant Message
            const activePill = msg.activities?.find((a) => a.status === "running") ?? msg.activities?.[msg.activities.length - 1];

            return (
              <div key={msg.id} className="space-y-3">
                {/* Floating Thinking Pill while streaming */}
                {msg.streaming && (
                  <div
                    className="inline-flex items-center gap-2.5 rounded-full border px-4 py-2 text-[14px] font-medium shadow-xs"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full animate-pulse-soft"
                      style={{ background: "var(--accent)" }}
                    />
                    <span>{activePill?.label || "Getting ready"}</span>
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

                {/* Soft, borderless rounded assistant reply surface */}
                {msg.content && (
                  <div className="space-y-1.5">
                    <div
                      className="duet-prose rounded-[22px]"
                      style={{
                        background: "var(--bg-assistant-card)",
                        padding: "14px 18px",
                      }}
                    >
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                    </div>
                    {!msg.streaming && (
                      <div className="flex items-center gap-1 pl-2">
                        <button
                          type="button"
                          onClick={() => handleSpeakMessage(msg)}
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition hover:bg-black/5 active:scale-95"
                          style={{
                            color: speakingMsgId === msg.id ? "var(--accent)" : "var(--text-muted)",
                            background: speakingMsgId === msg.id ? "var(--accent-soft)" : "transparent",
                          }}
                          title={speakingMsgId === msg.id ? "Stop reading aloud" : "Listen to Joshette"}
                        >
                          {speakingMsgId === msg.id ? (
                            <>
                              <VolumeX className="h-3.5 w-3.5" />
                              <span>Stop</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="h-3.5 w-3.5" />
                              <span>Listen</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(msg)}
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition hover:bg-black/5 active:scale-95"
                          style={{
                            color: copiedMsgId === msg.id ? "var(--ok)" : "var(--text-muted)",
                          }}
                          title="Copy reply"
                        >
                          {copiedMsgId === msg.id ? (
                            <>
                              <Check className="h-3.5 w-3.5" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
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
                        void onSend(`Summarize what happened in "${title}" (${tid}) and recommend next steps.`)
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
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 pt-4 sm:px-6"
        style={{
          paddingBottom: "max(10px, env(safe-area-inset-bottom))",
          background: "linear-gradient(to top, var(--bg-canvas) 66%, transparent 100%)",
        }}
      >
        <div className="pointer-events-auto mx-auto max-w-2xl">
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

          {/* Main Frosted Composer Pill */}
          <form
            onSubmit={(e) => void handleSubmit(e, "chat")}
            className="duet-composer-pill relative flex min-h-[48px] items-end gap-1 rounded-[26px] px-1.5 py-1.5 pl-2"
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
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium transition hover:bg-black/5"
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
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium transition hover:bg-black/5"
                  style={{ color: "var(--text-primary)" }}
                >
                  <span
                    className="flex h-7 w-7 items-center justify-center rounded-lg"
                    style={{ background: "#FBF0DF", color: "#B86E18" }}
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
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition hover:bg-black/5"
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
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition hover:bg-black/5"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Sun className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>Run Morning Brief</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenMake();
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition hover:bg-black/5"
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
              enterKeyHint="send"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit(undefined, "chat");
                }
              }}
              placeholder={composerPlaceholder}
              className="duet-composer-input max-h-[140px] min-h-[36px] flex-1 resize-none border-0 bg-transparent px-1 py-1.5 text-base leading-6 shadow-none outline-none focus:border-0 focus:shadow-none focus:ring-0 focus:outline-none sm:text-[15.5px]"
              style={{ color: "var(--text-primary)" }}
            />

            {/* Right Mic Button */}
            <button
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
            </button>

            {/* Right Solid Circular Action Button (Deep Plum-Charcoal Waveform when idle -> Plum Crazy Send when ready -> Stop when busy) */}
            {snapshot.coordinator.busy ? (
              <button
                type="button"
                onClick={() => void onInterrupt()}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95"
                style={{ background: "var(--accent)", color: "#FAF3E6" }}
                title="Stop coordinator turn"
                aria-label="Stop"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : input.trim() || readyAttachments.length > 0 || hasUploading ? (
              <button
                type="submit"
                disabled={!canSend}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-40"
                style={{
                  background: "var(--accent)",
                  color: "#FAF3E6",
                }}
                title="Send message"
                aria-label="Send"
              >
                {hasUploading || sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowUp className="h-[19px] w-[19px]" strokeWidth={2.2} />
                )}
              </button>
            ) : (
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
                  sharedVoicePlayer.unlock();
                  onOpenVoiceMode();
                }}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95"
                style={{
                  background: "var(--orb-bg)",
                  color: "var(--orb-fg)",
                }}
                title="Talk to Joshette (live voice mode)"
                aria-label="Talk to Joshette"
              >
                <WaveformIcon className="h-[19px] w-[19px]" />
              </button>
            )}
          </form>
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
