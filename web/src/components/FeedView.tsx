import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Activity,
  ArrowUp,
  CheckCircle2,
  Cpu,
  FolderGit2,
  Hash,
  Layers,
  Loader2,
  Mic,
  MicOff,
  PanelRight,
  Plus,
  Sparkles,
  Square,
  Sun,
  Terminal,
} from "lucide-react";
import type { DuetChannel, DuetMessage, DuetWorkspaceSnapshot } from "../../../server/src/types";
import { DuetCardView } from "./DuetCardView";

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  channel: DuetChannel;
  messages: DuetMessage[];
  onSend: (content: string, source?: "chat" | "voice") => Promise<void>;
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
}

export const FeedView: React.FC<Props> = ({
  snapshot,
  channel,
  messages,
  onSend,
  onInterrupt,
  onRunMorningBrief,
  onRunCheckIn,
  onResolveCard,
  onOpenSession,
  onOpenArtifact,
  onPinArtifact,
  onOpenNewSession,
  onOpenMake,
  onOpenBrainSettings,
  onToggleRightPanel,
}) => {
  const [input, setInput] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setVoiceSupported(Boolean(SR));
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, messages[messages.length - 1]?.content]);

  const linkedProject = channel.linkedProjectId
    ? snapshot.t3.projects.find((p) => p.id === channel.linkedProjectId)
    : null;

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text) return;
    setInput("");
    await onSend(text, listening ? "voice" : "chat");
  };

  const toggleVoice = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new SR();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = "en-US";
    rec.onresult = (event: any) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setInput(transcript);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const quickPrompts = [
    "Give me a status rollup of all active T3 Code sessions.",
    "Run my Morning Brief and save it as a Make artifact.",
    "Which T3 Code sessions are waiting on me or need follow-up?",
    "Launch a new T3 Code session to review recent git changes.",
  ];

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
      {/* Channel Header */}
      <header
        className="flex shrink-0 items-center justify-between gap-3 border-b px-5 py-3"
        style={{ borderColor: "var(--border-subtle)", background: "var(--bg-canvas)" }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            {channel.id === "everything" ? <Sparkles className="h-4 w-4" /> : <Hash className="h-4 w-4" />}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="font-serif-duet truncate text-lg font-semibold leading-tight">
                {channel.id === "everything" ? "Everything" : `#${channel.name}`}
              </h1>
              {linkedProject && (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{ background: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                >
                  <FolderGit2 className="h-3 w-3" />
                  {linkedProject.title}
                </span>
              )}
            </div>
            {channel.description && (
              <p className="truncate text-xs" style={{ color: "var(--text-muted)" }}>
                {channel.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={() => void onRunMorningBrief()}
            disabled={!snapshot.connected || snapshot.coordinator.busy}
            className="hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-45 sm:inline-flex"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            title="Synthesize a Morning Brief across your T3 Code sessions"
          >
            <Sun className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            Morning Brief
          </button>

          <button
            onClick={() => void onRunCheckIn()}
            disabled={!snapshot.connected || snapshot.coordinator.busy}
            className="hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-45 md:inline-flex"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
            title="Ask Duet to scan active T3 sessions and check in"
          >
            <Activity className="h-3.5 w-3.5" />
            Check In
          </button>

          <button
            onClick={onOpenBrainSettings}
            className="hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-mono-duet transition hover:opacity-85 lg:inline-flex"
            style={{
              background: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
            title="Configure Duet's T3 Code Coordinator Brain model"
          >
            <Cpu className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{snapshot.coordinator.model || "T3 Default Brain"}</span>
          </button>

          <button
            onClick={onToggleRightPanel}
            className="rounded-lg border p-1.5 transition hover:opacity-80"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
            title="Toggle Context & Artifact Inspector"
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Scrollable Feed */}
      <div className="flex-1 overflow-x-hidden overflow-y-auto px-3.5 py-5 sm:px-8 sm:py-6">
        <div className="mx-auto max-w-3xl space-y-5">
          {messages.length === 0 && (
            <div
              className="rounded-2xl border p-6 text-center"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
            >
              <div
                className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Sparkles className="h-5 w-5" />
              </div>
              <h2 className="font-serif-duet text-xl font-semibold">
                Start delegating in #{channel.name}
              </h2>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                Duet shares unified memory across channels and runs on your dedicated T3 Code Coordinator Thread—so it
                can launch, read, and steer sessions across any provider in T3 Code.
              </p>
              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    onClick={() => void onSend(prompt)}
                    className="rounded-xl border p-3 text-left text-xs transition hover:shadow-xs"
                    style={{
                      background: "var(--bg-canvas)",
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

          {messages.map((msg) => (
            <div key={msg.id} className={msg.role === "user" ? "flex justify-end" : "space-y-2.5"}>
              {msg.role === "user" ? (
                <div
                  className="max-w-[82%] rounded-2xl rounded-br-sm px-4 py-2.5 text-sm leading-relaxed shadow-xs"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {msg.source === "voice" && (
                    <div
                      className="mb-1 inline-flex items-center gap-1 text-[10px] font-medium uppercase"
                      style={{ color: "var(--accent)" }}
                    >
                      <Mic className="h-3 w-3" /> Voice
                    </div>
                  )}
                  <div className="whitespace-pre-wrap">{msg.content}</div>
                </div>
              ) : (
                <div className="flex items-start gap-3">
                  <div
                    className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white"
                    style={{ background: "var(--accent)" }}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold">Duet</span>
                      {msg.source && msg.source !== "chat" && (
                        <span
                          className="rounded-full px-2 py-0.5 text-[10px] font-medium capitalize"
                          style={{ background: "var(--bg-subtle)", color: "var(--text-muted)" }}
                        >
                          {msg.source.replace("_", " ")}
                        </span>
                      )}
                      <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {new Date(msg.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                      </span>
                    </div>

                    {/* Tool Activity Pills (like Claude Duet's "Working in your browser" pills) */}
                    {msg.activities && msg.activities.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {msg.activities.map((act) => (
                          <span
                            key={act.id}
                            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px]"
                            style={{
                              background: "var(--bg-subtle)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {act.status === "running" ? (
                              <Loader2 className="h-3 w-3 animate-spin" style={{ color: "var(--accent)" }} />
                            ) : (
                              <CheckCircle2 className="h-3 w-3" style={{ color: "var(--ok)" }} />
                            )}
                            <span>{act.label}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Inline Cards placed before or alongside text */}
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

                    {/* Assistant Markdown Body */}
                    {msg.content && (
                      <div className="duet-prose">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                      </div>
                    )}

                    {msg.streaming && !msg.content && (
                      <div className="flex items-center gap-2 text-xs" style={{ color: "var(--text-muted)" }}>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
                        <span>Duet Chief of Staff is working in T3 Code…</span>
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
                            setInput(`Inspect T3 session "${title}" (${tid}) and summarize what happened.`)
                          }
                        />
                      ))}
                  </div>
                </div>
              )}
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Composer */}
      <div
        className="shrink-0 px-3.5 pt-2 sm:px-8"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto max-w-3xl">
          <form
            onSubmit={handleSubmit}
            className="relative rounded-2xl border shadow-xs transition focus-within:shadow-sm"
            style={{
              background: "var(--bg-surface)",
              borderColor: listening ? "var(--accent)" : "var(--border-strong)",
            }}
          >
            {menuOpen && (
              <div
                className="absolute bottom-full left-2 mb-2 w-56 rounded-xl border p-1.5 shadow-lg z-20"
                style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenNewSession();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition hover:opacity-80"
                  style={{ color: "var(--text-primary)" }}
                >
                  <Terminal className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  Launch new T3 Session
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenMake();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition hover:opacity-80"
                  style={{ color: "var(--text-primary)" }}
                >
                  <Layers className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  Create Make Artifact
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void onRunMorningBrief();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition hover:opacity-80"
                  style={{ color: "var(--text-primary)" }}
                >
                  <Sun className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  Run Morning Brief
                </button>
              </div>
            )}

            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder={
                snapshot.connected
                  ? `Message Duet in ${channel.id === "everything" ? "Everything" : `#${channel.name}`}… (Enter to send)`
                  : "Connect to T3 Code in Settings to start orchestrating…"
              }
              className="w-full resize-none bg-transparent px-4 pt-3 pb-2 text-base outline-none sm:text-sm"
              style={{ color: "var(--text-primary)" }}
            />

            <div className="flex items-center justify-between px-2.5 pb-2.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border transition hover:opacity-80"
                  style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                  title="Quick Actions (New Session, Make, Brief)"
                >
                  <Plus className="h-4 w-4" />
                </button>

                {voiceSupported && (
                  <button
                    type="button"
                    onClick={toggleVoice}
                    className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition"
                    style={{
                      borderColor: listening ? "var(--accent)" : "var(--border-subtle)",
                      background: listening ? "var(--accent-soft)" : "transparent",
                      color: listening ? "var(--accent)" : "var(--text-secondary)",
                    }}
                    title="Voice input (Web Speech API)"
                  >
                    {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                    <span>{listening ? "Listening…" : "Voice"}</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {snapshot.coordinator.busy ? (
                  <button
                    type="button"
                    onClick={() => void onInterrupt()}
                    className="flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-medium text-white transition"
                    style={{ background: "var(--err)" }}
                  >
                    <Square className="h-3 w-3 fill-current" />
                    Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!input.trim() || !snapshot.connected}
                    className="flex h-8 w-8 items-center justify-center rounded-xl text-white transition disabled:opacity-35"
                    style={{ background: "var(--accent)" }}
                    title="Send"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
