import { NewLine } from "./NewLine";
import { useNewLine } from "../newLine";
import { JumpToLatest } from "./JumpToLatest";
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Copy,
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
import { isIOSDevice } from "../voiceOutput";
import { mentionedThread } from "../spokenReply";
import { AssistantBubble } from "./AssistantBubble";
import { DuetCardView } from "./DuetCardView";
import { ChatFade } from "./ChatFade";
import { WaveformIcon } from "./DuetEmblem";
import { useFollowLatest } from "../followLatest";
import { KeptRows, useOlderMessages } from "../olderMessages";
import { ChannelItems } from "./ChannelItems";
import { HoldDetector, ReactionSaver, emojiName } from "../reactions";
import { ReactButton, ReactionBadges, ReactionPicker, ReactionStatus, type PickerAnchor } from "./Reactions";
import { holdSending, useDraft, useKept } from "../drafts";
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

const NO_FILES: PendingAttachment[] = [];

/** Attachments leaving the composer with a call turn. `settle(false)` puts them back. */
export interface CallAttachments { attachments: DuetAttachment[]; settle: (sent: boolean) => void }
/** The longest a spoken turn waits for a photo that is still uploading. */
const CALL_UPLOAD_WAIT_MS = 10_000;

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  channel: DuetChannel;
  messages: DuetMessage[];
  onSnapshot: (snapshot: DuetWorkspaceSnapshot) => void;
  onSend: (
    content: string,
    source?: "chat" | "voice",
    attachments?: DuetAttachment[],
  ) => Promise<void>;
  onReact: (messageId: string, emoji: string, on: boolean) => Promise<{ note?: string; message?: DuetMessage }>;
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
  messages: live,
  onSnapshot,
  onSend,
  onReact,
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
  const [input, setInput] = useDraft(channel.id);
  /** Send's place is taken by another button at once, so the second tap of a double tap must do nothing. */
  const sentAtRef = useRef(0);
  const justSent = () => Date.now() - sentAtRef.current < 600;
  const [sending, setSending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const listenTurnRef = useRef(0);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useKept(`files:${channel.id}`, NO_FILES);
  const pendingRef = useRef(pendingAttachments);
  pendingRef.current = pendingAttachments;
  const uploadsRef = useRef(new Map<string, Promise<DuetAttachment | null>>());
  const [dragging, setDragging] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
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

  const { followingRef, away, onScroll, follow } = useFollowLatest(scrollRef, channel.id);
  const history = useOlderMessages(scrollRef, channel.id, live, followingRef, channel.lastReadMessageId);
  const { messages, olderIds } = history;
  const [keptRows] = useState(() => new KeptRows<React.ReactElement>());
  const { lineId } = useNewLine(scrollRef, followingRef, channel.id, live, channel.lastReadMessageId);
  const withLine = (id: string, row: React.ReactElement) => (id === lineId ? [<NewLine key="new-line" />, row] : [row]);

  useGrowingBox(textareaRef, input, { scrollRef, nearBottomRef: followingRef, overlayRef: composerRef });

  // Reactions
  const [, redraw] = useState(0);
  const [picker, setPicker] = useState<{ id: string; anchor: PickerAnchor; focus: boolean } | null>(null);
  const [remark, setRemark] = useState<{ id: string; text: string } | null>(null);
  const [tappedId, setTappedId] = useState<string | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const onReactRef = useRef(onReact);
  onReactRef.current = onReact;
  const replaceRef = useRef(history.replace);
  replaceRef.current = history.replace;
  const [saver] = useState(() => new ReactionSaver(
    async (...args) => {
      const done = await onReactRef.current(...args);
      if (done.message) replaceRef.current(done.message);
      return done;
    }, () => redraw((n) => n + 1), (id, text) => setRemark({ id, text })));
  const [hold] = useState(() => new HoldDetector());

  useEffect(() => () => hold.cancel(), [hold]);
  useEffect(() => {
    if (!remark) return;
    const timer = window.setTimeout(() => setRemark(null), 7000);
    return () => window.clearTimeout(timer);
  }, [remark]);

  const toggleReaction = (id: string, emoji: string, on: boolean) => {
    setRemark((r) => (r?.id === id ? null : r));
    setAnnounce(on ? `You reacted with ${emojiName(emoji)}` : `You removed ${emojiName(emoji)}`);
    // Not on iPhone: Safari has no vibration for web apps.
    navigator.vibrate?.(12);
    void saver.set(id, emoji, on);
  };

  const openPicker = (id: string, el: Element, focus: boolean) => {
    const { top, left, right } = el.getBoundingClientRect();
    setSelectingId(null);
    setPicker({ id, anchor: { top, left, right }, focus });
  };

  /** Between the controls at the top and the message box, or the keyboard when that is higher. */
  const pickerRoom = useRef(() => {
    const list = scrollRef.current, view = window.visualViewport;
    const box = composerRef.current?.querySelector(".duet-composer-pill") ?? composerRef.current;
    const top = view?.offsetTop ?? 0;
    return {
      top: top + (list ? parseFloat(getComputedStyle(list).paddingTop) : 0),
      bottom: Math.min(top + (view?.height ?? window.innerHeight), box?.getBoundingClientRect().top ?? Infinity) - 8,
      width: window.innerWidth,
    };
  }).current;

  const onPress = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>("[data-hold]");
    const id = el?.closest<HTMLElement>("[data-msg]")?.dataset.msg;
    if (selectingId && id !== selectingId) setSelectingId(null);
    // Buttons and text boxes on a card keep their own behaviour.
    if (!el || !id || id === selectingId || target.closest("input,textarea,select,label,button:not([data-hold])")) {
      return hold.cancel();
    }
    hold.down(e, () => {
      navigator.vibrate?.(12);
      openPicker(id, el, false);
      // Lifting the finger must not also open a link or a photo underneath.
      const swallow = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      const lifted = () => {
        window.removeEventListener("pointerup", lifted, true);
        window.removeEventListener("pointercancel", lifted, true);
        window.setTimeout(() => window.removeEventListener("click", swallow, true), 60);
      };
      window.addEventListener("click", swallow, true);
      window.addEventListener("pointerup", lifted, true);
      window.addEventListener("pointercancel", lifted, true);
    });
  };

  /** A tap on a message shows its buttons. */
  const onTap = (e: React.MouseEvent, id: string) => {
    if ((e.target as HTMLElement).closest("a,button,input,textarea,label") || window.getSelection()?.toString()) return;
    setTappedId((cur) => (cur === id ? null : id));
  };

  const selectText = (id: string) => {
    setSelectingId(id);
    window.setTimeout(() => {
      const el = document.querySelector(`[data-msg="${CSS.escape(id)}"] [data-selecting]`);
      if (el) window.getSelection()?.selectAllChildren(el);
    }, 50);
  };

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

  // Leaving the iPhone app ends Listen (audioRest.ts), so its button must not still say Stop on return.
  useEffect(() => {
    if (!speakingMsgId || !isIOSDevice()) return;
    const left = () => { if (document.hidden) setSpeakingMsgId(null); };
    document.addEventListener("visibilitychange", left);
    return () => document.removeEventListener("visibilitychange", left);
  }, [speakingMsgId]);

  const handleSpeakMessage = (msg: DuetMessage) => {
    if (speakingMsgId === msg.id) {
      sharedVoicePlayer.stop();
      setSpeakingMsgId(null);
      return;
    }
    sharedVoicePlayer.unlock();
    setSpeakingMsgId(msg.id);
    setDictationError(null);
    const turn = ++listenTurnRef.current;
    // onEnd stays silent when the sound is blocked or stopped from elsewhere, so go by the call itself.
    void sharedVoicePlayer.speak(msg.content, {
      voiceId: snapshot.settings.voiceId,
      rate: snapshot.settings.voiceRate ?? 1.04,
      onBlocked: () => setDictationError("The phone blocked the sound. Tap Listen again."),
      onError: () => setDictationError("Could not play that reply. Tap Listen to try again."),
    }).finally(() => {
      if (listenTurnRef.current === turn) setSpeakingMsgId(null);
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

  /** For messages sent by a button, which have no text to give back. */
  const sendOrSay = (work: Promise<void>) => void work.catch((err) =>
    setDictationError(err instanceof Error ? err.message : String(err)));

  const handleSubmit = async (e?: React.FormEvent, source: "chat" | "voice" = "chat") => {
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

    follow();
    setInput("");
    const sent = pendingAttachments;
    setPendingAttachments([]);
    setSending(true);
    setDictationError(null);
    const settled = holdSending(channel.id, text);
    try {
      await onSend(text, source, atts);
      for (const p of sent) if (p.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(p.previewUrl);
    } catch (err) {
      // Not sent, so give the words and files back, ahead of anything typed since.
      setInput((cur) => [text, cur].filter(Boolean).join("\n"));
      setPendingAttachments((prev) => [...sent, ...prev]);
      setDictationError(err instanceof Error ? err.message : String(err));
    } finally {
      settled();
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

  const pickerMsg = picker && messages.find((m) => m.id === picker.id);
  const pickerUsed = pickerMsg ? saver.view(pickerMsg).filter((r) => r.by === "user").map((r) => r.emoji) : [];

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
        onScroll={() => { onScroll(); history.onScroll(); }}
        className="flex-1 overflow-x-hidden overflow-y-auto px-4 sm:px-8"
        style={{
          paddingTop: "calc(var(--bar-top) + 4.75rem)",
          paddingBottom: `calc(var(--composer-height, ${inCall ? 170 : 80}px + var(--nav-bottom) + var(--nav-space)) + 12px)`,
        }}
      >
        <div
          className="mx-auto max-w-2xl space-y-[18px]"
          onPointerDown={onPress}
          onPointerMove={(e) => hold.move(e)}
          onPointerUp={() => hold.cancel()}
          onPointerCancel={() => hold.cancel()}
          onContextMenu={(e) => {
            // Android opens its own menu on a hold. A mouse keeps its right-click menu.
            if (window.matchMedia("(pointer: coarse)").matches && !selectingId &&
              (e.target as HTMLElement).closest("[data-hold]")) e.preventDefault();
          }}
        >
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
              <ChannelItems key={channel.id} channel={channel} snapshot={snapshot} onSnapshot={onSnapshot} />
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
                    onClick={() => sendOrSay(onSend(prompt))}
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

          {history.top && (
            <div className="flex h-8 items-center justify-center text-xs" style={{ color: "var(--text-muted)" }}>
              {history.top === "more" ? <span role="status">Loading older messages…</span>
                : history.top === "start" ? <span>This is the oldest message Zeus has kept.</span>
                  : <button type="button" onClick={history.retry} className="min-h-8 underline">Couldn't load older messages. Try again</button>}
            </div>
          )}

          {/* Messages */}
          {messages.flatMap((msg, index) => withLine(msg.id, keptRows.row(msg, () => {
            const latest = index === messages.length - 1;
            const mine = msg.role === "user";
            const badgeRow = (
              <ReactionBadges
                reactions={saver.view(msg)}
                mine={mine}
                onToggle={(emoji, on) => toggleReaction(msg.id, emoji, on)}
              />
            );
            const statusRow = (
              <ReactionStatus
                answer={msg.reactionAnswer}
                remark={remark?.id === msg.id ? remark.text : undefined}
                mine={mine}
                onUndo={(emoji) => toggleReaction(msg.id, emoji, false)}
              />
            );
            const reactTo = (el: HTMLElement) =>
              openPicker(msg.id, el.closest("[data-msg]")?.querySelector("[data-hold]") ?? el, true);
            if (msg.role === "user") {
              const imageAtts = (msg.attachments ?? []).filter((a) => a.type === "image");
              const fileAtts = (msg.attachments ?? []).filter((a) => a.type === "file");

              return (
                <div key={msg.id} data-msg={msg.id} className="flex flex-col items-end gap-2" onClick={(e) => onTap(e, msg.id)}>
                  {/* Right-aligned rounded photo previews */}
                  {imageAtts.length > 0 && (
                    <div className="flex w-full flex-col items-end gap-2">
                      {imageAtts.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          data-hold
                          onClick={() => setLightboxImage({ url: img.url, name: img.name })}
                          className="group relative max-w-[84%] overflow-hidden rounded-[26px] border shadow-xs transition active:scale-[0.99] sm:max-w-[380px]"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          <img
                            src={img.url}
                            alt={img.name}
                            className={olderIds.has(msg.id) ? "block h-60 w-full object-cover" : "block max-h-[380px] w-full object-cover"}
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
                          data-hold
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
                    <div className="flex w-fit max-w-[86%] flex-col items-end sm:max-w-[78%]">
                    <div
                      data-hold
                      data-selecting={selectingId === msg.id || undefined}
                      className={`duet-bubble duet-user-bubble max-w-full whitespace-pre-wrap break-words ${msg.source === "voice" ? "duet-spoken-text" : ""}`}
                      style={{ background: "var(--bg-user-bubble)", color: "var(--text-user-bubble)" }}
                    >
                      {msg.source === "voice" && <span className="sr-only">Spoken: </span>}
                      {msg.content}
                    </div>
                    {badgeRow}
                    </div>
                  )}
                  {!msg.content && badgeRow}
                  {statusRow}
                  <div className="!-mt-1 flex items-center empty:hidden">
                    {tappedId === msg.id && msg.content && (
                      <button
                        type="button"
                        onClick={() => handleCopyMessage(msg)}
                        className="duet-hover-subtle inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-medium transition active:scale-95"
                        style={{ color: copiedMsgId === msg.id ? "var(--ok)" : "var(--text-muted)" }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {copiedMsgId === msg.id ? "Copied" : "Copy"}
                      </button>
                    )}
                    <ReactButton shown={tappedId === msg.id || !msg.content} onOpen={reactTo} />
                  </div>

                  {/* Subtle right-aligned delivery status */}
                  {!inCall && index >= messages.length - 2 && !messages.slice(index + 1).some((m) => m.role === "user" || m.content) && (
                    <div className="pr-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                      {msg.deliveryStatus === "waiting" ? "Waiting" : msg.deliveryStatus === "delivered" ? "Delivered" : "Seen"}
                    </div>
                  )}
                </div>
              );
            }

            // Assistant Message
            const activePill = msg.activities?.find((a) => a.status === "running") ?? msg.activities?.[msg.activities.length - 1];

            const bubble = Boolean(msg.content) && !isCardOnly(msg);

            return (
              <div key={msg.id} data-msg={msg.id} className="space-y-3">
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
                    <div key={card.id} data-hold>
                      <DuetCardView
                        card={card}
                        onResolveCard={onResolveCard}
                        onOpenSession={onOpenSession}
                        onOpenArtifact={onOpenArtifact}
                        onPinArtifact={onPinArtifact}
                      />
                    </div>
                  ))}

                {/* A post that only repeats its card shows the card alone. */}
                {bubble && (
                  <AssistantBubble
                    badges={badgeRow}
                    status={statusRow}
                    selecting={selectingId === msg.id}
                    onReact={reactTo}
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
                      follow();
                      sendOrSay(inCall ? onSendInCall(text) : onSend(text));
                    } : undefined}
                  />
                )}

                {/* Action / Approval / Question / Session / Artifact Cards */}
                {msg.cards
                  ?.filter((c) => c.kind !== "morning_brief")
                  .map((card) => (
                    <div key={card.id} data-hold onClick={(e) => onTap(e, msg.id)}>
                    <DuetCardView
                      card={card}
                      onResolveCard={onResolveCard}
                      onOpenSession={onOpenSession}
                      onOpenArtifact={onOpenArtifact}
                      onPinArtifact={onPinArtifact}
                      onAskAboutSession={(tid, title) =>
                        sendOrSay(onSend(
                          card.status === "failed"
                            ? `Diagnose why "${title}" (${tid}) failed${card.prNumber ? ` on PR #${card.prNumber}` : ""}, propose the root cause, and tell me the fastest fix.`
                            : `Summarize what happened in "${title}" (${tid}) and recommend next steps.`,
                        ))
                      }
                    />
                    </div>
                  ))}
                {!bubble && !msg.streaming && (
                  <div className="!mt-0 flex flex-col">
                    {badgeRow}
                    {statusRow}
                    <div className="flex">
                      <ReactButton shown={tappedId === msg.id} onOpen={reactTo} />
                    </div>
                  </div>
                )}
              </div>
            );
          }, olderIds.has(msg.id) && !msg.cards?.some((c) => c.status === "pending" || c.kind === "artifact_created") && [
            channel.id, inCall, snapshot.settings.voiceId, snapshot.settings.voiceRate, tappedId === msg.id, selectingId === msg.id,
            speakingMsgId === msg.id, copiedMsgId === msg.id, remark?.id === msg.id && remark.text, JSON.stringify(saver.view(msg)),
          ])))}
        </div>
      </div>

      <div aria-live="polite" className="sr-only">{announce}</div>
      {picker && pickerMsg && (
        <ReactionPicker
          anchor={picker.anchor}
          focus={picker.focus}
          mine={pickerMsg.role === "user"}
          used={pickerUsed}
          room={pickerRoom}
          onPick={(emoji) => {
            setPicker(null);
            toggleReaction(picker.id, emoji, !pickerUsed.includes(emoji));
          }}
          onCopy={pickerMsg.content ? () => {
            setPicker(null);
            handleCopyMessage(pickerMsg);
            setAnnounce("Copied");
          } : undefined}
          onSelectText={pickerMsg.content && !isCardOnly(pickerMsg) ? () => {
            setPicker(null);
            selectText(picker.id);
          } : undefined}
          onClose={() => setPicker(null)}
        />
      )}

      {/* Floating Bottom Pill Composer (sleek, hugs mobile keyboard cleanly) */}
      <div
        ref={composerRef}
        data-chat-bar
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 sm:px-6"
        style={{
          paddingTop: inCall ? 0 : 26,
          paddingBottom: "calc(var(--nav-bottom) + var(--nav-space))",
        }}
      >
        <ChatFade edge="bottom" inCall={inCall} />
        <JumpToLatest visible={away} onJump={follow} padTop={16} solid="66%" maxWidth="max-w-2xl" cloud={false} />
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
              onClick={() => { if (!justSent()) void onInterrupt(); }}
              className="duet-glass flex h-[54px] w-[54px] shrink-0 items-center justify-center rounded-full transition active:scale-95"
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
                if (justSent()) return;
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
              className="duet-glass flex h-[54px] w-[54px] shrink-0 items-center justify-center rounded-full transition active:scale-95"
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
            style={{ top: "max(1rem, var(--bar-top))" }}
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
