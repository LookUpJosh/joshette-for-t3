import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, Menu, WifiOff, X } from "lucide-react";
import type { DuetMessage, DuetWorkspaceSnapshot } from "../../server/src/types";
import { api, type ToastNotice } from "./api";
import { FeedView } from "./components/FeedView";
import { MakeView } from "./components/MakeView";
import {
  CommandPaletteModal,
  NewChannelModal,
  NewSessionModal,
  SettingsModal,
  type SettingsTab,
} from "./components/Modals";
import { RightPanel } from "./components/RightPanel";
import { SessionView } from "./components/SessionView";
import { Sidebar, type ActiveNav } from "./components/Sidebar";
import { TasksView } from "./components/TasksView";

export const App: React.FC = () => {
  const [snapshot, setSnapshot] = useState<DuetWorkspaceSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<ActiveNav>({
    kind: "channel",
    channelId: "everything",
  });
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [rightArtifactId, setRightArtifactId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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

  // Load initial snapshot + subscribe to live SSE stream
  useEffect(() => {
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
        if (!closed) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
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

    return () => {
      closed = true;
      es.close();
    };
  }, [pushToast]);

  // Apply theme class
  useEffect(() => {
    const theme = snapshot?.settings.theme ?? "light";
    if (theme === "dark") {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  }, [snapshot?.settings.theme]);

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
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
    setRightPanelOpen(true);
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

  if (!snapshot) {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center gap-3 p-6 text-center"
        style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}
      >
        {loadError ? (
          <>
            <WifiOff className="h-8 w-8" style={{ color: "var(--err)" }} />
            <h1 className="font-serif-duet text-2xl font-medium">Duet Daemon Unreachable</h1>
            <p className="max-w-md text-xs" style={{ color: "var(--text-muted)" }}>
              {loadError}
            </p>
            <button
              onClick={() => window.location.reload()}
              className="mt-2 rounded-xl px-4 py-2 text-xs font-medium text-white"
              style={{ background: "var(--accent)" }}
            >
              Retry Connection
            </button>
          </>
        ) : (
          <>
            <Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--accent)" }} />
            <div className="font-serif-duet text-lg">Connecting to Duet for T3…</div>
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

  return (
    <div
      className="flex h-[100dvh] w-screen overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}
    >
      {/* Desktop Sidebar */}
      <div className="hidden h-full lg:block">
        <Sidebar
          snapshot={snapshot}
          activeNav={activeNav}
          onSelectNav={handleSelectNav}
          onOpenNewSession={() => setNewSessionOpen(true)}
          onOpenNewChannel={() => setNewChannelOpen(true)}
          onOpenSettings={(tab) => setSettingsTab(tab ?? "connection")}
          onToggleGroup={(groupId) => {
            void api.toggleGroup(groupId).then(setSnapshot);
          }}
          onToggleTheme={() => void handleToggleTheme()}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        />
      </div>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          style={{ background: "rgba(18, 16, 14, 0.5)" }}
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="h-full"
            style={{
              background: "var(--bg-sidebar)",
              paddingTop: "env(safe-area-inset-top)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Sidebar
              snapshot={snapshot}
              activeNav={activeNav}
              onSelectNav={handleSelectNav}
              onOpenNewSession={() => {
                setMobileMenuOpen(false);
                setNewSessionOpen(true);
              }}
              onOpenNewChannel={() => {
                setMobileMenuOpen(false);
                setNewChannelOpen(true);
              }}
              onOpenSettings={(tab) => {
                setMobileMenuOpen(false);
                setSettingsTab(tab ?? "connection");
              }}
              onToggleGroup={(groupId) => {
                void api.toggleGroup(groupId).then(setSnapshot);
              }}
              onToggleTheme={() => void handleToggleTheme()}
              onOpenCommandPalette={() => {
                setMobileMenuOpen(false);
                setCommandPaletteOpen(true);
              }}
            />
          </div>
        </div>
      )}

      {/* Center Stage */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        {/* Mobile Header Trigger */}
        <div
          className="flex items-center justify-between border-b px-3 pb-2 lg:hidden"
          style={{
            background: "var(--bg-sidebar)",
            borderColor: "var(--border-subtle)",
            paddingTop: "max(0.5rem, env(safe-area-inset-top))",
          }}
        >
          <button
            onClick={() => setMobileMenuOpen(true)}
            className="flex items-center gap-2 rounded-lg px-2 py-1 text-xs font-medium"
            style={{ color: "var(--text-primary)" }}
          >
            <Menu className="h-4 w-4" />
            Duet for T3
          </button>
          <span
            className="rounded-full px-2 py-0.5 text-[10px] font-medium"
            style={{
              background: snapshot.connected ? "var(--ok-soft)" : "var(--err-soft)",
              color: snapshot.connected ? "var(--ok)" : "var(--err)",
            }}
          >
            {snapshot.connected ? "T3 Attached" : "Disconnected"}
          </span>
        </div>

        {/* Disconnected Banner */}
        {!snapshot.connected && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs"
            style={{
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
                className="rounded-lg px-2.5 py-1 text-[11px] font-medium text-white"
                style={{ background: "var(--accent)" }}
              >
                Auto-Attach Local T3
              </button>
              <button
                onClick={() => setSettingsTab("connection")}
                className="rounded-lg border px-2.5 py-1 text-[11px] font-medium"
                style={{ borderColor: "var(--warn)", color: "var(--warn)" }}
              >
                Connection Settings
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
              onSend={async (content, source = "chat") => {
                await api.sendChat(activeChannel.id, content, source);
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
            />
          )}

          {activeNav.kind === "tasks" && (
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
          )}

          {activeNav.kind === "make" && (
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
          )}

          {activeNav.kind === "session" && (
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
          )}
        </div>
      </main>

      {/* Right Context Panel (Radar / Artifact Preview / Shared Memory) */}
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

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 shadow-lg"
              style={{
                background: "var(--bg-surface)",
                borderColor:
                  t.tone === "error"
                    ? "var(--err)"
                    : t.tone === "success"
                      ? "var(--ok)"
                      : t.tone === "warning"
                        ? "var(--warn)"
                        : "var(--border-strong)",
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
