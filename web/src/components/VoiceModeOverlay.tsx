import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Captions,
  CaptionsOff,
  Check,
  Keyboard,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Send,
  SlidersHorizontal,
  Square,
  Volume2,
  X,
} from "lucide-react";
import type { DuetChannel, DuetMessage, DuetSettings } from "../../../server/src/types";
import { api } from "../api";
import { sharedVoicePlayer } from "../voiceAudio";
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
  | "paused";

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
  { id: "en-US-AvaMultilingualNeural", name: "Ava", accent: "US", style: "Warm, natural & expressive", gender: "female" },
  { id: "en-US-EmmaMultilingualNeural", name: "Emma", accent: "US", style: "Bright & conversational", gender: "female" },
  { id: "en-US-JennyNeural", name: "Jenny", accent: "US", style: "Crisp & upbeat assistant", gender: "female" },
  { id: "en-US-AriaNeural", name: "Aria", accent: "US", style: "Clear & articulate", gender: "female" },
  { id: "en-GB-SoniaNeural", name: "Sonia", accent: "UK", style: "Warm British", gender: "female" },
  { id: "en-US-AndrewMultilingualNeural", name: "Andrew", accent: "US", style: "Calm, warm & steady", gender: "male" },
  { id: "en-US-BrianMultilingualNeural", name: "Brian", accent: "US", style: "Deep & reassuring", gender: "male" },
];

const isIOS =
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

export const VoiceModeOverlay: React.FC<Props> = ({
  open,
  channel,
  messages,
  settings,
  coordinatorBusy,
  connected,
  onClose,
  onSendVoice,
  onInterrupt,
  onUpdateSettings,
}) => {
  const [phase, setPhase] = useState<VoicePhase>("paused");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [lastUserSaid, setLastUserSaid] = useState("");
  const [spokenCaption, setSpokenCaption] = useState("");
  const [statusDetail, setStatusDetail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showCaptions, setShowCaptions] = useState(true);
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [textInputOpen, setTextInputOpen] = useState(false);
  const [typedDraft, setTypedDraft] = useState("");
  const [voices, setVoices] = useState<VoiceOption[]>(FALLBACK_VOICES);
  const [whisperAvailable, setWhisperAvailable] = useState(false);
  const [useWhisperMode, setUseWhisperMode] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);

  const selectedVoiceId = settings.voiceId || "en-US-AvaMultilingualNeural";
  const selectedRate = settings.voiceRate ?? 1.04;
  const autoListen = settings.voiceAutoListen ?? true;

  const selectedVoice = useMemo(
    () => voices.find((v) => v.id === selectedVoiceId) ?? voices[0],
    [voices, selectedVoiceId],
  );

  // Live refs prevent stale React closures inside SpeechRecognition / audio callbacks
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
  const voiceNameRef = useRef(selectedVoice?.name || "Ava");
  voiceNameRef.current = selectedVoice?.name || "Ava";

  const recognitionRef = useRef<any>(null);
  const transcriptRef = useRef("");
  const silenceTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const emptyRestartsRef = useRef(0);
  const submittingRef = useRef(false);
  const waitingForReplyRef = useRef(false);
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

  // Speak a reply through Web Audio API with full real-time orb reactivity and iOS recovery
  const speakReply = useCallback(
    (replyText: string, onDone: () => void) => {
      blockedReplyTextRef.current = null;
      setError(null);
      setPhase("speaking");
      setStatusDetail(`${voiceNameRef.current} is speaking · tap orb to interrupt`);
      setSpokenCaption(replyText);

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
          setStatusDetail("Tap the orb to hear Joshette's reply");
        },
        onError: (msg) => {
          if (!openRef.current) return;
          setError(msg);
        },
        onEnd: () => {
          if (!openRef.current) return;
          if (phaseRef.current === "tap_to_play") return;
          setAudioLevel(0);
          onDone();
        },
      });
    },
    [],
  );

  // Submit recognized or typed text to Joshette (mutex-guarded against double submits)
  const submitSpokenText = useCallback(
    async (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned || !openRef.current || submittingRef.current) return;
      submittingRef.current = true;
      stopAllCapture();
      transcriptRef.current = "";
      emptyRestartsRef.current = 0;
      setLiveTranscript("");
      setLastUserSaid(cleaned);
      setSpokenCaption("");
      setError(null);

      sharedVoicePlayer.playEarcon("send");

      // Snapshot the latest voice assistant message ID using fresh messagesRef
      const lastVoiceAssistant = [...messagesRef.current]
        .reverse()
        .find((m) => m.role === "assistant" && m.source === "voice");
      baselineVoiceAssistantIdRef.current = lastVoiceAssistant?.id ?? null;
      waitingForReplyRef.current = true;
      setPhase("thinking");
      setStatusDetail("Joshette is thinking…");

      try {
        await onSendVoice(cleaned);
      } catch (err) {
        waitingForReplyRef.current = false;
        setError(err instanceof Error ? err.message : String(err));
        setPhase("paused");
        setStatusDetail("Tap the orb to try again");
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
    setLiveTranscript("");
    setStatusDetail("Recording HD audio · tap orb when done");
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
          setPhase("paused");
          setStatusDetail("Tap the orb to speak");
          return;
        }
        setPhase("transcribing");
        setStatusDetail("Transcribing with Whisper…");
        try {
          const text = await api.voiceTranscribe(blob);
          if (text.trim()) {
            await submitSpokenText(text.trim());
          } else {
            setError("Didn't catch any speech — tap the orb and try again.");
            setPhase("paused");
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          setPhase("paused");
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setPhase("recording");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Microphone permission denied.");
      setPhase("paused");
    }
  }, [stopAllCapture, stopAudioMeter, submitSpokenText]);

  const startListening = useCallback(
    (playChime = true) => {
      if (!openRef.current) return;
      if (!connected) {
        setError("Connect Joshette to T3 Code first to talk.");
        setPhase("paused");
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
        setError("Live speech recognition isn't supported in this browser. Use the keyboard button below to still hear Joshette speak.");
        setPhase("paused");
        return;
      }

      stopAllCapture();
      sharedVoicePlayer.stop();
      transcriptRef.current = "";
      setLiveTranscript("");
      setError(null);
      setPhase("listening");
      setStatusDetail(
        autoListenRef.current
          ? "Listening · speak naturally, pause to send"
          : "Listening · tap orb when finished speaking",
      );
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
        for (let i = 0; i < ev.results.length; i++) {
          full += ev.results[i][0].transcript;
        }
        const cleaned = full.replace(/\s+/g, " ").trim();
        if (!cleaned) return;
        hadSpeech = true;
        emptyRestartsRef.current = 0;
        transcriptRef.current = cleaned;
        setLiveTranscript(cleaned);
        setStatusDetail(
          autoListenRef.current
            ? "Listening · pause briefly or tap orb to send"
            : "Tap orb to send",
        );

        if (isIOS) {
          setAudioLevel(0.6);
          window.setTimeout(() => {
            if (phaseRef.current === "listening") setAudioLevel(0.18);
          }, 220);
        }

        // Only auto-send on silence when Hands-Free mode is enabled
        if (autoListenRef.current) {
          if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = window.setTimeout(() => {
            const pending = transcriptRef.current.trim();
            if (pending && openRef.current && phaseRef.current === "listening") {
              void submitSpokenText(pending);
            }
          }, 1600);
        }
      };

      rec.onerror = (ev: any) => {
        const code = String(ev?.error || "");
        if (code === "not-allowed" || code === "service-not-allowed") {
          setError("Microphone access was blocked. Allow microphone permission in Safari settings.");
          stopAllCapture();
          setPhase("paused");
          setStatusDetail("Tap the orb after enabling mic");
          return;
        }
        if (code === "no-speech" || code === "aborted") {
          return;
        }
        setError(`Speech recognition error (${code || "unknown"}). Tap the orb to retry.`);
        setPhase("paused");
      };

      rec.onend = () => {
        if (!openRef.current || phaseRef.current !== "listening") return;
        const pending = transcriptRef.current.trim();
        if (pending && hadSpeech) {
          // On iOS Safari, onend fires cleanly when the user finishes speaking
          if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
          void submitSpokenText(pending);
          return;
        }
        // Avoid infinite iOS mic restart beeping if the user isn't speaking
        emptyRestartsRef.current += 1;
        if (emptyRestartsRef.current > (isIOS ? 1 : 2)) {
          setPhase("paused");
          setAudioLevel(0);
          setStatusDetail("Tap the orb when you're ready to talk");
          return;
        }
        restartTimerRef.current = window.setTimeout(() => {
          if (openRef.current && phaseRef.current === "listening") {
            startListening(false);
          }
        }, 450);
      };

      recognitionRef.current = rec;
      try {
        rec.start();
        void startDesktopMicMeter();
      } catch {
        setError("Tap the orb to start listening.");
        setPhase("paused");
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
      setLastUserSaid("");
      setTypedDraft("");
      setTextInputOpen(false);
      blockedReplyTextRef.current = null;
      waitingForReplyRef.current = false;
      submittingRef.current = false;
      emptyRestartsRef.current = 0;
      spokenMessageIdsRef.current = new Set(
        messagesRef.current.filter((m) => m.role === "assistant").map((m) => m.id),
      );
      startListening(true);
    } else {
      waitingForReplyRef.current = false;
      submittingRef.current = false;
      blockedReplyTextRef.current = null;
      stopAllCapture();
      sharedVoicePlayer.stop();
      setPhase("paused");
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

  // Watch strictly for Joshette's new VOICE assistant reply (ignores proactive/checkin messages!)
  useEffect(() => {
    if (!open || !waitingForReplyRef.current) return;

    const latestVoiceAssistant = [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && m.source === "voice");
    if (!latestVoiceAssistant) return;
    if (latestVoiceAssistant.id === baselineVoiceAssistantIdRef.current) return;
    if (spokenMessageIdsRef.current.has(latestVoiceAssistant.id)) return;

    if (latestVoiceAssistant.streaming) {
      const runningAct = latestVoiceAssistant.activities?.find((a) => a.status === "running");
      setStatusDetail(runningAct?.label || "Joshette is thinking…");
      return;
    }

    // Completed streaming! Speak reply aloud
    waitingForReplyRef.current = false;
    spokenMessageIdsRef.current.add(latestVoiceAssistant.id);
    const replyText = (latestVoiceAssistant.content || "").trim();

    if (!replyText) {
      if (autoListenRef.current) {
        startListening(true);
      } else {
        setPhase("paused");
        setStatusDetail("Tap the orb to speak");
      }
      return;
    }

    speakReply(replyText, () => {
      if (!openRef.current) return;
      if (autoListenRef.current && !isIOS) {
        restartTimerRef.current = window.setTimeout(() => {
          if (openRef.current && phaseRef.current === "speaking") {
            startListening(true);
          }
        }, 380);
      } else if (autoListenRef.current && isIOS) {
        // On iOS Safari, wait slightly longer so Web Audio fully releases audio session before mic opens
        restartTimerRef.current = window.setTimeout(() => {
          if (openRef.current && phaseRef.current === "speaking") {
            startListening(false);
          }
        }, 650);
      } else {
        setPhase("paused");
        setStatusDetail("Tap the orb to reply");
      }
    });
  }, [messages, open, speakReply, startListening]);

  // Center orb tap handler — safe & predictable in every state
  const handleOrbTap = () => {
    sharedVoicePlayer.unlock();

    if (phase === "tap_to_play" && blockedReplyTextRef.current) {
      const text = blockedReplyTextRef.current;
      speakReply(text, () => {
        if (!openRef.current) return;
        if (autoListenRef.current) {
          restartTimerRef.current = window.setTimeout(() => {
            if (openRef.current) startListening(false);
          }, 550);
        } else {
          setPhase("paused");
          setStatusDetail("Tap the orb to reply");
        }
      });
      return;
    }

    if (phase === "speaking") {
      // Barge-in: interrupt Joshette and start listening immediately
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
        setPhase("paused");
        setStatusDetail("Paused · tap orb to speak");
      }
      return;
    }

    if (phase === "thinking") {
      // Do NOT accidentally cancel the turn when user taps the orb while waiting!
      setStatusDetail("Still thinking… tap Cancel below if you want to stop");
      return;
    }

    if (phase === "paused") {
      emptyRestartsRef.current = 0;
      startListening(true);
    }
  };

  const handleExplicitCancelTurn = () => {
    sharedVoicePlayer.unlock();
    waitingForReplyRef.current = false;
    void onInterrupt().finally(() => {
      if (openRef.current) {
        setPhase("paused");
        setStatusDetail("Cancelled · tap orb to speak");
      }
    });
  };

  const handlePreviewVoice = async (voice: VoiceOption) => {
    sharedVoicePlayer.unlock();
    setPreviewingVoiceId(voice.id);
    await onUpdateSettings({ voiceId: voice.id });
    if (phase === "listening") {
      stopAllCapture();
      setPhase("paused");
    }
    await sharedVoicePlayer.speak(
      `Hey! I'm ${voice.name}. Ready whenever you want to talk.`,
      {
        voiceId: voice.id,
        rate: selectedRate,
        onLevel: (lvl) => setAudioLevel(lvl),
        onEnd: () => {
          setPreviewingVoiceId(null);
          setAudioLevel(0);
        },
      },
    );
  };

  const handleTypedSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = typedDraft.trim();
    if (!cleaned) return;
    sharedVoicePlayer.unlock();
    setTypedDraft("");
    setTextInputOpen(false);
    void submitSpokenText(cleaned);
  };

  if (!open) return null;

  const orbScale =
    phase === "listening" || phase === "recording" || phase === "speaking"
      ? 1 + Math.min(0.24, audioLevel * 0.28)
      : 1;

  const phaseLabel =
    phase === "listening"
      ? "Listening"
      : phase === "recording"
        ? "Recording HD"
        : phase === "transcribing"
          ? "Transcribing"
          : phase === "thinking"
            ? "Thinking"
            : phase === "speaking"
              ? `${selectedVoice?.name || "Joshette"} is speaking`
              : phase === "tap_to_play"
                ? "Reply ready"
                : "Ready";

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-between overflow-hidden"
      style={{
        background:
          "radial-gradient(circle at 50% 38%, rgba(166, 101, 226, 0.16) 0%, rgba(107, 44, 166, 0.05) 38%, var(--bg-canvas) 75%)",
        color: "var(--text-primary)",
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1.25rem, env(safe-area-inset-bottom))",
      }}
    >
      {/* Top Bar */}
      <div className="mx-auto flex w-full max-w-xl items-center justify-between px-5 pt-1">
        <div
          className="duet-glass flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              phase === "listening" || phase === "recording"
                ? "animate-pulse"
                : phase === "speaking" || phase === "thinking"
                  ? "animate-ping"
                  : ""
            }`}
            style={{
              background:
                phase === "paused"
                  ? "var(--text-faint)"
                  : phase === "recording"
                    ? "var(--err)"
                    : "var(--accent)",
            }}
          />
          <span>{channel.id === "everything" ? "Joshette Live" : `#${channel.name}`}</span>
          <span style={{ color: "var(--text-faint)" }}>·</span>
          <span style={{ color: "var(--accent)" }}>{selectedVoice?.name || "Ava"}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setVoicePickerOpen((v) => !v)}
            className="duet-glass flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition active:scale-95"
            style={{
              color: voicePickerOpen ? "var(--accent)" : "var(--text-primary)",
            }}
            title="Choose Joshette's voice & speed"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Voice</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCaptions((v) => !v)}
            className="duet-glass flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95"
            style={{ color: showCaptions ? "var(--accent)" : "var(--text-muted)" }}
            title={showCaptions ? "Hide captions" : "Show captions"}
            aria-label="Toggle captions"
          >
            {showCaptions ? <Captions className="h-4 w-4" /> : <CaptionsOff className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="duet-glass flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95"
            style={{ color: "var(--text-primary)" }}
            title="Close voice mode"
            aria-label="Close voice mode"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Inline Voice Picker Drawer */}
      {voicePickerOpen && (
        <div className="mx-auto mt-3 w-full max-w-md px-5">
          <div
            className="duet-glass space-y-3 rounded-3xl p-4 shadow-xl"
            style={{ background: "var(--bg-surface)" }}
          >
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                Joshette Neural Voice
              </div>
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
                    className="flex items-center justify-between rounded-2xl border px-3 py-2 text-left transition"
                    style={{
                      borderColor: active ? "var(--accent)" : "var(--border-subtle)",
                      background: active ? "var(--accent-soft)" : "var(--bg-canvas)",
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
                    <div className="flex items-center gap-1.5">
                      {previewingVoiceId === voice.id ? (
                        <Volume2 className="h-3.5 w-3.5 animate-pulse" style={{ color: "var(--accent)" }} />
                      ) : active ? (
                        <Check className="h-4 w-4" style={{ color: "var(--accent)" }} />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5 opacity-40" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {whisperAvailable && (
              <div
                className="flex items-center justify-between rounded-2xl border px-3 py-2 text-xs"
                style={{ borderColor: "var(--border-subtle)", background: "var(--bg-canvas)" }}
              >
                <div>
                  <div className="font-medium">Whisper HD Listening</div>
                  <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                    Tap-to-send server Whisper transcription
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setUseWhisperMode((v) => !v)}
                  className="rounded-full px-2.5 py-1 text-[11px] font-medium transition"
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

      {/* Center Interactive Voice Orb + Live Captions */}
      <div className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-6 text-center">
        <button
          type="button"
          onClick={handleOrbTap}
          className="group relative flex h-48 w-48 items-center justify-center rounded-full focus:outline-none"
          aria-label="Voice conversation orb"
        >
          {/* Outer Audio-Reactive Halo */}
          <span
            className="pointer-events-none absolute inset-0 rounded-full transition-transform duration-100"
            style={{
              background:
                phase === "recording"
                  ? "radial-gradient(circle, rgba(220,38,38,0.22) 0%, rgba(220,38,38,0) 72%)"
                  : "radial-gradient(circle, rgba(166,101,226,0.34) 0%, rgba(107,44,166,0.08) 52%, transparent 74%)",
              transform: `scale(${(orbScale * 1.16).toFixed(3)})`,
            }}
          />
          <span
            className={`pointer-events-none absolute inset-5 rounded-full border transition-all duration-150 ${
              phase === "thinking" ? "animate-spin" : ""
            }`}
            style={{
              borderColor:
                phase === "paused"
                  ? "var(--border-subtle)"
                  : phase === "recording"
                    ? "rgba(220,38,38,0.45)"
                    : "rgba(139,71,209,0.42)",
              borderStyle: phase === "thinking" ? "dashed" : "solid",
              transform: `scale(${orbScale.toFixed(3)})`,
            }}
          />

          {/* Main Plum Crazy / Vanilla Glass Orb */}
          <div
            className="relative flex h-32 w-32 items-center justify-center rounded-full border shadow-2xl transition-transform duration-100 group-active:scale-95"
            style={{
              background:
                phase === "speaking" || phase === "tap_to_play"
                  ? "linear-gradient(145deg, #8B47D1 0%, #592091 100%)"
                  : phase === "thinking"
                    ? "linear-gradient(145deg, #6B2CA6 0%, #3E1866 100%)"
                    : "var(--bg-surface)",
              borderColor:
                phase === "speaking" || phase === "thinking" || phase === "tap_to_play"
                  ? "rgba(250, 243, 230, 0.38)"
                  : "var(--border-strong)",
              boxShadow:
                phase === "paused"
                  ? "0 16px 40px rgba(30, 20, 38, 0.08)"
                  : "0 20px 55px rgba(107, 44, 166, 0.3)",
              transform: `scale(${orbScale.toFixed(3)})`,
            }}
          >
            {phase === "transcribing" ? (
              <Loader2 className="h-10 w-10 animate-spin" style={{ color: "var(--accent)" }} />
            ) : phase === "tap_to_play" ? (
              <Volume2 className="h-11 w-11 animate-pulse text-[#FAF3E6]" />
            ) : (
              <DuetEmblem
                size={68}
                state={
                  phase === "thinking"
                    ? "thinking"
                    : phase === "speaking" || phase === "listening" || phase === "recording"
                      ? "active"
                      : "idle"
                }
                strokeColor={phase === "speaking" || phase === "thinking" ? "#FAF3E6" : undefined}
              />
            )}
          </div>
        </button>

        {/* Phase Title & Hint */}
        <div className="mt-6 space-y-1">
          <div className="font-serif-duet text-2xl font-medium tracking-tight">{phaseLabel}</div>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>
            {statusDetail || (coordinatorBusy ? "Joshette is working…" : "Tap the orb to talk")}
          </div>
        </div>

        {/* Live Captions */}
        {showCaptions && (
          <div className="mt-6 min-h-[5.5rem] w-full max-w-md space-y-2.5">
            {liveTranscript && (
              <div
                className="rounded-2xl border px-4 py-2.5 text-sm leading-relaxed"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--accent)",
                  color: "var(--text-primary)",
                }}
              >
                “{liveTranscript}”
              </div>
            )}

            {!liveTranscript && (phase === "speaking" || phase === "tap_to_play") && spokenCaption && (
              <div
                className="rounded-2xl border px-4 py-3 text-sm leading-relaxed"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {spokenCaption}
              </div>
            )}

            {!liveTranscript && phase === "thinking" && lastUserSaid && (
              <div className="text-xs italic" style={{ color: "var(--text-muted)" }}>
                You: “{lastUserSaid}”
              </div>
            )}
          </div>
        )}

        {error && (
          <div
            className="mt-4 max-w-sm rounded-2xl border px-3.5 py-2 text-xs"
            style={{
              background: "var(--err-soft)",
              borderColor: "var(--err)",
              color: "var(--err)",
            }}
          >
            {error}
          </div>
        )}
      </div>

      {/* Optional Quick Keyboard Input (for noisy rooms while still hearing Joshette's voice) */}
      {textInputOpen && (
        <form
          onSubmit={handleTypedSubmit}
          className="mx-auto mb-3 flex w-full max-w-md items-center gap-2 px-5"
        >
          <input
            type="text"
            value={typedDraft}
            onChange={(e) => setTypedDraft(e.target.value)}
            autoFocus
            placeholder="Type to Joshette (she'll reply aloud)…"
            className="duet-composer-input flex-1 rounded-full border px-4 py-2.5 text-sm"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
          />
          <button
            type="submit"
            disabled={!typedDraft.trim()}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40"
            style={{ background: "var(--accent)" }}
            aria-label="Send message"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      )}

      {/* Bottom Controls */}
      <div className="mx-auto flex w-full max-w-md items-center justify-center gap-3 px-5 pb-2">
        {/* Hands-Free vs Tap-to-Talk Mode Toggle */}
        <button
          type="button"
          onClick={() => void onUpdateSettings({ voiceAutoListen: !autoListen })}
          className="duet-glass flex h-12 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition active:scale-95"
          style={{
            color: autoListen ? "var(--accent)" : "var(--text-muted)",
            borderColor: autoListen ? "var(--accent)" : undefined,
          }}
          title="Hands-free auto-sends on pause and auto-listens after Joshette replies"
        >
          <Radio className="h-4 w-4" />
          <span>{autoListen ? "Hands-free" : "Tap-to-talk"}</span>
        </button>

        {/* Quick Keyboard Toggle */}
        <button
          type="button"
          onClick={() => {
            if (!textInputOpen && phase === "listening") {
              stopAllCapture();
              setPhase("paused");
            }
            setTextInputOpen((v) => !v);
          }}
          className="duet-glass flex h-12 w-12 items-center justify-center rounded-full transition active:scale-95"
          style={{ color: textInputOpen ? "var(--accent)" : "var(--text-secondary)" }}
          title="Type while keeping Joshette's voice reply"
          aria-label="Type message"
        >
          <Keyboard className="h-4 w-4" />
        </button>

        {/* Primary Action Button */}
        {phase === "listening" && liveTranscript.trim() ? (
          <button
            type="button"
            onClick={() => void submitSpokenText(liveTranscript)}
            className="flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition active:scale-95"
            style={{ background: "var(--accent)" }}
            title="Send now"
            aria-label="Send now"
          >
            <Send className="h-5 w-5" />
          </button>
        ) : phase === "thinking" ? (
          <button
            type="button"
            onClick={handleExplicitCancelTurn}
            className="flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition active:scale-95"
            style={{ background: "var(--accent)" }}
            title="Cancel thinking turn"
            aria-label="Cancel turn"
          >
            <Square className="h-4 w-4 fill-current" />
          </button>
        ) : phase === "speaking" ? (
          <button
            type="button"
            onClick={handleOrbTap}
            className="flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition active:scale-95"
            style={{ background: "var(--accent)" }}
            title="Interrupt and speak"
            aria-label="Interrupt"
          >
            <Mic className="h-5 w-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={handleOrbTap}
            className="flex h-14 w-14 items-center justify-center rounded-full shadow-lg transition active:scale-95"
            style={{
              background:
                phase === "listening" || phase === "recording" ? "var(--accent)" : "var(--orb-bg)",
              color: "#FAF3E6",
            }}
            title={phase === "listening" ? "Pause microphone" : "Start listening"}
            aria-label={phase === "listening" ? "Pause microphone" : "Start listening"}
          >
            {phase === "listening" || phase === "recording" ? (
              <Mic className="h-5 w-5" />
            ) : (
              <MicOff className="h-5 w-5" />
            )}
          </button>
        )}

        {/* End Voice Call */}
        <button
          type="button"
          onClick={onClose}
          className="flex h-12 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium text-white shadow-md transition active:scale-95"
          style={{ background: "#C43B5A" }}
          title="End voice conversation"
          aria-label="End voice conversation"
        >
          <PhoneOff className="h-4 w-4" />
          <span>End</span>
        </button>
      </div>
    </div>
  );
};
