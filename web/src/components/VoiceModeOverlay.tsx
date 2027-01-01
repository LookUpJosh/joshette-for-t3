import { ListeningTest } from "./ListeningTest";
import { SpeakerTest } from "./SpeakerTest";
import { DEFAULT_PAUSE_MS, PAUSE_CHOICES, remainingAfterReopen, saidMore, silenceFor } from "../turnPause";
import { phraseKind } from "../phrase";
import { VoiceShadow } from "../voiceShadow";
import { giveBack } from "../drafts";
import { accessoryBypassed, currentOutput, hardwareRate, hintDuplex, isIOSDevice, loadOutputMode, loadVoiceToggle, saveOutputMode, saveVoiceToggle } from "../voiceOutput";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { callOrder, HOLD_MS } from "../callOrders";
import { BEFORE_NEWS_MS, isGap, subscribeCallNotice, type CallNotice } from "../callNews";
import { createPortal } from "react-dom";
import {
  Check,
  Mic,
  MicOff,
  Square,
  Volume2,
  X,
} from "lucide-react";
import type {
  DuetChannel,
  DuetMessage,
  DuetSettings,
  DuetWorkspaceSnapshot,
  T3ProviderCapability,
} from "../../../server/src/types";
import { api, newId } from "../api";
import { CHIME_SECONDS, callChime } from "../callChime";
import { rehearseMic } from "../micRehearsal";
import { LET_GO_LIMIT_MS, MicRelease } from "../micRelease";
import { ListenGuard, micPermission, type MicPermission, type MicState } from "../listenGuard";
import {
  EchoCancelledBargeInMonitor,
  evaluateTranscriptBargeIn,
  micCracklesPlayback,
  requestEchoCancelledMicStream,
  stripEchoFromTranscript,
} from "../bargeIn";
import { heardSome, nativePreferred, sharedVoicePlayer, subscribeVoiceSentence } from "../voiceAudio";
import { DEFAULT_VOICE_ID, VOICE_OPTIONS, type VoiceOption } from "../voices";
import { CallIndicator, type CallStage } from "./CallIndicator";

const BARGE_IN_STORAGE_KEY = "zeus.voice.bargeIn";
const LEGACY_BARGE_IN_STORAGE_KEY = "joshette.voice.bargeIn";
/** Preserve the device-specific preference from earlier iOS builds. */
const BARGE_IN_CRACKLE_OPT_IN_KEY = "zeus.voice.bargeIn.allowCrackle";

function loadBargeInPreference(): boolean {
  if (typeof window === "undefined") return true;
  if (MIC_CRACKLES_PLAYBACK) {
    try {
      const saved = window.localStorage.getItem(BARGE_IN_CRACKLE_OPT_IN_KEY)
        ?? window.localStorage.getItem(BARGE_IN_STORAGE_KEY)
        ?? window.localStorage.getItem(LEGACY_BARGE_IN_STORAGE_KEY);
      return saved !== "false";
    } catch {
      return true;
    }
  }
  try {
    const raw =
      window.localStorage.getItem(BARGE_IN_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_BARGE_IN_STORAGE_KEY);
    if (raw === "false") return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

type VoicePhase =
  | "listening"
  | "recording"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "tap_to_play"
  | "muted";

interface Props {
  open: boolean;
  /** Places in the chat for the indicator and the call buttons. Null while another view is showing. */
  indicatorSlot: HTMLElement | null;
  controlsSlot: HTMLElement | null;
  /** Place in the top bar for a small version of both, used while another view is showing. */
  miniSlot: HTMLElement | null;
  settingsOpen: boolean;
  onSettingsOpenChange: (open: boolean) => void;
  /** Filled while the call is open: sends typed text as the user's turn. */
  sendRef: React.MutableRefObject<((text: string, id?: string) => Promise<void>) | null>;
  channel: DuetChannel;
  messages: DuetMessage[];
  settings: DuetSettings;
  coordinatorBusy: boolean;
  voiceCoordinator?: DuetWorkspaceSnapshot["voiceCoordinator"];
  capabilities?: T3ProviderCapability[];
  connected: boolean;
  onClose: () => void;
  onSnapshot: (snapshot: DuetWorkspaceSnapshot) => void;
  onSendVoice: (text: string, id: string, signal?: AbortSignal) => Promise<void>;
  onInterrupt: (silent?: boolean) => Promise<void>;
  onUpdateSettings: (patch: Partial<DuetSettings>) => Promise<void>;
  onSelectVoiceModel?: (providerInstanceId: string, model: string) => Promise<void>;
}

const VOICE_VERSION = "21.25.1";
/** After the phone says the mic is closed, how long its sound needs to follow. */
const MIC_RELEASE_MS = 250;
/** Words come this long after the sound of them. */
const WORDS_AFTER_SOUND_MS = 900;
const DOUBLE_TAP_MS = 500;
/** The most the first reply waits for the loudspeaker to be settled and its mic to open after that. */
const SETTLE_LIMIT_MS = 5000;
const isIOS = isIOSDevice();
const voiceBusy = (now: DuetWorkspaceSnapshot) => now.voiceCoordinator?.busy ?? now.coordinator.busy;
const IN_THE_BOX = " Your words are in the chat's message box.";
const EARLY_MIC_DELAY_MS = 250;
/** Time for iOS to leave the call route after the mic closes. */
const ROUTE_SETTLE_MS = 600;
/** Longest wait for a car to pick up its hands-free link once its own mic is open. */
const CAR_LINK_MS = 2500;

const MIC_CRACKLES_PLAYBACK =
  typeof navigator !== "undefined" && micCracklesPlayback(navigator.userAgent, isIOS);

export const VoiceModeOverlay: React.FC<Props> = ({
  open,
  indicatorSlot,
  controlsSlot,
  miniSlot,
  settingsOpen: voicePickerOpen,
  onSettingsOpenChange: setVoicePickerOpen,
  sendRef,
  channel,
  messages,
  settings,
  coordinatorBusy,
  voiceCoordinator,
  capabilities = [],
  connected,
  onClose,
  onSnapshot,
  onSendVoice,
  onInterrupt,
  onUpdateSettings,
  onSelectVoiceModel,
}) => {
  const [phase, setPhase] = useState<VoicePhase>("muted");
  const [error, setError] = useState<string | null>(null);
  const [nativeMode, setNativeMode] = useState(nativePreferred);
  const [softwareEcho, setSoftwareEcho] = useState(() => loadVoiceToggle("softwareEcho"));
  const [earlyMic, setEarlyMic] = useState(() => loadVoiceToggle("earlyMic"));
  const [outputMode, setOutputMode] = useState(loadOutputMode);
  const [routeInfo, setRouteInfo] = useState("");
  /** iOS put the reply on the earpiece and will only move it during a tap. */
  const [onEarpiece, setOnEarpiece] = useState(false);
  useEffect(() => {
    sharedVoicePlayer.onEarpiece = setOnEarpiece;
    return () => { sharedVoicePlayer.onEarpiece = null; };
  }, []);
  const [audioInfo, setAudioInfo] = useState("");
  const [testing, setTesting] = useState(false);
  const talkTestRef = useRef(false);
  const [talkResult, setTalkResult] = useState("");
  const [longTest, setLongTest] = useState<"on" | "off" | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>(VOICE_OPTIONS);
  const [whisperAvailable, setWhisperAvailable] = useState(false);
  const [useWhisperMode, setUseWhisperMode] = useState(false);
  const [micUnavailable, setMicUnavailable] = useState(false);
  /** The reply has ended and the mic is about to open: the mic button already means Mute. */
  const [replyOver, setReplyOver] = useState(false);
  const [bargeInEnabled, setBargeInEnabled] = useState<boolean>(loadBargeInPreference);
  /** iOS is playing on the phone instead of the connected car while the mic is open, so talk-over rests for this call. */
  const [inCar, setInCar] = useState(false);
  const talkOver = bargeInEnabled && !inCar;
  const [audioLevel, setAudioLevel] = useState(0);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [savingVoiceModel, setSavingVoiceModel] = useState(false);

  // Applies the picked voice immediately, before the save round-trip updates `settings`
  const [pendingVoiceId, setPendingVoiceId] = useState<string | null>(null);
  const voiceSwitchRef = useRef(0);
  const resumeAfterPreviewRef = useRef(false);
  const selectedVoiceId = pendingVoiceId ?? settings.voiceId ?? DEFAULT_VOICE_ID;
  const selectedRate = settings.voiceRate ?? 1.04;
  const autoListen = settings.voiceAutoListen ?? true;
  const pauseMs = settings.voicePauseMs ?? DEFAULT_PAUSE_MS;
  const pauseMsRef = useRef(pauseMs);
  pauseMsRef.current = pauseMs;
  /** The shadow test of a faster reply (docs/voice-shadow.md). It only watches: a fault in it must never reach the call. */
  const shadowOnRef = useRef(false);
  shadowOnRef.current = settings.voiceShadow === true;
  const shadowRef = useRef<VoiceShadow | null>(null);
  const shadowChannelRef = useRef(channel.id);
  shadowChannelRef.current = channel.id;
  const shadow = (act: (s: VoiceShadow) => void) => {
    if (!shadowOnRef.current) return;
    try { act(shadowRef.current ??= new VoiceShadow({ ask: api.voiceShadow, channelId: () => shadowChannelRef.current })); } catch { /* the call goes on */ }
  };

  const selectedVoice = useMemo(
    () => voices.find((v) => v.id === selectedVoiceId) ?? voices[0],
    [voices, selectedVoiceId],
  );

  const enabledCapabilities = useMemo(() => {
    const enabled = capabilities.filter((c) => c.enabled !== false && c.models.length > 0);
    return enabled.length > 0 ? enabled : capabilities.filter((c) => c.models.length > 0);
  }, [capabilities]);

  const activeVoiceModelKey =
    voiceCoordinator?.providerInstanceId && voiceCoordinator?.model
      ? `${voiceCoordinator.providerInstanceId}::${voiceCoordinator.model}`
      : "";

  // Live refs avoid stale closures inside SpeechRecognition / Web Audio callbacks
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const phaseRef = useRef<VoicePhase>(phase);
  phaseRef.current = phase;
  const busyRef = useRef(coordinatorBusy);
  busyRef.current = coordinatorBusy;
  const settingsOpenRef = useRef(voicePickerOpen);
  settingsOpenRef.current = voicePickerOpen;
  const openRef = useRef(open);
  openRef.current = open;
  const autoListenRef = useRef(autoListen);
  autoListenRef.current = autoListen;
  sharedVoicePlayer.onEvent = api.voiceEvent;
  sharedVoicePlayer.inCall = open;
  sharedVoicePlayer.trackEcho = softwareEcho && talkOver;
  // The native player goes to the earpiece while the mic is open, so these replies use the media stream.
  sharedVoicePlayer.streamToSpeaker = isIOS && softwareEcho && talkOver && outputMode === "speaker";
  const nativeReplies = nativeMode && !sharedVoicePlayer.streamToSpeaker;
  const bargeInEnabledRef = useRef(talkOver);
  bargeInEnabledRef.current = talkOver;
  const useWhisperModeRef = useRef(useWhisperMode);
  useWhisperModeRef.current = useWhisperMode;
  const voiceIdRef = useRef(selectedVoiceId);
  voiceIdRef.current = selectedVoiceId;
  const voiceRateRef = useRef(selectedRate);
  voiceRateRef.current = selectedRate;
  const channelIdRef = useRef(channel.id);
  channelIdRef.current = channel.id;

  const recognitionRef = useRef<any>(null);
  const transcriptRef = useRef("");
  const committedPrefixRef = useRef("");
  const lastSpeechAtRef = useRef(0);
  /** What has been understood of this turn so far, for the screen. */
  const [heard, setHeard] = useState("");
  /** The user asked for a moment: until then a quiet mic stays open and nothing is sent or said. */
  const holdUntilRef = useRef(0);
  const [holding, setHolding] = useState(false);
  const hold = (on: boolean) => { holdUntilRef.current = on ? Date.now() + HOLD_MS : 0; setHolding(on); };
  const isHolding = () => holdUntilRef.current > Date.now();
  /** What has been said and waits to be sent. */
  const pendingWords = () => (isHolding() ? "" : transcriptRef.current.trim());
  /** The recogniser in use has really opened. */
  const micHotRef = useRef(false);
  const silenceTimerRef = useRef<number | null>(null);
  /** When the words so far are sent, if nothing more comes. */
  const submitAtRef = useRef(0);
  const restartTimerRef = useRef<number | null>(null);
  const iosHangRetriesRef = useRef(0);
  const submittingRef = useRef(false);
  const waitingForReplyRef = useRef(false);
  const activeStreamMessageIdRef = useRef<string | null>(null);
  const blockedStreamMessageIdRef = useRef<string | null>(null);
  const baselineVoiceAssistantIdRef = useRef<string | null>(null);
  const spokenMessageIdsRef = useRef<Set<string>>(new Set());
  const interruptedMessageIdsRef = useRef<Set<string>>(new Set());
  const blockedReplyTextRef = useRef<string | null>(null);

  // Full-duplex barge-in refs
  const spokenHistoryRef = useRef<string[]>([]);
  const currentChunkRef = useRef("");
  const streamStillGeneratingRef = useRef(false);
  const bargeInMonitorRef = useRef<EchoCancelledBargeInMonitor | null>(null);
  const bargeInRecRef = useRef<any>(null);
  const bargeInRetryTimerRef = useRef<number | null>(null);
  const bargeInEchoPrefixRef = useRef("");
  const bargeInTriggeredRef = useRef(false);
  const postBargeInGraceRef = useRef(false);
  /** When talk-over last stopped a reply, until it is known whether words followed. */
  const talkedOverAtRef = useRef(0);
  const settleTalkOver = useCallback((how: string) => {
    if (!talkedOverAtRef.current) return;
    api.voiceEvent("talk-over result", `${how} after ${((performance.now() - talkedOverAtRef.current) / 1000).toFixed(1)}s`);
    talkedOverAtRef.current = 0;
  }, []);

  // Finished work waiting for a gap
  const newsRef = useRef<CallNotice[]>([]);
  /** The mic has just closed for an update that has not begun. */
  const tellingRef = useRef<CallNotice | null>(null);
  const repliedRef = useRef(false);
  const listeningSinceRef = useRef(0);
  const lastSoundAtRef = useRef(0);

  // Desktop mic level meter & optional Whisper MediaRecorder refs
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const meterAudioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const SpeechRecognitionCtor =
    typeof window !== "undefined"
      ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      : null;

  const toggleBargeIn = useCallback(() => {
    setBargeInEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(
          MIC_CRACKLES_PLAYBACK ? BARGE_IN_CRACKLE_OPT_IN_KEY : BARGE_IN_STORAGE_KEY,
          next ? "true" : "false",
        );
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    api
      .voiceConfig()
      .then((cfg) => {
        if (cfg.voices?.length) setVoices(cfg.voices);
        setWhisperAvailable(Boolean(cfg.whisperEnabled));
      })
      .catch(() => {
        // fallback catalog already loaded
      });
    if (connected) {
      void api.voiceWarm().catch(() => {
        // best-effort prewarm of fast voice thread + TTS WebSocket
      });
    }
  }, [open, connected]);

  useEffect(() => { void callChime.load(); }, []);

  const callOpenedAtRef = useRef(0);
  const audioCheckedRef = useRef(false);
  /** The first mic of the call has closed and the loudspeaker was settled again. */
  const settledRef = useRef(false);
  /** That settling, while it runs. The first reply's mic must not open before it is over. */
  const settlingRef = useRef<Promise<void> | null>(null);
  const [micRelease] = useState(() => new MicRelease());
  /** The app is away. Kept here: the listener below is replaced whenever the screen is redrawn, also while away. */
  const awayRef = useRef(false);
  /** The "not hearing you" tap was used and no word has come since, so only a reload is left to offer. */
  const tappedDeafRef = useRef(false);
  /** How often the app was left and has come back. A settling begun before leaving is out of date. */
  const leftCountRef = useRef(0);
  const [returns, setReturns] = useState(0);
  /** Set while a reply was left playing: how far the voice had got, and when. */
  const leftReplyRef = useRef<{ clock: (() => number) | null; from: number; at: number } | null>(null);
  /** A reply the app was left in is still being woken. */
  const wakingRef = useRef(false);
  /** Closes the mic of the rehearsal before the first reply, if it is running. */
  const stopRehearsalRef = useRef<(() => void) | null>(null);
  /** Leaves a trace of each step of listening, so a silent call can be explained. Never what was said. */
  const micStep = useCallback((step: string) => {
    const session = (navigator as Navigator & { audioSession?: { type: string; state?: string } }).audioSession;
    api.voiceEvent("mic", `${step} / ${((performance.now() - callOpenedAtRef.current) / 1000).toFixed(1)}s into call / context ${
      sharedVoicePlayer.contextState()} / session ${session?.type ?? "unsupported"} ${session?.state ?? ""}`);
  }, []);
  /** The mic is open, so the user can talk. The first time in a call this plays the start chime. */
  const micOpened = useCallback(async () => {
    // A phone can hold audio that says it is running and plays nothing. Find out now, not when the reply is silent.
    // Once per call: later turns and interruptions must not have their audio touched.
    if (!audioCheckedRef.current) void sharedVoicePlayer.checkAlive().then((fixed) => { if (fixed && openRef.current) micStep("audio " + fixed); });
    audioCheckedRef.current = true;
    if (!(await callChime.ready(sharedVoicePlayer.getAudioContext()))) return;
    const waited = `mic open after ${((performance.now() - callOpenedAtRef.current) / 1000).toFixed(1)}s`;
    void currentOutput().then(({ kind, external }) => `${kind}${external ? " / headphones" : ""}`, () => "unknown")
      .then((where) => api.voiceEvent("start-chime", `${waited} / direct / system ${where}`));
  }, [micStep]);

  const [micState, setMicState] = useState<MicState>("opening");
  const permissionRef = useRef<MicPermission>("unknown");
  /** What to do when listening goes wrong. Filled in below, once those functions exist. */
  const recoverRef = useRef<{ retry: (afterMs: number, why: string) => void; giveUp: (message: string, why: string) => void } | null>(null);
  const [guard] = useState(() => new ListenGuard({
    show: (state) => {
      setMicState(state);
      if (state === "deaf") micStep("not hearing, tap offered");
    },
    retry: (afterMs, why) => recoverRef.current?.retry(afterMs, why),
    giveUp: (message, why) => recoverRef.current?.giveUp(message, why),
  }, isIOS));
  useEffect(() => { void micPermission().then((p) => { permissionRef.current = p; }); }, [open]);


  const clearTimers = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    guard.clear();
  }, [guard]);

  const stopBargeInWatch = useCallback(() => {
    micLiveRef.current = false;
    if (bargeInRetryTimerRef.current !== null) {
      window.clearTimeout(bargeInRetryTimerRef.current);
      bargeInRetryTimerRef.current = null;
    }
    if (bargeInMonitorRef.current) {
      const summary = bargeInMonitorRef.current.summary();
      if (summary) api.voiceEvent("talk-over unused", summary);
      sharedVoicePlayer.noteEcho(bargeInMonitorRef.current.echo());
      bargeInMonitorRef.current.stop();
      bargeInMonitorRef.current = null;
    }
    const rec = bargeInRecRef.current;
    bargeInRecRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
    }
  }, []);

  const stopAudioMeter = useCallback(() => {
    if (meterRafRef.current !== null) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (meterAudioCtxRef.current) {
      void meterAudioCtxRef.current.close().catch(() => {});
      meterAudioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const stopSpeechRecognition = useCallback(() => {
    clearTimers();
    stopRehearsalRef.current?.();
    bargeInEchoPrefixRef.current = "";
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onaudiostart = null;
      rec.onspeechstart = null;
      rec.onresult = null;
      rec.onerror = null;
      micRelease.watch(rec);
      try {
        rec.abort();
      } catch {
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
    }
  }, [clearTimers, micRelease]);

  const stopAllCapture = useCallback(() => {
    stopBargeInWatch();
    stopSpeechRecognition();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    stopAudioMeter();
  }, [stopBargeInWatch, stopSpeechRecognition, stopAudioMeter]);

  // Warm up the mic in parallel with synthesis. A cached first sentence
  // otherwise starts before WebKit finishes switching audio routes.
  const micReadyRef = useRef<(() => void) | null>(null);
  /** The talk-over mic is open and the output is chosen, so speech can start at once. */
  const micLiveRef = useRef(false);
  /** The talk-over mic got its second try for this reply. */
  const micRetriedRef = useRef(false);
  /** The car's own mic. Opening it makes iOS play through the car over the hands-free link. */
  const carMicRef = useRef<string | null>(null);
  const micSwitchUntilRef = useRef(0);
  const applyOutputRef = useRef<() => Promise<void>>(async () => {});
  const submittedAtRef = useRef(0);
  /** When the last word was recognised; 0 for typed or recorded turns. */
  const speechEndedAtRef = useRef(0);
  const waitForMicRoute = useCallback(() => {
    micRetriedRef.current = false;
    if (!isIOS || !bargeInEnabledRef.current || micLiveRef.current || awayRef.current) return undefined;
    micReadyRef.current?.();
    return new Promise<void>(resolve => {
      const finish = () => {
        window.clearTimeout(timer);
        if (micReadyRef.current === finish) micReadyRef.current = null;
        resolve();
      };
      // Changing to the car's mic takes longer, and speech must not start on the phone meanwhile.
      const expire = () => {
        const left = micSwitchUntilRef.current - performance.now();
        if (left > 0) timer = window.setTimeout(expire, left);
        else finish();
      };
      let timer = window.setTimeout(expire, 2000);
      micReadyRef.current = finish;
    });
  }, []);

  // Sentence-pipelined Web Audio playback with real-time orb reactivity and iOS recovery
  const speakReply = useCallback(
    (replyText: string, onDone: () => void) => {
      blockedReplyTextRef.current = null;
      bargeInTriggeredRef.current = false;
      streamStillGeneratingRef.current = false;
      spokenHistoryRef.current = [];
      currentChunkRef.current = "";
      setError(null);
      setPhase("speaking");

      const play = nativeReplies ? sharedVoicePlayer.speakNative.bind(sharedVoicePlayer) : sharedVoicePlayer.speak.bind(sharedVoicePlayer);
      void play(replyText, {
        monitorMic: bargeInEnabledRef.current,
        routeReady: waitForMicRoute(),
        voiceId: voiceIdRef.current,
        rate: voiceRateRef.current,
        onStart: () => {
          if (!openRef.current) return;
          setPhase("speaking");
        },
        onLevel: (lvl) => {
          if (!openRef.current) return;
          setAudioLevel(lvl);
        },
        onChunk: (chunk) => {
          if (!openRef.current) return;
          currentChunkRef.current = chunk;
          if (chunk.trim()) {
            spokenHistoryRef.current = [...spokenHistoryRef.current.slice(-5), chunk.trim()];
          }
        },
        onBlocked: () => {
          if (!openRef.current) return;
          stopBargeInWatch();
          blockedReplyTextRef.current = replyText;
          setPhase("tap_to_play");
        },
        onError: (msg) => {
          if (!openRef.current) return;
          stopBargeInWatch();
          unheard(msg);
        },
        onEnd: () => {
          stopBargeInWatch();
          if (!openRef.current) return;
          if (phaseRef.current === "tap_to_play" || bargeInTriggeredRef.current) return;
          setAudioLevel(0);
          setReplyOver(true);
          onDone();
        },
      });
    },
    [stopBargeInWatch, nativeReplies, waitForMicRoute],
  );

  /** Waits while Zeus is still writing an earlier call answer. What this screen shows may be old, so it asks now and then. */
  const untilFree = useCallback(async (signal: AbortSignal) => {
    for (let i = 1; busyRef.current && i <= 1200 && !signal.aborted; i++) {
      await new Promise((resolve) => window.setTimeout(resolve, 50));
      if (i % 50 === 0) await api.getSnapshot().then((now) => { if (!voiceBusy(now)) onSnapshot(now); }, () => {});
    }
  }, [onSnapshot]);
  const cancelSendRef = useRef<AbortController | null>(null);
  const lastSendRef = useRef<Promise<unknown>>(Promise.resolve());
  /** What is said goes one after another, also from one call to the next: the last words of a call that was ended may still be on their way. */
  const afterTheLast = useCallback(<T,>(send: () => Promise<T>): Promise<T> => {
    const work = lastSendRef.current.then(send);
    lastSendRef.current = work.catch(() => {});
    return work;
  }, []);
  /** The latest words sent in this call. */
  const askedRef = useRef("");
  /** Tries to reopen the mic in the middle of a sentence. */
  const reopenRetriesRef = useRef(0);
  /** When the mic went off by itself because nobody spoke. */
  const quietOffRef = useRef(0);
  /** Words said but not sent go to the message box when the call cannot send them. Returns what to tell the user. */
  const leaveWordsRef = useRef<() => string>(() => "");
  /** Why the last reply could not be heard. It stays while the mic is open again, until the user says something. */
  const unheardRef = useRef<string | null>(null);
  const unheard = useCallback((why: string) => {
    unheardRef.current = (heardSome(why) || /not available/i.test(why)) ? why : "The voice isn't working right now, so this reply is only in the chat.";
    setError(unheardRef.current);
  }, []);
  const tappedAtRef = useRef({ circle: -Infinity, mic: -Infinity });
  /** The second half of a double tap must not undo the first. A tap on the other button is meant. */
  const once = (what: "circle" | "mic", act: () => void) => () => {
    if (performance.now() - tappedAtRef.current[what] < DOUBLE_TAP_MS) return;
    tappedAtRef.current[what] = performance.now();
    act();
  };
  leaveWordsRef.current = () => {
    const words = phaseRef.current === "listening" && !submittingRef.current ? transcriptRef.current.trim() : "";
    transcriptRef.current = committedPrefixRef.current = "";
    if (!words) return "";
    giveBack(channel.id, words);
    return IN_THE_BOX;
  };

  // Submit recognized speech immediately with instant "Thinking" transition + soft earcon
  const submitSpokenText = useCallback(
    async (rawText: string, id = newId()) => {
      const cleaned = rawText.trim();
      if (!cleaned || !openRef.current || submittingRef.current) return;
      submittingRef.current = true;
      stopAllCapture();
      transcriptRef.current = "";
      committedPrefixRef.current = "";
      bargeInEchoPrefixRef.current = "";
      postBargeInGraceRef.current = false;
      reopenRetriesRef.current = 0;
      speechEndedAtRef.current = lastSpeechAtRef.current ? performance.now() - (Date.now() - lastSpeechAtRef.current) : 0;
      lastSpeechAtRef.current = 0;
      iosHangRetriesRef.current = 0;
      unheardRef.current = null;
      setError(null);

      // Immediate visual + subtle audio acknowledgment
      setPhase("thinking");
      sharedVoicePlayer.playEarcon("send");
      submittedAtRef.current = performance.now();
      shadow((s) => s.turnSent(cleaned));

      const lastVoiceAssistant = [...messagesRef.current]
        .reverse()
        .find((m) => m.role === "assistant" && m.source === "voice");
      baselineVoiceAssistantIdRef.current = lastVoiceAssistant?.id ?? null;
      activeStreamMessageIdRef.current = null;
      blockedStreamMessageIdRef.current = null;
      streamStillGeneratingRef.current = true;
      waitingForReplyRef.current = true;

      const cancel = (cancelSendRef.current = new AbortController()), call = callOpenedAtRef.current;
      // A send can outlast its call, or be cancelled. What becomes of it must not touch the next one.
      const mine = () => openRef.current && callOpenedAtRef.current === call && cancelSendRef.current === cancel;
      askedRef.current = cleaned;
      try {
        await afterTheLast(async () => {
          // An answer from before, as from a call that was ended, is still being written.
          await untilFree(cancel.signal);
          if (cancel.signal.aborted) throw new Error("Not sent.");
          await onSendVoice(cleaned, id, cancel.signal);
          // Cancelled while it was on its way, and it arrived all the same. Nothing newer has been sent yet, so the stop is for this one.
          if (cancel.signal.aborted) await onInterrupt(true).catch(() => {});
        });
      } catch (err) {
        giveBack(channel.id, cleaned, id);
        if (!mine()) return;
        const left = `${err instanceof Error ? err.message : String(err)}${IN_THE_BOX}`;
        if (cancel.signal.aborted) {
          // The mic may be on again by now, and stays on.
          if (phaseRef.current === "muted") setError(left);
          return;
        }
        waitingForReplyRef.current = false;
        streamStillGeneratingRef.current = false;
        setError(left);
        setPhase("muted");
      } finally {
        if (mine() && !cancel.signal.aborted) submittingRef.current = false;
      }
    },
    [onSendVoice, onInterrupt, untilFree, afterTheLast, stopAllCapture, channel.id],
  );

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  /** The user stopped talking. "Hold on" and "hang up" are for the call; anything else goes to Zeus. */
  const endTurn = useCallback((said: string) => {
    const order = callOrder(said);
    if (!order) return void submitSpokenText(said);
    if (!openRef.current || submittingRef.current) return;
    api.voiceEvent("asked for", order === "wait" ? "a moment" : "the call to end");
    if (order === "wait") {
      // The mic goes on as it is, so what comes next loses no word.
      if (isHolding()) return;
      hold(true);
      // A mic reopened after a breath is not watched, and one that never opened must not look alive for two minutes.
      window.setTimeout(() => {
        if (isHolding() && openRef.current && phaseRef.current === "listening" && !micHotRef.current) recoverRef.current?.retry(0, "hold on, mic not open");
      }, 1500);
      return;
    }
    stopAllCapture();
    transcriptRef.current = "";
    setPhase("muted");
    // Heard with the phone in a pocket, too.
    sharedVoicePlayer.playEarcon("end");
    window.setTimeout(() => { if (openRef.current) onCloseRef.current(); }, 450);
  }, [submitSpokenText, stopAllCapture]);

  const startDesktopMicMeter = useCallback(async () => {
    if (isIOS || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await requestEchoCancelledMicStream();
      if (!openRef.current || (phaseRef.current !== "listening" && phaseRef.current !== "recording")) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      mediaStreamRef.current = stream;
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      meterAudioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const pump = () => {
        if (!openRef.current || !meterAudioCtxRef.current) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length / 110;
        setAudioLevel(Math.min(1, avg));
        meterRafRef.current = requestAnimationFrame(pump);
      };
      meterRafRef.current = requestAnimationFrame(pump);
    } catch {
      // ignore if visualizer unavailable
    }
  }, []);

  const startWhisperRecording = useCallback(
    async (playChime = true) => {
      stopAllCapture();
      sharedVoicePlayer.stop();
      setError(null);
      if (playChime) sharedVoicePlayer.playEarcon("listen");

      try {
        const stream = await requestEchoCancelledMicStream();
        // The call ended while the mic was opening. Nothing else would close it.
        if (!openRef.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        mediaStreamRef.current = stream;
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/mp4")
            ? "audio/mp4"
            : "";
        const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        recordedChunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
        };
        recorder.onstop = async () => {
          const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" });
          recordedChunksRef.current = [];
          stopAudioMeter();
          if (!openRef.current || blob.size < 400) {
            setPhase("muted");
            return;
          }
          setPhase("transcribing");
          try {
            const text = await api.voiceTranscribe(blob);
            if (text.trim()) {
              endTurn(text.trim());
              // A recording is over once it is read, so a moment to think starts with the mic off.
              if (isHolding()) { hold(false); setPhase("muted"); }
            } else {
              setPhase("muted");
            }
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            setPhase("muted");
          }
        };
        mediaRecorderRef.current = recorder;
        recorder.start();
        setPhase("recording");
        micOpened();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Microphone permission denied.");
        setPhase("muted");
      }
    },
    [micOpened, stopAllCapture, stopAudioMeter, endTurn],
  );

  // Forward ref so attachRecognitionHandlers can invoke startListening cleanly on iOS pauses / silent-hang retries
  const startListeningRef = useRef<(playChime?: boolean, preserveTranscript?: boolean) => void>(() => {});

  const attachRecognitionHandlers = useCallback(
    (
      rec: any,
      opts: {
        initialTranscript?: string;
        echoPrefixToIgnore?: string;
        resumed?: boolean;
      } = {},
    ) => {
      let hadSpeech = Boolean(opts.initialTranscript?.trim());
      let broke = false;
      /** Noise can sound like speech again and again. It holds the words once, until there are new ones. */
      let held = false;
      bargeInEchoPrefixRef.current = opts.echoPrefixToIgnore?.trim() || "";

      const submitIn = (ms: number) => {
        if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
        submitAtRef.current = Date.now() + ms;
        silenceTimerRef.current = window.setTimeout(() => {
          const pending = transcriptRef.current.trim();
          if (pending && openRef.current && phaseRef.current === "listening") endTurn(pending);
        }, ms);
      };
      const pauseAfter = (combined: string) => {
        let delayMs = silenceFor(phraseKind(combined), pauseMsRef.current);
        // Right after a barge-in, give short starter words ("wait", "hold on", "hey") extra room
        // so the user can finish their full interrupting thought without getting cut off.
        if (postBargeInGraceRef.current) {
          const words = combined.trim().split(/\s+/).filter(Boolean);
          if (words.length <= 3) {
            delayMs = Math.max(1850, delayMs);
          } else {
            postBargeInGraceRef.current = false;
          }
        }
        return delayMs;
      };
      const scheduleAutoSubmit = (combined: string) => {
        if (autoListenRef.current) submitIn(Math.max(0, pauseAfter(combined) - (Date.now() - lastSpeechAtRef.current)));
      };

      if (opts.initialTranscript?.trim()) {
        transcriptRef.current = opts.initialTranscript.trim();
        setHeard(transcriptRef.current);
        lastSpeechAtRef.current = Date.now();
        shadow((s) => s.words(transcriptRef.current));
        scheduleAutoSubmit(transcriptRef.current);
      }

      rec.onaudiostart = () => {
        micHotRef.current = true;
        iosHangRetriesRef.current = 0;
        // A reopening in mid-sentence is not watched: its words are already coming.
        if (opts.resumed) {
          if (openRef.current) micStep("reopened");
          return;
        }
        if (!guard.opened()) return;
        if (openRef.current) micStep("open");
        if (openRef.current && phaseRef.current === "listening") void micOpened();
      };

      rec.onspeechstart = () => {
        guard.sound();
        lastSoundAtRef.current = Date.now();
        iosHangRetriesRef.current = 0;
        // The user goes on talking, and the words come a moment after the sound.
        if (autoListenRef.current && silenceTimerRef.current !== null && transcriptRef.current.trim() && phaseRef.current === "listening" &&
          submitAtRef.current - Date.now() < WORDS_AFTER_SOUND_MS && !held) {
          held = true;
          submitIn(WORDS_AFTER_SOUND_MS);
        }
      };

      rec.onresult = (ev: any) => {
        iosHangRetriesRef.current = 0;
        if (!openRef.current || phaseRef.current !== "listening") return;
        let full = "";
        for (let i = 0; i < ev.results.length; i++) {
          full += ev.results[i][0].transcript;
        }
        let sessionText = full.replace(/\s+/g, " ").trim();
        if (bargeInEchoPrefixRef.current && sessionText) {
          const stripped = stripEchoFromTranscript(sessionText, [bargeInEchoPrefixRef.current]);
          sessionText = stripped.cleanedUserText;
        }
        if (!sessionText || callChime.heardAsWords(sessionText)) return;
        lastSoundAtRef.current = Date.now();
        callChime.stop();
        guard.heard();
      tappedDeafRef.current = false;
        reopenRetriesRef.current = 0;
        if (!hadSpeech) micStep("first words");
        settleTalkOver("words");
        if (saidMore(transcriptRef.current, sessionText)) held = false;
        const prefix = committedPrefixRef.current.trim();
        const combined = prefix ? `${prefix} ${sessionText}` : sessionText;
        hadSpeech = true;
        if (!lastSpeechAtRef.current || saidMore(transcriptRef.current, combined)) {
          lastSpeechAtRef.current = Date.now();
          shadow((s) => s.words(combined));
        }
        transcriptRef.current = combined;
        setHeard(combined);
        if (holdUntilRef.current && callOrder(combined) !== "wait") hold(false);

        if (isIOS) {
          setAudioLevel(0.52);
          window.setTimeout(() => {
            if (phaseRef.current === "listening") setAudioLevel(0.12);
          }, 200);
        }

        scheduleAutoSubmit(combined);
      };

      rec.onerror = (ev: any) => {
        const code = String(ev?.error || "");
        micStep("error " + (code || "unknown"));
        if (openRef.current && phaseRef.current === "listening" && !transcriptRef.current.trim() && guard.failed(code)) return;
        guard.clear();
        if (code === "not-allowed" || code === "service-not-allowed") {
          const left = leaveWordsRef.current();
          setError(`Allow the microphone for Zeus, then tap the mic.${left}`);
          stopAllCapture();
          setPhase("muted");
          return;
        }
        if (code === "no-speech") return;
        // Mid-sentence: `onend` opens it again, and otherwise what was said is sent.
        if (openRef.current && phaseRef.current === "listening" && transcriptRef.current.trim()) {
          broke = true;
          return;
        }
        if (code === "aborted") return;
        setError(`Microphone error (${code || "unknown"}).`);
        setPhase("muted");
      };

      rec.onend = () => {
        micRelease.ended(rec);
        guard.clear();
        if (openRef.current) micStep(hadSpeech ? "end" : "end, nothing heard");
        if (!hadSpeech) settleTalkOver("no words");
        if (!openRef.current || phaseRef.current !== "listening") return;
        const pending = transcriptRef.current.trim();
        // The words were only "hold on", and they were taken. Listen on, afresh.
        if (isHolding() && (!pending || callOrder(pending) === "wait")) {
          committedPrefixRef.current = "";
          transcriptRef.current = "";
          setHeard("");
          guard.reset();
          guard.endedEmpty();
          return;
        }
        if (holdUntilRef.current) hold(false);
        if (pending && (hadSpeech || committedPrefixRef.current)) {
          // In Tap-to-talk mode (hands-free off), never auto-send on browser onend — keep listening until orb tap
          if (!autoListenRef.current) {
            committedPrefixRef.current = pending;
            bargeInEchoPrefixRef.current = "";
            restartTimerRef.current = window.setTimeout(() => {
              if (openRef.current && phaseRef.current === "listening") {
                startListeningRef.current(false, true);
              }
            }, 90);
            return;
          }

          // If this resumed burst captured NO new speech, don't keep extending the timer forever —
          // let the existing silence timer fire (or submit now if it already elapsed).
          if (!hadSpeech && committedPrefixRef.current) {
            // A cough can end it too, and the user may be about to go on. The message still goes when its time is up.
            const time = silenceTimerRef.current !== null && submitAtRef.current - Date.now() > 300;
            if ((broke || time) && reopenRetriesRef.current < 2) {
              reopenRetriesRef.current += 1;
              restartTimerRef.current = window.setTimeout(() => {
                if (openRef.current && phaseRef.current === "listening") startListeningRef.current(false, true);
              }, broke ? 200 : 80);
              return;
            }
            if (silenceTimerRef.current === null) {
              endTurn(pending);
            }
            return;
          }

          // On iOS Safari (continuous=false), the browser ends recognition after a brief ~1s breath pause
          // even in the middle of a multi-clause thought. Keep the silence grace window running and
          // silently reopen the mic so the user can finish naturally. Every pause comes after new words, so this ends.
          committedPrefixRef.current = pending;
          bargeInEchoPrefixRef.current = "";
          const targetMs = pauseAfter(pending);
          const elapsed = lastSpeechAtRef.current ? Date.now() - lastSpeechAtRef.current : 0;
          const remainingMs = remainingAfterReopen(targetMs, elapsed, phraseKind(pending));

          submitIn(remainingMs);

          restartTimerRef.current = window.setTimeout(() => {
            if (openRef.current && phaseRef.current === "listening") {
              startListeningRef.current(false, true);
            }
          }, broke ? 200 : 80);
          return;
        }
        if (guard.endedEmpty()) return;
        quietOffRef.current = Date.now();
        setPhase("muted");
        setAudioLevel(0);
      };
    },
    [guard, micOpened, micRelease, micStep, settleTalkOver, stopAllCapture, endTurn],
  );

  const waitingForT3Ref = useRef(false);
  // A reply's end calls back long after it began, and T3 may have come or gone since.
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const startListening = useCallback(
    (playChime = true, preserveTranscript = false) => {
      if (!openRef.current) return;
      if (!connectedRef.current) {
        const left = leaveWordsRef.current();
        if (left) stopAllCapture();
        waitingForT3Ref.current = true;
        setError(`Waiting for T3 Code to connect.${left}`);
        setPhase("muted");
        return;
      }

      // iOS refuses a mic asked for while the app is away, which mutes the call. Coming back opens it.
      if (isIOS && document.hidden) {
        stopAllCapture();
        setPhase("listening");
        return;
      }

      if (useWhisperMode && whisperAvailable) {
        void startWhisperRecording(playChime);
        return;
      }

      if (!SpeechRecognitionCtor) {
        if (whisperAvailable) {
          void startWhisperRecording(playChime);
          return;
        }
        setError("Speech recognition is not supported in this browser.");
        setPhase("muted");
        return;
      }

      if (preserveTranscript) {
        // Keep the accumulated prefix & active silence timer intact while seamlessly reopening mic on iOS
        guard.clear();
        const prevRec = recognitionRef.current;
        recognitionRef.current = null;
        if (prevRec) {
          prevRec.onaudiostart = null;
          prevRec.onspeechstart = null;
          prevRec.onresult = null;
          prevRec.onerror = null;
          prevRec.onend = null;
          try {
            prevRec.abort();
          } catch {
            // ignore
          }
        }
      } else {
        stopAllCapture();
        sharedVoicePlayer.stop();
        transcriptRef.current = "";
        setHeard("");
        committedPrefixRef.current = "";
        bargeInEchoPrefixRef.current = "";
        reopenRetriesRef.current = 0;
        quietOffRef.current = 0;
        lastSpeechAtRef.current = 0;
        setError(unheardRef.current);
        setPhase("listening");
        if (playChime) sharedVoicePlayer.playEarcon("listen");
      }

      const rec = new SpeechRecognitionCtor();
      rec.lang = "en-US";
      rec.interimResults = true;
      rec.continuous = !isIOS;
      rec.maxAlternatives = 1;

      attachRecognitionHandlers(rec, { resumed: preserveTranscript });

      recognitionRef.current = rec;
      micHotRef.current = false;
      try {
        // Watching first: iOS can claim the mic is open before this call returns.
        if (!preserveTranscript) {
          guard.start(permissionRef.current);
          micStep(`start, permission ${permissionRef.current}`);
        }
        rec.start();
        if (!preserveTranscript) {
          void startDesktopMicMeter();
        }
      } catch (err) {
        micStep("start refused " + (err instanceof Error ? err.name : ""));
        guard.clear();
        if (preserveTranscript && transcriptRef.current.trim()) {
          // The last recogniser may not have let go yet. After that the silence timer sends what there is.
          if (reopenRetriesRef.current < 2) {
            reopenRetriesRef.current += 1;
            restartTimerRef.current = window.setTimeout(() => {
              if (openRef.current && phaseRef.current === "listening") startListeningRef.current(false, true);
            }, 200);
          }
        } else if (isIOS && postBargeInGraceRef.current && iosHangRetriesRef.current === 0) {
          // WebKit may still be releasing the echo-cancelled track.
          iosHangRetriesRef.current++;
          recognitionRef.current = null;
          restartTimerRef.current = window.setTimeout(() => {
            if (openRef.current && phaseRef.current === "listening") startListeningRef.current(false, false);
          }, 300);
        } else {
          // Usually the last recogniser has not let go yet.
          guard.failed("aborted");
        }
      }
    },
    [
      SpeechRecognitionCtor,
      attachRecognitionHandlers,
      guard,
      micStep,
      startDesktopMicMeter,
      startWhisperRecording,
      stopAllCapture,
      useWhisperMode,
      whisperAvailable,
    ],
  );

  startListeningRef.current = startListening;
  /** Listen when the mic has been closed for a while: settle on the loudspeaker first, then open it. */
  const listenOnSpeakerRef = useRef<(playChime: boolean) => void>(() => {});
  listenOnSpeakerRef.current = (playChime) => {
    const warm = connectedRef.current ? sharedVoicePlayer.warmSpeaker(async (out, ctx) => {
      if (!openRef.current || !(await callChime.ready(ctx, out))) return 0;
      api.voiceEvent("start-chime", "before the mic / loudspeaker");
      // The element runs slightly behind. The mic must not cut the end off.
      return CHIME_SECONDS * 1000 + 60;
    }) : null;
    if (!warm) return startListening(playChime);
    const call = callOpenedAtRef.current;
    setMicState("opening");
    setPhase("listening");
    void warm.then((how) => {
      if (!openRef.current || callOpenedAtRef.current !== call) return;
      micStep(`speaker ${how}`);
      // A tap may have muted the call or opened the mic meanwhile.
      if (phaseRef.current === "listening" && !recognitionRef.current) startListeningRef.current(playChime);
    });
  };
  recoverRef.current = {
    retry: (afterMs, why) => {
      micStep(`${why}, trying again`);
      stopAllCapture();
      restartTimerRef.current = window.setTimeout(() => {
        if (openRef.current && phaseRef.current === "listening") startListeningRef.current(false, false);
      }, afterMs);
    },
    giveUp: (message, why) => {
      micStep(`${why}, gave up`);
      stopAllCapture();
      setAudioLevel(0);
      setError(message);
      setPhase("muted");
    },
  };

  // iOS takes the mic away when the app is left or the phone locks, and does not give it back.
  useEffect(() => {
    if (!open || !isIOS) return;
    const leave = () => {
      if (awayRef.current) return;
      awayRef.current = true;
      tappedDeafRef.current = false;
      // iOS starts its audio afresh: the next talk-over mic can be on the earpiece like a call's first one.
      settledRef.current = false;
      leftCountRef.current++;
      stopRehearsalRef.current?.();
      micStep("app left");
      sharedVoicePlayer.left();
      if (phaseRef.current === "listening") stopAllCapture();
      // A talk-over mic closed behind the lock screen can leave the next mic deaf, so close it now. The reply plays on.
      else {
        stopBargeInWatch();
        micReadyRef.current?.();
        if (phaseRef.current !== "speaking" && phaseRef.current !== "thinking") return;
        // With the mic closed, iOS stops page audio behind the lock screen. "playback" asks it to carry on.
        const clock = sharedVoicePlayer.voiceClock();
        sharedVoicePlayer.holdPlayback(true);
        leftReplyRef.current = { clock, from: clock?.() ?? 0, at: performance.now() };
        sharedVoicePlayer.ensureRunning();
      }
    };
    const changed = () => {
      if (document.hidden) return leave();
      if (!awayRef.current) return;
      awayRef.current = false;
      micStep("app back");
      const left = leftReplyRef.current;
      leftReplyRef.current = null;
      sharedVoicePlayer.holdPlayback(false);
      sharedVoicePlayer.returned();
      if (left) {
        wakingRef.current = true;
        // Tells the next phone test whether the voice carried on behind the lock.
        if (left.clock) micStep(`audio ran ${Math.max(0, left.clock() - left.from).toFixed(1)}s of ${((performance.now() - left.at) / 1000).toFixed(1)}s away`);
      }
      // After "hold on" silence is expected, so the mic is not doubted for it.
      if (!isHolding()) guard.returned();
      setReturns((n) => n + 1);
      sharedVoicePlayer.ensureRunning();
      sharedVoicePlayer.resumeSpeaker();
      if (phaseRef.current === "speaking") void sharedVoicePlayer.checkRoute();
      if (phaseRef.current !== "listening") return;
      const pending = pendingWords();
      if (pending) endTurn(pending);
      // After "hold on" the call goes on listening, but iOS took this mic away.
      if (!pending || isHolding()) {
        // A mic opened while away, as after a reply that ended then, hears nothing. Start a new one.
        stopAllCapture();
        guard.reset();
        audioCheckedRef.current = false;
        listenOnSpeakerRef.current(false);
      }
    };
    document.addEventListener("visibilitychange", changed);
    // iOS does not always send the one above.
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", changed);
    window.addEventListener("focus", changed);
    return () => {
      document.removeEventListener("visibilitychange", changed);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", changed);
      window.removeEventListener("focus", changed);
    };
  }, [open, guard, micStep, stopAllCapture, stopBargeInWatch, endTurn]);

  // A reply iOS froze goes on only once its audio is woken, and iOS can refuse the first try after a return.
  useEffect(() => {
    // A reply that ended while away no longer needs the claim on the phone's sound.
    if (phase !== "speaking" && phase !== "thinking") {
      wakingRef.current = false;
      sharedVoicePlayer.holdPlayback(false);
    }
    if (!open || !isIOS || !wakingRef.current || phase !== "speaking") return;
    const wake = () => {
      if (awayRef.current) return;
      sharedVoicePlayer.wakeReply();
    };
    const timer = window.setInterval(wake, 500);
    return () => window.clearInterval(timer);
  }, [open, phase, returns]);

  // A call opened while T3 was still connecting starts by itself once it has.
  useEffect(() => {
    if (!open) waitingForT3Ref.current = false;
    else if (connected && waitingForT3Ref.current) {
      waitingForT3Ref.current = false;
      if (phaseRef.current === "muted") startListeningRef.current(false, false);
    }
  }, [open, connected]);

  // Unified barge-in trigger: immediately halts TTS + cancels queued/streaming speech + captures user utterance
  const triggerBargeIn = useCallback(
    (opts: { initialTranscript?: string; echoPrefixToIgnore?: string; adoptRec?: any } = {}) => {
      if (!openRef.current || phaseRef.current !== "speaking" || bargeInTriggeredRef.current) {
        return;
      }
      bargeInTriggeredRef.current = true;

      const interruptedId = activeStreamMessageIdRef.current;
      const wasGenerating = streamStillGeneratingRef.current;
      if (interruptedId) {
        interruptedMessageIdsRef.current.add(interruptedId);
      }

      activeStreamMessageIdRef.current = null;
      blockedStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;

      // Immediately silence audio playback and cancel any prefetched/queued sentences
      sharedVoicePlayer.stop();

      if (talkTestRef.current) {
        talkTestRef.current = false;
        stopBargeInWatch();
        clearTimers();
        setAudioLevel(0);
        setTalkResult("Interruption detected. Playback stopped. Mic muted.");
        setPhase("muted");
        return;
      }

      // If desktop already has a live SpeechRecognition capturing the user's speech, adopt it cleanly
      const adoptedRec = !isIOS ? (opts.adoptRec ?? bargeInRecRef.current) : null;
      if (adoptedRec && bargeInRecRef.current === adoptedRec) {
        bargeInRecRef.current = null;
      }

      // Stop AEC monitor (releasing iOS getUserMedia tracks immediately) and any non-adopted watcher
      stopBargeInWatch();
      clearTimers();

      // Cancel remaining server generation silently if the voice model is still streaming
      if (wasGenerating) {
        void onInterrupt(true).catch(() => {});
      }

      setAudioLevel(0);
      setError(null);
      committedPrefixRef.current = "";
      transcriptRef.current = opts.initialTranscript?.trim() || "";
      iosHangRetriesRef.current = 0;
      postBargeInGraceRef.current = true;

      if (adoptedRec && !useWhisperModeRef.current) {
        // Zero-gap desktop handoff: keep capturing on the exact same SpeechRecognition instance!
        setPhase("listening");
        recognitionRef.current = adoptedRec;
        attachRecognitionHandlers(adoptedRec, {
          initialTranscript: opts.initialTranscript,
          echoPrefixToIgnore: opts.echoPrefixToIgnore,
        });
        void startDesktopMicMeter();
        return;
      }

      // iOS Safari (or Whisper / fallback): transition UI to Listening immediately and wait briefly
      // so hardware audio route / getUserMedia tracks finish tearing down before SpeechRecognition starts.
      setPhase("listening");
      restartTimerRef.current = window.setTimeout(
        () => {
          if (openRef.current && phaseRef.current === "listening") {
            startListeningRef.current(false, false);
          }
        },
        isIOS ? 110 : 40,
      );
    },
    [attachRecognitionHandlers, clearTimers, onInterrupt, startDesktopMicMeter, stopBargeInWatch],
  );

  // Start full-duplex echo-cancelled barge-in watcher while Joshette is speaking
  const startBargeInWatch = useCallback(() => {
    // iOS: a mic opened while Zeus is out of sight can leave every later mic deaf until the app is restarted.
    if (awayRef.current || (isIOS && document.hidden)) return;
    stopBargeInWatch();
    if (!openRef.current || (phaseRef.current !== "speaking" && phaseRef.current !== "thinking")) return;
    if (!bargeInEnabledRef.current) return;
    bargeInTriggeredRef.current = false;

    const monitor = new EchoCancelledBargeInMonitor({ isIOS, softwareEcho, deviceId: carMicRef.current ?? undefined });
    bargeInMonitorRef.current = monitor;
    setMicUnavailable(false);
    // Before the first word: close the mic and leave the call route, so iOS plays this like music.
    const releaseMic = () => {
      carMicRef.current = null;
      bargeInEnabledRef.current = false;
      sharedVoicePlayer.streamToSpeaker = false;
      setInCar(true);
      micSwitchUntilRef.current = performance.now() + ROUTE_SETTLE_MS;
      const ready = micReadyRef.current;
      stopBargeInWatch();
      window.setTimeout(() => ready?.(), ROUTE_SETTLE_MS);
    };
    const captureFailed = () => {
      if (bargeInMonitorRef.current === monitor) {
        if (carMicRef.current) {
          // The car refused its mic, or has gone. Without a car, the phone's mic works again.
          void accessoryBypassed(0).then(({ listed }) => {
            if (bargeInMonitorRef.current !== monitor) return;
            api.voiceEvent("route", listed ? "car mic unavailable, mic released" : "car gone, back to the phone");
            carMicRef.current = null;
            if (listed) releaseMic(); else startWatchRef.current();
          });
          return;
        }
        // Refused before the first word: try once more while the reply still waits. Never in mid-reply, as opening
        // a mic then can move the sound to the earpiece.
        const early = phaseRef.current === "speaking" && !micLiveRef.current && micReadyRef.current !== null;
        const again = isIOS && early && !micRetriedRef.current && monitor.failure !== "NotAllowedError";
        api.voiceEvent("talk-over mic", `${micLiveRef.current ? "lost" : "did not open"} ${monitor.failure}`.trim() + (again ? ", trying again" : ""));
        if (again) {
          micRetriedRef.current = true;
          bargeInRetryTimerRef.current = window.setTimeout(() => startWatchRef.current(), MIC_RELEASE_MS);
          return;
        }
        micReadyRef.current?.();
        micLiveRef.current = false;
        // Lost while thinking: the reply opens it again.
        if (phaseRef.current === "thinking") bargeInMonitorRef.current = null;
        else setMicUnavailable(true);
      }
    };
    void monitor.start({
      onCaptureEnded: captureFailed,
      onFirstFrame: () => {
        if (bargeInMonitorRef.current !== monitor) return;
        // Opening the mic can move iOS to the earpiece. Choose the output again before speech starts.
        const routed = isIOS ? applyOutputRef.current().then(async () => {
          let route = await accessoryBypassed(hardwareRate());
          if (carMicRef.current) {
            // The hands-free link takes a moment to take over the sound.
            const until = performance.now() + CAR_LINK_MS;
            micSwitchUntilRef.current = until + 200;
            while (!route.playing && performance.now() < until && bargeInMonitorRef.current === monitor) {
              await new Promise(resolve => window.setTimeout(resolve, 150));
              route = await accessoryBypassed(0);
            }
            if (bargeInMonitorRef.current !== monitor) return;
            api.voiceEvent("route", route.detail + (route.playing ? " / car mic, playing in the car" : " / car mic did not move the sound, mic released"));
            if (route.playing) await applyOutputRef.current(); else releaseMic();
            return;
          }
          if (bargeInMonitorRef.current !== monitor) return;
          const next = !route.bypassed ? "" : route.carMic ? " / accessory bypassed, trying its mic" : " / accessory bypassed, mic released";
          api.voiceEvent("route", route.detail + next);
          if (!route.bypassed) return;
          if (!route.carMic) return releaseMic();
          carMicRef.current = route.carMic;
          micSwitchUntilRef.current = performance.now() + CAR_LINK_MS;
          startWatchRef.current();
        }) : Promise.resolve();
        void routed.finally(() => {
          if (bargeInMonitorRef.current !== monitor) return;
          micLiveRef.current = true;
          micReadyRef.current?.();
        });
      },
      getAudioContext: () => sharedVoicePlayer.getAudioContext(),
      ensureContextRunning: () => sharedVoicePlayer.ensureRunning(),
      getTtsLevel: () => sharedVoicePlayer.getOutputLevel(),
      getEchoReference: () => sharedVoicePlayer.echoReference(),
      onBargeIn: ({ detail }) => {
        if (!openRef.current || phaseRef.current !== "speaking") return;
        api.voiceEvent("talk-over", `${detail ?? "system echo cancellation"} / ${sharedVoicePlayer.place()}`);
        talkedOverAtRef.current = performance.now();
        const liveRec = !isIOS ? bargeInRecRef.current : null;
        triggerBargeIn({ adoptRec: liveRec });
      },
    }).then(started => { if (!started) captureFailed(); });

    // 2. Desktop-only concurrent SpeechRecognition with self-echo filtering for instant, zero-lost-syllable handoff.
    //    NEVER started on iOS Safari alongside getUserMedia (WebKit Bug #179363).
    if (!talkTestRef.current && !isIOS && SpeechRecognitionCtor && !useWhisperModeRef.current) {
      const launchDesktopBargeInRec = () => {
        if (!openRef.current || phaseRef.current !== "speaking" || bargeInTriggeredRef.current) {
          return;
        }
        if (!bargeInEnabledRef.current) return;

        const rec = new SpeechRecognitionCtor();
        rec.lang = "en-US";
        rec.interimResults = true;
        rec.continuous = true;
        rec.maxAlternatives = 1;

        rec.onresult = (ev: any) => {
          if (!openRef.current || phaseRef.current !== "speaking" || bargeInTriggeredRef.current) {
            return;
          }
          let full = "";
          for (let i = 0; i < ev.results.length; i++) {
            full += ev.results[i][0].transcript;
          }
          const heard = full.replace(/\s+/g, " ").trim();
          if (!heard) return;

          const decision = evaluateTranscriptBargeIn(
            heard,
            spokenHistoryRef.current,
            currentChunkRef.current,
            bargeInMonitorRef.current?.isElevated() ?? false,
          );
          if (decision.shouldBargeIn) {
            triggerBargeIn({
              initialTranscript: decision.cleanedUserText,
              echoPrefixToIgnore: decision.echoPrefixToIgnore,
              adoptRec: rec,
            });
          }
        };

        rec.onerror = () => {
          // Ignore transient no-speech / aborted errors; acoustic AEC VAD still guards barge-in
        };

        rec.onend = () => {
          if (bargeInRecRef.current !== rec) return;
          bargeInRecRef.current = null;
          if (
            openRef.current &&
            phaseRef.current === "speaking" &&
            !bargeInTriggeredRef.current &&
            bargeInEnabledRef.current
          ) {
            bargeInRetryTimerRef.current = window.setTimeout(launchDesktopBargeInRec, 180);
          }
        };

        bargeInRecRef.current = rec;
        try {
          rec.start();
        } catch {
          bargeInRecRef.current = null;
        }
      };

      launchDesktopBargeInRec();
    }
  }, [SpeechRecognitionCtor, stopBargeInWatch, triggerBargeIn, softwareEcho]);

  // The parent supplies fresh callbacks on every SSE snapshot. Keep the
  // calibrated mic alive until the speaking phase or the preference changes.
  const startWatchRef = useRef(startBargeInWatch);
  startWatchRef.current = startBargeInWatch;
  const playbackOnly = testing || (phase === "speaking" && (!talkOver || longTest === "off"));
  useEffect(() => {
    if (open) return hintDuplex(outputMode === "handset", playbackOnly);
  }, [open, outputMode, playbackOnly]);

  // With "Open mic early", the mic opens while Zeus thinks, so the first word never waits for it. Only the software
  // filter can do that: it ignores the room until Zeus is heard, where the loudness check would not.
  const micWanted = open && talkOver && longTest !== "off" &&
    (phase === "speaking" || (phase === "thinking" && isIOS && earlyMic && softwareEcho && !previewingVoiceId));
  const micWantedRef = useRef(micWanted);
  micWantedRef.current = micWanted;
  const openReplyMic = useCallback(() => {
    const start = () => { if (micWantedRef.current && !bargeInMonitorRef.current && !awayRef.current) startWatchRef.current(); };
    if (settlingRef.current) void settlingRef.current.then(start);
    else start();
  }, []);
  useEffect(() => {
    if (!micWanted) return;
    // Speech recognition needs a moment to release the mic first.
    const timer = window.setTimeout(openReplyMic, phaseRef.current === "thinking" ? EARLY_MIC_DELAY_MS : 0);
    return () => {
      window.clearTimeout(timer);
      stopBargeInWatch();
    };
  }, [micWanted, openReplyMic, stopBargeInWatch, softwareEcho]);
  // While Zeus thinks about the first turn, or the first after leaving the app, no mic is open. Mostly this is over before the reply comes; if not, the
  // reply waits, as it would be quiet otherwise.
  useEffect(() => {
    if (!open || phase !== "thinking" || settledRef.current || earlyMic || !sharedVoicePlayer.streamToSpeaker || awayRef.current) return;
    settledRef.current = true;
    const call = callOpenedAtRef.current, began = performance.now(), left = leftCountRef.current, before = settlingRef.current;
    const current = () => openRef.current && callOpenedAtRef.current === call && leftCountRef.current === left;
    micSwitchUntilRef.current = Math.max(micSwitchUntilRef.current, began + SETTLE_LIMIT_MS);
    const settle = async () => {
      await before;
      const told = await micRelease.done();
      const closed = told ? `mic closed after ${Math.round(performance.now() - began)} ms` : `mic silent for ${LET_GO_LIMIT_MS} ms`;
      await new Promise((resolve) => window.setTimeout(resolve, MIC_RELEASE_MS));
      if (!current()) return;
      const waiting = () => current() && !recognitionRef.current &&
        (phaseRef.current === "thinking" || phaseRef.current === "speaking");
      // In a car with its own mic in use, opening the phone's would move the sound off the car.
      if (waiting() && isIOS && bargeInEnabledRef.current && !carMicRef.current) {
        const rehearsal = rehearseMic(sharedVoicePlayer, softwareEcho);
        stopRehearsalRef.current = rehearsal.cancel;
        const how = await rehearsal.done;
        stopRehearsalRef.current = null;
        micStep(`rehearsal ${how}`);
        await new Promise((resolve) => window.setTimeout(resolve, MIC_RELEASE_MS));
      }
      const warm = waiting() ? sharedVoicePlayer.warmSpeaker(undefined, true) : null;
      // A tap opened the mic again: the next turn is the first one then.
      if (!warm) { if (current()) settledRef.current = false; }
      else micStep(`speaker again ${await warm}, ${closed}`);
    };
    const settling = settle().catch(() => {}).finally(() => { if (settlingRef.current === settling) settlingRef.current = null; });
    settlingRef.current = settling;
  }, [open, phase, earlyMic, micRelease, micStep, softwareEcho, returns]);
  useEffect(() => {
    if (micWanted && phase === "speaking" && !bargeInMonitorRef.current) openReplyMic();
  }, [micWanted, openReplyMic, phase]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const apply = async () => {
      const result = await sharedVoicePlayer.selectOutput(outputMode, nativeReplies);
      if (live) setRouteInfo(result);
    };
    const changed = () => { sharedVoicePlayer.forgetMove(); sharedVoicePlayer.resetEcho(); void apply().then(() => sharedVoicePlayer.checkRoute()); };
    applyOutputRef.current = apply;
    void apply();
    navigator.mediaDevices?.addEventListener?.("devicechange", changed);
    return () => {
      live = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", changed);
    };
  }, [open, outputMode, nativeReplies]);

  // Open / close lifecycle
  useEffect(() => {
    if (open) {
      unheardRef.current = null;
      setInCar(false);
      carMicRef.current = null;
      setError(null);
      blockedReplyTextRef.current = null;
      blockedStreamMessageIdRef.current = null;
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      submittingRef.current = false;
      iosHangRetriesRef.current = 0;
      bargeInTriggeredRef.current = false;
      postBargeInGraceRef.current = false;
      spokenHistoryRef.current = [];
      currentChunkRef.current = "";
      // An answer still being written belongs to the call before. It stays in the chat and does not talk over this one.
      interruptedMessageIdsRef.current = new Set(messagesRef.current.filter((m) => m.streaming).map((m) => m.id));
      spokenMessageIdsRef.current = new Set(
        messagesRef.current.filter((m) => m.role === "assistant").map((m) => m.id),
      );
      callOpenedAtRef.current = performance.now();
      repliedRef.current = false;
      tellingRef.current = null;
      newsRef.current = [];
      beforeCallRef.current = new Set(messagesRef.current.map((m) => m.id));
      owedRef.current.clear();
      quietOffRef.current = 0;
      guard.newCall();
      sharedVoicePlayer.inSight();
      leftReplyRef.current = null;
      wakingRef.current = false;
      tappedDeafRef.current = false;
      audioCheckedRef.current = settledRef.current = awayRef.current = false;
      sharedVoicePlayer.forgetMove();
      micStep(`call opened, voice ${VOICE_VERSION}, ${(navigator as Navigator & { standalone?: boolean }).standalone ? "installed app" : "browser"}`);
      // The chime takes the place of the short tone, once the mic is really open.
      listenOnSpeakerRef.current(!callChime.arm());
    } else {
      leaveWordsRef.current();
      callChime.stop();
      waitingForReplyRef.current = false;
      activeStreamMessageIdRef.current = null;
      blockedStreamMessageIdRef.current = null;
      streamStillGeneratingRef.current = false;
      submittingRef.current = false;
      blockedReplyTextRef.current = null;
      bargeInTriggeredRef.current = false;
      postBargeInGraceRef.current = false;
      settleTalkOver("call closed");
      try { shadowRef.current?.reset(); } catch { /* nothing to undo */ }
      if (phaseRef.current === "speaking") api.voiceEvent("call closed", "during a reply");
      stopAllCapture();
      sharedVoicePlayer.stop();
      setPhase("muted");
      setVoicePickerOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    return () => {
      stopAllCapture();
      sharedVoicePlayer.inCall = false;
      sharedVoicePlayer.stop();
    };
  }, [stopAllCapture]);

  // True streaming TTS: start prefetching & playing sentence 1 the instant SSE emits `voice_sentence`,
  // while the coordinator is still generating sentences 2, 3, ...
  useEffect(() => {
    if (!open) return;
    return subscribeVoiceSentence((ev) => {
      if (!openRef.current) return;
      if (ev.channelId !== channelIdRef.current) return;
      if (interruptedMessageIdsRef.current.has(ev.messageId)) return;
      // Said again after a lost line: only for the reply this call is waiting for or in the middle of.
      if (ev.again && ev.messageId !== activeStreamMessageIdRef.current && (!waitingForReplyRef.current || ev.messageId === baselineVoiceAssistantIdRef.current)) return;

      // If Safari suspended AudioContext mid-stream, keep appending any remaining sentences for tap-to-play
      if (
        phaseRef.current === "tap_to_play" &&
        blockedStreamMessageIdRef.current === ev.messageId
      ) {
        if (ev.text.trim() && !ev.again) {
          blockedReplyTextRef.current = blockedReplyTextRef.current
            ? `${blockedReplyTextRef.current} ${ev.text.trim()}`
            : ev.text.trim();
        }
        if (ev.final) streamStillGeneratingRef.current = false;
        return;
      }

      // Route subsequent sentences of the active live stream immediately into parallel prefetch queue
      if (activeStreamMessageIdRef.current === ev.messageId) {
        if (ev.final) streamStillGeneratingRef.current = false;
        sharedVoicePlayer.pushStreamSentence(ev.messageId, ev.seq, ev.text, ev.final);
        return;
      }

      // Claim the first sentence of a brand-new reply we're waiting on
      if (!waitingForReplyRef.current) return;
      if (ev.messageId === baselineVoiceAssistantIdRef.current) return;
      if (spokenMessageIdsRef.current.has(ev.messageId)) return;

      spokenMessageIdsRef.current.add(ev.messageId);

      // Empty terminal flush (e.g. reaction-only or interrupted before any text)
      if (ev.final && !ev.text.trim()) {
        waitingForReplyRef.current = false;
        activeStreamMessageIdRef.current = null;
        streamStillGeneratingRef.current = false;
        if (autoListenRef.current) {
          startListening(!isIOS);
        } else {
          setPhase("muted");
        }
        return;
      }

      activeStreamMessageIdRef.current = ev.messageId;
      blockedStreamMessageIdRef.current = null;
      blockedReplyTextRef.current = null;
      bargeInTriggeredRef.current = false;
      streamStillGeneratingRef.current = !ev.final;
      spokenHistoryRef.current = [];
      currentChunkRef.current = "";
      setError(null);

      const textAt = performance.now();
      let heard = false;
      const startedStream = sharedVoicePlayer.beginStream(ev.messageId, {
        native: nativeReplies,
        monitorMic: bargeInEnabledRef.current,
        routeReady: waitForMicRoute(),
        voiceId: voiceIdRef.current,
        rate: voiceRateRef.current,
        onStart: () => {
          if (!openRef.current) return;
          setPhase("speaking");
        },
        onLevel: (lvl) => {
          if (!openRef.current) return;
          setAudioLevel(lvl);
        },
        onChunk: (chunk) => {
          if (!openRef.current) return;
          if (!heard) {
            heard = true;
            void sharedVoicePlayer.checkRoute();
            const spoken = speechEndedAtRef.current;
            api.voiceEvent("first-audio", (spoken ? `after you spoke ${((performance.now() - spoken) / 1000).toFixed(1)}s (pause ${((submittedAtRef.current - spoken) / 1000).toFixed(1)}s) / ` : "") + `text ${((textAt - submittedAtRef.current) / 1000).toFixed(1)}s / speech +${((performance.now() - textAt) / 1000).toFixed(1)}s / ${sharedVoicePlayer.firstWait()}`);
            shadow((s) => { const line = s.spoke(spoken ? performance.now() - spoken : null, performance.now() - textAt); if (line) api.voiceEvent("shadow", line); });
          }
          currentChunkRef.current = chunk;
          if (chunk.trim()) {
            spokenHistoryRef.current = [...spokenHistoryRef.current.slice(-5), chunk.trim()];
          }
        },
        onBlocked: (fullTextSoFar) => {
          if (!openRef.current) return;
          stopBargeInWatch();
          activeStreamMessageIdRef.current = null;
          waitingForReplyRef.current = false;
          blockedStreamMessageIdRef.current = ev.messageId;
          blockedReplyTextRef.current = fullTextSoFar || ev.text;
          setPhase("tap_to_play");
        },
        onError: (msg) => {
          if (!openRef.current) return;
          stopBargeInWatch();
          unheard(msg);
        },
        onEnd: () => {
          stopBargeInWatch();
          if (!openRef.current) return;
          if (phaseRef.current === "tap_to_play" || bargeInTriggeredRef.current) return;
          activeStreamMessageIdRef.current = null;
          waitingForReplyRef.current = false;
          streamStillGeneratingRef.current = false;
          repliedRef.current ||= heard;
          setAudioLevel(0);
          setReplyOver(true);
          if (autoListenRef.current) {
            restartTimerRef.current = window.setTimeout(
              () => {
                if (openRef.current && (phaseRef.current === "speaking" || phaseRef.current === "thinking")) {
                  startListening(!isIOS);
                }
              },
              isIOS ? 320 : 220,
            );
          } else {
            setPhase("muted");
          }
        },
      });

      if (startedStream) {
        // Start mic acquisition during the first TTS fetch, before audio begins.
        setPhase("speaking");
        sharedVoicePlayer.pushStreamSentence(ev.messageId, ev.seq, ev.text, ev.final);
      } else {
        activeStreamMessageIdRef.current = null;
        waitingForReplyRef.current = false;
        streamStillGeneratingRef.current = false;
      }
    });
  }, [open, nativeReplies, startListening, stopBargeInWatch, waitForMicRoute]);

  // Fallback watcher: only fires if a voice reply completed without emitting live `voice_sentence` events
  useEffect(() => {
    if (!open || !waitingForReplyRef.current) return;
    if (activeStreamMessageIdRef.current) return;

    const latestVoiceAssistant = [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && m.source === "voice");
    if (!latestVoiceAssistant) return;
    if (latestVoiceAssistant.id === baselineVoiceAssistantIdRef.current) return;
    if (spokenMessageIdsRef.current.has(latestVoiceAssistant.id)) return;
    if (interruptedMessageIdsRef.current.has(latestVoiceAssistant.id)) return;
    if (latestVoiceAssistant.streaming) return;

    waitingForReplyRef.current = false;
    streamStillGeneratingRef.current = false;
    spokenMessageIdsRef.current.add(latestVoiceAssistant.id);
    const replyText = (latestVoiceAssistant.content || "").trim();

    if (!replyText) {
      if (autoListenRef.current) {
        startListening(true);
      } else {
        setPhase("muted");
      }
      return;
    }

    speakReply(replyText, () => {
      if (!openRef.current) return;
      if (autoListenRef.current) {
        restartTimerRef.current = window.setTimeout(
          () => {
            if (openRef.current && phaseRef.current === "speaking") {
              startListening(!isIOS);
            }
          },
          isIOS ? 320 : 240,
        );
      } else {
        setPhase("muted");
      }
    });
  }, [messages, open, speakReply, startListening]);

  // The end of a reply can get lost: Zeus restarts, or the line drops and stays down. Ask how things stand instead of
  // showing "Speaking" or "Thinking" for good.
  const checkRef = useRef<(strikes: { n: number }) => Promise<void>>(async () => {});
  checkRef.current = async (strikes) => {
    const speaking = activeStreamMessageIdRef.current, call = callOpenedAtRef.current;
    const stuck = () => openRef.current && callOpenedAtRef.current === call && !submittingRef.current && activeStreamMessageIdRef.current === speaking &&
      (speaking ? streamStillGeneratingRef.current : waitingForReplyRef.current && phaseRef.current === "thinking");
    if (!stuck()) { strikes.n = 0; return; }
    const now = await api.getSnapshot().catch(() => null);
    if (!now || !stuck()) return;
    if (voiceBusy(now)) { strikes.n = 0; return; }
    onSnapshot(now);
    // Twice, so that a reply which is only just arriving gets its moment.
    if (++strikes.n < 2) return;
    strikes.n = 0;
    streamStillGeneratingRef.current = false;
    if (speaking) return sharedVoicePlayer.endStream(speaking);
    waitingForReplyRef.current = false;
    const arrived = (now.messagesByChannel[channelIdRef.current] ?? []).some((m) => m.role === "user" && m.source === "voice" && m.content === askedRef.current);
    if (arrived) return autoListenRef.current ? startListening(!isIOS) : setPhase("muted");
    giveBack(channelIdRef.current, askedRef.current);
    setError(`Zeus restarted and lost what you said.${IN_THE_BOX}`);
    setPhase("muted");
  };
  useEffect(() => {
    if (!open) return;
    const strikes = { n: 0 };
    let ticks = 0;
    const timer = window.setInterval(() => {
      // While the screen says Zeus is at work that is most likely true, so ask less often.
      if (!busyRef.current || ++ticks % 4 === 0) void checkRef.current(strikes);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open]);

  // An answer that came after the call had given up on it is said in a gap, like news.
  const beforeCallRef = useRef(new Set<string>());
  const owedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!open) return;
    for (const m of messages) {
      if (m.role !== "assistant" || m.source !== "voice" || beforeCallRef.current.has(m.id)) continue;
      if (m.late) owedRef.current.add(m.id);
      else if (!m.streaming && owedRef.current.delete(m.id) && !m.failed && m.content.trim()) {
        newsRef.current.push({ id: m.id, text: `Here is the answer from before. ${m.content}` });
      }
    }
  }, [messages, open]);

  // Work that a call started has ended. Say so in a gap, on the same path as any reply: the mic closes, Zeus speaks
  // with talk-over on, and listening goes on. Mute, tap-to-talk and hanging up keep it quiet; the chat has it anyway.
  useEffect(() => {
    listeningSinceRef.current = phase === "listening" ? Date.now() : 0;
    if (phase !== "listening") hold(false);
    if (phase !== "speaking") setReplyOver(false);
  }, [phase]);
  const tellRef = useRef<(notice: CallNotice) => void>(() => {});
  tellRef.current = (notice) => {
    stopAllCapture();
    tellingRef.current = notice;
    setPhase("thinking");
    restartTimerRef.current = window.setTimeout(() => {
      tellingRef.current = null;
      if (!openRef.current || phaseRef.current !== "thinking" || submittingRef.current) return;
      api.voiceEvent("call-news", "said in a gap");
      speakReply(notice.text, () => {
        if (!autoListenRef.current) return setPhase("muted");
        restartTimerRef.current = window.setTimeout(() => {
          if (openRef.current && phaseRef.current === "speaking") startListening(!isIOS);
        }, isIOS ? 320 : 240);
      });
    }, BEFORE_NEWS_MS);
  };
  useEffect(() => {
    if (!open) return;
    const known = new Set<string>();
    const stop = subscribeCallNotice((notice) => {
      if (known.has(notice.id)) return;
      known.add(notice.id);
      newsRef.current.push(notice);
    });
    const timer = window.setInterval(() => {
      if (!newsRef.current.length || !isGap({
        phase: phaseRef.current, pendingWords: transcriptRef.current, sending: submittingRef.current || waitingForReplyRef.current,
        replied: repliedRef.current, handsFree: autoListenRef.current && !useWhisperModeRef.current && !isHolding(), hidden: document.hidden,
        settingsOpen: settingsOpenRef.current, listeningSince: listeningSinceRef.current, restingSince: quietOffRef.current, lastSoundAt: lastSoundAtRef.current,
      }, Date.now())) return;
      tellRef.current(newsRef.current.shift()!);
    }, 400);
    return () => { stop(); window.clearInterval(timer); };
  }, [open]);

  const stopTalkTest = () => {
    if (!talkTestRef.current) return false;
    talkTestRef.current = false;
    stopAllCapture();
    sharedVoicePlayer.stop();
    setTalkResult("Test stopped.");
    setPhase("muted");
    return true;
  };

  /** Closes the mic, and keeps words that were not sent yet. */
  const closeMic = () => {
    const left = leaveWordsRef.current().trim();
    stopAllCapture();
    setPhase("muted");
    setError(left || null);
    return left;
  };

  // Center orb tap handler
  const handleOrbTap = () => {
    sharedVoicePlayer.unlock();

    if (phase === "tap_to_play" && blockedReplyTextRef.current) {
      if (nativeMode) sharedVoicePlayer.primeNative();
      const text = blockedReplyTextRef.current;
      blockedStreamMessageIdRef.current = null;
      speakReply(text, () => {
        if (!openRef.current) return;
        if (talkTestRef.current) {
          talkTestRef.current = false;
          setTalkResult("Test ended without interruption.");
          setPhase("muted");
          return;
        }
        if (autoListenRef.current) {
          restartTimerRef.current = window.setTimeout(() => {
            if (openRef.current) startListening(false);
          }, 320);
        } else {
          setPhase("muted");
        }
      });
      return;
    }

    if (phase === "speaking") {
      if (stopTalkTest()) return;
      api.voiceEvent("tap", "stopped the reply");
      if (activeStreamMessageIdRef.current) {
        interruptedMessageIdsRef.current.add(activeStreamMessageIdRef.current);
      }
      const wasGenerating = streamStillGeneratingRef.current;
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      stopBargeInWatch();
      sharedVoicePlayer.stop();
      if (wasGenerating) {
        void onInterrupt(true).catch(() => {});
      }
      startListening(true);
      return;
    }

    if (phase === "recording") {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      return;
    }

    if (phase === "listening") {
      const pending = pendingWords();
      if (pending) {
        endTurn(pending);
      } else {
        stopAllCapture();
        setPhase("muted");
      }
      return;
    }

    if (phase === "thinking") {
      return;
    }

    if (phase === "muted") {
      startListening(true);
    }
  };

  // Bottom Mic / Mute control handler
  const handleMicToggle = () => {
    sharedVoicePlayer.unlock();

    if (phase === "thinking" && tellingRef.current) {
      tellingRef.current = null;
      stopAllCapture();
      setPhase("muted");
      return;
    }

    if (phase === "thinking") {
      cancelSendRef.current?.abort();
      if (activeStreamMessageIdRef.current) {
        interruptedMessageIdsRef.current.add(activeStreamMessageIdRef.current);
      }
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      stopBargeInWatch();
      sharedVoicePlayer.stop();
      // At once: Zeus itself may take a moment to stop.
      submittingRef.current = false;
      setPhase("muted");
      void onInterrupt(false).catch(() => {});
      return;
    }

    // Every word has been said, so nothing is left to interrupt: the tap is for the mic that is about to open.
    if (phase === "speaking" && !talkTestRef.current && (replyOver || sharedVoicePlayer.inClosingSilence())) {
      if (activeStreamMessageIdRef.current) interruptedMessageIdsRef.current.add(activeStreamMessageIdRef.current);
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      clearTimers();
      stopBargeInWatch();
      sharedVoicePlayer.stop();
      stopAllCapture();
      setPhase("muted");
      return;
    }

    if (phase === "speaking") {
      if (stopTalkTest()) return;
      api.voiceEvent("tap", "stopped the reply");
      if (activeStreamMessageIdRef.current) {
        interruptedMessageIdsRef.current.add(activeStreamMessageIdRef.current);
      }
      const wasGenerating = streamStillGeneratingRef.current;
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      stopBargeInWatch();
      sharedVoicePlayer.stop();
      if (wasGenerating) {
        void onInterrupt(true).catch(() => {});
      }
      startListening(true);
      return;
    }

    if (phase === "tap_to_play") {
      handleOrbTap();
      return;
    }

    if (phase === "listening" || phase === "recording") {
      closeMic();
      return;
    }

    if (phase === "muted") {
      startListening(true);
    }
  };

  const handlePreviewVoice = async (voice: VoiceOption) => {
    sharedVoicePlayer.unlock();
    const switchId = ++voiceSwitchRef.current;
    const isLatest = () => voiceSwitchRef.current === switchId;

    // Stop whatever is active; a reply still being thought about just arrives in the new voice
    stopTalkTest();
    if (phase === "speaking") {
      if (activeStreamMessageIdRef.current) {
        interruptedMessageIdsRef.current.add(activeStreamMessageIdRef.current);
      }
      const wasGenerating = streamStillGeneratingRef.current;
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      if (wasGenerating) void onInterrupt(true).catch(() => {});
    }
    const left = leaveWordsRef.current();
    if (phase === "speaking" || phase === "listening") {
      resumeAfterPreviewRef.current = true;
      stopAllCapture();
      setPhase("muted");
    }
    sharedVoicePlayer.stop();
    setError(left.trim() || null);
    setPendingVoiceId(voice.id);
    setPreviewingVoiceId(voice.id);

    try {
      await onUpdateSettings({ voiceId: voice.id });
    } catch (err) {
      if (isLatest()) {
        setPendingVoiceId(null);
        setPreviewingVoiceId(null);
        setError(err instanceof Error ? err.message : "Couldn't save the voice.");
      }
      return;
    }
    if (!isLatest()) return;
    setPendingVoiceId(null);

    let finished = false;
    // Skip the preview if the conversation moved on while saving
    if (openRef.current && (phaseRef.current === "muted" || phaseRef.current === "thinking")) {
      await sharedVoicePlayer.speak(`Hey, I'm ${voice.name}. Ready whenever you are.`, {
        voiceId: voice.id,
        rate: selectedRate,
        onLevel: (lvl) => setAudioLevel(lvl),
        onEnd: () => {
          finished = true;
        },
      });
      if (!isLatest()) return;
    }
    setPreviewingVoiceId(null);
    const resume = resumeAfterPreviewRef.current;
    resumeAfterPreviewRef.current = false;
    if (finished && resume && openRef.current && phaseRef.current === "muted" && autoListenRef.current) {
      startListening(!isIOS);
    }
  };

  useEffect(() => {
    if (!open || !voicePickerOpen) return;
    const update = () => {
      const mic = bargeInMonitorRef.current?.isRunning()
        ? bargeInMonitorRef.current.diagnostics()
        : recognitionRef.current || mediaStreamRef.current ? "listening" : "off";
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      setAudioInfo(sharedVoicePlayer.diagnostics() + " / session " + (session?.type ?? "system") + " / mic " + mic);
    };
    update();
    const timer = window.setInterval(update, 300);
    return () => window.clearInterval(timer);
  }, [open, voicePickerOpen]);

  useEffect(() => {
    if (phase !== "speaking" && phase !== "tap_to_play") setLongTest(null);
    if (phase !== "speaking" && phase !== "tap_to_play" && talkTestRef.current) {
      talkTestRef.current = false;
      setTalkResult("");
    }
  }, [phase]);

  const testTalkOver = (long = false) => {
    const left = closeMic();
    sharedVoicePlayer.unlock();
    if (nativeMode) sharedVoicePlayer.primeNative();
    talkTestRef.current = true;
    setLongTest(long ? "on" : null);
    const passage = "The first light of morning reaches the far side of the lake. A small boat moves slowly past the trees along the shore. The wind settles and the water becomes perfectly still. Listen for the spaces between the sentences and the sound of each word. ";
    setTalkResult(long ? "Listen quietly. Change the test mic while the same passage repeats." :
      'Wait for playback, then say "stop speaking" over the voice.');
    speakReply(long ? passage.repeat(4).trim() :
      "This is a microphone check. Please speak over me now. If you can still hear me, keep talking for another second. This is the end of the test.", () => {
      talkTestRef.current = false;
      setTalkResult(long ? "Playback check finished. Mic muted." :
        "No interruption detected. Check mic access and the mic level above.");
      setPhase("muted");
    });
    if (left) setError(left);
  };

  const testAudio = async (native: boolean) => {
    closeMic();
    setTalkResult("");
    setTesting(true);
    const text = "This is the first sentence of the audio test. Listen for clicks between sentences. The microphone stays off until the test ends.";
    const opts = { voiceId: selectedVoiceId, rate: selectedRate,
      onError: setError, onBlocked: () => setError("Playback blocked. Tap the test again.") };
    try {
      if (native) {
        sharedVoicePlayer.primeNative();
        await sharedVoicePlayer.speakNative(text, opts);
      } else {
        sharedVoicePlayer.unlock();
        await sharedVoicePlayer.speak(text, opts);
      }
    } finally {
      setTesting(false);
    }
  };

  const sendTyped = async (text: string, id = newId()) => {
    sharedVoicePlayer.unlock();
    if (tellingRef.current && !submittingRef.current) {
      // An update was about to begin. It waits for the next gap.
      newsRef.current.unshift(tellingRef.current);
      tellingRef.current = null;
      stopAllCapture();
      void submitSpokenText(text, id);
      return;
    }
    const from = phaseRef.current;
    // What has been said and not sent yet goes along, before the typed words.
    const spoken = from === "listening" ? pendingWords() : "";
    if (submittingRef.current || from === "thinking" || from === "transcribing") {
      throw new Error("Zeus is still answering. Wait a moment, or tap Cancel.");
    }
    if (from === "speaking" || from === "tap_to_play") {
      stopTalkTest();
      if (activeStreamMessageIdRef.current) interruptedMessageIdsRef.current.add(activeStreamMessageIdRef.current);
      const wasGenerating = streamStillGeneratingRef.current;
      activeStreamMessageIdRef.current = null;
      blockedStreamMessageIdRef.current = null;
      blockedReplyTextRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      stopAllCapture();
      sharedVoicePlayer.stop();
      setPhase("thinking");
      if (wasGenerating) await onInterrupt(true).catch(() => {});
    }
    // The interrupted turn needs a moment to close before the server takes the next one.
    for (let i = 0; busyRef.current && i < 30; i++) await new Promise((done) => window.setTimeout(done, 100));
    if (!openRef.current) throw new Error("The call ended before this was sent, so it is back in the message box.");
    // Someone who muted the mic gets a written answer, so a finished reply never reopens it.
    if (from === "muted" || from === "recording") await afterTheLast(() => onSendVoice(text, id));
    else void submitSpokenText([spoken, text].filter(Boolean).join("\n"), id);
  };
  sendRef.current = open ? sendTyped : null;

  if (!open) return null;

  const stage: CallStage =
    phase === "recording" ? "listening"
      : phase === "transcribing" ? "thinking"
        : phase === "tap_to_play" ? "tap"
          : phase;
  // Dim until the mic is really open, so bright means "talk now".
  const waitingForMic = phase === "listening" && micState !== "open" && micState !== "deaf";
  const statusWord = waitingForMic ? "Opening the mic" : { listening: "Listening", speaking: "Speaking", thinking: "Thinking", muted: "Mic off", tap: "Tap to play the reply" }[stage];
  const capturing = phase === "listening" || phase === "recording";
  const micLabel = phase === "thinking" ? "Cancel" : capturing || (phase === "speaking" && replyOver) ? "Mute" : phase === "speaking" ? "Interrupt and speak" : "Unmute";

  // Words appear only when the mark alone would leave the user guessing.
  const note = error
    ? <span role="alert" style={{ color: "var(--err)" }}>{error}</span>
    : phase === "speaking" && talkOver && micUnavailable
      ? <span role="status">Talk-over mic unavailable. Tap the circle to interrupt.{" "}
          <button type="button" className="underline" onClick={() => startWatchRef.current()}>Retry mic</button></span>
      : phase === "listening" && micState === "deaf"
        ? <button type="button" className="underline" onClick={() => {
            if (tappedDeafRef.current) { micStep("tapped to reload"); window.location.reload(); return; }
            tappedDeafRef.current = true;
            micStep("tapped to restart");
            sharedVoicePlayer.unlock();
            startListening(true);
          }}>{tappedDeafRef.current ? "Still not hearing you. Tap to reload Zeus, then call again." : "I'm not hearing you. Tap to restart the mic."}</button>
      : phase === "listening" && micState === "retrying" ? <span role="status">Checking the mic…</span>
      : phase === "listening" && micState === "permission" ? <span role="status">Allow the microphone if your iPhone asks.</span>
      : phase === "listening" && holding ? <span role="status">Take your time. I'm listening.</span>
      : onEarpiece && outputMode === "speaker" ? <button type="button" className="pointer-events-auto min-h-11 underline"
          onClick={() => { void sharedVoicePlayer.moveToSpeaker(); }}>Not on the loudspeaker? Tap here.</button>
      : outputMode === "handset" && !routeInfo.startsWith("Selected output") && routeInfo
        ? <span role="status">{routeInfo}</span>
        : stage === "muted" || stage === "tap" ? <span>{statusWord}</span> : null;
  // The user's own words as they are understood, so nobody has to wonder whether the mic is getting them. The newest
  // stay in view. A screen reader skips them: they would be read out over the person saying them.
  const words = phase === "listening" && !error && heard && !holding
    ? <div aria-hidden data-heard className="-mt-1.5 flex max-h-9 w-full max-w-[21rem] flex-col justify-end overflow-hidden px-3 text-center text-[14px] leading-[18px]"
        style={{ color: "var(--text-secondary)" }}><p className="[overflow-wrap:anywhere]">{heard}</p></div>
    : null;

  const mark = (
    <button type="button" onClick={once("circle", handleOrbTap)} className="pointer-events-auto block rounded-full transition-opacity duration-300" aria-label={statusWord}
      style={{ opacity: waitingForMic ? 0.45 : 1 }}
      title={phase === "speaking" ? "Tap to interrupt" : statusWord}>
      <CallIndicator stage={stage} level={audioLevel} />
    </button>
  );
  const buttons = (size: string) => (
    <>
      <button type="button" onClick={once("mic", handleMicToggle)} title={micLabel} aria-label={micLabel}
        className={`duet-glass pointer-events-auto flex ${size} shrink-0 items-center justify-center rounded-full transition active:scale-95`}
        style={{ color: phase === "muted" ? "var(--alert)" : "var(--text-primary)" }}>
        {phase === "thinking" ? <Square className="h-4 w-4 fill-current" />
          : phase === "muted" ? <MicOff className="h-[22px] w-[22px]" strokeWidth={1.7} />
            : <Mic className="h-[22px] w-[22px]" strokeWidth={1.7} />}
      </button>
      <button type="button" onClick={onClose} title="End call" aria-label="End call"
        className={`duet-glass pointer-events-auto flex ${size} shrink-0 items-center justify-center rounded-full transition active:scale-95`}
        style={{ color: "var(--text-primary)" }}>
        <X className="h-6 w-6" strokeWidth={1.7} />
      </button>
    </>
  );

  return (
    <>
      {indicatorSlot && createPortal(
        <>
          {mark}
          <span role="status" className="sr-only">{statusWord}</span>
          {words}
          {!words && note && <div className="pointer-events-auto max-w-[20rem] px-2 text-center text-[12.5px] leading-tight"
            style={{ color: "var(--text-secondary)" }}>{note}</div>}
        </>, indicatorSlot)}
      {controlsSlot && createPortal(buttons("h-[54px] w-[54px]"), controlsSlot)}
      {miniSlot && createPortal(<>{mark}{buttons("h-10 w-10")}
      </>, miniSlot)}
      {/* Not inside the bar: its glass would swallow the background. Where it goes is in index.css. */}
      {miniSlot && (error || (note && stage !== "muted")) && createPortal(
        <div data-call-note className="absolute inset-x-4 z-30 mx-auto flex w-fit max-w-sm items-center gap-1 rounded-2xl border px-3.5 py-2 text-center text-[13px] leading-snug shadow-lg [overflow-wrap:anywhere]"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}>
          <div className="min-w-0">{note}</div>
          {error && <button type="button" aria-label="Close this note" onClick={() => { unheardRef.current = null; setError(null); }}
            className="-my-1 -mr-2.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full"><X className="h-4 w-4" /></button>}
        </div>, miniSlot.closest("main") ?? document.body)}

      {/* Subtle Voice Picker Popover */}
      {voicePickerOpen && (
        <div className="fixed inset-0 z-50 px-5" style={{ paddingTop: "calc(var(--bar-top) + 4.75rem)" }}
          onClick={(e) => { if (e.target === e.currentTarget) setVoicePickerOpen(false); }}>
          <div
            role="dialog"
            aria-label="Voice settings"
            className="mx-auto max-w-sm max-h-[72dvh] overflow-y-auto space-y-3 rounded-2xl border p-4 shadow-lg"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <ListeningTest disabled={testing || !!previewingVoiceId || !["muted", "listening"].includes(phase)}
              onStart={() => void closeMic()} onApplied={onSnapshot} />
            <div className="space-y-1.5 border-b pb-3 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
              <div className="text-[13px] font-semibold">Pause before sending</div>
              <div className="flex gap-1.5" role="group" aria-label="Pause before sending">
                {PAUSE_CHOICES.map((ms) => (
                  <button key={ms} type="button" aria-pressed={pauseMs === ms} className="min-h-11 flex-1 rounded-full border text-[13px] font-medium"
                    style={{ background: pauseMs === ms ? "var(--accent-soft)" : "transparent", borderColor: pauseMs === ms ? "var(--accent)" : "var(--border-subtle)" }}
                    onClick={() => void onUpdateSettings({ voicePauseMs: ms })}>{ms / 1000} s</button>
                ))}
              </div>
              <p style={{ color: "var(--text-secondary)" }}>Choose longer if Zeus answers before you finish.</p>
            </div>
            <div className="space-y-1.5 border-b pb-3 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
              <div className="flex items-center justify-between gap-3">
                <div className="text-[13px] font-semibold">Test a faster reply</div>
                <button type="button" role="switch" aria-checked={settings.voiceShadow === true} aria-label="Test a faster reply"
                  className="min-h-11 rounded-full border px-4 text-[13px] font-medium"
                  style={{ background: settings.voiceShadow ? "var(--accent-soft)" : "transparent", borderColor: settings.voiceShadow ? "var(--accent)" : "var(--border-subtle)" }}
                  onClick={() => void onUpdateSettings({ voiceShadow: settings.voiceShadow !== true })}>{settings.voiceShadow ? "On" : "Off"}</button>
              </div>
              <p style={{ color: "var(--text-secondary)" }}>Calls stay exactly as they are. While this is on, Zeus also times a faster way to answer and writes down what it would have said. Nothing extra is spoken.</p>
            </div>
            <div className="space-y-2 text-xs">
              <fieldset>
                <legend className="mb-1 font-semibold">Audio output on this device</legend>
                <div className="flex gap-2">
                  {(["speaker", "handset"] as const).map(mode => (
                    <button key={mode} type="button" aria-pressed={outputMode === mode}
                      className="rounded-full border px-3 py-2"
                      style={{ background: outputMode === mode ? "var(--accent-soft)" : "var(--bg-surface)" }}
                      onClick={() => {
                        setRouteInfo("Checking output...");
                        saveOutputMode(mode);
                        setOutputMode(mode);
                        if (mode === outputMode) void sharedVoicePlayer.selectOutput(mode, nativeReplies).then(setRouteInfo);
                      }}>{mode === "speaker" ? "Speakerphone" : "Earpiece / handset"}</button>
                  ))}
                </div>
                <p role="status" className="mt-1">{routeInfo}</p>
              </fieldset>
              {isIOS && <div>
                <label className="flex gap-2">
                  <input type="checkbox" checked={softwareEcho} disabled={testing || phase === "speaking"}
                    onChange={e => {
                      const enabled = e.target.checked;
                      setSoftwareEcho(enabled);
                      saveVoiceToggle("softwareEcho", enabled);
                    }} />
                  Software echo filter
                </label>
                <p>Stops the crackle iOS adds while the mic is open. Zeus recognises its own voice instead.
                  On loud volume you may need to speak up to interrupt.</p>
                <label className="mt-2 flex gap-2">
                  <input type="checkbox" checked={earlyMic} disabled={phase === "speaking" || phase === "thinking"}
                    onChange={e => { setEarlyMic(e.target.checked); saveVoiceToggle("earlyMic", e.target.checked); }} />
                  Open mic early (test)
                </label>
                <p>Replies can start slightly sooner. Turn it off if the voice moves to the earpiece.</p>
              </div>}
              {inCar && <p role="status">Sound is going to your car or accessory, so talk-over is paused for this call. Tap the circle to interrupt.</p>}
              <div className="font-mono">Voice {VOICE_VERSION} / {nativeReplies ? "Native" : sharedVoicePlayer.streamToSpeaker ? "Loudspeaker stream" : "Web Audio"} / {audioInfo}</div>
              <div className="flex gap-2">
                {[false, true].map(native => (
                  <button key={String(native)} className="rounded-full border px-3 py-2 disabled:opacity-40"
                    disabled={testing || !!previewingVoiceId || !["muted", "listening"].includes(phase)}
                    onClick={() => void testAudio(native)}>
                    {native ? "B. Native" : "A. Web Audio"}
                  </button>
                ))}
              </div>
              <p>{testing ? "Playing test with mic off..." : "Both tests leave the mic muted. Tap the circle to listen again."}</p>
              <button type="button" className="rounded-full border px-3 py-2 disabled:opacity-50"
                disabled={!bargeInEnabled || testing || !!previewingVoiceId || !["listening", "muted"].includes(phase)}
                onClick={() => testTalkOver()}>Test talk-over</button>
              {longTest ? (
                <div className="flex gap-2">
                  <button type="button" className="rounded-full border px-3 py-2"
                    onClick={() => setLongTest(longTest === "on" ? "off" : "on")}>
                    {longTest === "on" ? "Mute test mic" : "Enable test mic"}
                  </button>
                  <button type="button" className="rounded-full border px-3 py-2" onClick={stopTalkTest}>Stop test</button>
                </div>
              ) : (
                <button type="button" className="ml-2 rounded-full border px-3 py-2 disabled:opacity-50"
                  disabled={!bargeInEnabled || testing || !!previewingVoiceId || !["muted", "listening"].includes(phase)}
                  onClick={() => testTalkOver(true)}>Long playback test</button>
              )}
              <p role="status">{!bargeInEnabled ? "Enable Interrupt while speaking below." :
                micUnavailable && longTest !== "off" && phase === "speaking" ? "Mic unavailable. Check microphone access." :
                talkResult || "This test uses the mic locally and sends no message to T3."}</p>
              {error && <p role="alert">{error}</p>}
              {isIOS && <SpeakerTest voiceId={selectedVoiceId}
                disabled={testing || !!previewingVoiceId || !["muted", "listening"].includes(phase)}
                onStart={() => { closeMic(); sharedVoicePlayer.stop(); }} />}
              <label className="flex gap-2">
                <input type="checkbox" checked={nativeMode} disabled={testing || !["muted", "listening"].includes(phase)}
                  onChange={e => {
                    const native = e.target.checked;
                    if (native) sharedVoicePlayer.primeNative();
                    setNativeMode(native);
                    saveVoiceToggle("native", native);
                  }} />
                Native replies{isIOS ? " (used when Interrupt while speaking is off)" : ""}
              </label>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                Voice · {selectedVoice?.name || "Brian"}
              </span>
              <div className="flex items-center gap-1">
                {[0.92, 1.04, 1.18].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => void onUpdateSettings({ voiceRate: r })}
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium transition"
                    style={{
                      background: Math.abs(selectedRate - r) < 0.04 ? "var(--accent)" : "var(--bg-subtle)",
                      color: Math.abs(selectedRate - r) < 0.04 ? "var(--accent-fg)" : "var(--text-secondary)",
                    }}
                  >
                    {r === 0.92 ? "0.9×" : r === 1.04 ? "1×" : "1.2×"}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setVoicePickerOpen(false)}
                  className="ml-1 flex h-9 w-9 items-center justify-center rounded-full"
                  style={{ color: "var(--text-muted)" }}
                  aria-label="Close voice picker"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto pr-0.5">
              {voices.map((voice) => {
                const active = voice.id === selectedVoiceId;
                return (
                  <button
                    key={voice.id}
                    type="button"
                    onClick={() => void handlePreviewVoice(voice)}
                    className="flex items-center justify-between rounded-xl border px-3 py-2 text-left transition"
                    style={{
                      borderColor: active ? "var(--accent)" : "var(--border-subtle)",
                      backgroundColor: active ? "var(--accent-soft)" : "var(--bg-canvas)",
                    }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <span>{voice.name}</span>
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{ background: "var(--bg-subtle)", color: "var(--text-muted)" }}
                        >
                          {voice.accent}
                        </span>
                      </div>
                      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {voice.style}
                      </div>
                    </div>
                    {previewingVoiceId === voice.id ? (
                      <Volume2 className="h-3.5 w-3.5 animate-pulse" style={{ color: "var(--accent)" }} />
                    ) : active ? (
                      <Check className="h-4 w-4" style={{ color: "var(--accent)" }} />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 opacity-35" />
                    )}
                  </button>
                );
              })}
            </div>

            <div
              className="space-y-2 border-t pt-2.5 text-xs"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <div className="flex items-center justify-between">
                <span style={{ color: "var(--text-secondary)" }}>Hands-free auto-send</span>
                <button
                  type="button"
                  onClick={() => void onUpdateSettings({ voiceAutoListen: !autoListen })}
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition"
                  style={{
                    background: autoListen ? "var(--accent-solid)" : "var(--bg-subtle)",
                    color: autoListen ? "var(--accent-fg)" : "var(--text-secondary)",
                  }}
                >
                  {autoListen ? "On" : "Tap-to-talk"}
                </button>
              </div>

              <div className="flex items-center justify-between">
                <span style={{ color: "var(--text-secondary)" }}>Interrupt while speaking</span>
                <button
                  type="button"
                  onClick={toggleBargeIn}
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-45"
                  style={{
                    background: bargeInEnabled ? "var(--accent-solid)" : "var(--bg-subtle)",
                    color: bargeInEnabled ? "var(--accent-fg)" : "var(--text-secondary)",
                  }}
                  aria-label="Toggle interrupt while speaking"
                >
                  {bargeInEnabled ? "On" : "Off"}
                </button>
              </div>
              {MIC_CRACKLES_PLAYBACK && (
                <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  If playback crackles, try the software echo filter or turn talk-over off and tap the circle to interrupt.
                </p>
              )}
            </div>

            {enabledCapabilities.length > 0 && (
              <div
                className="space-y-1.5 border-t pt-2.5 text-xs"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center justify-between">
                  <span style={{ color: "var(--text-secondary)" }}>Voice model</span>
                  <span
                    className="max-w-[170px] truncate text-[11px] font-medium"
                    style={{ color: "var(--accent)" }}
                  >
                    {savingVoiceModel
                      ? "Switching…"
                      : voiceCoordinator?.modelLabel || voiceCoordinator?.model || "Auto (Fast)"}
                  </span>
                </div>
                {onSelectVoiceModel && (
                  <select
                    value={activeVoiceModelKey}
                    disabled={savingVoiceModel}
                    onChange={(e) => {
                      const val = e.target.value;
                      const sep = val.indexOf("::");
                      if (sep <= 0) return;
                      const instanceId = val.slice(0, sep);
                      const model = val.slice(sep + 2);
                      setSavingVoiceModel(true);
                      setError(null);
                      void onSelectVoiceModel(instanceId, model)
                        .catch((err) => {
                          setError(err instanceof Error ? err.message : "Failed to switch voice model");
                        })
                        .finally(() => {
                          setSavingVoiceModel(false);
                        });
                    }}
                    className="w-full rounded-xl border px-2.5 py-1.5 text-xs focus:outline-none"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                    aria-label="Fast voice model"
                  >
                    {enabledCapabilities.map((cap) => (
                      <optgroup key={cap.instanceId} label={cap.label || cap.instanceId}>
                        {cap.models.map((m) => (
                          <option
                            key={`${cap.instanceId}::${m.slug}`}
                            value={`${cap.instanceId}::${m.slug}`}
                          >
                            {m.name || m.slug}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                )}
              </div>
            )}

            {whisperAvailable && (
              <div className="flex items-center justify-between text-xs">
                <span style={{ color: "var(--text-secondary)" }}>Whisper HD capture</span>
                <button
                  type="button"
                  onClick={() => setUseWhisperMode((v) => !v)}
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition"
                  style={{
                    background: useWhisperMode ? "var(--accent-solid)" : "var(--bg-subtle)",
                    color: useWhisperMode ? "var(--accent-fg)" : "var(--text-secondary)",
                  }}
                >
                  {useWhisperMode ? "On" : "Off"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

    </>
  );
};
