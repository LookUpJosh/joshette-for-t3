import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Captions,
  CaptionsOff,
  Check,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Send,
  SlidersHorizontal,
  Sparkles,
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

type VoicePhase = "listening" | "recording" | "transcribing" | "thinking" | "speaking" | "paused";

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
  const [voices, setVoices] = useState<VoiceOption[]>(FALLBACK_VOICES);
  const [whisperAvailable, setWhisperAvailable] = useState(false);
  const [useWhisperMode, setUseWhisperMode] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);

  const selectedVoiceId = settings.voiceId || "en-US-AvaMultilingualNeural";
  const selectedRate = settings.voiceRate ?? 1.04;
  const autoListen = settings.voiceAutoListen ?? true;

  const selectedVoice = useMemo(
    () => voices.find((v) => v.id === selectedVoiceId) ?? voices[0],
    [voices, selectedVoiceId],
  );

  // Refs for stable async callbacks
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

  const recognitionRef = useRef<any>(null);
  const transcriptRef = useRef("");
  const silenceTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const waitingForReplyRef = useRef(false);
  const baselineAssistantIdRef = useRef<string | null>(null);
  const spokenMessageIdsRef = useRef<Set<string>>(new Set());

  // Desktop audio level meter & optional Whisper MediaRecorder refs
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const SpeechRecognitionCtor =
    typeof window !== "undefined"
      ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      : null;

  // Load server voice catalog once when opened
  useEffect(() => {
    if (!open) return;
    api
      .voiceConfig()
      .then((cfg) => {
        if (cfg.voices?.length) setVoices(cfg.voices);
        setWhisperAvailable(Boolean(cfg.whisperEnabled));
      })
      .catch(() => {
        // fallback catalog already populated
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
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    setMicLevel(0);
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
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    stopAudioMeter();
  }, [stopSpeechRecognition, stopAudioMeter]);

  // Submit recognized text to Joshette
  const submitSpokenText = useCallback(
    async (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned || !openRef.current) return;
      stopAllCapture();
      transcriptRef.current = "";
      setLiveTranscript("");
      setLastUserSaid(cleaned);
      setSpokenCaption("");
      setError(null);

      // Snapshot the latest assistant message ID before sending so we speak only the brand-new reply
      const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
      baselineAssistantIdRef.current = lastAssistant?.id ?? null;
      waitingForReplyRef.current = true;
      setPhase("thinking");
      setStatusDetail("Sending to Joshette…");

      try {
        await onSendVoice(cleaned);
      } catch (err) {
        waitingForReplyRef.current = false;
        setError(err instanceof Error ? err.message : String(err));
        setPhase("paused");
      }
    },
    [messages, onSendVoice, stopAllCapture],
  );

  // Start optional desktop mic level meter (never opened simultaneously with Web Speech on iOS Safari)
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
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const pump = () => {
        if (!openRef.current || !audioCtxRef.current) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length / 128;
        setMicLevel(Math.min(1, avg));
        rafRef.current = requestAnimationFrame(pump);
      };
      rafRef.current = requestAnimationFrame(pump);
    } catch {
      // gracefully ignore if mic visualizer denied
    }
  }, []);

  // Start Whisper MediaRecorder clip (tap-to-send when user enables Whisper HD mode)
  const startWhisperRecording = useCallback(async () => {
    stopAllCapture();
    sharedVoicePlayer.stop();
    setError(null);
    setLiveTranscript("");
    setStatusDetail("Recording HD audio — tap orb when done");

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

  // Start live SpeechRecognition listening (default zero-key instant voice conversation)
  const startListening = useCallback(() => {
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
      setError("Live speech recognition isn't supported in this browser. Try Safari on iOS over HTTPS or Chrome.");
      setPhase("paused");
      return;
    }

    stopAllCapture();
    sharedVoicePlayer.stop();
    transcriptRef.current = "";
    setLiveTranscript("");
    setError(null);
    setPhase("listening");
    setStatusDetail("Listening… just speak naturally");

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
      transcriptRef.current = cleaned;
      setLiveTranscript(cleaned);
      setStatusDetail("Listening… pause briefly to send");

      // Pulse orb subtly on iOS where AnalyserNode isn't opened alongside SpeechRecognition
      if (isIOS) {
        setMicLevel(0.65);
        window.setTimeout(() => {
          if (phaseRef.current === "listening") setMicLevel(0.22);
        }, 220);
      }

      // Reset silence auto-send timer (1.5s after user stops speaking)
      if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = window.setTimeout(() => {
        const pending = transcriptRef.current.trim();
        if (pending && openRef.current && phaseRef.current === "listening") {
          void submitSpokenText(pending);
        }
      }, 1550);
    };

    rec.onerror = (ev: any) => {
      const code = String(ev?.error || "");
      if (code === "not-allowed" || code === "service-not-allowed") {
        setError("Microphone access was blocked. Allow microphone permission in Safari settings.");
        stopAllCapture();
        setPhase("paused");
        return;
      }
      if (code === "no-speech" || code === "aborted") {
        // Handled cleanly in onend
        return;
      }
      setError(`Speech recognition issue (${code || "unknown"}). Tap the orb to retry.`);
      setPhase("paused");
    };

    rec.onend = () => {
      if (!openRef.current || phaseRef.current !== "listening") return;
      const pending = transcriptRef.current.trim();
      if (pending && hadSpeech) {
        // iOS Safari often fires onend right when the user pauses at the end of a sentence!
        if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
        void submitSpokenText(pending);
        return;
      }
      // Nothing heard yet — restart smoothly after a tiny breather if still listening
      restartTimerRef.current = window.setTimeout(() => {
        if (openRef.current && phaseRef.current === "listening") {
          startListening();
        }
      }, 350);
    };

    recognitionRef.current = rec;
    try {
      rec.start();
      void startDesktopMicMeter();
    } catch {
      setError("Could not start microphone. Tap the orb to try again.");
      setPhase("paused");
    }
  }, [
    SpeechRecognitionCtor,
    connected,
    startDesktopMicMeter,
    startWhisperRecording,
    stopAllCapture,
    submitSpokenText,
    useWhisperMode,
    whisperAvailable,
  ]);

  // Open / close lifecycle
  useEffect(() => {
    if (open) {
      setError(null);
      setSpokenCaption("");
      setLastUserSaid("");
      waitingForReplyRef.current = false;
      // Record all existing assistant messages so we never replay old ones
      spokenMessageIdsRef.current = new Set(
        messages.filter((m) => m.role === "assistant").map((m) => m.id),
      );
      startListening();
    } else {
      waitingForReplyRef.current = false;
      stopAllCapture();
      sharedVoicePlayer.stop();
      setPhase("paused");
      setVoicePickerOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopAllCapture();
      sharedVoicePlayer.stop();
    };
  }, [stopAllCapture]);

  // Watch for Joshette's new assistant reply & speak it aloud automatically!
  useEffect(() => {
    if (!open || !waitingForReplyRef.current) return;

    const latestAssistant = [...messages].reverse().find((m) => m.role === "assistant");
    if (!latestAssistant) return;
    if (latestAssistant.id === baselineAssistantIdRef.current) return;
    if (spokenMessageIdsRef.current.has(latestAssistant.id)) return;

    if (latestAssistant.streaming) {
      const runningAct = latestAssistant.activities?.find((a) => a.status === "running");
      if (runningAct?.label) {
        setStatusDetail(runningAct.label);
      } else {
        setStatusDetail("Joshette is thinking…");
      }
      return;
    }

    // Finished streaming — speak her reply!
    waitingForReplyRef.current = false;
    spokenMessageIdsRef.current.add(latestAssistant.id);
    const replyText = (latestAssistant.content || "").trim();

    if (!replyText) {
      setStatusDetail("Done");
      if (autoListenRef.current) {
        startListening();
      } else {
        setPhase("paused");
      }
      return;
    }

    setPhase("speaking");
    setStatusDetail(`${selectedVoice?.name || "Joshette"} is speaking… tap orb to interrupt`);
    setSpokenCaption(replyText);

    void sharedVoicePlayer.speak(replyText, {
      voiceId: voiceIdRef.current,
      rate: voiceRateRef.current,
      onStart: () => {
        if (!openRef.current) return;
        setPhase("speaking");
      },
      onChunk: (chunk) => {
        if (!openRef.current) return;
        setSpokenCaption(chunk);
      },
      onEnd: () => {
        if (!openRef.current || phaseRef.current !== "speaking") return;
        if (autoListenRef.current) {
          restartTimerRef.current = window.setTimeout(() => {
            if (openRef.current) startListening();
          }, 320);
        } else {
          setPhase("paused");
          setStatusDetail("Tap the orb to reply");
        }
      },
    });
  }, [messages, open, selectedVoice?.name, startListening]);

  // Center orb tap handler — intuitive single-tap control in every state!
  const handleOrbTap = () => {
    sharedVoicePlayer.unlock();

    if (phase === "speaking") {
      // Barge-in: immediately interrupt Joshette and start listening!
      sharedVoicePlayer.stop();
      startListening();
      return;
    }

    if (phase === "recording") {
      // Finish Whisper clip and transcribe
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
        setStatusDetail("Paused — tap orb to speak");
      }
      return;
    }

    if (phase === "thinking") {
      // Interrupt coordinator turn & go back to listening
      waitingForReplyRef.current = false;
      void onInterrupt().finally(() => {
        if (openRef.current) startListening();
      });
      return;
    }

    if (phase === "paused") {
      startListening();
    }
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
      `Hey! I'm ${voice.name}. Ready to help whenever you want to talk.`,
      {
        voiceId: voice.id,
        rate: selectedRate,
        onEnd: () => setPreviewingVoiceId(null),
      },
    );
  };

  if (!open) return null;

  const orbScale =
    phase === "listening" || phase === "recording"
      ? 1 + Math.min(0.24, micLevel * 0.28)
      : phase === "speaking"
        ? 1.06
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
              ? "Speaking"
              : "Paused";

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
          {/* Outer Reactive Halo Rings */}
          <span
            className={`pointer-events-none absolute inset-0 rounded-full transition-transform duration-150 ${
              phase === "speaking" ? "duet-voice-wave-outer" : ""
            }`}
            style={{
              background:
                phase === "recording"
                  ? "radial-gradient(circle, rgba(220,38,38,0.22) 0%, rgba(220,38,38,0) 72%)"
                  : "radial-gradient(circle, rgba(166,101,226,0.32) 0%, rgba(107,44,166,0.08) 52%, transparent 74%)",
              transform: `scale(${(orbScale * 1.18).toFixed(3)})`,
            }}
          />
          <span
            className={`pointer-events-none absolute inset-5 rounded-full border transition-all duration-200 ${
              phase === "thinking" ? "animate-spin" : ""
            }`}
            style={{
              borderColor:
                phase === "paused"
                  ? "var(--border-subtle)"
                  : phase === "recording"
                    ? "rgba(220,38,38,0.45)"
                    : "rgba(139,71,209,0.38)",
              borderStyle: phase === "thinking" ? "dashed" : "solid",
              transform: `scale(${orbScale.toFixed(3)})`,
            }}
          />

          {/* Main Plum Crazy / Vanilla Glass Orb */}
          <div
            className="relative flex h-32 w-32 items-center justify-center rounded-full border shadow-2xl transition-transform duration-150 group-active:scale-95"
            style={{
              background:
                phase === "speaking"
                  ? "linear-gradient(145deg, #8B47D1 0%, #592091 100%)"
                  : phase === "thinking"
                    ? "linear-gradient(145deg, #6B2CA6 0%, #3E1866 100%)"
                    : "var(--bg-surface)",
              borderColor:
                phase === "speaking" || phase === "thinking"
                  ? "rgba(250, 243, 230, 0.35)"
                  : "var(--border-strong)",
              boxShadow:
                phase === "paused"
                  ? "0 16px 40px rgba(30, 20, 38, 0.08)"
                  : "0 20px 55px rgba(107, 44, 166, 0.28)",
              transform: `scale(${orbScale.toFixed(3)})`,
            }}
          >
            {phase === "transcribing" ? (
              <Loader2 className="h-10 w-10 animate-spin" style={{ color: "var(--accent)" }} />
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
            {statusDetail || (coordinatorBusy ? "Joshette is working…" : "Tap the orb anytime")}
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

            {!liveTranscript && phase === "speaking" && spokenCaption && (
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

      {/* Bottom Controls */}
      <div className="mx-auto flex w-full max-w-md items-center justify-center gap-4 px-6 pb-2">
        {/* Hands-Free Auto-Listen Toggle */}
        <button
          type="button"
          onClick={() => void onUpdateSettings({ voiceAutoListen: !autoListen })}
          className="duet-glass flex h-12 items-center gap-1.5 rounded-full px-4 text-xs font-medium transition active:scale-95"
          style={{
            color: autoListen ? "var(--accent)" : "var(--text-muted)",
            borderColor: autoListen ? "var(--accent)" : undefined,
          }}
          title="Automatically listen again after Joshette finishes speaking"
        >
          <Radio className="h-4 w-4" />
          <span>{autoListen ? "Hands-free" : "Manual"}</span>
        </button>

        {/* Primary Action Button (Send Now / Interrupt / Talk) */}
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
        ) : phase === "speaking" || phase === "thinking" ? (
          <button
            type="button"
            onClick={handleOrbTap}
            className="flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition active:scale-95"
            style={{ background: "var(--accent)" }}
            title="Interrupt and speak"
            aria-label="Interrupt"
          >
            <Square className="h-4 w-4 fill-current" />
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
          className="flex h-12 items-center gap-1.5 rounded-full px-4 text-xs font-medium text-white shadow-md transition active:scale-95"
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
