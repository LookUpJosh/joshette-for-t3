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
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Ticket,
} from "lucide-react";
import type { DuetWorkspaceSnapshot, T3LinkedEnvironment, T3Thread } from "../../../server/src/types";
import type { ThemePreference } from "../theme";
import { howOld } from "../computers";
import { isHelperThread, whereIs } from "../../../server/src/t3/computerIds";
import { AppearanceControl } from "./AppearanceControl";
import { DuetEmblem, TreeBranch } from "./DuetEmblem";

export type ActiveNav =
  | { kind: "channel"; channelId: string }
  | { kind: "tasks" }
  | { kind: "foryou" }
  | { kind: "make"; artifactId?: string }
  | { kind: "session"; threadId: string };

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  activeNav: ActiveNav;
  themePreference: ThemePreference;
  onSelectNav: (nav: ActiveNav) => void;
  onOpenNewSession: (projectId?: string) => void;
  onOpenNewChannel: () => void;
  onOpenSettings: (tab?: "connection" | "brain" | "rules" | "proactive" | "memory") => void;
  onToggleGroup: (groupId: string) => void;
  onChangeTheme: (pref: ThemePreference) => void;
  onOpenSearch: () => void;
}

const INTERNAL_COORDINATOR_TITLES = new Set([
  "Zeus Chief of Staff",
  "Joshette Chief of Staff",
  "Duet Chief of Staff",
  "Zeus Live Voice",
  "Joshette Live Voice",
]);

function isInternalCoordinatorThread(
  thread: { threadId: string; title: string },
  coordId: string | null,
  voiceCoordId: string | null,
): boolean {
  if (coordId && thread.threadId === coordId) return true;
  if (voiceCoordId && thread.threadId === voiceCoordId) return true;
  return INTERNAL_COORDINATOR_TITLES.has(thread.title.trim());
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
    case "hash":
      return <Hash className="h-4 w-4" />;
    default:
      return <BookOpen className="h-4 w-4" />;
  }
}

function projectIconNode(idx: number) {
  const icons = [Code2, Palette, Folder, GitBranch, Terminal, Hash];
  const Icon = icons[idx % icons.length];
  return <Icon className="h-4 w-4" />;
}

/** The user's own sessions: not Zeus's threads, nor the helpers other sessions start. */
export const userSessions = (snapshot: DuetWorkspaceSnapshot): T3Thread[] => snapshot.t3.threads.filter((t) =>
  !isInternalCoordinatorThread(t, snapshot.coordinator.threadId, snapshot.voiceCoordinator?.threadId ?? null) && !isHelperThread(t.threadId));

/** Names the computer the projects below are on, and says when they may have changed since. */
const ComputerHeading: React.FC<{ name: string; computer?: T3LinkedEnvironment }> = ({ name, computer }) => (
  <div className="px-2.5 pt-2.5 pb-1 text-[11.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
    <div className="truncate font-semibold" style={{ color: "var(--text-secondary)" }}>{name}</div>
    {computer?.problem && (
      <div role="status">
        {computer.problem !== "Checking" && <span style={{ color: "var(--warn)" }}>{computer.problem}. </span>}
        {howOld(computer)}
      </div>
    )}
  </div>
);

export const Sidebar: React.FC<Props> = ({
  snapshot,
  activeNav,
  themePreference,
  onSelectNav,
  onOpenNewSession,
  onOpenNewChannel,
  onOpenSettings,
  onOpenSearch,
  onChangeTheme,
}) => {
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [sessionsExpanded, setSessionsExpanded] = useState(true);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [showAllByProject, setShowAllByProject] = useState<Record<string, boolean>>({});

  const everything = snapshot.channels.find((c) => c.id === "everything");
  const subChannels = useMemo(
    () => snapshot.channels.filter((c) => c.id !== "everything"),
    [snapshot.channels],
  );

  const coordId = snapshot.coordinator.threadId;
  const voiceCoordId = snapshot.voiceCoordinator?.threadId ?? null;

  const activeThreads = useMemo(() => userSessions(snapshot), [snapshot.t3.threads, coordId, voiceCoordId]);

  // Map each T3 project to its user sessions and sort active projects to the top
  const projectRows = useMemo(() => {
    const threadOrder = new Map<string, number>();
    activeThreads.forEach((t, i) => threadOrder.set(t.threadId, i));

    const rows = snapshot.t3.projects.map((proj) => {
      const threads = activeThreads.filter((t) => t.projectId === proj.id);
      const runningCount = threads.filter((t) => {
        const s = t.status.toLowerCase();
        return s === "running" || s === "working" || s === "in_progress" || s === "streaming";
      }).length;
      const needsInput = threads.some((t) => t.hasPendingRequest);
      const latest = threads[0];
      const latestRank = latest ? (threadOrder.get(latest.threadId) ?? 9999) : 9999;
      const linkedChannel = subChannels.find((c) => c.linkedProjectId === proj.id);
      return {
        project: proj,
        threads,
        runningCount,
        needsInput,
        latest,
        latestRank,
        linkedChannel,
      };
    });

    // Each computer's projects stay together, this PC first.
    const order = (id: string) => snapshot.t3.linkedEnvironments.findIndex((c) => c.environmentId === whereIs(id).environmentId);
    return rows.sort((a, b) => {
      const byComputer = order(a.project.id) - order(b.project.id);
      if (byComputer) return byComputer;
      // Projects with running/needs-input sessions first
      const aUrgent = a.runningCount > 0 || a.needsInput ? 1 : 0;
      const bUrgent = b.runningCount > 0 || b.needsInput ? 1 : 0;
      if (aUrgent !== bUrgent) return bUrgent - aUrgent;
      // Then projects with sessions, ordered by most recently updated session
      const aHas = a.threads.length > 0 ? 1 : 0;
      const bHas = b.threads.length > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      if (aHas && bHas && a.latestRank !== b.latestRank) return a.latestRank - b.latestRank;
      return a.project.title.localeCompare(b.project.title);
    });
  }, [snapshot.t3.projects, snapshot.t3.linkedEnvironments, activeThreads, subChannels]);

  const toggleProject = (projectId: string) => {
    setExpandedProjects((prev) => ({ ...prev, [projectId]: !prev[projectId] }));
  };

  const others = snapshot.t3.linkedEnvironments;
  const computerOf = (projectId: string) => others.find((c) => c.environmentId === whereIs(projectId).environmentId);
  const withoutProjects = others.filter((c) => !projectRows.some((r) => computerOf(r.project.id) === c));

  const pinnedArtifacts = snapshot.artifacts.filter((a) => a.pinnedToSidebar);
  const openLoopCount = (snapshot.loops ?? []).filter((l) => l.status !== "done").length;
  const pendingCount = snapshot.pendingCards.filter(c => c.kind !== "t3_question" || c.wait).length + snapshot.t3.pendingRequests.length;
  const visibleRecentThreads = showAllRecent ? activeThreads : activeThreads.slice(0, 8);

  return (
    <aside
      className="flex min-h-0 w-[82vw] max-w-[320px] flex-1 shrink-0 flex-col select-none lg:h-full lg:w-[292px]"
      style={{
        background: "var(--bg-sidebar)",
        color: "var(--text-primary)",
      }}
    >
      {/* Header: Resistor Emblem + Zeus */}
      <div className="shrink-0 px-5 pt-4 pb-3">
        <button
          type="button"
          onClick={() => onSelectNav({ kind: "channel", channelId: "everything" })}
          className="flex items-center gap-3 text-left transition hover:opacity-85"
        >
          <DuetEmblem size={34} />
          <div className="flex items-baseline gap-1.5">
            <span className="text-[20px] font-semibold tracking-tight">Zeus</span>
            <span className="text-[12px] font-medium" style={{ color: "var(--text-muted)" }}>
              for T3
            </span>
          </div>
        </button>
        <div className="mt-3 h-px w-full" style={{ background: "var(--border-subtle)" }} />
      </div>

      {/* Scrollable Navigation Tree */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4">
        <button
          type="button"
          onClick={onOpenSearch}
          className="mb-2 flex h-11 w-full items-center gap-2.5 rounded-full px-4 text-left text-[15px] transition active:scale-[0.99]"
          style={{ background: "var(--bg-subtle)", color: "var(--text-muted)" }}
        >
          <Search className="h-[17px] w-[17px] shrink-0" />
          Search
        </button>

        {/* Highlighted "Everything" Main Channel Pill */}
        <button
          type="button"
          onClick={() => onSelectNav({ kind: "channel", channelId: "everything" })}
          className="flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left transition"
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
            <div className="text-[15.5px] font-semibold leading-tight">Everything</div>
            <div className="mt-0.5 truncate text-[12px]" style={{ color: "var(--text-muted)" }}>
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
          <div className="mt-1.5 space-y-0.5 pl-2">
            {subChannels.map((ch, idx) => {
              const active = activeNav.kind === "channel" && activeNav.channelId === ch.id;
              const palette = getPastel(idx + 1);
              return (
                <button
                  type="button"
                  key={ch.id}
                  onClick={() => onSelectNav({ kind: "channel", channelId: ch.id })}
                  className="group flex w-full items-center gap-2 rounded-2xl px-2 py-1.5 text-left transition"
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
                      <span className="truncate text-[14.5px] font-semibold leading-snug">{ch.name}</span>
                    </div>
                    {ch.description && (
                      <div className="truncate text-[11.5px]" style={{ color: "var(--text-muted)" }}>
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

        {/* Recent T3 Sessions (direct 1-tap jump to any real user session) */}
        {activeThreads.length > 0 && (
          <div className="mt-4">
            <div className="flex items-center justify-between px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => setSessionsExpanded((v) => !v)}
                className="flex items-center gap-2 text-[15px] font-semibold transition hover:opacity-80"
                style={{ color: "var(--text-primary)" }}
              >
                <Terminal className="h-[17px] w-[17px]" style={{ color: "var(--text-secondary)" }} />
                <span>Sessions ({activeThreads.length})</span>
                {sessionsExpanded ? (
                  <ChevronDown className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
                ) : (
                  <ChevronRight className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
                )}
              </button>
              <button
                type="button"
                onClick={() => onOpenNewSession()}
                className="flex h-7 w-7 items-center justify-center rounded-full transition hover:opacity-75"
                style={{ color: "var(--text-secondary)" }}
                title="New session"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
            {sessionsExpanded && (
              <div className="mt-0.5 space-y-0.5 pl-1.5">
                {visibleRecentThreads.map((th) => {
                  const active = activeNav.kind === "session" && activeNav.threadId === th.threadId;
                  const s = th.status.toLowerCase();
                  const isRunning = s === "running" || s === "working" || s === "in_progress" || s === "streaming";
                  const isFailed = s === "failed" || s === "error";
                  return (
                    <button
                      type="button"
                      key={th.threadId}
                      onClick={() => onSelectNav({ kind: "session", threadId: th.threadId })}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition"
                      style={{
                        background: active ? "var(--bg-drawer-active)" : "transparent",
                      }}
                    >
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${isRunning ? "animate-pulse-soft" : ""}`}
                        style={{
                          background: th.hasPendingRequest
                            ? "var(--warn)"
                            : isRunning
                              ? "var(--ok)"
                              : isFailed
                                ? "var(--err)"
                                : "var(--border-strong)",
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13.5px] font-medium leading-snug">{th.title}</div>
                        {/* A long project name gives way before the computer's, which tells two sessions of one name apart. */}
                        <div className="flex text-[11px]" style={{ color: "var(--text-muted)" }}>
                          <span className="min-w-0 truncate">{th.projectTitle || "No project"}</span>
                          {th.computer && <span className="max-w-[60%] shrink-0 truncate whitespace-pre">{` · ${th.computer}${th.outOfDate ? " · last known" : ""}`}</span>}
                        </div>
                      </div>
                    </button>
                  );
                })}
                {activeThreads.length > 8 && (
                  <button
                    type="button"
                    onClick={() => setShowAllRecent((v) => !v)}
                    className="w-full rounded-xl px-2.5 py-1.5 text-left text-[12px] font-medium transition hover:opacity-80"
                    style={{ color: "var(--accent)" }}
                  >
                    {showAllRecent ? "Show fewer sessions" : `Show all ${activeThreads.length} sessions`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Collapsible T3 Projects Section — click a project to expand & choose its sessions */}
        <div className="mt-4">
          <div className="flex items-center justify-between px-2.5 py-1.5">
            <button
              type="button"
              onClick={() => setProjectsExpanded((v) => !v)}
              className="flex items-center gap-2 text-[15px] font-semibold transition hover:opacity-80"
              style={{ color: "var(--text-primary)" }}
            >
              <Folder className="h-[17px] w-[17px]" style={{ color: "var(--text-secondary)" }} />
              <span>T3 projects</span>
              {projectsExpanded ? (
                <ChevronDown className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
              ) : (
                <ChevronRight className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
              )}
            </button>
            <button
              type="button"
              onClick={() => onOpenNewSession()}
              className="flex h-7 w-7 items-center justify-center rounded-full transition hover:opacity-75"
              style={{ color: "var(--text-secondary)" }}
              title="New session"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          {projectsExpanded && (
            <div className="mt-1 space-y-1 pl-2">
              {projectRows.length === 0 && !others.length ? (
                <div className="px-4 py-2 text-xs" style={{ color: "var(--text-muted)" }}>
                  {snapshot.connected ? "No T3 projects found yet." : "Connect to T3 Code to see projects."}
                </div>
              ) : (
                projectRows.map((row, idx) => {
                  const palette = getPastel(idx);
                  const isActiveSession =
                    activeNav.kind === "session" &&
                    row.threads.some((t) => t.threadId === activeNav.threadId);
                  const isActiveChannel =
                    row.linkedChannel &&
                    activeNav.kind === "channel" &&
                    activeNav.channelId === row.linkedChannel.id;
                  const active = Boolean(isActiveSession || isActiveChannel);
                  const isExpanded = Boolean(expandedProjects[row.project.id]);
                  const showAll = Boolean(showAllByProject[row.project.id]);
                  const visibleProjThreads = showAll ? row.threads : row.threads.slice(0, 6);
                  const hasDot = row.runningCount > 0 || row.needsInput;
                  const subtitle =
                    row.runningCount > 0
                      ? `${row.runningCount} running · ${row.threads.length} session${row.threads.length === 1 ? "" : "s"}`
                      : row.threads.length > 0
                        ? `${row.threads.length} session${row.threads.length === 1 ? "" : "s"} · ${row.latest?.title || ""}`
                        : row.project.workspaceRoot.split(/[\\/]/).slice(-2).join("/");

                  const computer = computerOf(row.project.id);
                  const firstOfComputer = others.length > 0 && (idx === 0 || computerOf(projectRows[idx - 1].project.id) !== computer);

                  return (
                    <div key={row.project.id}>
                      {firstOfComputer && <ComputerHeading name={row.project.computer ?? "This PC"} computer={computer} />}
                      <button
                        type="button"
                        onClick={() => toggleProject(row.project.id)}
                        className="flex w-full items-center gap-2 rounded-2xl px-2 py-2 text-left transition"
                        style={{
                          background: active && !isExpanded ? "var(--bg-drawer-active)" : "transparent",
                          opacity: row.project.outOfDate ? 0.6 : undefined,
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
                            <span className="truncate text-[14.5px] font-semibold leading-snug">
                              {row.project.title}
                            </span>
                            {hasDot && (
                              <span
                                className="h-2 w-2 shrink-0 rounded-full animate-pulse-soft"
                                style={{ background: "var(--accent)" }}
                              />
                            )}
                            {idx < 3 && row.threads.length > 0 && !hasDot && (
                              <Pin
                                className="h-3 w-3 shrink-0 rotate-45"
                                style={{ color: "var(--text-muted)" }}
                              />
                            )}
                          </div>
                          <div className="truncate text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                            {subtitle}
                          </div>
                        </div>
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                        )}
                      </button>

                      {/* Expanded Sessions for this Project */}
                      {isExpanded && (
                        <div
                          className="mt-0.5 mb-1.5 ml-7 space-y-0.5 border-l pl-2.5"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          {row.linkedChannel && (
                            <button
                              type="button"
                              onClick={() => onSelectNav({ kind: "channel", channelId: row.linkedChannel!.id })}
                              className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[12.5px] font-medium transition"
                              style={{
                                background: isActiveChannel ? "var(--bg-drawer-active)" : "transparent",
                                color: "var(--accent)",
                              }}
                            >
                              <Hash className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">{row.linkedChannel.name} channel</span>
                            </button>
                          )}

                          {row.threads.length === 0 ? (
                            <div className="px-2 py-1 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                              No sessions in this project yet.
                            </div>
                          ) : (
                            <>
                              {visibleProjThreads.map((th) => {
                                const thActive = activeNav.kind === "session" && activeNav.threadId === th.threadId;
                                const s = th.status.toLowerCase();
                                const isRunning =
                                  s === "running" || s === "working" || s === "in_progress" || s === "streaming";
                                const isFailed = s === "failed" || s === "error";
                                return (
                                  <button
                                    type="button"
                                    key={th.threadId}
                                    onClick={() => onSelectNav({ kind: "session", threadId: th.threadId })}
                                    className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[13px] transition"
                                    style={{
                                      background: thActive ? "var(--bg-drawer-active)" : "transparent",
                                    }}
                                  >
                                    <span
                                      className={`h-2 w-2 shrink-0 rounded-full ${isRunning ? "animate-pulse-soft" : ""}`}
                                      style={{
                                        background: th.hasPendingRequest
                                          ? "var(--warn)"
                                          : isRunning
                                            ? "var(--ok)"
                                            : isFailed
                                              ? "var(--err)"
                                              : "var(--border-strong)",
                                      }}
                                    />
                                    <span className="min-w-0 flex-1 truncate font-medium">{th.title}</span>
                                  </button>
                                );
                              })}
                              {row.threads.length > 6 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setShowAllByProject((prev) => ({
                                      ...prev,
                                      [row.project.id]: !prev[row.project.id],
                                    }))
                                  }
                                  className="w-full rounded-xl px-2 py-1 text-left text-[11.5px] font-medium transition hover:opacity-80"
                                  style={{ color: "var(--accent)" }}
                                >
                                  {showAll ? "Show fewer" : `Show all ${row.threads.length} sessions`}
                                </button>
                              )}
                            </>
                          )}

                          {!row.project.outOfDate && <button
                            type="button"
                            onClick={() => onOpenNewSession(row.project.id)}
                            className="flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-left text-[12px] font-medium transition hover:opacity-80"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Plus className="h-3.5 w-3.5 shrink-0" />
                            <span>New session in {row.project.title}</span>
                          </button>}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              {withoutProjects.map((c) => <ComputerHeading key={c.environmentId} name={c.label} computer={c} />)}
            </div>
          )}
        </div>

        {/* Pinned Make Artifacts */}
        {pinnedArtifacts.length > 0 && (
          <div className="mt-4 space-y-1 px-2">
            <div
              className="px-1 text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Pinned documents
            </div>
            {pinnedArtifacts.map((art) => (
              <button
                type="button"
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
          type="button"
          onClick={onOpenNewChannel}
          className="mt-4 flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-left text-[14.5px] font-semibold transition hover:opacity-80"
          style={{ color: "var(--text-primary)" }}
        >
          <Plus className="h-4 w-4" />
          <span>New channel</span>
        </button>
      </div>

      {/* Understated Appearance Selector: System / Light / Dark */}
      <div className="shrink-0 px-4 pt-2 pb-1">
        <div
          className="border-t pt-2"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div
            className="mb-1 flex items-center justify-between px-0.5 text-[10.5px] font-medium uppercase tracking-wider"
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
        style={{ paddingBottom: "max(0.85rem, env(safe-area-inset-bottom))" }}
      >
        <button
          type="button"
          onClick={() => onSelectNav({ kind: "tasks" })}
          className="duet-glass relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition active:scale-95"
          style={{
            color: activeNav.kind === "tasks" ? "var(--accent)" : "var(--text-primary)",
          }}
          title="Tasks"
        >
          <Ticket className="h-4 w-4" />
          {(pendingCount + openLoopCount) > 0 && (
            <span
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold"
              style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
            >
              {pendingCount + openLoopCount}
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
            onClick={() => onSelectNav({ kind: "foryou" })}
            className="relative flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition"
            style={{
              background: activeNav.kind === "foryou" ? "var(--bg-drawer-active)" : "transparent",
              color: "var(--text-secondary)",
            }}
          >
            For you
            {(snapshot.proactive?.waiting ?? 0) > 0 && <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--alert)" }} />}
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
            Documents
          </button>
          <button
            onClick={() => onOpenSettings("connection")}
            className="flex h-8 w-8 items-center justify-center rounded-full transition hover:opacity-75"
            style={{ color: "var(--text-secondary)" }}
            title="Settings"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );
};
