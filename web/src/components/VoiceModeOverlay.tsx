import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Captions,
  CaptionsOff,
  Check,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  SlidersHorizontal,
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
import { api } from "../api";
import {
  EchoCancelledBargeInMonitor,
  evaluateTranscriptBargeIn,
  micCracklesPlayback,
  requestEchoCancelledMicStream,
  stripEchoFromTranscript,
} from "../bargeIn";
import { sharedVoicePlayer, subscribeVoiceSentence } from "../voiceAudio";
import { DEFAULT_VOICE_ID, VOICE_OPTIONS, type VoiceOption } from "../voices";
import { DuetEmblem } from "./DuetEmblem";

const BARGE_IN_STORAGE_KEY = "joshette.voice.bargeIn";
/** Separate opt-in, so an "on" saved before the iOS 27 crackle bug doesn't re-enable it. */
const BARGE_IN_CRACKLE_OPT_IN_KEY = "zeus.voice.bargeIn.allowCrackle";

function loadBargeInPreference(): boolean {
  if (typeof window === "undefined") return true;
  if (MIC_CRACKLES_PLAYBACK) {
    try {
      return window.localStorage.getItem(BARGE_IN_CRACKLE_OPT_IN_KEY) === "true";
    } catch {
      return false;
    }
  }
  try {
    const raw = window.localStorage.getItem(BARGE_IN_STORAGE_KEY);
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
  channel: DuetChannel;
  messages: DuetMessage[];
  settings: DuetSettings;
  coordinatorBusy: boolean;
  voiceCoordinator?: DuetWorkspaceSnapshot["voiceCoordinator"];
  capabilities?: T3ProviderCapability[];
  connected: boolean;
  onClose: () => void;
  onSendVoice: (text: string) => Promise<void>;
  onInterrupt: (silent?: boolean) => Promise<void>;
  onUpdateSettings: (patch: Partial<DuetSettings>) => Promise<void>;
  onSelectVoiceModel?: (providerInstanceId: string, model: string) => Promise<void>;
}

const CONTINUATION_WORDS = new Set([
  "and",
  "but",
  "so",
  "or",
  "nor",
  "yet",
  "like",
  "because",
  "cause",
  "since",
  "unless",
  "although",
  "though",
  "to",
  "with",
  "for",
  "of",
  "in",
  "on",
  "at",
  "by",
  "the",
  "a",
  "an",
  "that",
  "which",
  "who",
  "whom",
  "whose",
  "what",
  "why",
  "how",
  "when",
  "where",
  "while",
  "if",
  "then",
  "than",
  "as",
  "into",
  "onto",
  "from",
  "about",
  "over",
  "under",
  "through",
  "between",
  "after",
  "before",
  "without",
  "still",
  "just",
  "also",
  "even",
  "only",
  "already",
  "really",
  "very",
  "maybe",
  "probably",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "can",
  "may",
  "might",
  "must",
  "not",
  "it's",
  "there's",
  "that's",
  "what's",
  "who's",
  "here's",
  "i'm",
  "you're",
  "we're",
  "they're",
  "don't",
  "doesn't",
  "didn't",
  "won't",
  "can't",
  "my",
  "your",
  "our",
  "their",
  "his",
  "her",
  "its",
  "this",
  "these",
  "those",
  "some",
  "any",
  "every",
  "each",
  "more",
  "most",
  "um",
  "uh",
  "umm",
  "uhh",
  "hmm",
  "er",
  "well",
  "actually",
  "basically",
  "sort",
  "kind",
]);

const STANDALONE_SHORT_UTTERANCES = new Set([
  "hi",
  "hey",
  "hello",
  "yo",
  "yes",
  "yeah",
  "yep",
  "yup",
  "no",
  "nope",
  "nah",
  "stop",
  "cancel",
  "wait",
  "hold on",
  "thanks",
  "thank you",
  "thx",
  "okay",
  "ok",
  "got it",
  "sounds good",
  "cool",
  "great",
  "awesome",
  "perfect",
  "nice",
  "bye",
  "goodbye",
  "see ya",
  "never mind",
  "nevermind",
  "continue",
  "go ahead",
  "keep going",
  "repeat that",
  "say again",
  "hey joshette",
  "hi joshette",
  "hello joshette",
  "morning",
  "good morning",
]);

function isLikelyIncompleteUtterance(transcript: string): boolean {
  const trimmed = transcript.trim();
  if (!trimmed) return false;

  if (/[,…]$|\.\.\.$/.test(trimmed)) {
    return true;
  }

  const lastWordMatch = trimmed.match(/([a-zA-Z']+)[.?!,;:\s]*$/);
  const lastWord = lastWordMatch ? lastWordMatch[1].toLowerCase() : "";
  if (lastWord && CONTINUATION_WORDS.has(lastWord)) {
    return true;
  }

  const normalized = trimmed.replace(/[.?!,;:]+$/g, "").trim().toLowerCase();
  const words = normalized ? normalized.split(/\s+/).filter(Boolean) : [];
  if (words.length <= 3) {
    if (STANDALONE_SHORT_UTTERANCES.has(normalized)) return false;
    // Allow brief explicit questions with 2-3 words (e.g. "How's it going?")
    if (words.length >= 2 && /\?$/.test(trimmed)) return false;
    return true;
  }

  return false;
}

function computeSilenceTimeoutMs(transcript: string, _isFinal: boolean): number {
  const trimmed = transcript.trim();
  if (!trimmed) return 2200;

  const normalized = trimmed.replace(/[.?!,;:]+$/g, "").trim().toLowerCase();
  if (STANDALONE_SHORT_UTTERANCES.has(normalized)) {
    return 1250;
  }

  if (isLikelyIncompleteUtterance(trimmed)) {
    return 3000;
  }

  // Give plenty of natural breathing room between clauses (iOS Safari also auto-inserts periods mid-thought)
  return 2200;
}

const isIOS =
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

const MIC_CRACKLES_PLAYBACK =
  typeof navigator !== "undefined" && micCracklesPlayback(navigator.userAgent, isIOS);

export const VoiceModeOverlay: React.FC<Props> = ({
  open,
  channel,
  messages,
  settings,
  voiceCoordinator,
  capabilities = [],
  connected,
  onClose,
  onSendVoice,
  onInterrupt,
  onUpdateSettings,
  onSelectVoiceModel,
}) => {
  const [phase, setPhase] = useState<VoicePhase>("muted");
  const [spokenCaption, setSpokenCaption] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Captions are strictly opt-in and off by default; user's own transcript is never displayed
  const [showCaptions, setShowCaptions] = useState(false);
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [voices, setVoices] = useState<VoiceOption[]>(VOICE_OPTIONS);
  const [whisperAvailable, setWhisperAvailable] = useState(false);
  const [useWhisperMode, setUseWhisperMode] = useState(false);
  const [bargeInEnabled, setBargeInEnabled] = useState<boolean>(loadBargeInPreference);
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
  const openRef = useRef(open);
  openRef.current = open;
  const autoListenRef = useRef(autoListen);
  autoListenRef.current = autoListen;
  const bargeInEnabledRef = useRef(bargeInEnabled);
  bargeInEnabledRef.current = bargeInEnabled;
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
  const incompleteResumesRef = useRef(0);
  const lastSpeechAtRef = useRef(0);
  const silenceTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const iosStartWatchdogRef = useRef<number | null>(null);
  const iosHangRetriesRef = useRef(0);
  const emptyRestartsRef = useRef(0);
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

  const clearIosWatchdog = useCallback(() => {
    if (iosStartWatchdogRef.current !== null) {
      window.clearTimeout(iosStartWatchdogRef.current);
      iosStartWatchdogRef.current = null;
    }
  }, []);

  const clearTimers = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    clearIosWatchdog();
  }, [clearIosWatchdog]);

  const stopBargeInWatch = useCallback(() => {
    if (bargeInRetryTimerRef.current !== null) {
      window.clearTimeout(bargeInRetryTimerRef.current);
      bargeInRetryTimerRef.current = null;
    }
    if (bargeInMonitorRef.current) {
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
    bargeInEchoPrefixRef.current = "";
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onaudiostart = null;
      rec.onspeechstart = null;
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
  }, [clearTimers]);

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
      setSpokenCaption("");

      void sharedVoicePlayer.speak(replyText, {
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
          setSpokenCaption(chunk);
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
          setError(msg);
        },
        onEnd: () => {
          stopBargeInWatch();
          if (!openRef.current) return;
          if (phaseRef.current === "tap_to_play" || bargeInTriggeredRef.current) return;
          setAudioLevel(0);
          setSpokenCaption("");
          onDone();
        },
      });
    },
    [stopBargeInWatch],
  );

  // Submit recognized speech immediately with instant "Thinking" transition + soft earcon
  const submitSpokenText = useCallback(
    async (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned || !openRef.current || submittingRef.current) return;
      submittingRef.current = true;
      stopAllCapture();
      transcriptRef.current = "";
      committedPrefixRef.current = "";
      bargeInEchoPrefixRef.current = "";
      postBargeInGraceRef.current = false;
      incompleteResumesRef.current = 0;
      lastSpeechAtRef.current = 0;
      emptyRestartsRef.current = 0;
      iosHangRetriesRef.current = 0;
      setSpokenCaption("");
      setError(null);

      // Immediate visual + subtle audio acknowledgment
      setPhase("thinking");
      sharedVoicePlayer.playEarcon("send");

      const lastVoiceAssistant = [...messagesRef.current]
        .reverse()
        .find((m) => m.role === "assistant" && m.source === "voice");
      baselineVoiceAssistantIdRef.current = lastVoiceAssistant?.id ?? null;
      activeStreamMessageIdRef.current = null;
      blockedStreamMessageIdRef.current = null;
      streamStillGeneratingRef.current = true;
      waitingForReplyRef.current = true;

      try {
        await onSendVoice(cleaned);
      } catch (err) {
        waitingForReplyRef.current = false;
        streamStillGeneratingRef.current = false;
        setError(err instanceof Error ? err.message : String(err));
        setPhase("muted");
      } finally {
        submittingRef.current = false;
      }
    },
    [onSendVoice, stopAllCapture],
  );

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
              await submitSpokenText(text.trim());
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
      } catch (err) {
        setError(err instanceof Error ? err.message : "Microphone permission denied.");
        setPhase("muted");
      }
    },
    [stopAllCapture, stopAudioMeter, submitSpokenText],
  );

  // Forward ref so attachRecognitionHandlers can invoke startListening cleanly on iOS pauses / silent-hang retries
  const startListeningRef = useRef<(playChime?: boolean, preserveTranscript?: boolean) => void>(() => {});

  const attachRecognitionHandlers = useCallback(
    (
      rec: any,
      opts: {
        initialTranscript?: string;
        echoPrefixToIgnore?: string;
        enableIosWatchdog?: boolean;
      } = {},
    ) => {
      let hadSpeech = Boolean(opts.initialTranscript?.trim());
      bargeInEchoPrefixRef.current = opts.echoPrefixToIgnore?.trim() || "";

      const scheduleAutoSubmit = (combined: string, isFinal: boolean) => {
        if (!autoListenRef.current) return;
        if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
        let delayMs = computeSilenceTimeoutMs(combined, isFinal);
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
        silenceTimerRef.current = window.setTimeout(() => {
          const pending = transcriptRef.current.trim();
          if (pending && openRef.current && phaseRef.current === "listening") {
            void submitSpokenText(pending);
          }
        }, delayMs);
      };

      if (opts.initialTranscript?.trim()) {
        transcriptRef.current = opts.initialTranscript.trim();
        lastSpeechAtRef.current = Date.now();
        emptyRestartsRef.current = 0;
        scheduleAutoSubmit(transcriptRef.current, false);
      }

      rec.onaudiostart = () => {
        clearIosWatchdog();
        iosHangRetriesRef.current = 0;
      };

      rec.onspeechstart = () => {
        clearIosWatchdog();
        iosHangRetriesRef.current = 0;
      };

      rec.onresult = (ev: any) => {
        clearIosWatchdog();
        iosHangRetriesRef.current = 0;
        if (!openRef.current || phaseRef.current !== "listening") return;
        let full = "";
        let lastIsFinal = false;
        for (let i = 0; i < ev.results.length; i++) {
          full += ev.results[i][0].transcript;
          if (i === ev.results.length - 1) {
            lastIsFinal = Boolean(ev.results[i].isFinal);
          }
        }
        let sessionText = full.replace(/\s+/g, " ").trim();
        if (bargeInEchoPrefixRef.current && sessionText) {
          const stripped = stripEchoFromTranscript(sessionText, [bargeInEchoPrefixRef.current]);
          sessionText = stripped.cleanedUserText;
        }
        if (!sessionText) return;
        const prefix = committedPrefixRef.current.trim();
        const combined = prefix ? `${prefix} ${sessionText}` : sessionText;
        hadSpeech = true;
        lastSpeechAtRef.current = Date.now();
        emptyRestartsRef.current = 0;
        transcriptRef.current = combined;

        if (isIOS) {
          setAudioLevel(0.52);
          window.setTimeout(() => {
            if (phaseRef.current === "listening") setAudioLevel(0.12);
          }, 200);
        }

        scheduleAutoSubmit(combined, lastIsFinal);
      };

      rec.onerror = (ev: any) => {
        clearIosWatchdog();
        const code = String(ev?.error || "");
        if (code === "not-allowed" || code === "service-not-allowed") {
          setError("Allow microphone access in Safari settings.");
          stopAllCapture();
          setPhase("muted");
          return;
        }
        if (code === "no-speech" || code === "aborted") {
          return;
        }
        setError(`Microphone error (${code || "unknown"}).`);
        setPhase("muted");
      };

      rec.onend = () => {
        clearIosWatchdog();
        if (!openRef.current || phaseRef.current !== "listening") return;
        const pending = transcriptRef.current.trim();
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
            if (silenceTimerRef.current === null) {
              void submitSpokenText(pending);
            }
            return;
          }

          // On iOS Safari (continuous=false), the browser ends recognition after a brief ~1s breath pause
          // even in the middle of a multi-clause thought. Keep the silence grace window running and
          // silently reopen the mic (up to 5 pauses per turn) so the user can finish naturally.
          if (incompleteResumesRef.current < 5) {
            committedPrefixRef.current = pending;
            bargeInEchoPrefixRef.current = "";
            incompleteResumesRef.current += 1;
            const targetMs = computeSilenceTimeoutMs(pending, false);
            const elapsed = lastSpeechAtRef.current ? Date.now() - lastSpeechAtRef.current : 0;
            const floorMs = isLikelyIncompleteUtterance(pending) ? 1900 : 1400;
            const remainingMs = Math.max(floorMs, targetMs - elapsed);

            if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
            silenceTimerRef.current = window.setTimeout(() => {
              const finalPending = transcriptRef.current.trim();
              if (finalPending && openRef.current && phaseRef.current === "listening") {
                void submitSpokenText(finalPending);
              }
            }, remainingMs);

            restartTimerRef.current = window.setTimeout(() => {
              if (openRef.current && phaseRef.current === "listening") {
                startListeningRef.current(false, true);
              }
            }, 80);
            return;
          }

          if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
          void submitSpokenText(pending);
          return;
        }
        emptyRestartsRef.current += 1;
        if (emptyRestartsRef.current > (isIOS ? 1 : 2)) {
          setPhase("muted");
          setAudioLevel(0);
          return;
        }
        restartTimerRef.current = window.setTimeout(() => {
          if (openRef.current && phaseRef.current === "listening") {
            startListeningRef.current(false, false);
          }
        }, 420);
      };

      if (opts.enableIosWatchdog && isIOS) {
        clearIosWatchdog();
        iosStartWatchdogRef.current = window.setTimeout(() => {
          if (!openRef.current || phaseRef.current !== "listening" || recognitionRef.current !== rec) {
            return;
          }
          if (transcriptRef.current.trim()) return;
          if (iosHangRetriesRef.current >= 1) return;
          iosHangRetriesRef.current += 1;
          try {
            rec.onresult = null;
            rec.onerror = null;
            rec.onend = null;
            rec.abort();
          } catch {
            // ignore
          }
          recognitionRef.current = null;
          restartTimerRef.current = window.setTimeout(() => {
            if (openRef.current && phaseRef.current === "listening") {
              startListeningRef.current(false, false);
            }
          }, 160);
        }, 3200);
      }
    },
    [clearIosWatchdog, stopAllCapture, submitSpokenText],
  );

  const startListening = useCallback(
    (playChime = true, preserveTranscript = false) => {
      if (!openRef.current) return;
      if (!connected) {
        setError("Connect Joshette to T3 Code first.");
        setPhase("muted");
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
        clearIosWatchdog();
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
        committedPrefixRef.current = "";
        bargeInEchoPrefixRef.current = "";
        incompleteResumesRef.current = 0;
        lastSpeechAtRef.current = 0;
        setError(null);
        setPhase("listening");
        if (playChime) sharedVoicePlayer.playEarcon("listen");
      }

      const rec = new SpeechRecognitionCtor();
      rec.lang = "en-US";
      rec.interimResults = true;
      rec.continuous = !isIOS;
      rec.maxAlternatives = 1;

      attachRecognitionHandlers(rec, {
        enableIosWatchdog: isIOS && !preserveTranscript,
      });

      recognitionRef.current = rec;
      try {
        rec.start();
        if (!preserveTranscript) {
          void startDesktopMicMeter();
        }
      } catch {
        clearIosWatchdog();
        if (preserveTranscript && transcriptRef.current.trim()) {
          // Fallback: if browser refuses silent resume, let the silence timer submit cleanly
        } else {
          setPhase("muted");
        }
      }
    },
    [
      SpeechRecognitionCtor,
      attachRecognitionHandlers,
      clearIosWatchdog,
      connected,
      startDesktopMicMeter,
      startWhisperRecording,
      stopAllCapture,
      useWhisperMode,
      whisperAvailable,
    ],
  );

  startListeningRef.current = startListening;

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
      setSpokenCaption("");
      setError(null);
      emptyRestartsRef.current = 0;
      incompleteResumesRef.current = 0;
      committedPrefixRef.current = "";
      transcriptRef.current = opts.initialTranscript?.trim() || "";
      postBargeInGraceRef.current = true;

      if (adoptedRec && !useWhisperModeRef.current) {
        // Zero-gap desktop handoff: keep capturing on the exact same SpeechRecognition instance!
        setPhase("listening");
        recognitionRef.current = adoptedRec;
        attachRecognitionHandlers(adoptedRec, {
          initialTranscript: opts.initialTranscript,
          echoPrefixToIgnore: opts.echoPrefixToIgnore,
          enableIosWatchdog: false,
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
    stopBargeInWatch();
    if (!openRef.current || phaseRef.current !== "speaking") return;
    if (!bargeInEnabledRef.current || !autoListenRef.current) return;
    bargeInTriggeredRef.current = false;

    // 1. Hardware echo-cancelled acoustic double-talk VAD (works on BOTH iPhone Safari & Desktop)
    const monitor = new EchoCancelledBargeInMonitor({ isIOS });
    bargeInMonitorRef.current = monitor;
    void monitor.start({
      getAudioContext: () => sharedVoicePlayer.getAudioContext(),
      ensureContextRunning: () => sharedVoicePlayer.ensureRunning(),
      getTtsLevel: () => sharedVoicePlayer.getOutputLevel(),
      onBargeIn: () => {
        if (!openRef.current || phaseRef.current !== "speaking") return;
        const liveRec = !isIOS ? bargeInRecRef.current : null;
        triggerBargeIn({ adoptRec: liveRec });
      },
    });

    // 2. Desktop-only concurrent SpeechRecognition with self-echo filtering for instant, zero-lost-syllable handoff.
    //    NEVER started on iOS Safari alongside getUserMedia (WebKit Bug #179363).
    if (!isIOS && SpeechRecognitionCtor && !useWhisperModeRef.current) {
      const launchDesktopBargeInRec = () => {
        if (!openRef.current || phaseRef.current !== "speaking" || bargeInTriggeredRef.current) {
          return;
        }
        if (!bargeInEnabledRef.current || !autoListenRef.current) return;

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
            bargeInEnabledRef.current &&
            autoListenRef.current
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
  }, [SpeechRecognitionCtor, stopBargeInWatch, triggerBargeIn]);

  // Keep full-duplex barge-in monitor synced with speaking phase and user toggle
  useEffect(() => {
    if (open && phase === "speaking" && bargeInEnabled && autoListen) {
      startBargeInWatch();
      return () => {
        stopBargeInWatch();
      };
    }
    stopBargeInWatch();
    return undefined;
  }, [open, phase, bargeInEnabled, autoListen, startBargeInWatch, stopBargeInWatch]);

  // Open / close lifecycle
  useEffect(() => {
    if (open) {
      setError(null);
      setSpokenCaption("");
      blockedReplyTextRef.current = null;
      blockedStreamMessageIdRef.current = null;
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      submittingRef.current = false;
      emptyRestartsRef.current = 0;
      iosHangRetriesRef.current = 0;
      bargeInTriggeredRef.current = false;
      postBargeInGraceRef.current = false;
      spokenHistoryRef.current = [];
      currentChunkRef.current = "";
      interruptedMessageIdsRef.current = new Set();
      spokenMessageIdsRef.current = new Set(
        messagesRef.current.filter((m) => m.role === "assistant").map((m) => m.id),
      );
      startListening(true);
    } else {
      waitingForReplyRef.current = false;
      activeStreamMessageIdRef.current = null;
      blockedStreamMessageIdRef.current = null;
      streamStillGeneratingRef.current = false;
      submittingRef.current = false;
      blockedReplyTextRef.current = null;
      bargeInTriggeredRef.current = false;
      postBargeInGraceRef.current = false;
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

      // If Safari suspended AudioContext mid-stream, keep appending any remaining sentences for tap-to-play
      if (
        phaseRef.current === "tap_to_play" &&
        blockedStreamMessageIdRef.current === ev.messageId
      ) {
        if (ev.text.trim()) {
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
      setSpokenCaption("");

      const startedStream = sharedVoicePlayer.beginStream(ev.messageId, {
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
          setSpokenCaption(chunk);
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
          setError(msg);
        },
        onEnd: () => {
          stopBargeInWatch();
          if (!openRef.current) return;
          if (phaseRef.current === "tap_to_play" || bargeInTriggeredRef.current) return;
          activeStreamMessageIdRef.current = null;
          waitingForReplyRef.current = false;
          streamStillGeneratingRef.current = false;
          setAudioLevel(0);
          setSpokenCaption("");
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
        sharedVoicePlayer.pushStreamSentence(ev.messageId, ev.seq, ev.text, ev.final);
      } else {
        activeStreamMessageIdRef.current = null;
        waitingForReplyRef.current = false;
        streamStillGeneratingRef.current = false;
      }
    });
  }, [open, startListening, stopBargeInWatch]);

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

  // Center orb tap handler
  const handleOrbTap = () => {
    sharedVoicePlayer.unlock();

    if (phase === "tap_to_play" && blockedReplyTextRef.current) {
      const text = blockedReplyTextRef.current;
      blockedStreamMessageIdRef.current = null;
      speakReply(text, () => {
        if (!openRef.current) return;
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
      emptyRestartsRef.current = 0;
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
      const pending = transcriptRef.current.trim();
      if (pending) {
        void submitSpokenText(pending);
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
      emptyRestartsRef.current = 0;
      startListening(true);
    }
  };

  // Bottom Mic / Mute control handler
  const handleMicToggle = () => {
    sharedVoicePlayer.unlock();

    if (phase === "thinking") {
      if (activeStreamMessageIdRef.current) {
        interruptedMessageIdsRef.current.add(activeStreamMessageIdRef.current);
      }
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      streamStillGeneratingRef.current = false;
      stopBargeInWatch();
      sharedVoicePlayer.stop();
      void onInterrupt(false).finally(() => {
        if (openRef.current) setPhase("muted");
      });
      return;
    }

    if (phase === "speaking") {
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
      emptyRestartsRef.current = 0;
      startListening(true);
      return;
    }

    if (phase === "tap_to_play") {
      handleOrbTap();
      return;
    }

    if (phase === "listening" || phase === "recording") {
      stopAllCapture();
      transcriptRef.current = "";
      setPhase("muted");
      return;
    }

    if (phase === "muted") {
      emptyRestartsRef.current = 0;
      startListening(true);
    }
  };

  const handlePreviewVoice = async (voice: VoiceOption) => {
    sharedVoicePlayer.unlock();
    const switchId = ++voiceSwitchRef.current;
    const isLatest = () => voiceSwitchRef.current === switchId;

    // Stop whatever is active; a reply still being thought about just arrives in the new voice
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
    if (phase === "speaking" || phase === "listening") {
      resumeAfterPreviewRef.current = true;
      stopAllCapture();
      setSpokenCaption("");
      setPhase("muted");
    }
    sharedVoicePlayer.stop();
    setError(null);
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

  if (!open) return null;

  const isActiveAudio = phase === "listening" || phase === "recording" || phase === "speaking";
  const orbScale = isActiveAudio ? 1 + Math.min(0.14, audioLevel * 0.18) : 1;
  const ringScale = isActiveAudio ? 1 + Math.min(0.28, 0.08 + audioLevel * 0.24) : 1;

  const statusWord =
    phase === "listening"
      ? "Listening"
      : phase === "recording"
        ? "Recording"
        : phase === "transcribing"
          ? "Thinking"
          : phase === "thinking"
            ? "Thinking"
            : phase === "speaking"
              ? "Speaking"
              : phase === "tap_to_play"
                ? "Tap to play"
                : "Muted";

  const isFilledPlum = phase === "speaking" || phase === "thinking" || phase === "tap_to_play";

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-between overflow-hidden select-none"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
        paddingTop: "max(1.25rem, env(safe-area-inset-top))",
        paddingBottom: "max(2rem, env(safe-area-inset-bottom))",
      }}
    >
      {/* Minimal Top Bar */}
      <div className="mx-auto flex w-full max-w-lg items-center justify-between px-6">
        <span
          className="text-xs font-medium tracking-wide"
          style={{ color: "var(--text-muted)" }}
        >
          {channel.id === "everything" ? "Joshette" : `#${channel.name}`}
        </span>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowCaptions((v) => !v)}
            className="flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95"
            style={{
              color: showCaptions ? "var(--accent)" : "var(--text-muted)",
              backgroundColor: showCaptions ? "var(--accent-soft)" : "transparent",
            }}
            title={showCaptions ? "Hide captions" : "Show Joshette captions"}
            aria-label="Toggle captions"
          >
            {showCaptions ? <Captions className="h-4 w-4" /> : <CaptionsOff className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => setVoicePickerOpen((v) => !v)}
            className="flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95"
            style={{
              color: voicePickerOpen ? "var(--accent)" : "var(--text-muted)",
              backgroundColor: voicePickerOpen ? "var(--accent-soft)" : "transparent",
            }}
            title="Voice settings"
            aria-label="Voice settings"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Subtle Voice Picker Popover */}
      {voicePickerOpen && (
        <div className="fixed inset-x-0 top-16 z-20 mx-auto w-full max-w-sm px-6">
          <div
            className="space-y-3 rounded-2xl border p-4 shadow-lg"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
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
                      color: Math.abs(selectedRate - r) < 0.04 ? "#FAF3E6" : "var(--text-secondary)",
                    }}
                  >
                    {r === 0.92 ? "0.9×" : r === 1.04 ? "1×" : "1.2×"}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setVoicePickerOpen(false)}
                  className="ml-1 flex h-6 w-6 items-center justify-center rounded-full"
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
                  disabled={!autoListen}
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-45"
                  style={{
                    background: bargeInEnabled && autoListen ? "var(--accent-solid)" : "var(--bg-subtle)",
                    color: bargeInEnabled && autoListen ? "var(--accent-fg)" : "var(--text-secondary)",
                  }}
                  aria-label="Toggle interrupt while speaking"
                >
                  {bargeInEnabled && autoListen ? "On" : "Off"}
                </button>
              </div>
              {MIC_CRACKLES_PLAYBACK && (
                <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  Turn this on to talk over Zeus. On iOS 27.0 and 27.1 it makes speech crackle (fixed in
                  27.2); if you hear that, turn it off and tap the orb to interrupt.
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

      {/* Spacious Centerpiece Orb + Single Clean Status Word */}
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center px-8 text-center">
        <button
          type="button"
          onClick={handleOrbTap}
          className="group relative flex h-48 w-48 items-center justify-center rounded-full focus:outline-none"
          aria-label={statusWord}
        >
          {/* Single crisp outer hairline ring — no blur, no muddy glow */}
          <span
            className="pointer-events-none absolute inset-4 rounded-full transition-transform duration-150 ease-out"
            style={{
              border:
                phase === "muted"
                  ? "1px solid var(--border-subtle)"
                  : phase === "recording"
                    ? "1.5px solid #C43B5A"
                    : "1.5px solid var(--voice-ring-border)",
              transform: `scale(${ringScale.toFixed(3)})`,
            }}
          />

          {/* Sharp Plum Crazy × Vanilla Bean Medallion */}
          <div
            className="relative flex h-36 w-36 items-center justify-center rounded-full transition-all duration-150 ease-out group-active:scale-95"
            style={{
              backgroundColor: isFilledPlum ? "var(--voice-orb-fill)" : "var(--bg-canvas)",
              border: isFilledPlum
                ? "2px solid var(--voice-orb-border)"
                : phase === "muted"
                  ? "1.5px solid var(--border-strong)"
                  : phase === "recording"
                    ? "2px solid #C43B5A"
                    : "2px solid var(--voice-orb-border)",
              boxShadow: isFilledPlum
                ? "var(--voice-orb-shadow-active)"
                : "var(--voice-orb-shadow-idle)",
              transform: `scale(${orbScale.toFixed(3)})`,
            }}
          >
            {phase === "transcribing" ? (
              <Loader2 className="h-9 w-9 animate-spin" style={{ color: "var(--accent)" }} />
            ) : phase === "tap_to_play" ? (
              <Volume2 className="h-10 w-10" style={{ color: "var(--accent-fg)" }} />
            ) : (
              <DuetEmblem
                size={72}
                state={
                  phase === "thinking"
                    ? "thinking"
                    : phase === "speaking" || phase === "listening" || phase === "recording"
                      ? "active"
                      : "idle"
                }
                strokeColor={isFilledPlum ? "var(--accent-fg)" : undefined}
              />
            )}
          </div>
        </button>

        {/* Single Clean Status Word */}
        <div
          className="font-serif-duet mt-8 text-2xl font-medium tracking-tight"
          style={{
            color: phase === "muted" ? "var(--text-muted)" : "var(--text-primary)",
          }}
        >
          {statusWord}
        </div>

        {/* Optional opt-in assistant caption only (user's own text is never shown) */}
        {showCaptions && spokenCaption && (phase === "speaking" || phase === "tap_to_play") && (
          <p
            className="mt-5 max-w-xs text-sm leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            {spokenCaption}
          </p>
        )}

        {error && (
          <p className="mt-5 max-w-xs text-xs" style={{ color: "var(--err)" }}>
            {error}
          </p>
        )}
      </div>

      {/* Airy, Minimal Two-Button Bottom Dock */}
      <div className="mx-auto flex w-full max-w-xs items-center justify-center gap-8 px-6">
        <button
          type="button"
          onClick={handleMicToggle}
          className="flex h-14 w-14 items-center justify-center rounded-full border transition active:scale-95"
          style={{
            backgroundColor:
              phase === "listening" || phase === "recording"
                ? "var(--accent-solid)"
                : "var(--bg-surface)",
            borderColor:
              phase === "listening" || phase === "recording"
                ? "var(--voice-orb-border)"
                : "var(--border-strong)",
            color:
              phase === "listening" || phase === "recording"
                ? "var(--accent-fg)"
                : "var(--text-primary)",
          }}
          title={
            phase === "thinking"
              ? "Cancel"
              : phase === "listening" || phase === "recording"
                ? "Mute"
                : phase === "speaking"
                  ? "Interrupt and speak"
                  : "Unmute"
          }
          aria-label={
            phase === "thinking"
              ? "Cancel"
              : phase === "listening" || phase === "recording"
                ? "Mute"
                : "Unmute"
          }
        >
          {phase === "thinking" ? (
            <Square className="h-4 w-4 fill-current" />
          ) : phase === "muted" ? (
            <MicOff className="h-5 w-5" />
          ) : (
            <Mic className="h-5 w-5" />
          )}
        </button>

        <button
          type="button"
          onClick={onClose}
          className="flex h-14 w-14 items-center justify-center rounded-full text-white transition active:scale-95"
          style={{ backgroundColor: "#C43B5A" }}
          title="End call"
          aria-label="End call"
        >
          <PhoneOff className="h-5 w-5" />
        </button>
      </div>
    </div>
  );
};
