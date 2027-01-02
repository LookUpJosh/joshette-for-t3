import { idForModel } from "../../../server/src/t3/computerIds";
import { otherComputer } from "../computers";
import { NewLine } from "./NewLine";
import { onReturn, useNewLine, type StreamState } from "../newLine";
import { JumpToLatest } from "./JumpToLatest";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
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
  Sun,
  Terminal,
  X,
} from "lucide-react";
import type {
  DuetAttachment,
  DuetChannel,
  DuetCard,
  DuetMessage,
  DuetQuote,
  DuetWorkspaceSnapshot,
} from "../../../server/src/types";
import { api, ApiAuthError, newId } from "../api";
import { heardSome, sharedVoicePlayer } from "../voiceAudio";
import { isIOSDevice } from "../voiceOutput";
import { mentionedThread } from "../spokenReply";
import { AssistantBubble } from "./AssistantBubble";
import { DuetCardView } from "./DuetCardView";
import { ChatFade } from "./ChatFade";
import { WaveformIcon } from "./DuetEmblem";
import { useFollowLatest } from "../followLatest";
import { useSelectScroll } from "../selectScroll";
import { KeptRows, useOlderMessages } from "../olderMessages";
import { ChannelItems } from "./ChannelItems";
import { ReactionSaver, emojiName } from "../reactions";
import { ReactButton, ReactionBadges, ReactionPicker, ReactionStatus, type PickerAnchor } from "./Reactions";
import { draftNow, giveBack, holdSending, useDraft, withoutSent } from "../drafts";
import { addFiles as addTo, dropFile, pasted, readyFiles, takeFiles, takeFilesForCall, useFiles } from "../files";
import { useEscape } from "../useEscape";
import { returnKeyHint, sendsMessage, useGrowingBox } from "../messageBox";
import { askingCard, foldRuns } from "../sessionRuns";
import { returnSummary, timeLine } from "../returnSummary";
import { ReturnSummary, TimeLine } from "./ReturnSummary";
import { RunHeader, SessionRun } from "./SessionRun";
import { dropArrivedDraft, holdInPlace, holdQuotes, mayHaveArrived, nothingAttached, showMessage, triedBefore, useQuotes } from "../cite";
import { CiteButton, QuoteDrafts, SentQuotes } from "./Quotes";


/** Attachments and quotes leaving the composer with a call turn. `settle(false)` puts them back. */
export interface CallAttachments { attachments: DuetAttachment[]; quotes: DuetQuote[]; missed: string[]; settle: (sent: boolean) => void }
/** The longest a spoken turn waits for a photo that is still uploading. */
export const CALL_UPLOAD_WAIT_MS = 10_000;

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  channel: DuetChannel;
  messages: DuetMessage[];
  stream: StreamState;
  onSnapshot: (snapshot: DuetWorkspaceSnapshot) => void;
  onSend: (
    content: string,
    source?: "chat" | "voice",
    attachments?: DuetAttachment[],
    quotes?: DuetQuote[],
    id?: string,
    /** Puts it back in the box when it was not sent. Of several, the last one first. */
    back?: (err: Error) => void,
    /** The user's own words from the message box, not a suggested reply or a button. */
    typed?: boolean,
  ) => Promise<void>;
  onReact: (messageId: string, emoji: string, on: boolean) => Promise<{ note?: string; message?: DuetMessage }>;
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
  /** A message to open the chat at, from the search. */
  jump?: { channelId: string; messageId: string } | null;
  onJumped?: () => void;
  /** A call is live in this channel. */
  inCall: boolean;
  /** A call is live, here or from another chat. It has the mic and the loudspeaker, so nothing else may take them. */
  onCall: boolean;
  /** Where the call puts its indicator and its mic and end buttons. */
  callIndicatorRef: (el: HTMLElement | null) => void;
  callControlsRef: (el: HTMLElement | null) => void;
  /** Sends text through the live call, so the answer comes from the same conversation. */
  onSendInCall: (content: string, id?: string) => Promise<void>;
  /** Sent from here, but not with Zeus yet. */
  notTaken?: Array<{ id: string; content: string; files: number; quotes?: DuetQuote[] }>;
  /** Lets the call take what is waiting in the composer, so a pasted picture goes with the next thing said. */
  callAttachmentsRef: React.MutableRefObject<((id: string) => Promise<CallAttachments | null>) | null>;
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

/** For copying: a picture's address works nowhere else, so its description takes its place. */
export const picturesNamed = (text: string) => text.replace(/!\[([^\]]*)\]\(\/api\/uploads\/[^)]*\)/g, (_, what: string) => (what ? `[Picture: ${what}]` : "[Picture]"));

export const FeedView: React.FC<Props> = ({
  snapshot,
  channel,
  messages: live,
  stream,
  onSnapshot,
  onSend,
  onReact,
  onRunMorningBrief,
  onRunEndOfDayWrapUp,
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onPinArtifact,
  onOpenNewSession,
  onOpenMake,
  onOpenVoiceMode,
  jump,
  onJumped,
  inCall,
  onCall,
  callIndicatorRef,
  callControlsRef,
  onSendInCall,
  notTaken = [],
  callAttachmentsRef,
}) => {
  const [input, setInput] = useDraft(channel.id);
  /** Send's place is taken by another button at once, so the second tap of a double tap must do nothing. */
  const sentAtRef = useRef(0);
  const justSent = () => Date.now() - sentAtRef.current < 600;
  const openRef = useRef(channel.id);
  openRef.current = channel.id;
  /** Fetching the older message a quote came from. */
  const [looking, setLooking] = useState(false);
  useEffect(() => { setDictationError(null); setLooking(false); }, [channel.id]);
  const [callSending, setSending] = useState(false);
  /** The chats whose message still waits for its files. Once it is on its way, the next one can follow: see outbox.ts. */
  const [preparing, setPreparing] = useState<string[]>([]);
  const preparingRef = useRef(new Set<string>());
  const sending = callSending || preparing.includes(channel.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const listenTurnRef = useRef(0);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [pendingAttachments] = useFiles(channel.id);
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

  const elsewhereRef = useRef(false);
  const { followingRef, away, onScroll, follow: followEnd, leave } = useFollowLatest(scrollRef, channel.id, elsewhereRef);
  useSelectScroll(scrollRef, followingRef);
  const history = useOlderMessages(scrollRef, channel.id, live, followingRef, channel.lastReadMessageId, elsewhereRef);
  const { messages, olderIds } = history;
  // The page closed right after a send, and Zeus had the message: it must not stand in the box as well.
  // While an old stretch is open, or while the rows still fill in, the newest are not all in the list.
  const messagesRef = useRef(messages);
  messagesRef.current = [...messages, ...live];
  /** What came back as not sent, but is in the chat after all, leaves the box again, and so does the word that it failed. */
  const dropArrived = useCallback((all = messagesRef.current) => {
    if (dropArrivedDraft(channel.id, (id) => all.some((m) => m.clientId === id))) setDictationError(null);
  }, [channel.id]);
  useEffect(() => dropArrived(), [dropArrived, messages, live]);
  // News about a session does not make the last reply an old one: its suggestions stay.
  const newestOwn = history.elsewhere ? -1 : messages.findLastIndex((m) => m.source !== "proactive");
  const follow = () => { lineToEnd(); history.toNewest(); followEnd(); };
  /** Where the newest message is, or would be. */
  const end = history.elsewhere ? Infinity : messages.length;
  const [keptRows] = useState(() => new KeptRows<React.ReactElement>());
  const jumpHere = jump?.channelId === channel.id ? jump : null;
  const jumpingRef = useRef(false);
  jumpingRef.current = Boolean(jumpHere);
  const { lineId, toEnd: lineToEnd } = useNewLine(scrollRef, followingRef, channel.id, live, channel.lastReadMessageId, jumpingRef, stream);
  // What was here when the chat was opened, or came back into view after a while, is folded.
  const upToNow = () => {
    // The phone's clock may be behind the computer's.
    const now = new Date().toISOString(), last = live.at(-1)?.createdAt ?? "";
    return { channelId: channel.id, at: last > now ? last : now };
  };
  const [foldBefore, setFoldBefore] = useState(upToNow);
  if (foldBefore.channelId !== channel.id) setFoldBefore(upToNow());
  const upToNowRef = useRef(upToNow);
  upToNowRef.current = upToNow;
  useEffect(() => onReturn(() => setFoldBefore(upToNowRef.current())), []);
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set());
  const openRun = (run: DuetMessage[]) => setOpenRuns((o) => new Set([...o, ...run.map((m) => m.id)]));
  const closeRun = (run: DuetMessage[]) => setOpenRuns((o) => new Set([...o].filter((id) => !run.some((m) => m.id === id))));
  // On return after a while, what needs the reader stands first under the line. It is worked out from what was there then.
  // Counted again when a card that waits is answered, so a session that asked something moves on with it.
  const pendingCards = snapshot.pendingCards, pendingKey = pendingCards.map((c) => c.id).join(" ");
  const summary = useMemo(() => returnSummary(messages, lineId, foldBefore.at, Date.parse(foldBefore.at), pendingCards), [lineId, foldBefore.at, messages, pendingKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // What the summary shows is not shown again below it. Without a summary the history has everything, in its place.
  const feed = useMemo(() => foldRuns(messages, foldBefore.at, lineId, pendingCards, summary?.shown, channel.id === "everything", openRuns), [messages, foldBefore.at, lineId, pendingKey, summary, channel.id, openRuns]); // eslint-disable-line react-hooks/exhaustive-deps
  const askAbout = (card: DuetCard) => (tid: string, title: string) => sendOrSay(onSend(
    card.status === "failed"
      ? `Diagnose why "${title}" (id: ${idForModel(tid)}) failed${card.prNumber ? ` on PR #${card.prNumber}` : ""}, propose the root cause, and tell me the fastest fix.`
      : `Summarize what happened in "${title}" (id: ${idForModel(tid)}) and recommend next steps.`,
  ));
  const summaryCards = useMemo(() => new Set(summary?.waiting.map((c) => c.id)), [summary]);
  const liveCard = (id: string) => { for (const m of messages) { const c = m.cards?.find((x) => x.id === id); if (c) return c; } return null; };
  const showSummary = () => scrollRef.current?.querySelector("[data-return-summary]")?.scrollIntoView({ block: "start", behavior: "smooth" });
  const times = useMemo(() => {
    const lines = new Map<string, string>();
    // A card left out for a later one takes no heading with it: the next message then gets the day.
    const drawn = new Set(feed.flatMap((x) => ("run" in x ? x.run.map((m) => m.id) : "msg" in x ? [x.msg.id] : [])));
    let before: string | undefined;
    for (const m of messages) {
      if (!drawn.has(m.id) && !summary?.shown.has(m.id)) continue;
      const label = timeLine(before, m.createdAt);
      if (label) lines.set(m.id, label);
      before = m.createdAt;
    }
    return lines;
  }, [messages, feed, summary]);
  // The time goes under the line and the summary: it belongs to the history that starts there.
  const timeOf = (id: string) => {
    const label = times.get(id) ?? (id === lineId && summary ? timeLine(undefined, messages.find((m) => m.id === id)?.createdAt ?? "") : null);
    return label ? [<TimeLine key={`time-${id}`} label={label} />] : [];
  };
  const withLine = (id: string, row: React.ReactElement | null) => [
    ...(id === lineId ? [] : timeOf(id)),
    ...(id === lineId ? [<NewLine key="new-line" />] : []),
    ...(id === lineId && summary ? [
      <ReturnSummary key="return-summary" summary={summary} onOpenSession={onOpenSession} computerOf={(id) => otherComputer(snapshot, id)?.label}
        // A question from a session that ended in a project's channel is in the main chat: its live state comes from what waits.
        renderCard={(c) => { const card = liveCard(c.id) ?? pendingCards.find((p) => p.id === c.id) ?? c; return <DuetCardView card={card} onResolveCard={onResolveCard} onOpenSession={onOpenSession} onOpenArtifact={onOpenArtifact}
          onAskAboutSession={askAbout(card)} asking={Boolean(askingCard(card, pendingCards))} question={askingCard(card, pendingCards)} />; }} />,
    ] : []),
    // The time belongs to the message, so it goes when the message is shown in the summary instead.
    ...(id === lineId && row ? timeOf(id) : []),
    ...(row ? [row] : []),
  ];

  useGrowingBox(textareaRef, input, { scrollRef, nearBottomRef: followingRef, overlayRef: composerRef });

  // Reactions
  const [, redraw] = useState(0);
  const [picker, setPicker] = useState<{ id: string; anchor: PickerAnchor } | null>(null);
  const [remark, setRemark] = useState<{ id: string; text: string } | null>(null);
  const [tappedId, setTappedId] = useState<string | null>(null);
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

  const openPicker = (id: string, el: Element) => {
    const { top, left, right } = el.getBoundingClientRect();
    setPicker({ id, anchor: { top, left, right } });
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

  const { quotes, note: quoteNote, cite, take: takeQuotes, giveBack: giveQuotesBack, remove: removeQuote } = useQuotes(textareaRef, channel.id);
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;

  /** A jump that failed on the way, and what the notice says about it. */
  const [lostJump, setLostJump] = useState<{ said: string; again: () => void } | null>(null);
  /** Goes to a message, fetching older ones if it is not on screen any more. */
  const goTo = async (messageId: string, missing: string) => {
    const list = scrollRef.current, was = followingRef.current;
    if (!list || !messageId) return;
    if (lostJump) setDictationError((e) => (e === lostJump.said ? null : e));
    setLostJump(null);
    const arrived = leave(), slow = window.setTimeout(() => setLooking(true), 250);
    let failed: unknown;
    const known = await history.find(messageId).catch((err: unknown) => { failed = err; return false; });
    window.clearTimeout(slow);
    // The reader went to another chat meanwhile.
    if (openRef.current !== channel.id) return arrived();
    setLooking(false);
    // It may be folded away among others.
    if (known) flushSync(() => setOpenRuns((o) => new Set([...o, messageId])));
    const el = known && list.querySelector<HTMLElement>(`[data-msg="${CSS.escape(messageId)}"]`);
    if (el) {
      showMessage(list, el);
      holdInPlace(list, el);
    } else followingRef.current = was;
    // Once the scroll events of that have come.
    window.setTimeout(arrived, 200);
    if (failed) {
      // The server's own refusals carry a status.
      const answered = failed instanceof ApiAuthError || Boolean((failed as { status?: number }).status);
      const said = answered ? "That message could not be opened." : "The connection was lost.";
      setLostJump({ said, again: () => void goToRef.current(messageId, missing) });
      setDictationError(said);
    } else if (!el) setDictationError(missing);
  };
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  const showQuoted = ({ messageId }: DuetQuote) => goTo(messageId ?? "", "The original message could not be found.");
  // After the chat's own effects, which open it at its end or at the "New" line.
  useEffect(() => {
    if (jumpHere) void goTo(jumpHere.messageId, "That message could not be found.").finally(() => onJumped?.());
  }, [jumpHere]);

  /** A tap on a message shows its buttons. */
  const onTap = (e: React.MouseEvent, id: string) => {
    if ((e.target as HTMLElement).closest("a,button,input,textarea,label") || window.getSelection()?.toString()) return;
    setTappedId((cur) => (cur === id ? null : id));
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

  useEscape(menuOpen, () => setMenuOpen(false));

  // Cleanup object URLs & dictation on unmount
  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort?.();
      } catch {
        // ignore
      }
      // The previews of files not sent yet are kept with them.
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
      onError: (why) => setDictationError(heardSome(why) ? why : "Could not play that reply. Tap Listen to try again."),
    }).finally(() => {
      if (listenTurnRef.current === turn) setSpeakingMsgId(null);
    });
  };

  const handleCopyMessage = (msg: DuetMessage) => {
    void navigator.clipboard.writeText(picturesNamed([msg.content, msg.detail].filter(Boolean).join("\n\n")));
    setCopiedMsgId(msg.id);
    window.setTimeout(() => {
      setCopiedMsgId((cur) => (cur === msg.id ? null : cur));
    }, 1800);
  };

  useEffect(() => {
    if (!inCall) return;
    const take = async (id: string): Promise<CallAttachments | null> => {
      const files = await takeFilesForCall(channel.id, CALL_UPLOAD_WAIT_MS, id), cited = takeQuotes();
      if (!files.files.length && !cited.length && !files.missed.length) return null;
      return {
        attachments: files.files,
        quotes: cited,
        missed: files.missed,
        settle: (ok) => {
          files.settled();
          if (ok) return;
          giveQuotesBack(cited, id);
          files.giveBack();
        },
      };
    };
    callAttachmentsRef.current = take;
    return () => { if (callAttachmentsRef.current === take) callAttachmentsRef.current = null; };
  }, [inCall, callAttachmentsRef, takeQuotes, giveQuotesBack, channel.id]);

  const addFiles = (list: FileList | File[]) => { const note = addTo(channel.id, list); if (note) setDictationError(note); };
  const removePending = (localId: string) => dropFile(channel.id, localId);
  const hasUploading = pendingAttachments.some((p) => p.uploading);
  const canSend =
    // With T3 away the message waits in Zeus. A call has nowhere to keep it.
    (snapshot.connected || !inCall) &&
    !sending &&
    !hasUploading &&
    (Boolean(input.trim()) || pendingAttachments.length > 0 || quotes.length > 0);

  /** For messages sent by a button, which have no text to give back. */
  const sendOrSay = (work: Promise<void>) => void work.catch((err) =>
    setDictationError(err instanceof Error ? err.message : String(err)));

  const handleSubmit = async (e?: React.FormEvent, source: "chat" | "voice" = "chat") => {
    e?.preventDefault();
    if (!canSend || preparingRef.current.has(channel.id)) return;
    sentAtRef.current = Date.now();
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
    }
    const here = channel.id;
    let text = input.trim();

    if (inCall) {
      setSending(true);
      setDictationError(null);
      setInput("");
      const id = newId();
      try {
        await onSendInCall(text || "Take a look at this.", id);
      } catch (err) {
        giveBack(here, text, id);
        setDictationError(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
      return;
    }

    const prepared = () => { preparingRef.current.delete(here); setPreparing((list) => list.filter((c) => c !== here)); };
    preparingRef.current.add(here);
    setPreparing((list) => [...list, here]);
    setDictationError(null);
    // A photo that did not get through is never left out: it is tried again, or nothing goes.
    const missing = await readyFiles(here);
    if (missing) {
      prepared();
      if (openRef.current === here) setDictationError(missing);
      return;
    }
    // The very message that came back goes under its old id, so it cannot be there twice. If something was added to it, ask first.
    let id = triedBefore(here, text) ?? "";
    if (!id && mayHaveArrived(here)) {
      const now = await Promise.race([api.getSnapshot().catch(() => null), new Promise<null>((done) => window.setTimeout(done, 4000, null))]);
      const all = now?.messagesByChannel[here] ?? [];
      if (dropArrivedDraft(here, (one) => all.some((m) => m.clientId === one))) {
        // The quotes above the box are what is on screen: let that catch up.
        await new Promise((done) => window.setTimeout(done));
        text = draftNow(here).trim();
        if (!text && nothingAttached(here)) return prepared();
      }
    }
    follow();
    setInput((cur) => withoutSent(cur, text));
    const cited = takeQuotes();
    id ||= newId();
    const sent = takeFiles(here, id), settled = holdSending(channel.id, text, id), quotesSettled = holdQuotes(channel.id, cited, id);
    // Not sent, so give the words and files back, ahead of anything typed since.
    let isBack = false;
    const back = () => {
      if (isBack) return;
      isBack = true;
      giveBack(here, text, id);
      sent.giveBack();
      giveQuotesBack(cited, id);
      // The page may know by now that it did arrive.
      if (openRef.current === here) dropArrived();
    };
    try {
      const going = onSend(text, source, sent.files.length ? sent.files : undefined, cited, id, back, source === "chat");
      prepared();
      await going;
    } catch (err) {
      back();
      if (openRef.current === here && !messagesRef.current.some((m) => m.clientId === id)) setDictationError(err instanceof Error ? err.message : String(err));
    } finally {
      settled();
      quotesSettled();
      sent.settled();
    }
  };

  const toggleVoice = () => {
    // The microphone takes the place of Send once the box is empty.
    if (!SpeechRecognitionCtor || justSent()) return;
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
    const { files, words } = pasted(e.clipboardData);
    if (!files.length) return;
    if (!words) e.preventDefault();
    void addFiles(files);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files?.length) {
      void addFiles(e.dataTransfer.files);
    }
  };

  const quickPrompts = [
    "Give me a morning brief across all my active sessions.",
    "Which sessions are running or waiting on me?",
    "Start a session in a new worktree to audit the tests.",
    "Make a document that sums up my active projects.",
  ];

  const pickerMsg = picker && messages.find((m) => m.id === picker.id);
  const pickerUsed = pickerMsg ? saver.view(pickerMsg).filter((r) => r.by === "user").map((r) => r.emoji) : [];

  const openVoice = () => {
    setMenuOpen(false);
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
    // Going back to a call that runs must not touch its sound.
    if (!onCall) sharedVoicePlayer.unlock();
    onOpenVoiceMode();
  };
  // The iPhone app takes the tap on "Talk to Zeus" for itself, so the menu also closes when the call begins.
  useEffect(() => { if (onCall) setMenuOpen(false); }, [onCall]);
  const typing = Boolean(input.trim());
  const hideVoice = typing && !onCall;
  const composerPlaceholder = snapshot.connected
    ? channel.id === "everything"
      ? inCall ? "Message" : "Message Zeus"
      : `Message #${channel.name}`
    : "Can't reach your computer…";

  /** One message. */
  const drawRow = (msg: DuetMessage, index: number, inRun = false): React.ReactElement[] => {
    const row = keptRows.row(msg, () => {
            const latest = index === newestOwn;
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
              openPicker(msg.id, el);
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

                  <SentQuotes quotes={msg.quotes} other="Zeus" onShow={(q) => void showQuoted(q)} />
                  {/* User Text Bubble */}
                  {msg.content && (
                    <div className="flex w-fit max-w-[86%] flex-col items-end sm:max-w-[78%]">
                    <div
                      data-cite={msg.id}
                      data-cite-by="user"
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
                  <div className="!-mt-2.5 flex min-h-[30px] items-center">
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
                    <ReactButton onOpen={reactTo} />
                  </div>

                  {/* Subtle right-aligned delivery status */}
                  {!inCall && index >= end - 2 && !messages.slice(index + 1).some((m) => m.role === "user" || m.content) && (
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
                    <div key={card.id} data-cite={msg.id} data-cite-by="assistant">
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
                    onReact={reactTo}
                    msg={msg}
                    latest={latest}
                    thread={index >= end - 12 && !msg.streaming && (msg.source === "chat" || msg.source === "voice")
                      ? mentionedThread(`${msg.content}\n${msg.detail ?? ""}`, snapshot.t3.threads,
                          [snapshot.settings.coordinatorThreadId, snapshot.settings.voiceCoordinatorThreadId])
                      : null}
                    showActions={!inCall}
                    speaking={speakingMsgId === msg.id}
                    copied={copiedMsgId === msg.id}
                    onSpeak={onCall ? undefined : () => handleSpeakMessage(msg)}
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
                    <div key={card.id} data-cite={msg.id} data-cite-by="assistant">
                    <DuetCardView
                      card={card}
                      onResolveCard={onResolveCard}
                      onOpenSession={onOpenSession}
                      onOpenArtifact={onOpenArtifact}
                      onPinArtifact={onPinArtifact}
                      artifact={card.kind === "artifact_created" ? snapshot.artifacts.find((item) => item.id === card.artifactId) : undefined}
                      onShowQuestion={summaryCards.has(card.id) ? showSummary : undefined}
                      asking={Boolean(askingCard(card, pendingCards))}
                      question={askingCard(card, pendingCards)}
                      onAskAboutSession={askAbout(card)}
                    />
                    </div>
                  ))}
                {!bubble && !msg.streaming && (
                  <div className="!mt-0 flex flex-col">
                    {badgeRow}
                    {statusRow}
                    <div className="mt-1 flex pl-1.5">
                      <ReactButton onOpen={reactTo} />
                    </div>
                  </div>
                )}
              </div>
            );
          }, olderIds.has(msg.id) && !msg.cards?.some((c) => c.status === "pending" || c.kind === "artifact_created") && [
            channel.id, inCall, onCall, snapshot.settings.voiceId, snapshot.settings.voiceRate, tappedId === msg.id,
            speakingMsgId === msg.id, copiedMsgId === msg.id, remark?.id === msg.id && remark.text, JSON.stringify(saver.view(msg)),
            msg.cards?.map((c) => c.handed?.state).join(),
          ]);
    return inRun ? [row] : withLine(msg.id, row);
  };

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
            Sent to Zeus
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
        >
          {/* Subtle Channel Banner when in a sub-channel */}
          {channel.id !== "everything" && (
            <div className="pb-1 text-center">
              <div className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium" style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                <span className="min-w-0 [overflow-wrap:anywhere]">#{channel.name}</span>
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
              <h2 className="font-serif-duet text-2xl font-medium tracking-tight [overflow-wrap:anywhere]">
                {channel.id === "everything" ? "What can I orchestrate?" : `Start in #${channel.name}`}
              </h2>
              <p
                className="mx-auto mt-1.5 max-w-md text-[13.5px] leading-relaxed"
                style={{ color: "var(--text-muted)" }}
              >
                Message Zeus, attach photos or files, or ask for work to be started on your computer.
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
          {feed.flatMap((item) => {
            if ("line" in item) return withLine(item.line, null);
            if (!("run" in item)) return drawRow(item.msg, item.index);
            const { run } = item, opened = run.some((m) => openRuns.has(m.id));
            if (!opened) return withLine(run[0].id, <SessionRun key={`run-${run[0].id}`} run={run} onOpen={() => openRun(run)} onOpenSession={onOpenSession} computerOf={(id) => otherComputer(snapshot, id)?.label} />);
            return [...withLine(run[0].id, <RunHeader key={`run-${run[0].id}`} count={run.length} onClose={() => closeRun(run)} />), ...run.flatMap((m) => drawRow(m, messages.indexOf(m), true))];
          })}

          {!history.elsewhere && notTaken.filter((m) => !live.some((had) => had.clientId === m.id)).map((m) => (
            <div key={m.id} className="flex flex-col items-end space-y-2">
              <SentQuotes quotes={m.quotes} other="Zeus" />
              {(m.content || Boolean(m.files)) && <div className="duet-bubble duet-user-bubble w-fit max-w-[86%] whitespace-pre-wrap break-words sm:max-w-[78%]" style={{ background: "var(--bg-user-bubble)", color: "var(--text-user-bubble)" }}>
                {[m.content, m.files ? `${m.files} file${m.files === 1 ? "" : "s"}` : ""].filter(Boolean).join("\n")}
              </div>}
              <div role="status" className="pr-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>Waiting for the connection</div>
            </div>
          ))}

          {history.bottom && (
            <div className="flex h-8 items-center justify-center text-xs" style={{ color: "var(--text-muted)" }}>
              {history.bottom === "more" ? <span role="status">Loading newer messages…</span>
                : <button type="button" onClick={history.retryBelow} className="min-h-8 underline">Couldn't load newer messages. Try again</button>}
            </div>
          )}
        </div>
      </div>

      <div aria-live="polite" className="sr-only">{announce}</div>
      {picker && pickerMsg && (
        <ReactionPicker
          anchor={picker.anchor}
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
          onClose={() => setPicker(null)}
        />
      )}

      <CiteButton listRef={scrollRef} onCite={cite} />

      {/* Floating Bottom Pill Composer (sleek, hugs mobile keyboard cleanly) */}
      <div
        ref={composerRef}
        data-chat-bar
        data-controls
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 sm:px-6"
        style={{
          paddingTop: inCall ? 0 : 26,
          paddingBottom: "calc(var(--nav-bottom) + var(--nav-space))",
        }}
      >
        <ChatFade edge="bottom" inCall={inCall} />
        <JumpToLatest visible={away} onJump={follow} padTop={16} solid="66%" maxWidth="max-w-2xl" cloud={false} />
        {inCall && <div ref={callIndicatorRef} className="mx-auto flex min-h-[116px] max-w-2xl flex-col items-center pt-5 pb-2" />}
        <div data-composer className="pointer-events-auto relative mx-auto max-w-2xl">
          {/* Live Dictation Pill or Error Notice */}
          {(listening || dictationError || looking) && (
            <div className="mb-2 flex items-center justify-between px-1">
              <div
                className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium shadow-xs"
                style={{
                  // Solid underneath: the chat scrolls behind it.
                  background: dictationError ? "linear-gradient(var(--err-soft), var(--err-soft)), var(--bg-canvas)" : "var(--bg-surface)",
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
                <span>{dictationError || (looking ? "Looking for the original message…" : "Dictating… tap mic to finish")}</span>
                {dictationError && dictationError === lostJump?.said && (
                  <button type="button" onClick={lostJump.again} className="min-h-8 shrink-0 font-semibold underline">Try again</button>
                )}
                {dictationError && (
                  <button
                    type="button"
                    aria-label="Close this notice"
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

          <QuoteDrafts quotes={quotes} note={quoteNote} other="Zeus" onRemove={removeQuote} />

          {inCall && (quotes.length > 0 || pendingAttachments.some((p) => !p.error)) && (
            <p className="mb-2 px-2 text-xs" style={{ color: "var(--text-muted)" }}>Goes with the next thing you say.</p>
          )}

          {/* Main Frosted Composer Pill */}
          <div className="flex items-end gap-2">
          <form
            onSubmit={(e) => void handleSubmit(e, "chat")}
            className="duet-composer-pill relative flex min-h-[54px] min-w-0 flex-1 items-end gap-1 rounded-[27px] px-2 py-[8px] pl-2.5"
          >
            {/* Left "+" Button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((v) => !v);
              }}
              className="relative before:absolute before:-inset-[4px] flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title="Attach photos, files, or quick actions"
              aria-label="Add attachment or action"
              aria-expanded={menuOpen}
              aria-controls={menuOpen ? "composer-actions" : undefined}
            >
              <Plus className={`h-5 w-5 transition-transform ${menuOpen ? "rotate-45" : ""}`} strokeWidth={1.9} />
            </button>

            {/* Floating "+" Attachment & Quick-Action Popover */}
            {menuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="duet-glass absolute bottom-full left-0 z-30 mb-2.5 w-60 overflow-y-auto rounded-2xl p-1.5 shadow-xl"
                id="composer-actions"
                style={{
                  background: "var(--bg-surface)",
                  maxHeight: "max(64px, calc(var(--app-height, 100dvh) - var(--composer-height, 160px) - 84px))",
                }}
              >
                {hideVoice && (
                  <button
                    type="button"
                    onClick={openVoice}
                    aria-label="Talk to Zeus"
                    className="duet-hover-subtle flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-[14px] font-medium"
                  >
                    <WaveformIcon className="h-7 w-7" />
                    Talk to Zeus
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    photoInputRef.current?.click();
                  }}
                  className="duet-hover-subtle flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium transition"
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
                  className="duet-hover-subtle flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium transition"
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
                  className="duet-hover-subtle flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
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
                  className="duet-hover-subtle flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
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
                  className="duet-hover-subtle flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Moon className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>Evening summary</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenMake();
                  }}
                  className="duet-hover-subtle flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Layers className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>Make</span>
                </button>
              </div>
            )}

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
            {!onCall && (listening || !typing) && <button
              type="button"
              onClick={toggleVoice}
              disabled={!SpeechRecognitionCtor}
              className="relative before:absolute before:-inset-[4px] flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-35"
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

            {(input.trim() || pendingAttachments.length > 0 || quotes.length > 0) && (
              <button
                type="submit"
                disabled={!canSend}
                className="relative before:absolute before:-inset-[3px] flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-40"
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
          ) : hideVoice ? null : (
            <button
              type="button"
              onClick={openVoice}
              className="duet-glass flex h-[54px] w-[54px] shrink-0 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title={onCall ? "Return to call" : "Talk to Zeus (live voice mode)"}
              aria-label={onCall ? "Return to call" : "Talk to Zeus"}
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
