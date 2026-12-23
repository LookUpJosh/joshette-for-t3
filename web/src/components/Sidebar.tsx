import React, { useMemo, useState } from "react";
import {
  BookOpen,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Code2,
  FileText,
  Folder,
  GitBranch,
  GitPullRequest,
  Hash,
  Layers,
  Palette,
  Pin,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Ticket,
} from "lucide-react";
import type { DuetWorkspaceSnapshot } from "../../../server/src/types";
import type { ThemePreference } from "../theme";
import { AppearanceControl } from "./AppearanceControl";
import { DuetEmblem, TreeBranch } from "./DuetEmblem";

export type ActiveNav =
  | { kind: "channel"; channelId: string }
  | { kind: "tasks" }
  | { kind: "make"; artifactId?: string }
  | { kind: "session"; threadId: string };

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  activeNav: ActiveNav;
  themePreference: ThemePreference;
  onSelectNav: (nav: ActiveNav) => void;
  onOpenNewSession: () => void;
  onOpenNewChannel: () => void;
  onOpenSettings: (tab?: "connection" | "brain" | "rules" | "proactive" | "memory") => void;
  onToggleGroup: (groupId: string) => void;
  onChangeTheme: (pref: ThemePreference) => void;
  onOpenCommandPalette: () => void;
}

const PASTEL_PALETTES = [
  { bg: "var(--tint-plum-bg)", fg: "var(--tint-plum-fg)" }, // plum crazy lavender
  { bg: "var(--tint-rose-bg)", fg: "var(--tint-rose-fg)" }, // berry rose
  { bg: "var(--tint-blue-bg)", fg: "var(--tint-blue-fg)" }, // periwinkle blue
  { bg: "var(--tint-stone-bg)", fg: "var(--tint-stone-fg)" }, // toasted vanilla bean
  { bg: "var(--tint-sage-bg)", fg: "var(--tint-sage-fg)" }, // sage mint
  { bg: "var(--tint-amber-bg)", fg: "var(--tint-amber-fg)" }, // honey caramel
];

function getPastel(index: number) {
  return PASTEL_PALETTES[index % PASTEL_PALETTES.length];
}

function channelIconNode(icon: string) {
  switch (icon) {
    case "sun":
      return <Sun className="h-4 w-4" />;
    case "git-branch":
      return <GitBranch className="h-4 w-4" />;
    case "git-pull-request":
      return <GitPullRequest className="h-4 w-4" />;
    case "sparkles":
      return <Sparkles className="h-4 w-4" />;
    default:
      return <BookOpen className="h-4 w-4" />;
  }
}

function projectIconNode(idx: number) {
  const icons = [Code2, Palette, Folder, GitBranch, Terminal, Hash];
  const Icon = icons[idx % icons.length];
  return <Icon className="h-4 w-4" />;
}

export const Sidebar: React.FC<Props> = ({
  snapshot,
  activeNav,
  themePreference,
  onSelectNav,
  onOpenNewSession,
  onOpenNewChannel,
  onOpenSettings,
  onChangeTheme,
}) => {
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [sessionsExpanded, setSessionsExpanded] = useState(false);

  const everything = snapshot.channels.find((c) => c.id === "everything");
  const subChannels = useMemo(
    () => snapshot.channels.filter((c) => c.id !== "everything"),
    [snapshot.channels],
  );

  const coordId = snapshot.coordinator.threadId;
  const activeThreads = useMemo(
    () => snapshot.t3.threads.filter((t) => t.threadId !== coordId),
    [snapshot.t3.threads, coordId],
  );

  // Map each T3 project to its active/latest thread info
  const projectRows = useMemo(() => {
    return snapshot.t3.projects.map((proj) => {
      const threads = activeThreads.filter((t) => t.projectId === proj.id);
      const runningCount = threads.filter((t) => {
        const s = t.status.toLowerCase();
        return s === "running" || s === "working" || s === "in_progress" || s === "streaming";
      }).length;
      const needsInput = threads.some((t) => t.hasPendingRequest);
      const latest = threads[0];
      const linkedChannel = subChannels.find((c) => c.linkedProjectId === proj.id);
      return {
        project: proj,
        threads,
        runningCount,
        needsInput,
        latest,
        linkedChannel,
      };
    });
  }, [snapshot.t3.projects, activeThreads, subChannels]);

  const pinnedArtifacts = snapshot.artifacts.filter((a) => a.pinnedToSidebar);
  const pendingCount = snapshot.pendingCards.length + snapshot.t3.pendingRequests.length;

  return (
    <aside
      className="flex h-full w-[82vw] max-w-[320px] shrink-0 flex-col select-none lg:w-[292px]"
      style={{
        background: "var(--bg-sidebar)",
        color: "var(--text-primary)",
      }}
    >
      {/* Header: Resistor Emblem + Joshette */}
      <div className="px-5 pt-5 pb-4">
        <button
          onClick={() => onSelectNav({ kind: "channel", channelId: "everything" })}
          className="flex items-center gap-3 text-left transition hover:opacity-85"
        >
          <DuetEmblem size={36} />
          <div className="flex items-baseline gap-1.5">
            <span className="text-[20px] font-semibold tracking-tight">Joshette</span>
            <span className="text-[12px] font-medium" style={{ color: "var(--text-muted)" }}>
              for T3
            </span>
          </div>
        </button>
        <div className="mt-4 h-px w-full" style={{ background: "var(--border-subtle)" }} />
      </div>

      {/* Scrollable Navigation Tree */}
      <div className="flex-1 overflow-y-auto px-3.5 pb-4">
        {/* Highlighted "Everything" Main Channel Pill */}
        <button
          onClick={() => onSelectNav({ kind: "channel", channelId: "everything" })}
          className="flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left transition"
          style={{
            background:
              activeNav.kind === "channel" && activeNav.channelId === "everything"
                ? "var(--bg-drawer-active)"
                : "transparent",
          }}
        >
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
            style={{ color: "var(--accent)" }}
          >
            <Layers className="h-5 w-5" strokeWidth={2.2} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[16px] font-semibold leading-tight">Everything</div>
            <div className="mt-0.5 truncate text-[12.5px]" style={{ color: "var(--text-muted)" }}>
              Your main channel
            </div>
          </div>
          {everything && everything.unreadCount > 0 && (
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ background: "var(--accent)" }}
            />
          )}
        </button>

        {/* Sub-channels under Everything with curved L-shaped tree connectors */}
        {subChannels.length > 0 && (
          <div className="mt-2 space-y-1 pl-2">
            {subChannels.map((ch, idx) => {
              const active = activeNav.kind === "channel" && activeNav.channelId === ch.id;
              const palette = getPastel(idx + 1);
              return (
                <button
                  key={ch.id}
                  onClick={() => onSelectNav({ kind: "channel", channelId: ch.id })}
                  className="group flex w-full items-center gap-2 rounded-2xl px-2 py-2 text-left transition"
                  style={{
                    background: active ? "var(--bg-drawer-active)" : "transparent",
                  }}
                >
                  <TreeBranch className="h-7 w-4 shrink-0 self-start" />
                  <div
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                    style={{ background: palette.bg, color: palette.fg }}
                  >
                    {channelIconNode(ch.icon)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[15px] font-semibold leading-snug">{ch.name}</span>
                    </div>
                    {ch.description && (
                      <div className="truncate text-[12px]" style={{ color: "var(--text-muted)" }}>
                        {ch.description}
                      </div>
                    )}
                  </div>
                  {ch.unreadCount > 0 && (
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: "var(--accent)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Collapsible T3 Projects Section */}
        <div className="mt-5">
          <div className="flex items-center justify-between px-2.5 py-1.5">
            <button
              onClick={() => setProjectsExpanded((v) => !v)}
              className="flex items-center gap-2 text-[15.5px] font-semibold transition hover:opacity-80"
              style={{ color: "var(--text-primary)" }}
            >
              <Folder className="h-[18px] w-[18px]" style={{ color: "var(--text-secondary)" }} />
              <span>T3 projects</span>
              {projectsExpanded ? (
                <ChevronDown className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
              ) : (
                <ChevronRight className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
              )}
            </button>
            <button
              onClick={onOpenNewSession}
              className="flex h-7 w-7 items-center justify-center rounded-full transition hover:opacity-75"
              style={{ color: "var(--text-secondary)" }}
              title="Launch new T3 Code session"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          {projectsExpanded && (
            <div className="mt-1 space-y-1 pl-2">
              {projectRows.length === 0 ? (
                <div className="px-4 py-2 text-xs" style={{ color: "var(--text-muted)" }}>
                  {snapshot.connected ? "No T3 projects found yet." : "Connect to T3 Code to see projects."}
                </div>
              ) : (
                projectRows.slice(0, 10).map((row, idx) => {
                  const palette = getPastel(idx);
                  const isActiveSession =
                    activeNav.kind === "session" &&
                    row.threads.some((t) => t.threadId === activeNav.threadId);
                  const isActiveChannel =
                    row.linkedChannel &&
                    activeNav.kind === "channel" &&
                    activeNav.channelId === row.linkedChannel.id;
                  const active = Boolean(isActiveSession || isActiveChannel);
                  const hasDot = row.runningCount > 0 || row.needsInput;
                  const subtitle =
                    row.runningCount > 0
                      ? `${row.runningCount} running · ${row.latest?.title || "Active session"}`
                      : row.latest
                        ? `${row.threads.length} session${row.threads.length === 1 ? "" : "s"} · ${row.latest.title}`
                        : row.project.workspaceRoot.split(/[\\/]/).slice(-2).join("/");

                  return (
                    <button
                      key={row.project.id}
                      onClick={() => {
                        if (row.linkedChannel) {
                          onSelectNav({ kind: "channel", channelId: row.linkedChannel.id });
                        } else if (row.latest) {
                          onSelectNav({ kind: "session", threadId: row.latest.threadId });
                        } else {
                          onOpenNewSession();
                        }
                      }}
                      className="flex w-full items-center gap-2 rounded-2xl px-2 py-2 text-left transition"
                      style={{
                        background: active ? "var(--bg-drawer-active)" : "transparent",
                      }}
                    >
                      <TreeBranch className="h-7 w-4 shrink-0 self-start" />
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                        style={{ background: palette.bg, color: palette.fg }}
                      >
                        {projectIconNode(idx)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[15px] font-semibold leading-snug">
                            {row.project.title}
                          </span>
                          {idx < 3 && (
                            <Pin
                              className="h-3 w-3 shrink-0 rotate-45"
                              style={{ color: "var(--text-muted)" }}
                            />
                          )}
                        </div>
                        <div className="truncate text-[12px]" style={{ color: "var(--text-muted)" }}>
                          {subtitle}
                        </div>
                      </div>
                      {hasDot && (
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full animate-pulse-soft"
                          style={{ background: "var(--accent)" }}
                        />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Collapsible Recent T3 Sessions Inspector List */}
        {activeThreads.length > 0 && (
          <div className="mt-4">
            <button
              onClick={() => setSessionsExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-2.5 py-1.5 text-[14px] font-medium transition hover:opacity-80"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="flex items-center gap-2">
                <Terminal className="h-4 w-4" />
                <span>Recent sessions ({activeThreads.length})</span>
              </span>
              {sessionsExpanded ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </button>
            {sessionsExpanded && (
              <div className="mt-1 space-y-0.5 pl-3">
                {activeThreads.slice(0, 12).map((th) => {
                  const active = activeNav.kind === "session" && activeNav.threadId === th.threadId;
                  const s = th.status.toLowerCase();
                  const isRunning = s === "running" || s === "working" || s === "in_progress";
                  return (
                    <button
                      key={th.threadId}
                      onClick={() => onSelectNav({ kind: "session", threadId: th.threadId })}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px] transition"
                      style={{
                        background: active ? "var(--bg-drawer-active)" : "transparent",
                      }}
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{
                          background: th.hasPendingRequest
                            ? "var(--warn)"
                            : isRunning
                              ? "var(--ok)"
                              : "var(--border-strong)",
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">{th.title}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Pinned Make Artifacts */}
        {pinnedArtifacts.length > 0 && (
          <div className="mt-4 space-y-1 px-2">
            <div
              className="px-1 text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Pinned in Make
            </div>
            {pinnedArtifacts.map((art) => (
              <button
                key={art.id}
                onClick={() => onSelectNav({ kind: "make", artifactId: art.id })}
                className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[13.5px] transition"
                style={{
                  background:
                    activeNav.kind === "make" && activeNav.artifactId === art.id
                      ? "var(--bg-drawer-active)"
                      : "transparent",
                }}
              >
                <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                <span className="truncate font-medium">{art.title}</span>
              </button>
            ))}
          </div>
        )}

        {/* "+ New channel" CTA */}
        <button
          onClick={onOpenNewChannel}
          className="mt-5 flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-[15.5px] font-semibold transition hover:opacity-80"
          style={{ color: "var(--text-primary)" }}
        >
          <Plus className="h-5 w-5" />
          <span>New channel</span>
        </button>
      </div>

      {/* Understated Appearance Selector: System / Light / Dark */}
      <div className="shrink-0 px-4 pt-2 pb-1">
        <div
          className="border-t pt-2.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div
            className="mb-1.5 flex items-center justify-between px-0.5 text-[10.5px] font-medium uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            <span>Appearance</span>
          </div>
          <AppearanceControl value={themePreference} onChange={onChangeTheme} compact />
        </div>
      </div>

      {/* Bottom Dock: Tasks / Make / Settings */}
      <div
        className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2"
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        <button
          onClick={() => onSelectNav({ kind: "tasks" })}
          className="duet-glass relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition active:scale-95"
          style={{
            color: activeNav.kind === "tasks" ? "var(--accent)" : "var(--text-primary)",
          }}
          title="Tasks, Queue & Schedules"
        >
          <Ticket className="h-5 w-5" />
          {pendingCount > 0 && (
            <span
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold"
              style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
            >
              {pendingCount}
            </span>
          )}
        </button>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => onSelectNav({ kind: "tasks" })}
            className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition"
            style={{
              background: activeNav.kind === "tasks" ? "var(--bg-drawer-active)" : "transparent",
              color: "var(--text-secondary)",
            }}
          >
            <CheckSquare className="h-3.5 w-3.5" />
            Tasks
          </button>
          <button
            onClick={() => onSelectNav({ kind: "make" })}
            className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition"
            style={{
              background: activeNav.kind === "make" ? "var(--bg-drawer-active)" : "transparent",
              color: "var(--text-secondary)",
            }}
          >
            <FileText className="h-3.5 w-3.5" />
            Make
          </button>
          <button
            onClick={() => onOpenSettings("connection")}
            className="flex h-8 w-8 items-center justify-center rounded-full transition hover:opacity-75"
            style={{ color: "var(--text-secondary)" }}
            title="Settings & Standing Rules"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );
};
