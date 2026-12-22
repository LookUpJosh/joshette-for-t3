import React, { useMemo, useState } from "react";
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Command,
  FileText,
  GitBranch,
  GitPullRequest,
  Hash,
  Layers,
  Moon,
  Pin,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { DuetWorkspaceSnapshot } from "../../../server/src/types";

export type ActiveNav =
  | { kind: "channel"; channelId: string }
  | { kind: "tasks" }
  | { kind: "make"; artifactId?: string }
  | { kind: "session"; threadId: string };

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  activeNav: ActiveNav;
  onSelectNav: (nav: ActiveNav) => void;
  onOpenNewSession: () => void;
  onOpenNewChannel: () => void;
  onOpenSettings: (tab?: "connection" | "brain" | "rules" | "proactive" | "memory") => void;
  onToggleGroup: (groupId: string) => void;
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
}

function channelIcon(icon: string) {
  switch (icon) {
    case "sun":
      return <Sun className="h-3.5 w-3.5 shrink-0" />;
    case "git-branch":
      return <GitBranch className="h-3.5 w-3.5 shrink-0" />;
    case "git-pull-request":
      return <GitPullRequest className="h-3.5 w-3.5 shrink-0" />;
    case "sparkles":
      return <Sparkles className="h-3.5 w-3.5 shrink-0" />;
    default:
      return <Hash className="h-3.5 w-3.5 shrink-0" />;
  }
}

function sessionStatusDot(status: string, hasPending?: boolean) {
  const s = status.toLowerCase();
  if (hasPending || s.includes("wait") || s.includes("input")) {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full animate-pulse-soft"
        style={{ background: "var(--warn)" }}
        title="Needs input"
      />
    );
  }
  if (s === "running" || s === "working" || s === "in_progress" || s === "streaming") {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full animate-pulse-soft"
        style={{ background: "var(--ok)" }}
        title="Running"
      />
    );
  }
  if (s === "failed" || s === "error") {
    return (
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: "var(--err)" }} title={status} />
    );
  }
  return (
    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: "var(--border-strong)" }} title={status} />
  );
}

export const Sidebar: React.FC<Props> = ({
  snapshot,
  activeNav,
  onSelectNav,
  onOpenNewSession,
  onOpenNewChannel,
  onOpenSettings,
  onToggleGroup,
  onToggleTheme,
  onOpenCommandPalette,
}) => {
  const [filter, setFilter] = useState("");
  const [showAllSessions, setShowAllSessions] = useState(false);

  const everything = snapshot.channels.find((c) => c.id === "everything");
  const customChannels = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return snapshot.channels.filter(
      (c) =>
        c.id !== "everything" &&
        (!q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)),
    );
  }, [snapshot.channels, filter]);

  const coordId = snapshot.coordinator.threadId;
  const filteredSessions = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = snapshot.t3.threads.filter(
      (t) =>
        !q ||
        t.title.toLowerCase().includes(q) ||
        (t.projectTitle || "").toLowerCase().includes(q) ||
        (t.model || "").toLowerCase().includes(q),
    );
    return showAllSessions ? list : list.slice(0, 7);
  }, [snapshot.t3.threads, filter, showAllSessions]);

  const runningCount = snapshot.t3.threads.filter((t) => {
    const s = t.status.toLowerCase();
    return t.threadId !== coordId && (s === "running" || s === "working" || s === "in_progress");
  }).length;
  const tasksBadge = runningCount + snapshot.pendingCards.length;
  const pinnedArtifacts = snapshot.artifacts.filter((a) => a.pinnedToSidebar);

  const navBtnStyle = (active: boolean): React.CSSProperties => ({
    background: active ? "var(--bg-surface)" : "transparent",
    color: active ? "var(--text-primary)" : "var(--text-secondary)",
    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.05)" : "none",
  });

  return (
    <aside
      className="flex h-full w-[268px] shrink-0 flex-col border-r select-none"
      style={{ background: "var(--bg-sidebar)", borderColor: "var(--border-subtle)" }}
    >
      {/* Top Brand + T3 Connection Status */}
      <div className="flex items-center justify-between px-3.5 pt-3.5 pb-2">
        <div className="flex items-center gap-2">
          <div
            className="flex h-7 w-7 items-center justify-center rounded-lg text-white shadow-xs"
            style={{ background: "var(--accent)" }}
          >
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="leading-none">
            <div className="flex items-baseline gap-1.5">
              <span className="font-serif-duet text-[17px] font-semibold tracking-tight">Duet</span>
              <span
                className="rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                for T3
              </span>
            </div>
          </div>
        </div>

        <button
          onClick={onOpenCommandPalette}
          className="flex items-center gap-1 rounded-md border px-1.5 py-1 text-[11px] transition hover:opacity-80"
          style={{
            background: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-muted)",
          }}
          title="Command Palette (Ctrl/Cmd+K)"
        >
          <Command className="h-3 w-3" />
          <span>K</span>
        </button>
      </div>

      {/* Live T3 Code Connection Pill */}
      <div className="px-3 pb-2.5">
        <button
          onClick={() => onOpenSettings("connection")}
          className="flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition hover:opacity-90"
          style={{
            background: snapshot.connected ? "var(--ok-soft)" : "var(--err-soft)",
            borderColor: "transparent",
            color: snapshot.connected ? "var(--ok)" : "var(--err)",
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {snapshot.connected ? (
              <Wifi className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate font-medium">
              {snapshot.connected
                ? `T3 · ${snapshot.connection?.environmentName || snapshot.connection?.origin.replace(/^https?:\/\//, "")}`
                : "T3 Code disconnected"}
            </span>
          </div>
          <span className="shrink-0 text-[10px] opacity-80">
            {snapshot.connected ? `${snapshot.t3.threads.length} sess` : "Connect"}
          </span>
        </button>
      </div>

      {/* Top-Level Claude Duet Navigation: Everything, Tasks, Make */}
      <nav className="space-y-0.5 px-2.5 pb-2">
        <button
          onClick={() => onSelectNav({ kind: "channel", channelId: "everything" })}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium transition"
          style={navBtnStyle(activeNav.kind === "channel" && activeNav.channelId === "everything")}
        >
          <span className="flex items-center gap-2.5">
            <Sparkles className="h-4 w-4" style={{ color: "var(--accent)" }} />
            Everything
          </span>
          {(everything?.unreadCount ?? 0) > 0 && (
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white"
              style={{ background: "var(--accent)" }}
            >
              {everything!.unreadCount}
            </span>
          )}
        </button>

        <button
          onClick={() => onSelectNav({ kind: "tasks" })}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium transition"
          style={navBtnStyle(activeNav.kind === "tasks")}
        >
          <span className="flex items-center gap-2.5">
            <CheckSquare className="h-4 w-4" />
            Tasks
          </span>
          {tasksBadge > 0 && (
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                background: snapshot.pendingCards.length > 0 ? "var(--warn-soft)" : "var(--ok-soft)",
                color: snapshot.pendingCards.length > 0 ? "var(--warn)" : "var(--ok)",
              }}
            >
              {tasksBadge}
            </span>
          )}
        </button>

        <button
          onClick={() => onSelectNav({ kind: "make" })}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium transition"
          style={navBtnStyle(activeNav.kind === "make")}
        >
          <span className="flex items-center gap-2.5">
            <Layers className="h-4 w-4" />
            Make
          </span>
          <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            {snapshot.artifacts.length}
          </span>
        </button>
      </nav>

      {/* Filter */}
      <div className="px-3 pb-2">
        <div
          className="flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs"
          style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
        >
          <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter channels & sessions…"
            className="w-full bg-transparent text-xs outline-none"
            style={{ color: "var(--text-primary)" }}
          />
        </div>
      </div>

      {/* Scrollable middle: Channels & Groups, Sessions, Pinned Artifacts */}
      <div className="flex-1 space-y-4 overflow-y-auto px-2.5 py-1">
        {/* Channels & Groups */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2">
            <span
              className="text-[11px] font-semibold tracking-wider uppercase"
              style={{ color: "var(--text-muted)" }}
            >
              Channels
            </span>
            <button
              onClick={onOpenNewChannel}
              className="rounded p-0.5 transition hover:opacity-75"
              style={{ color: "var(--text-muted)" }}
              title="New Channel"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {snapshot.groups.map((grp) => {
            const groupChannels = customChannels.filter((c) => c.groupId === grp.id);
            if (filter && groupChannels.length === 0) return null;
            return (
              <div key={grp.id} className="mb-1.5">
                <button
                  onClick={() => onToggleGroup(grp.id)}
                  className="flex w-full items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition hover:opacity-80"
                  style={{ color: "var(--text-muted)" }}
                >
                  {grp.collapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  <span>{grp.name}</span>
                </button>
                {!grp.collapsed && (
                  <div className="mt-0.5 space-y-0.5 pl-1">
                    {groupChannels.map((ch) => {
                      const active = activeNav.kind === "channel" && activeNav.channelId === ch.id;
                      return (
                        <button
                          key={ch.id}
                          onClick={() => onSelectNav({ kind: "channel", channelId: ch.id })}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[13px] transition"
                          style={navBtnStyle(active)}
                        >
                          <span className="flex min-w-0 items-center gap-2 truncate">
                            {channelIcon(ch.icon)}
                            <span className="truncate">{ch.name}</span>
                          </span>
                          {ch.unreadCount > 0 && (
                            <span
                              className="rounded-full px-1.5 py-0.2 text-[10px] font-semibold text-white"
                              style={{ background: "var(--accent)" }}
                            >
                              {ch.unreadCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {/* Ungrouped channels */}
          {customChannels
            .filter((c) => !c.groupId || !snapshot.groups.some((g) => g.id === c.groupId))
            .map((ch) => {
              const active = activeNav.kind === "channel" && activeNav.channelId === ch.id;
              return (
                <button
                  key={ch.id}
                  onClick={() => onSelectNav({ kind: "channel", channelId: ch.id })}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[13px] transition"
                  style={navBtnStyle(active)}
                >
                  <span className="flex min-w-0 items-center gap-2 truncate">
                    {channelIcon(ch.icon)}
                    <span className="truncate">{ch.name}</span>
                  </span>
                </button>
              );
            })}
        </div>

        {/* Live T3 Code Sessions */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2">
            <span
              className="text-[11px] font-semibold tracking-wider uppercase"
              style={{ color: "var(--text-muted)" }}
            >
              T3 Sessions
            </span>
            <button
              onClick={onOpenNewSession}
              className="rounded p-0.5 transition hover:opacity-75"
              style={{ color: "var(--text-muted)" }}
              title="Launch new T3 Code session"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {filteredSessions.length === 0 ? (
            <div className="px-2 py-2 text-xs" style={{ color: "var(--text-muted)" }}>
              {snapshot.connected ? "No T3 sessions yet." : "Connect T3 Code to see live sessions."}
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredSessions.map((t) => {
                const active = activeNav.kind === "session" && activeNav.threadId === t.threadId;
                const isCoord = t.threadId === coordId;
                return (
                  <button
                    key={t.threadId}
                    onClick={() => onSelectNav({ kind: "session", threadId: t.threadId })}
                    className="group flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition"
                    style={navBtnStyle(active)}
                  >
                    <div className="mt-1.5">{sessionStatusDot(t.status, t.hasPendingRequest)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate text-[12.5px] font-medium">{t.title}</span>
                        {isCoord && (
                          <span
                            className="shrink-0 rounded px-1 text-[9px] font-semibold uppercase"
                            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                          >
                            Brain
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 truncate text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                        <span className="truncate">{t.projectTitle || "Scratch"}</span>
                        {t.model && (
                          <>
                            <span>·</span>
                            <span className="truncate font-mono-duet">{t.model}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {snapshot.t3.threads.length > 7 && (
            <button
              onClick={() => setShowAllSessions((v) => !v)}
              className="mt-1 w-full rounded px-2 py-1 text-left text-[11px] font-medium transition hover:opacity-80"
              style={{ color: "var(--text-muted)" }}
            >
              {showAllSessions ? "Show fewer" : `Show all (${snapshot.t3.threads.length})`}
            </button>
          )}
        </div>

        {/* Pinned Artifacts (bottom-left sidebar, Claude Duet style) */}
        {pinnedArtifacts.length > 0 && (
          <div>
            <div className="mb-1 flex items-center gap-1 px-2">
              <Pin className="h-3 w-3" style={{ color: "var(--text-muted)" }} />
              <span
                className="text-[11px] font-semibold tracking-wider uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                Pinned
              </span>
            </div>
            <div className="space-y-0.5">
              {pinnedArtifacts.map((art) => {
                const active = activeNav.kind === "make" && activeNav.artifactId === art.id;
                return (
                  <button
                    key={art.id}
                    onClick={() => onSelectNav({ kind: "make", artifactId: art.id })}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] transition"
                    style={navBtnStyle(active)}
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate">{art.title}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Footer: Settings, Rules, Theme */}
      <div
        className="flex items-center justify-between border-t px-2.5 py-2"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <button
          onClick={() => onOpenSettings("connection")}
          className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium transition hover:opacity-80"
          style={{ color: "var(--text-secondary)" }}
        >
          <Settings className="h-3.5 w-3.5" />
          <span>Settings & Rules</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            onClick={onOpenNewSession}
            className="rounded-lg p-1.5 transition hover:opacity-80"
            style={{ color: "var(--text-secondary)" }}
            title="New T3 Session"
          >
            <Terminal className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={onToggleTheme}
            className="rounded-lg p-1.5 transition hover:opacity-80"
            style={{ color: "var(--text-secondary)" }}
            title="Toggle light/dark mode"
          >
            {snapshot.settings.theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    </aside>
  );
};
