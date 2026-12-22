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
import type { DuetChannel, DuetMessage, DuetSettings } from "../../../server/src/types";
import { api } from "../api";
import { sharedVoicePlayer, subscribeVoiceSentence } from "../voiceAudio";
import { DuetEmblem } from "./DuetEmblem";

interface VoiceOption {
  id: string;
  name: string;
  accent: string;
  style: string;
  gender: "female" | "male";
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
  connected: boolean;
  onClose: () => void;
  onSendVoice: (text: string) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onUpdateSettings: (patch: Partial<DuetSettings>) => Promise<void>;
}

const FALLBACK_VOICES: VoiceOption[] = [
  { id: "en-US-JennyNeural", name: "Jenny", accent: "US", style: "Fast, crisp & natural (recommended)", gender: "female" },
  { id: "en-US-AriaNeural", name: "Aria", accent: "US", style: "Fast, clear & articulate", gender: "female" },
  { id: "en-GB-SoniaNeural", name: "Sonia", accent: "UK", style: "Fast, warm British", gender: "female" },
  { id: "en-US-GuyNeural", name: "Guy", accent: "US", style: "Fast, calm & natural", gender: "male" },
  { id: "en-US-AvaMultilingualNeural", name: "Ava", accent: "US", style: "Warm & expressive (slower)", gender: "female" },
  { id: "en-US-EmmaMultilingualNeural", name: "Emma", accent: "US", style: "Bright & conversational", gender: "female" },
  { id: "en-US-BrianMultilingualNeural", name: "Brian", accent: "US", style: "Deep & reassuring", gender: "male" },
];

const CONTINUATION_WORDS = new Set([
  "and",
  "but",
  "so",
  "or",
  "like",
  "because",
  "cause",
  "to",
  "with",
  "for",
  "of",
  "in",
  "on",
  "at",
  "the",
  "a",
  "an",
  "that",
  "which",
  "when",
  "where",
  "if",
  "then",
  "than",
  "as",
  "into",
  "from",
  "about",
  "just",
  "um",
  "uh",
  "umm",
  "uhh",
  "hmm",
  "well",
  "actually",
  "basically",
  "sort",
  "kind",
]);

function computeSilenceTimeoutMs(transcript: string, isFinal: boolean): number {
  const trimmed = transcript.trim();
  if (!trimmed) return 1100;

  if (/[,…]$|\.\.\.$/.test(trimmed)) {
    return 1650;
  }

  const lastWordMatch = trimmed.match(/([a-zA-Z']+)[.?!,;:\s]*$/);
  const lastWord = lastWordMatch ? lastWordMatch[1].toLowerCase() : "";
  if (lastWord && CONTINUATION_WORDS.has(lastWord)) {
    return 1650;
  }

  if (isFinal && /[.?!]$/.test(trimmed)) {
    return 850;
  }

  return 1100;
}

const isIOS =
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

export const VoiceModeOverlay: React.FC<Props> = ({
  open,
  channel,
  messages,
  settings,
  connected,
  onClose,
  onSendVoice,
  onInterrupt,
  onUpdateSettings,
}) => {
  const [phase, setPhase] = useState<VoicePhase>("muted");
  const [spokenCaption, setSpokenCaption] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Captions are strictly opt-in and off by default; user's own transcript is never displayed
  const [showCaptions, setShowCaptions] = useState(false);
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [voices, setVoices] = useState<VoiceOption[]>(FALLBACK_VOICES);
  const [whisperAvailable, setWhisperAvailable] = useState(false);
  const [useWhisperMode, setUseWhisperMode] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);

  const selectedVoiceId = settings.voiceId || "en-US-JennyNeural";
  const selectedRate = settings.voiceRate ?? 1.04;
  const autoListen = settings.voiceAutoListen ?? true;

  const selectedVoice = useMemo(
    () => voices.find((v) => v.id === selectedVoiceId) ?? voices[0],
    [voices, selectedVoiceId],
  );

  // Live refs avoid stale closures inside SpeechRecognition / Web Audio callbacks
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const phaseRef = useRef<VoicePhase>(phase);
  phaseRef.current = phase;
  const openRef = useRef(open);
  openRef.current = open;
  const autoListenRef = useRef(autoListen);
  autoListenRef.current = autoListen;
  const voiceIdRef = useRef(selectedVoiceId);
  voiceIdRef.current = selectedVoiceId;
  const voiceRateRef = useRef(selectedRate);
  voiceRateRef.current = selectedRate;
  const channelIdRef = useRef(channel.id);
  channelIdRef.current = channel.id;

  const recognitionRef = useRef<any>(null);
  const transcriptRef = useRef("");
  const silenceTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const emptyRestartsRef = useRef(0);
  const submittingRef = useRef(false);
  const waitingForReplyRef = useRef(false);
  const activeStreamMessageIdRef = useRef<string | null>(null);
  const blockedStreamMessageIdRef = useRef<string | null>(null);
  const baselineVoiceAssistantIdRef = useRef<string | null>(null);
  const spokenMessageIdsRef = useRef<Set<string>>(new Set());
  const blockedReplyTextRef = useRef<string | null>(null);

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
  }, [open]);

  const clearTimers = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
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
    const rec = recognitionRef.current;
    recognitionRef.current = null;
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
  }, [clearTimers]);

  const stopAllCapture = useCallback(() => {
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
  }, [stopSpeechRecognition, stopAudioMeter]);

  // Sentence-pipelined Web Audio playback with real-time orb reactivity and iOS recovery
  const speakReply = useCallback((replyText: string, onDone: () => void) => {
    blockedReplyTextRef.current = null;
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
        setSpokenCaption(chunk);
      },
      onBlocked: () => {
        if (!openRef.current) return;
        blockedReplyTextRef.current = replyText;
        setPhase("tap_to_play");
      },
      onError: (msg) => {
        if (!openRef.current) return;
        setError(msg);
      },
      onEnd: () => {
        if (!openRef.current) return;
        if (phaseRef.current === "tap_to_play") return;
        setAudioLevel(0);
        setSpokenCaption("");
        onDone();
      },
    });
  }, []);

  // Submit recognized speech immediately with instant "Thinking" transition + soft earcon
  const submitSpokenText = useCallback(
    async (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned || !openRef.current || submittingRef.current) return;
      submittingRef.current = true;
      stopAllCapture();
      transcriptRef.current = "";
      emptyRestartsRef.current = 0;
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
      waitingForReplyRef.current = true;

      try {
        await onSendVoice(cleaned);
      } catch (err) {
        waitingForReplyRef.current = false;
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
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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

  const startWhisperRecording = useCallback(async () => {
    stopAllCapture();
    sharedVoicePlayer.stop();
    setError(null);
    sharedVoicePlayer.playEarcon("listen");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
  }, [stopAllCapture, stopAudioMeter, submitSpokenText]);

  const startListening = useCallback(
    (playChime = true) => {
      if (!openRef.current) return;
      if (!connected) {
        setError("Connect Joshette to T3 Code first.");
        setPhase("muted");
        return;
      }

      if (useWhisperMode && whisperAvailable) {
        void startWhisperRecording();
        return;
      }

      if (!SpeechRecognitionCtor) {
        if (whisperAvailable) {
          void startWhisperRecording();
          return;
        }
        setError("Speech recognition is not supported in this browser.");
        setPhase("muted");
        return;
      }

      stopAllCapture();
      sharedVoicePlayer.stop();
      transcriptRef.current = "";
      setError(null);
      setPhase("listening");
      if (playChime) sharedVoicePlayer.playEarcon("listen");

      const rec = new SpeechRecognitionCtor();
      rec.lang = "en-US";
      rec.interimResults = true;
      rec.continuous = !isIOS;
      rec.maxAlternatives = 1;

      let hadSpeech = false;

      rec.onresult = (ev: any) => {
        if (!openRef.current || phaseRef.current !== "listening") return;
        let full = "";
        let lastIsFinal = false;
        for (let i = 0; i < ev.results.length; i++) {
          full += ev.results[i][0].transcript;
          if (i === ev.results.length - 1) {
            lastIsFinal = Boolean(ev.results[i].isFinal);
          }
        }
        const cleaned = full.replace(/\s+/g, " ").trim();
        if (!cleaned) return;
        hadSpeech = true;
        emptyRestartsRef.current = 0;
        transcriptRef.current = cleaned;

        if (isIOS) {
          setAudioLevel(0.52);
          window.setTimeout(() => {
            if (phaseRef.current === "listening") setAudioLevel(0.12);
          }, 200);
        }

        if (autoListenRef.current) {
          if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
          const delayMs = computeSilenceTimeoutMs(cleaned, lastIsFinal);
          silenceTimerRef.current = window.setTimeout(() => {
            const pending = transcriptRef.current.trim();
            if (pending && openRef.current && phaseRef.current === "listening") {
              void submitSpokenText(pending);
            }
          }, delayMs);
        }
      };

      rec.onerror = (ev: any) => {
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
        if (!openRef.current || phaseRef.current !== "listening") return;
        const pending = transcriptRef.current.trim();
        if (pending && hadSpeech) {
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
            startListening(false);
          }
        }, 420);
      };

      recognitionRef.current = rec;
      try {
        rec.start();
        void startDesktopMicMeter();
      } catch {
        setPhase("muted");
      }
    },
    [
      SpeechRecognitionCtor,
      connected,
      startDesktopMicMeter,
      startWhisperRecording,
      stopAllCapture,
      submitSpokenText,
      useWhisperMode,
      whisperAvailable,
    ],
  );

  // Open / close lifecycle
  useEffect(() => {
    if (open) {
      setError(null);
      setSpokenCaption("");
      blockedReplyTextRef.current = null;
      blockedStreamMessageIdRef.current = null;
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      submittingRef.current = false;
      emptyRestartsRef.current = 0;
      spokenMessageIdsRef.current = new Set(
        messagesRef.current.filter((m) => m.role === "assistant").map((m) => m.id),
      );
      startListening(true);
    } else {
      waitingForReplyRef.current = false;
      activeStreamMessageIdRef.current = null;
      blockedStreamMessageIdRef.current = null;
      submittingRef.current = false;
      blockedReplyTextRef.current = null;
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
        return;
      }

      // Route subsequent sentences of the active live stream immediately into parallel prefetch queue
      if (activeStreamMessageIdRef.current === ev.messageId) {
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
          setSpokenCaption(chunk);
        },
        onBlocked: (fullTextSoFar) => {
          if (!openRef.current) return;
          activeStreamMessageIdRef.current = null;
          waitingForReplyRef.current = false;
          blockedStreamMessageIdRef.current = ev.messageId;
          blockedReplyTextRef.current = fullTextSoFar || ev.text;
          setPhase("tap_to_play");
        },
        onError: (msg) => {
          if (!openRef.current) return;
          setError(msg);
        },
        onEnd: () => {
          if (!openRef.current) return;
          if (phaseRef.current === "tap_to_play") return;
          activeStreamMessageIdRef.current = null;
          waitingForReplyRef.current = false;
          setAudioLevel(0);
          setSpokenCaption("");
          if (autoListenRef.current) {
            restartTimerRef.current = window.setTimeout(
              () => {
                if (openRef.current && (phaseRef.current === "speaking" || phaseRef.current === "thinking")) {
                  startListening(!isIOS);
                }
              },
              isIOS ? 450 : 240,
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
      }
    });
  }, [open, startListening]);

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
    if (latestVoiceAssistant.streaming) return;

    waitingForReplyRef.current = false;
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
          isIOS ? 450 : 260,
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
          }, 420);
        } else {
          setPhase("muted");
        }
      });
      return;
    }

    if (phase === "speaking") {
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      sharedVoicePlayer.stop();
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
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      sharedVoicePlayer.stop();
      void onInterrupt().finally(() => {
        if (openRef.current) setPhase("muted");
      });
      return;
    }

    if (phase === "speaking") {
      activeStreamMessageIdRef.current = null;
      waitingForReplyRef.current = false;
      sharedVoicePlayer.stop();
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
    setPreviewingVoiceId(voice.id);
    await onUpdateSettings({ voiceId: voice.id });
    if (phase === "listening") {
      stopAllCapture();
      setPhase("muted");
    }
    await sharedVoicePlayer.speak(`Hey, I'm ${voice.name}. Ready whenever you are.`, {
      voiceId: voice.id,
      rate: selectedRate,
      onLevel: (lvl) => setAudioLevel(lvl),
      onEnd: () => {
        setPreviewingVoiceId(null);
        setAudioLevel(0);
      },
    });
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
                Voice · {selectedVoice?.name || "Ava"}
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
              className="flex items-center justify-between border-t pt-2.5 text-xs"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <span style={{ color: "var(--text-secondary)" }}>Hands-free auto-send</span>
              <button
                type="button"
                onClick={() => void onUpdateSettings({ voiceAutoListen: !autoListen })}
                className="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition"
                style={{
                  background: autoListen ? "var(--accent)" : "var(--bg-subtle)",
                  color: autoListen ? "#FAF3E6" : "var(--text-secondary)",
                }}
              >
                {autoListen ? "On" : "Tap-to-talk"}
              </button>
            </div>

            {whisperAvailable && (
              <div className="flex items-center justify-between text-xs">
                <span style={{ color: "var(--text-secondary)" }}>Whisper HD capture</span>
                <button
                  type="button"
                  onClick={() => setUseWhisperMode((v) => !v)}
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition"
                  style={{
                    background: useWhisperMode ? "var(--accent)" : "var(--bg-subtle)",
                    color: useWhisperMode ? "#FAF3E6" : "var(--text-secondary)",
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
                    : "1.5px solid rgba(107, 44, 166, 0.34)",
              transform: `scale(${ringScale.toFixed(3)})`,
            }}
          />

          {/* Sharp Plum Crazy × Vanilla Bean Medallion */}
          <div
            className="relative flex h-36 w-36 items-center justify-center rounded-full transition-all duration-150 ease-out group-active:scale-95"
            style={{
              backgroundColor: isFilledPlum ? "#6B2CA6" : "var(--bg-canvas)",
              border: isFilledPlum
                ? "2px solid #6B2CA6"
                : phase === "muted"
                  ? "1.5px solid var(--border-strong)"
                  : phase === "recording"
                    ? "2px solid #C43B5A"
                    : "2px solid #6B2CA6",
              boxShadow: isFilledPlum
                ? "0 10px 28px rgba(107, 44, 166, 0.22)"
                : "0 4px 16px rgba(30, 20, 38, 0.06)",
              transform: `scale(${orbScale.toFixed(3)})`,
            }}
          >
            {phase === "transcribing" ? (
              <Loader2 className="h-9 w-9 animate-spin" style={{ color: "#6B2CA6" }} />
            ) : phase === "tap_to_play" ? (
              <Volume2 className="h-10 w-10 text-[#FAF3E6]" />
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
                strokeColor={isFilledPlum ? "#FAF3E6" : undefined}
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
                ? "#6B2CA6"
                : phase === "thinking"
                  ? "var(--bg-surface)"
                  : "var(--bg-surface)",
            borderColor:
              phase === "listening" || phase === "recording"
                ? "#6B2CA6"
                : "var(--border-strong)",
            color:
              phase === "listening" || phase === "recording"
                ? "#FAF3E6"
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
