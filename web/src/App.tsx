import { placeOf } from "./computers";
import { ChatFade } from "./components/ChatFade";
import { DuetCardView } from "./components/DuetCardView";
import { checkPush, configurePush, pushEnabled } from "./api";
import { HeldBack, inTurn } from "./outbox";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AlertCircle, CheckCircle2, Info, Loader2, Terminal, WifiOff, X } from "lucide-react";
import type { DuetMessage, DuetQuote, DuetWorkspaceSnapshot } from "../../server/src/types";
import { nameFromRequest } from "../../server/src/duet/makeName";
import { emitCallNotice, type CallNotice } from "./callNews";
import { api, ApiAuthError, newId, type ToastNotice } from "./api";
import { ApprovalsContext } from "./approvals";
import { useToastPlace } from "./useToastPlace";
import { forgetDrafts } from "./drafts";
import { takeForCall } from "./cite";
import { AuthGate } from "./components/AuthGate";
import { EmblemMoves } from "./emblemMotion";
import { DuetEmblem, DuetMenuIcon, DuetPluginsIcon } from "./components/DuetEmblem";
import { CALL_UPLOAD_WAIT_MS, type CallAttachments, FeedView } from "./components/FeedView";
import { useEscape } from "./useEscape";
import { markStart, reportStart } from "./startup";
import { ListedDocumentSheet } from "./components/DocumentSheet";
import { GlassNav } from "./components/GlassNav";
import { MakeView } from "./components/MakeView";
import {
  CommandPaletteModal,
  NewChannelModal,
  NewSessionModal,
  SettingsModal,
  type SettingsTab,
} from "./components/Modals";
import { PluginsSheet } from "./components/PluginsSheet";
import { RightPanel } from "./components/RightPanel";
import { SessionView } from "./components/SessionView";
import { SearchSheet } from "./components/SearchSheet";
import { Sidebar, userSessions, type ActiveNav } from "./components/Sidebar";
import { TasksView } from "./components/TasksView";
import { VoiceModeOverlay } from "./components/VoiceModeOverlay";
import { NativeCall, tellNative, useNativeCall } from "./components/NativeCall";
import { rememberDocument } from "./documentText";
import { changedElsewhere } from "./olderMessages";
import { BACKGROUND_WORK, inBackground } from "./sessionState";
import { useThemePreference, type ThemePreference } from "./theme";
import { watchViewport, reportViewport } from "./viewport";
import { useBadge, useViewing } from "./badge";
import { holdPresent, watchPresence } from "./presence";
import { restAudioInBackground } from "./audioRest";
import { isIOSDevice } from "./voiceOutput";
import { emitVoiceSentenceEvent, sharedVoicePlayer, type VoiceSentenceEvent } from "./voiceAudio";

/** The same empty list each time, so nothing sees a change. */
const NO_MESSAGES: DuetMessage[] = [];

/** How long the live stream may take to open, and then to bring the snapshot, before it is asked for on its own. */
const STREAM_OPEN_MS = 2500;
const STREAM_FIRST_MS = 8000;


/** What the bar says when T3 on the computer does not answer. Zeus keeps trying by itself, so it says so. */
export function cantReach(error: string | null | undefined): string {
  if (!error || /fetch failed|ECONN|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|timed? ?out|network|socket|aborted/i.test(error)) return "I can't reach your computer. Trying again\u2026";
  return `I can't reach your computer: ${error}`;
}

export type NativeOpenTarget = {
  question?: unknown;
  session?: unknown;
  channel?: unknown;
};

declare global {
  interface Window {
    __zeusNativeOpen?: (target?: NativeOpenTarget | null) => boolean;
  }
}

export const App: React.FC = () => {
  const {
    preference: themePreference,
    setPreference: setThemePreference,
    cyclePreference: cycleThemePreference,
  } = useThemePreference();
  const [authState, setAuthState] = useState<"checking" | "locked" | "authenticated">("checking");
  const [authError, setAuthError] = useState<string | null>(null);
  const [snapshot, showSnapshot] = useState<DuetWorkspaceSnapshot | null>(null);
  /** The live stream can bring a newer state before the answer to a tap is in. The older one must not undo it. */
  const setSnapshot = useCallback((next: React.SetStateAction<DuetWorkspaceSnapshot | null>) => showSnapshot((prev) => {
    const to = typeof next === "function" ? next(prev) : next;
    return to?.made && prev?.made && to.made.run === prev.made.run && to.made.n < prev.made.n ? prev : to;
  }), []);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Nothing has come for a while, no error either. */
  const [slowStart, setSlowStart] = useState(false);
  const [activeNav, setActiveNav] = useState<ActiveNav>(() => {
    const asked = new URLSearchParams(location.search), threadId = asked.get("session");
    return threadId ? { kind: "session", threadId } : {
    kind: "channel",
    // From a tap on a reply's alert: the chat the reply is in.
    channelId: asked.get("channel") || "everything",
    };
  });  const activeNavRef = useRef(activeNav);
  activeNavRef.current = activeNav;
  // The same tap while the app is already open, on whatever chat: the alert worker says where to go.
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has("channel")) {
      url.searchParams.delete("channel");
      history.replaceState(null, "", url);
    }
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const told = (e: MessageEvent) => {
      const channelId = (e.data as { zeusOpenChat?: unknown } | null)?.zeusOpenChat;
      if (typeof channelId === "string" && channelId) setActiveNav({ kind: "channel", channelId });
    };
    worker.addEventListener("message", told);
    return () => worker.removeEventListener("message", told);
  }, []);
  // A chat that is not there, or no longer: the main one.
  const chatGone = activeNav.kind === "channel" && activeNav.channelId !== "everything" && snapshot !== null &&
    !snapshot.channels.some((c) => c.id === activeNav.channelId);
  useEffect(() => { if (chatGone) setActiveNav({ kind: "channel", channelId: "everything" }); }, [chatGone]);
  useEffect(() => watchPresence(), []);
  useBadge(snapshot?.badge);
  useViewing(activeNav.kind === "channel" ? activeNav.channelId : null,
    authState === "authenticated" && snapshot !== null && snapshot.settings.notifyOnReply !== false, api.viewing);

  const [questionId, setQuestionId] = useState(() => new URLSearchParams(location.search).get("question"));
  // Once answered it is no longer pending, and the window says how it went.
  const questionCard = !questionId ? undefined : snapshot?.pendingCards.find(card => card.kind === "t3_question" && card.id === questionId)
    ?? Object.values(snapshot?.messagesByChannel ?? {}).flat().flatMap(m => m.cards ?? []).find(card => card.kind === "t3_question" && card.id === questionId);
  const closeQuestion = () => {
    setQuestionId(null);
    const url = new URL(location.href);
    url.searchParams.delete("question");
    history.replaceState(null, "", url);
  };
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightArtifactId, setRightArtifactId] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [voiceModeOpen, setVoiceModeOpen] = useState(false);
  // The iPhone app runs its own call audio. This page only shows that call, and never opens the microphone for it.
  const unsentRef = useRef<(words: Array<{ id: string; text: string }>) => void>(() => {});
  const nativeCall = useNativeCall((words) => unsentRef.current(words));
  const [headerMoves] = useState(() => new EmblemMoves());
  const inCall = voiceModeOpen || nativeCall !== null;
  // In a call the person is there without touching anything.
  useEffect(() => (inCall ? holdPresent() : undefined), [inCall]);
  const voiceOpenRef = useRef(false);
  voiceOpenRef.current = inCall;
  const [callSettingsOpen, setCallSettingsOpen] = useState(false);
  // The call draws itself into the chat it started in, and keeps going while the user looks around.
  const [callIndicatorSlot, setCallIndicatorSlot] = useState<HTMLElement | null>(null);
  const [callControlsSlot, setCallControlsSlot] = useState<HTMLElement | null>(null);
  const [callMiniSlot, setCallMiniSlot] = useState<HTMLElement | null>(null);
  const lastChannelIdRef = useRef<string | null>(null);
  /** Messages Zeus has not taken yet, shown in their chat so that they do not vanish while the phone is offline. */
  const [notTaken, setNotTaken] = useState<Array<{ id: string; channelId: string; content: string; files: number; quotes?: DuetQuote[] }>>([]);
  const callSendRef = useRef<((text: string, id?: string) => Promise<void>) | null>(null);
  const callAttachmentsRef = useRef<((id: string) => Promise<CallAttachments | null>) | null>(null);

  // Modals
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionProjectId, setNewSessionProjectId] = useState<string | null>(null);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [jump, setJump] = useState<{ channelId: string; messageId: string } | null>(null);

  // Native iOS shell warm-start deep link hook (zeus://open?question|session|channel).
  useEffect(() => {
    const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const open = (target?: NativeOpenTarget | null): boolean => {
      if (!target || typeof target !== "object") return false;
      const question = clean(target.question);
      const session = clean(target.session);
      const channel = clean(target.channel);
      if (session) {
        setActiveNav({ kind: "session", threadId: session });
      } else if (channel) {
        setActiveNav({ kind: "channel", channelId: channel });
      }
      if (question) {
        setQuestionId(question);
      } else if (session || channel) {
        setQuestionId(null);
      }
      if (question || session || channel) {
        setMobileMenuOpen(false);
        setSettingsTab(null);
        setCommandPaletteOpen(false);
        setSearchOpen(false);
      }
      return true;
    };
    window.__zeusNativeOpen = open;
    return () => {
      if (window.__zeusNativeOpen === open) delete window.__zeusNativeOpen;
    };
  }, []);

  // Toasts & native background notifications
  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const browserNotificationsRef = useRef(false);
  useEffect(() => {
    browserNotificationsRef.current = Boolean(snapshot?.settings.browserNotifications);
  }, [snapshot?.settings.browserNotifications]);

  const pushToast = useCallback((notice: Omit<ToastNotice, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, ...notice }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
    if (
      browserNotificationsRef.current && !(notice.session && pushEnabled()) &&
      typeof document !== "undefined" &&
      document.hidden &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      try {
        const notification = new Notification(`Zeus — ${notice.title}`, {
          body: notice.body || undefined,
          icon: "/icon-192.png?v=3",
          tag: notice.questionId,
        });
        if (notice.questionId) notification.onclick = () => {
          window.focus();
          setActiveNav({ kind: "channel", channelId: "everything" });
          setQuestionId(notice.questionId!);
        };
      } catch {
        // ignore notification errors on restricted browsers
      }
    }
  }, []);

  // Typed into an app call that ended before it could send them.
  useEffect(() => {
    unsentRef.current = (words) => {
      for (const { id, text } of words) {
        // The same id the call used, so words the server already has are not sent twice.
        void api.sendChat("everything", text, "chat", undefined, undefined, undefined, id).catch(() =>
          pushToast({ title: "Your typed message was not sent", body: text, tone: "error" }));
      }
    };
  });

  const dropToasts = useCallback((ids: string[]) => setToasts((prev) => prev.filter((t) => !ids.includes(t.id))), []);
  const toastPlace = useToastPlace(toasts, dropToasts);

  // Verify authentication status on mount & hashchange (supports #pair= / #token= / ?pair=, scrubbed immediately)
  useEffect(() => {
    let cancelled = false;

    const extractPairingParam = (): string | null => {
      const hash = window.location.hash || "";
      const hashMatch = hash.match(/(?:pair|token)=([^&]+)/);
      if (hashMatch) return decodeURIComponent(hashMatch[1]);
      const params = new URLSearchParams(window.location.search);
      return params.get("pair") || params.get("token");
    };

    const scrubUrl = () => {
      window.history.replaceState(null, "", window.location.pathname);
    };

    const tryPairFromUrl = async (): Promise<boolean> => {
      const candidate = extractPairingParam();
      if (!candidate) return false;
      scrubUrl();
      try {
        await api.authLogin(candidate);
        if (!cancelled) {
          setAuthError(null);
          setLoadError(null);
          setAuthState("authenticated");
        }
      } catch (err) {
        if (!cancelled) {
          setAuthError(err instanceof Error ? err.message : "Pairing link expired");
          setAuthState("locked");
        }
      }
      return true;
    };

    const bootstrapAuth = async () => {
      try {
        if (await tryPairFromUrl()) return;
        const status = await api.authStatus();
        if (!cancelled) {
          setAuthState(status.authenticated ? "authenticated" : "locked");
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setLoadError(msg);
          // Signing in again cannot help when Zeus itself did not answer.
          if (err instanceof ApiAuthError) {
            setAuthError(msg);
            setAuthState("locked");
          }
        }
      }
    };

    const onHashChange = () => {
      void tryPairFromUrl();
    };

    window.addEventListener("hashchange", onHashChange);
    void bootstrapAuth();
    return () => {
      cancelled = true;
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    if (authState !== "authenticated") return;
    checkPush().then((ok) => {
      if (!ok) pushToast({ title: "Alerts are off on this device", body: "Open Settings, then alerts, to turn them back on.", tone: "error" });
    }, () => console.warn("Push check failed"));
  }, [authState, pushToast]);

  // Mobile browsers can resume with an apparently open but frozen SSE connection.
  const [streamGeneration, setStreamGeneration] = useState(0);
  /** The last stream that has brought everything up to date. Set together with what it brought. */
  const [liveSessions, setLiveSessions] = useState<number | null>(null);
  const [answeredStream, setAnsweredStream] = useState(0);
  useEffect(() => {
    const resume = () => {
      if (!document.hidden) setStreamGeneration(n => n + 1);
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, []);

  const ready = authState === "authenticated" && snapshot !== null;
  useEffect(() => { if (ready) { reportStart(api.voiceEvent); } }, [ready]);
  useEffect(() => { if (authState === "authenticated") markStart("signed-in"); }, [authState]);

  /** The last whole snapshot from the stream and its name. While it is still what is shown, a returning phone need not get it again. */
  const streamedRef = useRef<{ id: string; snap: DuetWorkspaceSnapshot } | null>(null);
  const shownRef = useRef(snapshot);
  shownRef.current = snapshot;
  /** Set when a packed stream opened but nothing came out of it here. */
  const plainStreamRef = useRef(false);

  // One stream carries the snapshot and then every change
  useEffect(() => {
    if (authState !== "authenticated") return;
    let closed = false;
    let receivedSnapshot = false;
    let asking = false;

    // Only when the stream does not bring it.
    const askForSnapshot = () => {
      if (closed || receivedSnapshot || asking) return;
      asking = true;
      api
        .getSnapshot()
        .then((snap) => {
          if (!closed && !receivedSnapshot) {
            setSnapshot(snap);
            setAnsweredStream(streamGeneration);
            setLoadError(null);
          }
        })
        .catch((err) => {
          if (closed) return;
          if (err instanceof ApiAuthError) {
            setSnapshot(null);
            setAuthState("locked");
            return;
          }
          setLoadError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => { asking = false; });
    };

    const kept = streamedRef.current;
    const query = new URLSearchParams();
    if (kept && kept.snap === shownRef.current) query.set("have", kept.id);
    if (plainStreamRef.current) query.set("plain", "1");
    const es = new EventSource(`/api/events${query.size ? `?${query}` : ""}`);
    const notOpen = window.setTimeout(() => { if (es.readyState !== EventSource.OPEN) askForSnapshot(); }, STREAM_OPEN_MS);
    const nothingCame = window.setTimeout(() => {
      if (closed || receivedSnapshot) return;
      if (es.readyState === EventSource.OPEN && !plainStreamRef.current) {
        plainStreamRef.current = true;
        setStreamGeneration((n) => n + 1);
      }
      askForSnapshot();
    }, STREAM_FIRST_MS);
    // The browser retries a dropped stream, but gives up for good on an error page, as while Zeus restarts.
    let reopen = 0;
    es.onerror = () => {
      if (!closed) setLiveSessions(null);
      askForSnapshot();
      if (closed || es.readyState !== EventSource.CLOSED) return;
      window.clearTimeout(reopen);
      reopen = window.setTimeout(() => setStreamGeneration((n) => n + 1), 3000);
    };

    es.addEventListener("snapshot", (ev) => {
      try {
        const next = JSON.parse((ev as MessageEvent).data) as DuetWorkspaceSnapshot;
        if (!closed) {
          setLiveSessions(streamGeneration);
          receivedSnapshot = true;
          markStart("snapshot");
          const id = (ev as MessageEvent).lastEventId;
          streamedRef.current = id ? { id, snap: next } : null;
          setSnapshot(next);
          setAnsweredStream(streamGeneration);
          setLoadError(null);
        }
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener("snapshot_same", () => {
      if (closed) return;
      setLiveSessions(streamGeneration);
      receivedSnapshot = true;
      setAnsweredStream(streamGeneration);
      setLoadError(null);
    });

    es.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse((ev as MessageEvent).data) as DuetMessage;
        if (closed) return;
        for (const tell of changedElsewhere) tell(msg);
        setSnapshot((prev) => {
          if (!prev) return prev;
          const list = prev.messagesByChannel[msg.channelId] ?? [];
          const idx = list.findIndex((m) => m.id === msg.id);
          // A reaction to a message that has already moved to the history: it must not come back as the newest.
          if (idx < 0 && list.length && msg.createdAt < list[list.length >> 1].createdAt) return prev;
          const nextList =
            idx >= 0 ? [...list.slice(0, idx), msg, ...list.slice(idx + 1)] : [...list, msg];
          return {
            ...prev,
            messagesByChannel: {
              ...prev.messagesByChannel,
              [msg.channelId]: nextList,
            },
          };
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener("toast", (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as {
          title: string;
          body?: string;
          tone?: ToastNotice["tone"];
          session?: boolean;
          questionId?: string;
          threadId?: string;
        };
        // The reply itself is on screen.
        const at = activeNavRef.current;
        if (payload.threadId && at.kind === "session" && at.threadId === payload.threadId && !document.hidden) return;
        pushToast({
          title: payload.title,
          body: payload.body,
          tone: payload.tone ?? "info",
          session: payload.session,
          questionId: payload.questionId,
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener("call_notice", (ev) => {
      try {
        const notice = JSON.parse((ev as MessageEvent).data) as CallNotice;
        if (!closed && notice?.id && notice.text) emitCallNotice(notice);
      } catch {
        // ignore
      }
    });

    es.addEventListener("voice_sentence", (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as VoiceSentenceEvent;
        if (!closed && payload && typeof payload.messageId === "string") {
          emitVoiceSentenceEvent(payload);
        }
      } catch {
        // ignore
      }
    });

    return () => {
      closed = true;
      window.clearTimeout(reopen);
      window.clearTimeout(notOpen);
      window.clearTimeout(nothingCame);
      es.close();
    };
  }, [authState, pushToast, streamGeneration]);

  useEffect(() => watchViewport(), []);

  // The installed iPhone app cannot be measured from here, so it notes its own screen sizes in the local log.
  useEffect(() => {
    if (authState !== "authenticated") return;
    return reportViewport(api.voiceEvent);
  }, [authState]);

  useEffect(() => {
    if (authState !== "authenticated" || !isIOSDevice()) return;
    return restAudioInBackground(sharedVoicePlayer, api.voiceEvent);
  }, [authState]);

  useEscape(rightPanelOpen, () => setRightPanelOpen(false));
  useEscape(callSettingsOpen && voiceModeOpen, () => setCallSettingsOpen(false));

  // Global Ctrl+K / Cmd+K and Ctrl+Shift+V / Cmd+Shift+V shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        sharedVoicePlayer.unlock();
        setVoiceModeOpen((v) => !v);
        if (!voiceOpenRef.current) setActiveNav({ kind: "channel", channelId: "everything" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSelectNav = useCallback(
    (nav: ActiveNav) => {
      setActiveNav(nav);
      setMobileMenuOpen(false);
      if (nav.kind === "channel") {
        const ch = snapshot?.channels.find((c) => c.id === nav.channelId);
        if (ch && ch.unreadCount > 0) {
          void api.markChannelRead(nav.channelId).catch(() => undefined);
        }
      }
    },
    [snapshot?.channels],
  );

  // What Zeus finishes in the chat that is on screen has been seen.
  const openChannel = activeNav.kind === "channel" ? snapshot?.channels.find((c) => c.id === activeNav.channelId) : undefined;
  useEffect(() => {
    if (!openChannel?.unreadCount || document.hidden) return;
    const timer = window.setTimeout(() => void api.markChannelRead(openChannel.id).catch(() => {}), 800);
    return () => window.clearTimeout(timer);
  }, [openChannel?.id, openChannel?.unreadCount]);

  /** A document card in the chat opens the document over the chat, which stays where it was. */
  const handleOpenArtifact = useCallback((artifactId: string) => setDocumentId(artifactId), []);

  const handlePinArtifact = useCallback(
    async (artifactId: string) => {
      if (!snapshot) return;
      const art = snapshot.artifacts.find((a) => a.id === artifactId);
      if (!art) return;
      try {
        const res = await api.updateArtifact(artifactId, {
          pinnedToSidebar: !art.pinnedToSidebar,
        });
        setSnapshot(res.snapshot);
      } catch (err) {
        pushToast({
          title: "Could not update artifact",
          body: err instanceof Error ? err.message : String(err),
          tone: "error",
        });
      }
    },
    [snapshot, pushToast],
  );

  const handleChangeTheme = useCallback(
    (nextTheme: ThemePreference) => {
      setThemePreference(nextTheme);
      if (snapshot) {
        void api
          .updateSettings({ theme: nextTheme })
          .then(setSnapshot)
          .catch(() => undefined);
      }
    },
    [setThemePreference, snapshot],
  );

  const handleReact = useCallback(async (messageId: string, emoji: string, on: boolean) => {
    const { message, note } = await api.react(messageId, emoji, on);
    // The live stream says the same, but it may be down.
    setSnapshot((prev) => prev && {
      ...prev,
      messagesByChannel: {
        ...prev.messagesByChannel,
        [message.channelId]: (prev.messagesByChannel[message.channelId] ?? []).map((m) =>
          m.id === message.id ? { ...m, reactions: message.reactions, reactionAnswer: message.reactionAnswer } : m),
      },
    });
    return { note, message };
  }, []);

  /** For actions with no error message of their own. */
  const orTell = useCallback(async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (err) {
      pushToast({ title: "Zeus could not do that", body: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  }, [pushToast]);

  const handleResolveCard = useCallback(
    async (
      cardId: string,
      decision: "allow_once" | "always_allow" | "deny" | "respond",
      answers?: Record<string, unknown>,
    ) => {
      try {
        await api.resolveCard(cardId, decision, answers);
        if (decision === "respond") {
          setQuestionId(null);
          const url = new URL(location.href);
          url.searchParams.delete("question");
          history.replaceState(null, "", url);
          pushToast({ title: "Answer sent", tone: "success", session: true });
        }
      } catch (err) {
        if (decision === "respond") throw err;
        // Without an answer it may have worked: the card says so once Zeus is back.
        const lost = err instanceof TypeError;
        pushToast({
          title: lost ? "Zeus did not answer" : "Action failed",
          body: lost ? "This may have gone through. The card shows it once Zeus is back." : err instanceof Error ? err.message : String(err),
          tone: lost ? "warning" : "error",
        });
      }
    },
    [pushToast],
  );

  // The screen that says Zeus cannot be reached goes away by itself once it can.
  const starting = !snapshot && !loadError;
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => setSlowStart(true), 15_000);
    return () => { clearTimeout(timer); setSlowStart(false); };
  }, [starting]);
  const stuck = Boolean(loadError) && !snapshot && authState !== "locked";
  useEffect(() => {
    if (!stuck) return;
    let trying = false;
    const again = async () => {
      if (trying || document.hidden) return;
      trying = true;
      try {
        if (authState === "checking") {
          const { authenticated } = await api.authStatus();
          setAuthState(authenticated ? "authenticated" : "locked");
        } else setSnapshot(await api.getSnapshot());
        setLoadError(null);
        setStreamGeneration((n) => n + 1);
      } catch { /* the reason is on screen */ }
      trying = false;
    };
    const timer = window.setInterval(() => void again(), 3000);
    return () => window.clearInterval(timer);
  }, [stuck, authState]);

  if (authState === "locked") {
    return (
      <AuthGate
        initialError={authError}
        onUnlock={async (token) => {
          await api.authLogin(token);
          setAuthError(null);
          setAuthState("authenticated");
        }}
      />
    );
  }

  if (authState === "checking" || !snapshot) {
    return (
      <div
        className="relative flex h-[var(--screen-height)] w-screen flex-col items-center justify-center gap-3 p-6 text-center"
        style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}
      >
        {loadError ? (
          <>
            <WifiOff className="h-8 w-8" style={{ color: "var(--err)" }} />
            <h1 className="font-serif-duet text-2xl font-medium">Zeus Daemon Unreachable</h1>
            <p className="max-w-md text-xs" style={{ color: "var(--text-muted)" }}>
              {loadError}
            </p>
            <button
              onClick={() => window.location.reload()}
              className="mt-2 rounded-full px-5 py-2 text-xs font-medium text-white"
              style={{ background: "var(--accent)" }}
            >
              Retry Connection
            </button>
          </>
        ) : (
          <>
            {/* In the very middle, where index.html's starting screen has it. */}
            <DuetEmblem size={44} state="thinking" />
            <div className="absolute inset-x-0 top-[calc(50%+34px)] flex items-center justify-center gap-2 text-sm" style={{ color: "var(--text-muted)" }}>
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
              <span>{slowStart ? "Zeus has not answered yet. Still trying…" : "Connecting to Zeus for T3…"}</span>
            </div>
          </>
        )}
      </div>
    );
  }

  const activeChannel =
    activeNav.kind === "channel"
      ? snapshot.channels.find((c) => c.id === activeNav.channelId) ?? snapshot.channels[0]
      : snapshot.channels[0];

  if (activeNav.kind === "channel") lastChannelIdRef.current = activeChannel?.id ?? null;
  // Calls always live in the main channel, whichever one is open.
  const callChannel = snapshot.channels.find((c) => c.id === "everything") ?? activeChannel;
  const chatInCall = inCall && activeNav.kind === "channel" && activeChannel?.id === callChannel?.id;
  const centeredTop = inCall || (activeNav.kind !== "session" && !snapshot.coordinator.busy &&
    !(activeNav.kind === "channel" && activeNav.channelId !== "everything"));
  const needsYou =
    snapshot.pendingCards.length > 0 ||
    snapshot.t3.pendingRequests.length > 0 ||
    (snapshot.proactive?.waiting ?? 0) > 0;

  const defaultProjectIdForSession = activeNav.kind === "channel" ? activeChannel?.linkedProjectId ?? null : null;

  const hasUnreadOrPending =
    snapshot.pendingCards.length > 0 ||
    snapshot.t3.pendingRequests.length > 0 ||
    (snapshot.proactive?.waiting ?? 0) > 0 ||
    snapshot.channels.some((c) => c.unreadCount > 0);

  const initials = (snapshot.settings.userInitials || "ME").trim().slice(0, 2).toUpperCase() || "ME";

  const sessionsCurrent = snapshot.connected && liveSessions === streamGeneration;
  const sidebarProps = {
    sessionsCurrent,
    snapshot,
    activeNav,
    themePreference,
    onSelectNav: handleSelectNav,
    onOpenNewSession: (projectId?: string) => {
      setMobileMenuOpen(false);
      setNewSessionProjectId(projectId ?? null);
      setNewSessionOpen(true);
    },
    onOpenNewChannel: () => {
      setMobileMenuOpen(false);
      setNewChannelOpen(true);
    },
    onOpenSettings: (tab?: SettingsTab) => {
      setMobileMenuOpen(false);
      setSettingsTab(tab ?? "connection");
    },
    onToggleGroup: (groupId: string) => {
      void orTell(async () => setSnapshot(await api.toggleGroup(groupId)));
    },
    onChangeTheme: handleChangeTheme,
    // Drawn within the tap, so the iPhone lets the search box open the keyboard.
    onOpenSearch: () => flushSync(() => {
      setMobileMenuOpen(false);
      setSearchOpen(true);
    }),
  };

  return (
    <ApprovalsContext.Provider value={snapshot.approvals ? { status: snapshot.approvals, openSettings: () => setSettingsTab("connection") } : null}>
    <div
      className="relative flex h-[var(--app-height,var(--screen-height))] w-screen overflow-hidden"
      style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)" }}
    >
      {/* Desktop Warm Sidebar */}
      {desktopSidebarOpen && (
        <div
          className="hidden h-full border-r lg:block"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <Sidebar {...sidebarProps} />
        </div>
      )}

      {/* Mobile Slide-Out Drawer Surface */}
      <div
        className={`fixed top-0 left-0 z-20 flex h-[var(--app-height,var(--screen-height))] flex-col overflow-hidden transition-opacity duration-300 lg:hidden ${
          mobileMenuOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        }`}
        style={{
          background: "var(--bg-sidebar)",
          paddingTop: "env(safe-area-inset-top)",
        }}
      >
        <Sidebar {...sidebarProps} />
      </div>

      {/* Main Stage (slides cleanly to the right when mobile drawer opens) */}
      <main
        className={`relative z-30 flex min-w-0 flex-1 flex-col overflow-hidden transition-transform duration-300 ease-out lg:translate-x-0 lg:rounded-none ${
          mobileMenuOpen ? "translate-x-[min(82vw,320px)] rounded-l-[28px] shadow-2xl" : "translate-x-0"
        }`}
        style={{ background: "var(--bg-canvas)" }}
      >
        {/* Dimming tap-to-close scrim over shifted mobile chat */}
        {mobileMenuOpen && (
          <div
            onClick={() => setMobileMenuOpen(false)}
            className="absolute inset-0 z-40 cursor-pointer bg-black/40 lg:hidden"
            aria-label="Close navigation drawer"
          />
        )}

        {(activeNav.kind === "channel" || activeNav.kind === "tasks") && (
          <ChatFade edge="top" />
        )}

        {/* Floating Liquid-Glass Top Bar */}
        <header
          data-chat-bar
          data-controls
          className={`pointer-events-none absolute inset-x-0 top-0 z-30 items-center gap-2 px-4 ${inCall && !chatInCall ? "max-[375px]:px-2 " : ""}${
            centeredTop && !(inCall && !chatInCall)
              ? "grid grid-cols-[1fr_auto_1fr] *:first:justify-self-start *:last:justify-self-end"
              : "flex justify-between"
          }`}
          style={{ paddingTop: "var(--bar-top)" }}
        >
          {/* Left: Circular Frosted Menu Button with Unread Dot */}
          <button
            type="button"
            onClick={() => {
              if (window.innerWidth >= 1024) {
                setDesktopSidebarOpen((v) => !v);
              } else {
                setMobileMenuOpen((v) => !v);
              }
            }}
            className="duet-glass pointer-events-auto relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full transition active:scale-95"
            style={{ color: "var(--text-primary)" }}
            title="Toggle navigation"
            aria-label="Toggle navigation"
          >
            <DuetMenuIcon className="h-5 w-5" />
            {hasUnreadOrPending && (
              <span
                className="absolute top-0.5 right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-canvas)]"
                style={{ background: "var(--accent)" }}
              />
            )}
          </button>

          {/* Center: Dynamic Liquid-Glass Status Pill (Claude Duet style) or Compact Emblem */}
          {(() => {
            const activeSession =
              activeNav.kind === "session"
                ? snapshot.t3.threads.find((t) => t.threadId === activeNav.threadId) ?? null
                : null;
            const sessionStatus = (activeSession?.status || "").toLowerCase();
            const sessionThinking =
              sessionStatus === "running" ||
              sessionStatus === "working" ||
              sessionStatus === "in_progress" ||
              sessionStatus === "streaming";
            const sessionWaiting = Boolean(activeSession?.hasPendingRequest);
            const sessionBackground = Boolean(activeSession && inBackground(activeSession));
            const moves = sessionsCurrent && !loadError && !snapshot.voiceCoordinator?.busy
              ? headerMoves : null;
            const showExpandedPill =
              activeNav.kind === "session" ||
              snapshot.coordinator.busy ||
              (activeNav.kind === "channel" && activeNav.channelId !== "everything");

            if (inCall && !chatInCall) {
              return <div ref={setCallMiniSlot} className="duet-glass pointer-events-auto relative flex h-14 items-center gap-1 rounded-full pr-1.5 pl-1" role="group" aria-label="Call in progress" />;
            }

            if (chatInCall) {
              return (
                <button
                  type="button"
                  onClick={() => setCallSettingsOpen((v) => !v)}
                  className="duet-lens pointer-events-auto h-14 w-14 shrink-0 rounded-full transition active:scale-95"
                  title="Voice settings"
                  aria-label="Voice settings"
                  aria-expanded={callSettingsOpen}
                />
              );
            }

            if (!showExpandedPill) {
              return (
                <button
                  type="button"
                  onClick={() => handleSelectNav({ kind: "channel", channelId: "everything" })}
                  className="duet-lens pointer-events-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full transition active:scale-95"
                  title="Return to Everything"
                  aria-label="Zeus home"
                >
                  <DuetEmblem moves={moves} size={40} state={inCall ? "active" : "idle"} />
                </button>
              );
            }

            const pillTitle =
              activeNav.kind === "session"
                ? activeSession?.title || "T3 Session"
                : activeChannel?.name || "Everything";

            const isThinking =
              activeNav.kind === "session" ? sessionThinking && !sessionWaiting : snapshot.coordinator.busy;

            const pillSubtitle =
              activeNav.kind === "session"
                ? sessionWaiting
                  ? "Needs your input"
                  : sessionThinking
                    ? "Thinking it through"
                    : sessionBackground
                      ? BACKGROUND_WORK
                      : placeOf(activeSession, "T3 Session")
                : snapshot.coordinator.busy
                  ? "Thinking it through"
                  : activeChannel?.description || "Channel";

            return (
              <button
                type="button"
                onClick={() => handleSelectNav({ kind: "channel", channelId: "everything" })}
                className="duet-glass pointer-events-auto flex h-[48px] min-w-0 max-w-[min(56vw,270px)] items-center gap-2.5 rounded-full py-1.5 pr-3.5 pl-1.5 text-left transition active:scale-[0.98]"
                title={`${pillTitle} — Tap to return to Everything`}
              >
                {activeNav.kind === "session" ? (
                  <span
                    className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                    style={{
                      background: sessionThinking ? "var(--tint-rose-bg)" : "var(--tint-plum-bg)",
                      color: sessionThinking ? "var(--tint-rose-fg)" : "var(--tint-plum-fg)",
                    }}
                  >
                    <Terminal className="h-4 w-4" />
                    {(sessionThinking || sessionBackground) && (
                      <span
                        className="absolute right-0.5 bottom-0.5 h-2 w-2 rounded-full animate-pulse-soft"
                        style={{ background: sessionBackground ? "var(--ok)" : "var(--accent)" }}
                      />
                    )}
                  </span>
                ) : (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center">
                    <DuetEmblem
                      moves={moves}
                      size={32}
                      state={snapshot.coordinator.busy ? "thinking" : inCall ? "active" : "idle"}
                    />
                  </span>
                )}
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate text-[13.5px] font-semibold tracking-tight">
                    {pillTitle}
                  </div>
                  <div
                    className={`truncate text-[11.5px] ${isThinking ? "duet-thinking-subtitle font-medium" : ""}`}
                    style={{
                      color: sessionWaiting
                        ? "var(--warn)"
                        : isThinking
                          ? "var(--text-secondary)"
                          : "var(--text-muted)",
                    }}
                  >
                    {pillSubtitle}
                  </div>
                </div>
              </button>
            );
          })()}

          {/* Right: Frosted Glass Pill Capsule with Plugins Grid + User Initials Badge */}
          <div className="duet-glass pointer-events-auto flex shrink-0 items-center gap-1 rounded-full p-[5px] pl-2.5">
            <button
              onClick={() => setPluginsOpen(true)}
              // The smallest screens have no room for it beside the call.
              className={`${inCall && !chatInCall ? "max-[359px]:hidden " : ""}flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95`}
              style={{ color: "var(--text-primary)" }}
              title="Plugins, T3 Providers & Connectors"
              aria-label="Open plugins and connectors"
            >
              <DuetPluginsIcon className="h-[20px] w-[20px]" />
            </button>
            <button
              onClick={() => setSettingsTab("connection")}
              className="duet-glass-flat flex h-[38px] w-[38px] items-center justify-center rounded-full text-[14px] font-semibold tracking-tight transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title="Settings"
              aria-label="Open settings"
            >
              {initials}
            </button>
          </div>
        </header>

        {/* Subtle Disconnected Notice Banner (positioned below floating header when disconnected) */}
        {!snapshot.connected && (
          <div
            className="z-20 mx-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2 text-xs"
            style={{
              marginTop: "calc(var(--bar-top) + 4.25rem)",
              background: "var(--warn-soft)",
              borderColor: "var(--warn)",
              color: "var(--warn)",
            }}
          >
            <span className="min-w-0 flex-1 basis-40 break-words">
              {cantReach(snapshot.connectionError)}
            </span>
            <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <button
                onClick={() =>
                  void api
                    .connectLocal()
                    .then(setSnapshot)
                    .catch((e) =>
                      pushToast({
                        title: "Couldn't connect to your computer",
                        body: e instanceof Error ? e.message : String(e),
                        tone: "error",
                      }),
                    )
                }
                className="rounded-full px-3 py-1 text-[11px] font-medium text-white"
                style={{ background: "var(--accent)" }}
              >
                Connect
              </button>
              <button
                onClick={() => setSettingsTab("connection")}
                className="rounded-full border px-3 py-1 text-[11px] font-medium"
                style={{ borderColor: "var(--warn)", color: "var(--warn)" }}
              >
                Settings
              </button>
            </div>
          </div>
        )}

        {/* Active Center View */}
        <div className="min-h-0 flex-1">
          {activeNav.kind === "channel" && activeChannel && (
            <FeedView
              snapshot={snapshot}
              channel={activeChannel}
              messages={snapshot.messagesByChannel[activeChannel.id] ?? NO_MESSAGES}
              stream={{ open: streamGeneration, answered: answeredStream }}
              onSnapshot={setSnapshot}
              onSend={async (content, source = "chat", attachments, quotes, id = newId(), back, typed) => {
                const from = activeChannel;
                // Most are taken at once, and those need no second bubble.
                const slow = window.setTimeout(() => setNotTaken((list) => [...list, { id, channelId: from.id, content, files: attachments?.length ?? 0, quotes }]), 600);
                try {
                  await inTurn(from.id, async () => { await api.sendChat(from.id, content, source, attachments, quotes, undefined, id, typed); }, back);
                } catch (err) {
                  // The message box says why, but only while that chat is open.
                  const nav = activeNavRef.current;
                  if (!(err instanceof HeldBack) && (nav.kind !== "channel" || nav.channelId !== from.id)) pushToast({ title: `Your message in ${from.name} was not sent`, body: "It is back in that chat's message box.", tone: "error" });
                  throw err;
                } finally {
                  window.clearTimeout(slow);
                  setNotTaken((list) => (list.some((m) => m.id === id) ? list.filter((m) => m.id !== id) : list));
                }
              }}
              notTaken={notTaken.filter((m) => m.channelId === activeChannel.id)}
              onRunMorningBrief={() => orTell(api.runMorningBrief)}
              onRunEndOfDayWrapUp={() => orTell(api.runEndOfDayWrapUp)}
              onRunCheckIn={() => orTell(api.runCheckIn)}
              onReact={handleReact}
              onResolveCard={handleResolveCard}
              onOpenSession={(threadId) => setActiveNav({ kind: "session", threadId })}
              onOpenArtifact={handleOpenArtifact}
              onPinArtifact={(id) => void handlePinArtifact(id)}
              onOpenNewSession={() => setNewSessionOpen(true)}
              onOpenMake={() => setActiveNav({ kind: "make" })}
              onOpenBrainSettings={() => setSettingsTab("brain")}
              onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
              onOpenVoiceMode={() => {
                setActiveNav({ kind: "channel", channelId: "everything" });
                // The iPhone app holds its own call: there is only one to go back to.
                if (!nativeCall) setVoiceModeOpen(true);
              }}
              jump={jump}
              onJumped={() => setJump(null)}
              inCall={chatInCall}
              onCall={inCall}
              callIndicatorRef={setCallIndicatorSlot}
              callControlsRef={setCallControlsSlot}
              callAttachmentsRef={callAttachmentsRef}
              onSendInCall={async (text, id) => {
                if (!nativeCall) {
                  if (callSendRef.current) await callSendRef.current(text, id);
                  return;
                }
                // With the mic on, the app's call takes typed words and answers out loud. Files and quotes, and
                // anything typed with the mic off, go as an ordinary message.
                const taken = id ? await callAttachmentsRef.current?.(id) : null;
                if (taken?.missed.length) pushToast({ title: `${taken.missed.map((n) => `“${n}”`).join(" and ")} did not go along`, body: "It could not be uploaded in time. It is still in the message box.", tone: "warning" });
                if (!taken && !nativeCall.muted && nativeCall.stage !== "failed") { tellNative("say", text); return; }
                try {
                  await api.sendChat("everything", text, "chat", taken?.attachments, taken?.quotes, undefined, id);
                  taken?.settle(true);
                } catch (err) {
                  taken?.settle(false);
                  throw err;
                }
              }}
            />
          )}

          {activeNav.kind === "tasks" && (
            <div className="h-full">
              <TasksView
                snapshot={snapshot}
                onResolveCard={handleResolveCard}
                onOpenSession={(threadId) => setActiveNav({ kind: "session", threadId })}
                onOpenArtifact={handleOpenArtifact}
                onRunMorningBrief={() => orTell(async () => {
                  await api.runMorningBrief();
                  setActiveNav({ kind: "channel", channelId: "everything" });
                })}
                onRunEndOfDayWrapUp={() => orTell(async () => {
                  await api.runEndOfDayWrapUp();
                  setActiveNav({ kind: "channel", channelId: "everything" });
                })}
                onAddLoop={async (payload) => {
                  const res = await api.addLoop(payload);
                  setSnapshot(res.snapshot);
                }}
                onUpdateLoop={(id, patch) => orTell(async () => {
                  const res = await api.updateLoop(id, patch);
                  setSnapshot(res.snapshot);
                })}
                onEditLoop={async (id, patch, was) => {
                  const res = await api.updateLoop(id, patch, was);
                  setSnapshot(res.snapshot);
                }}
                onDeleteLoop={(id) => orTell(async () => {
                  const next = await api.deleteLoop(id);
                  setSnapshot(next);
                })}
                onCreateScheduledTask={async (payload) => {
                  const res = await api.createScheduledTask(payload);
                  setSnapshot(res.snapshot);
                  pushToast({ title: "Routine added", tone: "success" });
                }}
                onDeleteScheduledTask={(id) => orTell(async () => {
                  const next = await api.deleteScheduledTask(id);
                  setSnapshot(next);
                })}
                onRunScheduledTaskNow={(id) => orTell(async () => {
                  const res = await api.runScheduledTaskNow(id);
                  setSnapshot(res.snapshot);
                  pushToast({ title: "Scheduled task triggered", tone: "info" });
                })}
                onSyncNow={() => orTell(async () => {
                  const next = await api.syncNow();
                  setSnapshot(next);
                })}
              />
            </div>
          )}

          {activeNav.kind === "make" && (
            <div
              className="h-full"
              style={{ paddingTop: "calc(var(--bar-top) + 4.25rem)" }}
            >
              <MakeView
                artifacts={snapshot.artifacts}
                selectedId={activeNav.artifactId}
                onBack={() => setActiveNav({ kind: "make" })}
                onSelect={(id) => {
                  setActiveNav({ kind: "make", artifactId: id });
                  setRightArtifactId(id);
                }}
                onCreate={async (payload) => {
                  // Zeus can write for a minute. Whoever has gone elsewhere meanwhile is told, and not pulled back.
                  const from = activeNavRef.current;
                  const stillHere = () => activeNavRef.current === from;
                  try {
                    const res = await api.createArtifact(payload);
                    rememberDocument(res.artifact);
                    setSnapshot(res.snapshot);
                    if (stillHere()) {
                      setActiveNav({ kind: "make", artifactId: res.artifact.id });
                      setRightArtifactId(res.artifact.id);
                    } else pushToast({ title: "Your document is ready", body: `“${res.artifact.title}” is in Make.`, tone: "success" });
                    return res.artifact;
                  } catch (err) {
                    if (activeNavRef.current.kind !== "make") pushToast({ title: `“${payload.title ?? nameFromRequest(payload.generatePrompt ?? "")}” was not made`, body: err instanceof Error ? err.message : String(err), tone: "error" });
                    throw err;
                  }
                }}
                onUpdate={async (id, patch, base, began) => {
                  const res = await api.updateArtifact(id, patch, base, began);
                  rememberDocument(res.artifact);
                  setSnapshot(res.snapshot);
                  return res.artifact;
                }}
                onDelete={async (id) => {
                  const next = await api.deleteArtifact(id);
                  setSnapshot(next);
                  setActiveNav({ kind: "make" });
                }}
              />
            </div>
          )}

          {activeNav.kind === "session" && (
            <div
              className="h-full"
              style={{ paddingTop: "calc(var(--bar-top) + 4.25rem)" }}
            >
              <SessionView
                key={activeNav.threadId}
                snapshot={snapshot}
                threadId={activeNav.threadId}
                onCall={inCall}
                onAskDuet={(prompt) => {
                  setActiveNav({ kind: "channel", channelId: "everything" });
                  void orTell(() => inTurn("everything", async () => { await api.sendChat("everything", prompt, "chat"); }));
                }}
                onAfterMutation={async () => {
                  const next = await api.syncNow();
                  setSnapshot(next);
                }}
                onSendFailed={(title) => pushToast({ title: `Your message to ${title} was not sent`, body: "It is back in that session's message box.", tone: "error" })}
              />
            </div>
          )}
        </div>

        {activeNav.kind !== "session" && (
          <GlassNav
            tab={activeNav.kind === "tasks" ? "tasks" : activeNav.kind === "make" ? "cards" : "chat"}
            needsYou={needsYou}
            computerOpen={rightPanelOpen}
            onSelect={(tab) =>
              handleSelectNav(tab === "tasks" ? { kind: "tasks" } : tab === "cards" ? { kind: "make" }
                : { kind: "channel", channelId: inCall ? "everything" : lastChannelIdRef.current ?? "everything" })}
            onComputer={() => { setRightArtifactId(null); setRightPanelOpen((v) => !v); }}
          />
        )}
      </main>

      {/* Optional Desktop Right Context Panel */}
      {rightPanelOpen && (
        <RightPanel
          sessionsCurrent={sessionsCurrent}
          snapshot={snapshot}
          selectedArtifactId={rightArtifactId}
          onClose={() => setRightPanelOpen(false)}
          onOpenNewSession={() => {
            setRightPanelOpen(false);
            setNewSessionProjectId(null);
            setNewSessionOpen(true);
          }}
          onOpenSession={(threadId) => {
            if (window.innerWidth < 1280) setRightPanelOpen(false);
            setActiveNav({ kind: "session", threadId });
          }}
          onOpenMake={(artifactId) => {
            if (window.innerWidth < 1280) setRightPanelOpen(false);
            setActiveNav({ kind: "make", artifactId });
          }}
          onPinArtifact={(id) => void handlePinArtifact(id)}
          onOpenRulesSettings={() => setSettingsTab("rules")}
        />
      )}

      {documentId && (
        <ListedDocumentSheet
          id={documentId}
          onKeep={async (doc) => {
            const res = await api.createArtifact(doc);
            rememberDocument(res.artifact);
            setSnapshot(res.snapshot);
            setDocumentId(res.artifact.id);
          }}
          listed={snapshot.artifacts.find((a) => a.id === documentId)}
          onClose={() => setDocumentId(null)}
          onSave={async (id, patch, base, began) => {
            const res = await api.updateArtifact(id, patch, base, began);
            rememberDocument(res.artifact);
            setSnapshot(res.snapshot);
          }}
          onRestore={async (id, versionId) => {
            const res = await api.restoreArtifact(id, versionId);
            rememberDocument(res.artifact);
            setSnapshot(res.snapshot);
          }}
        />
      )}

      {/* Plugins & Connectors Sheet Overlay */}
      {pluginsOpen && (
        <PluginsSheet
          snapshot={snapshot}
          onClose={() => setPluginsOpen(false)}
          onSetCoordinatorModel={(providerInstanceId, model) => orTell(async () => {
            const next = await api.setCoordinatorModel(providerInstanceId, model);
            setSnapshot(next);
            pushToast({ title: "Coordinator Brain updated", body: model, tone: "success" });
          })}
          onOpenSettings={(tab) => setSettingsTab(tab ?? "connection")}
          onOpenMake={() => setActiveNav({ kind: "make" })}
          onOpenTasks={() => setActiveNav({ kind: "tasks" })}
          onOpenNewSession={() => {
            setNewSessionProjectId(null);
            setNewSessionOpen(true);
          }}
        />
      )}

      {/* Modals */}
      {newSessionOpen && (
        <NewSessionModal
          snapshot={snapshot}
          explicitProjectId={newSessionProjectId}
          defaultProjectId={defaultProjectIdForSession}
          onClose={() => {
            setNewSessionOpen(false);
            setNewSessionProjectId(null);
          }}
          onLaunch={async (payload) => {
            const res = await api.launchThread(payload);
            setSnapshot(res.snapshot);
            if (res.launched?.threadId) {
              setActiveNav({ kind: "session", threadId: res.launched.threadId });
            }
          }}
        />
      )}

      {newChannelOpen && (
        <NewChannelModal
          snapshot={snapshot}
          onClose={() => setNewChannelOpen(false)}
          onCreateGroup={async (name) => {
            const res = await api.createGroup(name);
            setSnapshot(res.snapshot);
          }}
          onCreateChannel={async (payload) => {
            const res = await api.createChannel(payload);
            setSnapshot(res.snapshot);
            setActiveNav({ kind: "channel", channelId: res.channel.id });
          }}
        />
      )}

      {settingsTab && (
        <SettingsModal
          snapshot={snapshot}
          initialTab={settingsTab}
          themePreference={themePreference}
          onChangeTheme={handleChangeTheme}
          onClose={() => setSettingsTab(null)}
          onConnectLocal={async () => {
            const next = await api.connectLocal();
            setSnapshot(next);
            pushToast({ title: "Connected to your computer", tone: "success" });
          }}
          onConnectRemote={async (origin, code) => {
            const next = await api.connectRemote(origin, code);
            setSnapshot(next);
            pushToast({ title: "Paired with remote T3 Code", tone: "success" });
          }}
          onDisconnect={async () => {
            const next = await api.disconnect();
            setSnapshot(next);
          }}
          onSyncNow={async () => {
            const next = await api.syncNow();
            setSnapshot(next);
          }}
          onUpdateSettings={async (patch) => {
            const next = await api.updateSettings(patch);
            setSnapshot(next);
          }}
          onSetCoordinatorModel={async (providerInstanceId, model) => {
            const next = await api.setCoordinatorModel(providerInstanceId, model);
            setSnapshot(next);
            pushToast({ title: "Coordinator model updated", body: model, tone: "success" });
          }}
          onBindCoordinatorThread={async (threadId) => {
            const next = await api.bindCoordinatorThread(threadId);
            setSnapshot(next);
            pushToast({ title: "Zeus's own session updated", tone: "success" });
          }}
          onAddRule={async (rule) => {
            const res = await api.addRule(rule);
            setSnapshot(res.snapshot);
          }}
          onUpdateRule={async (id, patch) => {
            const res = await api.updateRule(id, patch);
            setSnapshot(res.snapshot);
          }}
          onDeleteRule={async (id) => {
            const next = await api.deleteRule(id);
            setSnapshot(next);
          }}
          onAddMemory={async (category, content) => {
            const res = await api.addMemory(category, content);
            setSnapshot(res.snapshot);
          }}
          onDeleteMemory={async (id) => {
            const next = await api.deleteMemory(id);
            setSnapshot(next);
          }}
          onRunMorningBrief={async () => {
            await api.runMorningBrief();
            setSettingsTab(null);
            setActiveNav({ kind: "channel", channelId: "everything" });
          }}
          onRunEndOfDayWrapUp={async () => {
            await api.runEndOfDayWrapUp();
            setSettingsTab(null);
            setActiveNav({ kind: "channel", channelId: "everything" });
          }}
          onRunCheckIn={async () => {
            await api.runCheckIn();
            setSettingsTab(null);
            setActiveNav({ kind: "channel", channelId: "everything" });
          }}
          onLogout={async () => {
            if (pushEnabled()) await configurePush(false);
            await api.authLogout();
            forgetDrafts();
            // A fresh page: a message that is still being tried here would put its words back later.
            window.location.reload();
          }}
          onCreatePairing={async () => {
            return await api.authPair();
          }}
          onRotateToken={async () => {
            const res = await api.authRotate();
            pushToast({
              title: "Workspace token rotated",
              body: "All other devices have been signed out.",
              tone: "success",
            });
            return res.token;
          }}
        />
      )}

      {searchOpen && (
        <SearchSheet
          snapshot={snapshot}
          sessions={userSessions(snapshot)}
          onClose={() => setSearchOpen(false)}
          onShowMessage={(hit) => {
            setSearchOpen(false);
            setJump({ channelId: hit.channelId, messageId: hit.id });
            handleSelectNav({ kind: "channel", channelId: hit.channelId });
          }}
          onOpenChannel={(channelId) => { setSearchOpen(false); handleSelectNav({ kind: "channel", channelId }); }}
          onOpenSession={(threadId) => { setSearchOpen(false); handleSelectNav({ kind: "session", threadId }); }}
          onOpenDocument={(id) => { setSearchOpen(false); handleOpenArtifact(id); }}
        />
      )}

      {commandPaletteOpen && (
        <CommandPaletteModal
          snapshot={snapshot}
          themePreference={themePreference}
          onClose={() => setCommandPaletteOpen(false)}
          onSelectNav={handleSelectNav}
          onOpenNewSession={() => setNewSessionOpen(true)}
          onOpenNewChannel={() => setNewChannelOpen(true)}
          onOpenSettings={(tab) => setSettingsTab(tab ?? "connection")}
          onRunMorningBrief={() => orTell(async () => {
            await api.runMorningBrief();
            setActiveNav({ kind: "channel", channelId: "everything" });
          })}
          onRunEndOfDayWrapUp={() => orTell(async () => {
            await api.runEndOfDayWrapUp();
            setActiveNav({ kind: "channel", channelId: "everything" });
          })}
          onRunCheckIn={() => orTell(async () => {
            await api.runCheckIn();
            setActiveNav({ kind: "channel", channelId: "everything" });
          })}
          onToggleTheme={cycleThemePreference}
        />
      )}

      {nativeCall && <NativeCall call={nativeCall} indicatorSlot={callIndicatorSlot} controlsSlot={callControlsSlot} miniSlot={callMiniSlot} />}

      {/* Live call. It draws into the chat and floats a small bar over other views. */}
      {callChannel && (
        <VoiceModeOverlay
          open={voiceModeOpen}
          indicatorSlot={callIndicatorSlot}
          controlsSlot={callControlsSlot}
          miniSlot={callMiniSlot}
          settingsOpen={callSettingsOpen}
          onSettingsOpenChange={setCallSettingsOpen}
          sendRef={callSendRef}
          channel={callChannel}
          messages={snapshot.messagesByChannel[callChannel.id] ?? []}
          settings={snapshot.settings}
          coordinatorBusy={snapshot.voiceCoordinator?.busy ?? snapshot.coordinator.busy}
          voiceCoordinator={snapshot.voiceCoordinator}
          capabilities={snapshot.t3.capabilities}
          connected={snapshot.connected}
          onClose={() => setVoiceModeOpen(false)}
          onSnapshot={setSnapshot}
          onSendVoice={async (text, id, signal) => {
            // The main chat may not be on screen; what waits in its message box goes along all the same.
            const taken = await (callAttachmentsRef.current?.(id) ?? takeForCall(callChannel.id, CALL_UPLOAD_WAIT_MS, id));
            if (taken?.missed.length) pushToast({ title: `${taken.missed.map((n) => `“${n}”`).join(" and ")} did not go along`, body: "It could not be uploaded in time. It is still in the message box.", tone: "warning" });
            try {
              await api.sendChat(callChannel.id, text, "voice", taken?.attachments, taken?.quotes, signal, id);
              taken?.settle(true);
            } catch (err) {
              taken?.settle(false);
              throw err;
            }
          }}
          onInterrupt={async (silent?: boolean) => {
            await api.interruptCoordinator("voice", Boolean(silent));
          }}
          onUpdateSettings={async (patch) => {
            const next = await api.updateSettings(patch);
            setSnapshot(next);
          }}
          onSelectVoiceModel={async (providerInstanceId, model) => {
            const next = await api.configureVoiceModel(providerInstanceId, model);
            setSnapshot(next);
          }}
        />
      )}

      {questionId && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-3">
          <section role="dialog" aria-modal="true" aria-label="A question from a session"
            className="max-h-[85dvh] w-full max-w-lg overflow-auto rounded-2xl bg-[var(--bg-surface)] p-4">
            <button type="button" className="mb-2 rounded border px-3 py-1" onClick={closeQuestion}>Close</button>
            {questionCard ? <DuetCardView key={questionCard.id} card={questionCard}
              onResolveCard={handleResolveCard} onOpenArtifact={() => {}}
              onOpenSession={threadId => { closeQuestion(); setActiveNav({ kind: "session", threadId }); }} />
              : <p>This question is no longer pending.</p>}
          </section>
        </div>
      )}

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div
          ref={toastPlace.ref}
          data-toasts
          className="pointer-events-none fixed right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
          style={{ bottom: "calc(var(--nav-bottom) + var(--nav-space) + 4.5rem)", transform: toastPlace.lift ? `translateY(-${toastPlace.lift}px)` : undefined }}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className="duet-glass pointer-events-auto flex items-start gap-2.5 rounded-2xl px-3.5 py-2.5 shadow-lg"
              style={{
                background: "var(--bg-surface)",
                borderColor:
                  t.tone === "error"
                    ? "var(--err)"
                    : t.tone === "success"
                      ? "var(--ok)"
                      : t.tone === "warning"
                        ? "var(--warn)"
                        : "var(--glass-ring)",
              }}
            >
              {t.tone === "error" ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--err)" }} />
              ) : t.tone === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--ok)" }} />
              ) : (
                <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold">{t.title}</div>
                {t.questionId && <button type="button" className="my-1 rounded border px-3 py-2"
                  onClick={() => {
                    setActiveNav({ kind: "channel", channelId: "everything" });
                    setQuestionId(t.questionId!);
                    setToasts(prev => prev.filter(item => item.id !== t.id));
                  }}>See what it needs</button>}
                {t.says ? (
                  <div className="mt-0.5 line-clamp-4 text-[11px]" style={{ color: "var(--text-muted)" }}>{t.says}</div>
                ) : t.body && (
                  <div className="mt-0.5 line-clamp-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {t.body}
                  </div>
                )}
              </div>
              <button
                onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                className="rounded p-0.5 opacity-60 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
    </ApprovalsContext.Provider>
  );
};

export default App;
