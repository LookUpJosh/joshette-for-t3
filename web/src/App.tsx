import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, WifiOff, X } from "lucide-react";
import type { DuetMessage, DuetWorkspaceSnapshot } from "../../server/src/types";
import { api, ApiAuthError, type ToastNotice } from "./api";
import { AuthGate } from "./components/AuthGate";
import { DuetEmblem, DuetMenuIcon, DuetPluginsIcon } from "./components/DuetEmblem";
import { FeedView } from "./components/FeedView";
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
import { Sidebar, type ActiveNav } from "./components/Sidebar";
import { TasksView } from "./components/TasksView";
import { VoiceModeOverlay } from "./components/VoiceModeOverlay";
import { emitVoiceSentenceEvent, sharedVoicePlayer, type VoiceSentenceEvent } from "./voiceAudio";

export const App: React.FC = () => {
  const [authState, setAuthState] = useState<"checking" | "locked" | "authenticated">("checking");
  const [authError, setAuthError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<DuetWorkspaceSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<ActiveNav>({
    kind: "channel",
    channelId: "everything",
  });
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightArtifactId, setRightArtifactId] = useState<string | null>(null);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [voiceModeOpen, setVoiceModeOpen] = useState(false);

  // Modals
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  // Toasts
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const pushToast = useCallback((notice: Omit<ToastNotice, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, ...notice }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
  }, []);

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
          setAuthError(msg);
          setAuthState("locked");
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

  // Load initial snapshot + subscribe to live SSE stream once authenticated
  useEffect(() => {
    if (authState !== "authenticated") return;
    let closed = false;

    api
      .getSnapshot()
      .then((snap) => {
        if (!closed) {
          setSnapshot(snap);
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
      });

    const es = new EventSource("/api/events");

    es.addEventListener("snapshot", (ev) => {
      try {
        const next = JSON.parse((ev as MessageEvent).data) as DuetWorkspaceSnapshot;
        if (!closed) {
          setSnapshot(next);
          setLoadError(null);
        }
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse((ev as MessageEvent).data) as DuetMessage;
        if (closed) return;
        setSnapshot((prev) => {
          if (!prev) return prev;
          const list = prev.messagesByChannel[msg.channelId] ?? [];
          const idx = list.findIndex((m) => m.id === msg.id);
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
        };
        pushToast({
          title: payload.title,
          body: payload.body,
          tone: payload.tone ?? "info",
        });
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
      es.close();
    };
  }, [authState, pushToast]);

  // Apply theme class & data-theme attribute
  useEffect(() => {
    const theme = snapshot?.settings.theme ?? "light";
    if (theme === "dark") {
      document.documentElement.classList.add("dark");
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      document.documentElement.setAttribute("data-theme", "light");
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", theme === "dark" ? "#16101C" : "#FAF3E6");
    }
  }, [snapshot?.settings.theme]);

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

  const handleOpenArtifact = useCallback((artifactId: string) => {
    setRightArtifactId(artifactId);
    setActiveNav({ kind: "make", artifactId });
  }, []);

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

  const handleToggleTheme = useCallback(async () => {
    if (!snapshot) return;
    const nextTheme = snapshot.settings.theme === "dark" ? "light" : "dark";
    try {
      const next = await api.updateSettings({ theme: nextTheme });
      setSnapshot(next);
    } catch {
      // ignore
    }
  }, [snapshot]);

  const handleResolveCard = useCallback(
    async (
      cardId: string,
      decision: "allow_once" | "always_allow" | "deny" | "respond",
      answers?: Record<string, unknown>,
    ) => {
      try {
        await api.resolveCard(cardId, decision, answers);
      } catch (err) {
        pushToast({
          title: "Action failed",
          body: err instanceof Error ? err.message : String(err),
          tone: "error",
        });
      }
    },
    [pushToast],
  );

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
        className="flex h-[100dvh] w-screen flex-col items-center justify-center gap-3 p-6 text-center"
        style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}
      >
        {loadError ? (
          <>
            <WifiOff className="h-8 w-8" style={{ color: "var(--err)" }} />
            <h1 className="font-serif-duet text-2xl font-medium">Joshette Daemon Unreachable</h1>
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
            <DuetEmblem size={44} variant="double" className="animate-pulse-soft" />
            <div className="mt-1 flex items-center gap-2 text-sm" style={{ color: "var(--text-muted)" }}>
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
              <span>Connecting to Joshette for T3…</span>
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

  const defaultProjectIdForSession =
    activeNav.kind === "channel" ? activeChannel?.linkedProjectId ?? null : null;

  const hasUnreadOrPending =
    snapshot.pendingCards.length > 0 ||
    snapshot.t3.pendingRequests.length > 0 ||
    snapshot.channels.some((c) => c.unreadCount > 0);

  const initials = (snapshot.settings.userInitials || "ME").trim().slice(0, 2).toUpperCase() || "ME";

  const sidebarProps = {
    snapshot,
    activeNav,
    onSelectNav: handleSelectNav,
    onOpenNewSession: () => {
      setMobileMenuOpen(false);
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
      void api.toggleGroup(groupId).then(setSnapshot);
    },
    onToggleTheme: () => void handleToggleTheme(),
    onOpenCommandPalette: () => {
      setMobileMenuOpen(false);
      setCommandPaletteOpen(true);
    },
  };

  return (
    <div
      className="relative flex h-[100dvh] w-screen overflow-hidden"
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
        className={`fixed inset-y-0 left-0 z-20 h-full transition-opacity duration-300 lg:hidden ${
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

        {/* Floating Liquid-Glass Top Bar */}
        <header
          className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center justify-between px-4"
          style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}
        >
          {/* Left: Circular Frosted Menu Button with Unread Dot */}
          <button
            onClick={() => {
              if (window.innerWidth >= 1024) {
                setDesktopSidebarOpen((v) => !v);
              } else {
                setMobileMenuOpen((v) => !v);
              }
            }}
            className="duet-glass pointer-events-auto relative flex h-11 w-11 items-center justify-center rounded-full transition active:scale-95"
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

          {/* Center: Circular Frosted Resistor Emblem Button */}
          <button
            onClick={() => handleSelectNav({ kind: "channel", channelId: "everything" })}
            className="duet-glass pointer-events-auto flex h-[52px] w-[52px] items-center justify-center rounded-full transition active:scale-95"
            title={
              activeNav.kind === "channel" && activeChannel
                ? `${activeChannel.name} — Tap to return to Everything`
                : "Return to Everything"
            }
            aria-label="Joshette home"
          >
            <DuetEmblem
              size={36}
              state={snapshot.coordinator.busy ? "thinking" : voiceModeOpen ? "active" : "idle"}
            />
          </button>

          {/* Right: Frosted Glass Pill Capsule with Plugins Grid + User Initials Badge */}
          <div className="duet-glass pointer-events-auto flex items-center gap-1 rounded-full p-1 pl-2.5">
            <button
              onClick={() => setPluginsOpen(true)}
              className="flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-primary)" }}
              title="Plugins, T3 Providers & Connectors"
              aria-label="Open plugins and connectors"
            >
              <DuetPluginsIcon className="h-[20px] w-[20px]" />
            </button>
            <button
              onClick={() => setSettingsTab("connection")}
              className="flex h-9 w-9 items-center justify-center rounded-full border text-[13px] font-semibold tracking-tight transition active:scale-95"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
              title="Settings, Profile & Standing Rules"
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
              marginTop: "calc(max(0.75rem, env(safe-area-inset-top)) + 4.25rem)",
              background: "var(--warn-soft)",
              borderColor: "var(--warn)",
              color: "var(--warn)",
            }}
          >
            <span>
              Not attached to T3 Code{snapshot.connectionError ? ` — ${snapshot.connectionError}` : "."}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() =>
                  void api
                    .connectLocal()
                    .then(setSnapshot)
                    .catch((e) =>
                      pushToast({
                        title: "Local T3 auto-attach failed",
                        body: e instanceof Error ? e.message : String(e),
                        tone: "error",
                      }),
                    )
                }
                className="rounded-full px-3 py-1 text-[11px] font-medium text-white"
                style={{ background: "var(--accent)" }}
              >
                Auto-Attach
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
              messages={snapshot.messagesByChannel[activeChannel.id] ?? []}
              onSend={async (content, source = "chat", attachments) => {
                await api.sendChat(activeChannel.id, content, source, attachments);
              }}
              onInterrupt={async () => {
                await api.interruptCoordinator();
              }}
              onRunMorningBrief={async () => {
                await api.runMorningBrief();
              }}
              onRunCheckIn={async () => {
                await api.runCheckIn();
              }}
              onResolveCard={handleResolveCard}
              onOpenSession={(threadId) => setActiveNav({ kind: "session", threadId })}
              onOpenArtifact={handleOpenArtifact}
              onPinArtifact={(id) => void handlePinArtifact(id)}
              onOpenNewSession={() => setNewSessionOpen(true)}
              onOpenMake={() => setActiveNav({ kind: "make" })}
              onOpenBrainSettings={() => setSettingsTab("brain")}
              onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
              onOpenVoiceMode={() => setVoiceModeOpen(true)}
            />
          )}

          {activeNav.kind === "tasks" && (
            <div
              className="h-full"
              style={{ paddingTop: "calc(max(0.75rem, env(safe-area-inset-top)) + 4.25rem)" }}
            >
              <TasksView
                snapshot={snapshot}
                onResolveCard={handleResolveCard}
                onOpenSession={(threadId) => setActiveNav({ kind: "session", threadId })}
                onOpenArtifact={handleOpenArtifact}
                onInterruptSession={async (threadId) => {
                  await api.interruptThread(threadId);
                  await api.syncNow().then(setSnapshot);
                }}
                onOpenNewSession={() => setNewSessionOpen(true)}
                onRunMorningBrief={async () => {
                  await api.runMorningBrief();
                  setActiveNav({ kind: "channel", channelId: "everything" });
                }}
                onCreateScheduledTask={async (payload) => {
                  const res = await api.createScheduledTask(payload);
                  setSnapshot(res.snapshot);
                  pushToast({ title: "Scheduled task created in T3 Code", tone: "success" });
                }}
                onDeleteScheduledTask={async (id) => {
                  const next = await api.deleteScheduledTask(id);
                  setSnapshot(next);
                }}
                onRunScheduledTaskNow={async (id) => {
                  const res = await api.runScheduledTaskNow(id);
                  setSnapshot(res.snapshot);
                  pushToast({ title: "Scheduled task triggered", tone: "info" });
                }}
                onSyncNow={async () => {
                  const next = await api.syncNow();
                  setSnapshot(next);
                }}
              />
            </div>
          )}

          {activeNav.kind === "make" && (
            <div
              className="h-full"
              style={{ paddingTop: "calc(max(0.75rem, env(safe-area-inset-top)) + 4.25rem)" }}
            >
              <MakeView
                artifacts={snapshot.artifacts}
                selectedId={activeNav.artifactId}
                onSelect={(id) => {
                  setActiveNav({ kind: "make", artifactId: id });
                  setRightArtifactId(id);
                }}
                onCreate={async (payload) => {
                  const res = await api.createArtifact(payload);
                  setSnapshot(res.snapshot);
                  setActiveNav({ kind: "make", artifactId: res.artifact.id });
                  setRightArtifactId(res.artifact.id);
                  return res.artifact;
                }}
                onUpdate={async (id, patch) => {
                  const res = await api.updateArtifact(id, patch);
                  setSnapshot(res.snapshot);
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
              style={{ paddingTop: "calc(max(0.75rem, env(safe-area-inset-top)) + 4.25rem)" }}
            >
              <SessionView
                snapshot={snapshot}
                threadId={activeNav.threadId}
                onAskDuet={(prompt) => {
                  setActiveNav({ kind: "channel", channelId: "everything" });
                  void api.sendChat("everything", prompt, "chat");
                }}
                onAfterMutation={async () => {
                  const next = await api.syncNow();
                  setSnapshot(next);
                }}
              />
            </div>
          )}
        </div>
      </main>

      {/* Optional Desktop Right Context Panel */}
      {rightPanelOpen && (
        <RightPanel
          snapshot={snapshot}
          selectedArtifactId={rightArtifactId}
          onClose={() => setRightPanelOpen(false)}
          onOpenSession={(threadId) => setActiveNav({ kind: "session", threadId })}
          onOpenMake={(artifactId) => setActiveNav({ kind: "make", artifactId })}
          onPinArtifact={(id) => void handlePinArtifact(id)}
          onOpenRulesSettings={() => setSettingsTab("rules")}
        />
      )}

      {/* Plugins & Connectors Sheet Overlay */}
      {pluginsOpen && (
        <PluginsSheet
          snapshot={snapshot}
          onClose={() => setPluginsOpen(false)}
          onSetCoordinatorModel={async (providerInstanceId, model) => {
            const next = await api.setCoordinatorModel(providerInstanceId, model);
            setSnapshot(next);
            pushToast({ title: "Coordinator Brain updated", body: model, tone: "success" });
          }}
          onOpenSettings={(tab) => setSettingsTab(tab ?? "connection")}
          onOpenMake={() => setActiveNav({ kind: "make" })}
          onOpenTasks={() => setActiveNav({ kind: "tasks" })}
          onOpenNewSession={() => setNewSessionOpen(true)}
        />
      )}

      {/* Modals */}
      {newSessionOpen && (
        <NewSessionModal
          snapshot={snapshot}
          defaultProjectId={defaultProjectIdForSession}
          onClose={() => setNewSessionOpen(false)}
          onLaunch={async (payload) => {
            const res = await api.launchThread(payload);
            setSnapshot(res.snapshot);
            pushToast({
              title: "T3 Code session launched",
              body: payload.title,
              tone: "success",
            });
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
          onClose={() => setSettingsTab(null)}
          onConnectLocal={async () => {
            const next = await api.connectLocal();
            setSnapshot(next);
            pushToast({ title: "Attached to local T3 Code", tone: "success" });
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
            pushToast({ title: "Coordinator thread updated", tone: "success" });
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
          onRunCheckIn={async () => {
            await api.runCheckIn();
            setSettingsTab(null);
            setActiveNav({ kind: "channel", channelId: "everything" });
          }}
          onLogout={async () => {
            await api.authLogout();
            setSettingsTab(null);
            setSnapshot(null);
            setAuthState("locked");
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

      {commandPaletteOpen && (
        <CommandPaletteModal
          snapshot={snapshot}
          onClose={() => setCommandPaletteOpen(false)}
          onSelectNav={handleSelectNav}
          onOpenNewSession={() => setNewSessionOpen(true)}
          onOpenNewChannel={() => setNewChannelOpen(true)}
          onOpenSettings={(tab) => setSettingsTab(tab ?? "connection")}
          onRunMorningBrief={async () => {
            await api.runMorningBrief();
            setActiveNav({ kind: "channel", channelId: "everything" });
          }}
          onRunCheckIn={async () => {
            await api.runCheckIn();
            setActiveNav({ kind: "channel", channelId: "everything" });
          }}
          onToggleTheme={() => void handleToggleTheme()}
        />
      )}

      {/* Full-Screen Live Voice Conversation Mode */}
      {activeChannel && (
        <VoiceModeOverlay
          open={voiceModeOpen}
          channel={activeChannel}
          messages={snapshot.messagesByChannel[activeChannel.id] ?? []}
          settings={snapshot.settings}
          coordinatorBusy={snapshot.voiceCoordinator?.busy ?? snapshot.coordinator.busy}
          voiceCoordinator={snapshot.voiceCoordinator}
          capabilities={snapshot.t3.capabilities}
          connected={snapshot.connected}
          onClose={() => setVoiceModeOpen(false)}
          onSendVoice={async (text) => {
            await api.sendChat(activeChannel.id, text, "voice");
          }}
          onInterrupt={async () => {
            await api.interruptCoordinator("voice");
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

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div
          className="pointer-events-none fixed right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
          style={{ bottom: "calc(max(0.85rem, env(safe-area-inset-bottom)) + 4.5rem)" }}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className="duet-glass pointer-events-auto flex items-start gap-2.5 rounded-2xl px-3.5 py-2.5 shadow-lg"
              style={{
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
                {t.body && (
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
  );
};

export default App;
