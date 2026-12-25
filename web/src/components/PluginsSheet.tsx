import React, { useEffect, useMemo, useState } from "react";
import {
  Bot,
  CalendarClock,
  Check,
  ChevronRight,
  Cpu,
  FileText,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Globe,
  Image as ImageIcon,
  Layers,
  Mic,
  Pause,
  Play,
  Plug,
  Search,
  Shuffle,
  Smartphone,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { useEscape } from "../useEscape";
import type { DuetWorkspaceSnapshot } from "../../../server/src/types";

interface Props {
  snapshot: DuetWorkspaceSnapshot;
  onClose: () => void;
  onSetCoordinatorModel: (providerInstanceId: string, model: string) => Promise<void>;
  onOpenSettings: (tab?: "connection" | "brain" | "rules" | "proactive" | "memory") => void;
  onOpenMake: () => void;
  onOpenTasks: () => void;
  onOpenNewSession: () => void;
}

interface PluginEntry {
  id: string;
  name: string;
  description: string;
  category: "T3 Providers" | "Files and documents" | "Tools & MCP";
  connected: boolean;
  badgeText?: string;
  actionLabel: string;
  tintBg: string;
  tintFg: string;
  icon: React.ReactNode;
  meta?: string;
  onAction: () => void;
}

const PROVIDER_TINTS: Record<string, { bg: string; fg: string }> = {
  claudeAgent: { bg: "var(--tint-plum-soft-bg)", fg: "var(--tint-plum-soft-fg)" },
  codex: { bg: "var(--tint-sage-bg)", fg: "var(--tint-sage-fg)" },
  antigravity: { bg: "var(--tint-blue-bg)", fg: "var(--tint-blue-fg)" },
  grok: { bg: "var(--tint-stone-bg)", fg: "var(--tint-stone-fg)" },
  cursor: { bg: "var(--tint-plum-bg)", fg: "var(--tint-plum-fg)" },
  opencode: { bg: "var(--tint-amber-bg)", fg: "var(--tint-amber-fg)" },
  kiro: { bg: "var(--tint-cyan-bg)", fg: "var(--tint-cyan-fg)" },
};

export const PluginsSheet: React.FC<Props> = ({
  snapshot,
  onClose,
  onSetCoordinatorModel,
  onOpenSettings,
  onOpenMake,
  onOpenTasks,
  onOpenNewSession,
}) => {
  const [filter, setFilter] = useState<"All" | "Connected" | "T3 Providers" | "Files and documents" | "Tools & MCP">("All");
  const [query, setQuery] = useState("");
  const [marqueePaused, setMarqueePaused] = useState(false);
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEscape(true, onClose);
  const canDictate = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;

  const plugins = useMemo<PluginEntry[]>(() => {
    const list: PluginEntry[] = [];

    // 1. Primary T3 Code Server connection
    list.push({
      id: "t3-control-plane",
      name: snapshot.connection?.environmentName
        ? `T3 Code (${snapshot.connection.environmentName})`
        : "T3 Code Control Plane",
      description: snapshot.connected
        ? `Attached via PKCE OAuth · ${snapshot.t3.projects.length} projects & ${snapshot.t3.threads.length} sessions`
        : "Attach to your local or remote T3 Code server to orchestrate sessions",
      category: "Tools & MCP",
      connected: snapshot.connected,
      actionLabel: snapshot.connected ? "Connected" : "Connect",
      tintBg: "var(--tint-plum-soft-bg)",
      tintFg: "var(--tint-plum-soft-fg)",
      icon: <Plug className="h-5 w-5" />,
      meta: snapshot.connected ? `MCP · ${snapshot.connection?.mode ?? "local"}` : "Not attached",
      onAction: () => {
        onClose();
        onOpenSettings("connection");
      },
    });

    // 2. Live T3 Code Providers (Claude, Codex, Antigravity, Grok, Cursor, etc.)
    for (const cap of snapshot.t3.capabilities) {
      const tint = PROVIDER_TINTS[cap.provider] ?? {
        bg: "var(--tint-stone-bg)",
        fg: "var(--tint-stone-fg)",
      };
      const isBrain = snapshot.coordinator.providerInstanceId === cap.instanceId;
      const hasModels = cap.models.length > 0;
      const primaryModel = cap.models[0]?.slug;
      list.push({
        id: `prov-${cap.instanceId}`,
        name: cap.label && cap.label !== cap.provider ? `${cap.label} (${cap.provider})` : cap.label || cap.provider,
        description: hasModels
          ? `Launch & steer sessions with ${cap.models.slice(0, 3).map((m) => m.name || m.slug).join(", ")}${cap.models.length > 3 ? ` +${cap.models.length - 3}` : ""}`
          : "Registered T3 Code provider — configure credentials in T3 Code to enable models",
        category: "T3 Providers",
        connected: hasModels,
        actionLabel: isBrain ? "Active Brain" : hasModels ? "Use as Brain" : "Setup",
        tintBg: tint.bg,
        tintFg: tint.fg,
        icon: <Cpu className="h-5 w-5" />,
        meta: hasModels ? `Provider · ${cap.models.length} model${cap.models.length === 1 ? "" : "s"}` : "No models loaded",
        onAction: () => {
          // Tapping the one in use must not swap its model for the first in the list.
          if (isBrain) {
            onClose();
            onOpenSettings("brain");
          } else if (hasModels && primaryModel) {
            setBusyId(`prov-${cap.instanceId}`);
            void onSetCoordinatorModel(cap.instanceId, primaryModel).finally(() => setBusyId(null));
          } else {
            onClose();
            onOpenSettings("brain");
          }
        },
      });
    }

    // 3. Built-in Duet + T3 Code Workspace Capabilities & Connectors
    list.push(
      {
        id: "files-photos",
        name: "Photos & File Uploads",
        description: "Attach images, PDFs, logs, and code directly to Zeus & forward them to T3 Code threads",
        category: "Files and documents",
        connected: true,
        actionLabel: "Built in",
        tintBg: "var(--tint-blue-bg)",
        tintFg: "var(--tint-blue-fg)",
        icon: <ImageIcon className="h-5 w-5" />,
        meta: "MCP · t3_attachment_prepare_upload",
        onAction: () => onClose(),
      },
      {
        id: "make-studio",
        name: "Make Living Artifacts",
        description: "Draft briefs, plans, digests, and interactive HTML dashboards pinned to your workspace",
        category: "Files and documents",
        connected: true,
        actionLabel: "Open",
        tintBg: "var(--tint-amber-bg)",
        tintFg: "var(--tint-amber-fg)",
        icon: <FileText className="h-5 w-5" />,
        meta: `Workspace · ${snapshot.artifacts.length} artifact${snapshot.artifacts.length === 1 ? "" : "s"}`,
        onAction: () => {
          onClose();
          onOpenMake();
        },
      },
      {
        id: "git-worktrees",
        name: "Git Worktrees & Parallel Sessions",
        description: "Spin up isolated branches and parallel coding agents across any T3 Code project",
        category: "Tools & MCP",
        connected: snapshot.connected,
        actionLabel: "Launch",
        tintBg: "var(--tint-sage-bg)",
        tintFg: "var(--tint-sage-fg)",
        icon: <GitBranch className="h-5 w-5" />,
        meta: `Projects · ${snapshot.t3.projects.length} repos`,
        onAction: () => {
          onClose();
          onOpenNewSession();
        },
      },
      {
        id: "scheduled-tasks",
        name: "Scheduled Tasks & Morning Brief",
        description: "Automate recurring T3 Code routines and daily chief-of-staff status digests",
        category: "Tools & MCP",
        connected: snapshot.connected,
        actionLabel: "Open",
        tintBg: "var(--tint-plum-soft-bg)",
        tintFg: "var(--tint-plum-soft-fg)",
        icon: <CalendarClock className="h-5 w-5" />,
        meta: `Tasks · ${snapshot.t3.scheduledTasks.length} scheduled`,
        onAction: () => {
          onClose();
          onOpenTasks();
        },
      },
      {
        id: "pr-watch",
        name: "Pull Request Watch & Reviews",
        description: "Track linked GitHub PRs, CI check status, and review feedback across active threads",
        category: "Tools & MCP",
        connected: snapshot.connected,
        actionLabel: snapshot.connected ? "Via T3 Code" : "Needs T3 Code",
        tintBg: "var(--tint-plum-bg)",
        tintFg: "var(--tint-plum-fg)",
        icon: <GitPullRequest className="h-5 w-5" />,
        meta: "MCP · link_pull_request & watch_pull_request",
        onAction: () => onClose(),
      },
      {
        id: "remote-tailscale",
        name: "Remote Environments & Tailscale",
        description: "Pair Zeus with remote T3 Code hosts or orchestrate linked SSH / VPS environments",
        category: "Tools & MCP",
        connected: snapshot.t3.linkedEnvironments.length > 0 || snapshot.connection?.mode === "remote",
        actionLabel: snapshot.t3.linkedEnvironments.length > 0 ? "Connected" : "Connect",
        tintBg: "var(--tint-cyan-bg)",
        tintFg: "var(--tint-cyan-fg)",
        icon: <Globe className="h-5 w-5" />,
        meta: `${snapshot.t3.linkedEnvironments.length} linked host${snapshot.t3.linkedEnvironments.length === 1 ? "" : "s"}`,
        onAction: () => {
          onClose();
          onOpenSettings("connection");
        },
      },
      {
        id: "device-simulators",
        name: "iOS & Android Device Panel",
        description: "Drive connected simulators and emulators directly through T3 Code device tools",
        category: "Tools & MCP",
        connected: snapshot.connected,
        actionLabel: snapshot.connected ? "Via T3 Code" : "Needs T3 Code",
        tintBg: "var(--tint-stone-bg)",
        tintFg: "var(--tint-stone-fg)",
        icon: <Smartphone className="h-5 w-5" />,
        meta: "MCP · device_open & device_screenshot",
        onAction: () => onClose(),
      },
      {
        id: "voice-input",
        name: "Voice Dictation",
        description: "Dictate prompts hands-free from desktop or mobile (requires HTTPS via Tailscale Serve on mobile)",
        category: "Tools & MCP",
        connected: canDictate,
        actionLabel: canDictate ? "Built in" : "Not in this browser",
        tintBg: "var(--tint-plum-soft-bg)",
        tintFg: "var(--tint-plum-soft-fg)",
        icon: <Mic className="h-5 w-5" />,
        meta: "Web Speech API",
        onAction: () => onClose(),
      },
    );

    return list;
  }, [
    snapshot,
    onClose,
    onSetCoordinatorModel,
    onOpenSettings,
    onOpenMake,
    onOpenTasks,
    onOpenNewSession,
  ]);

  const connectedCount = useMemo(() => plugins.filter((p) => p.connected).length, [plugins]);

  const showcaseChips = useMemo(() => {
    const base = [
      ...snapshot.t3.capabilities.map((c) => ({
        id: c.instanceId,
        label: c.label || c.provider,
        tint: PROVIDER_TINTS[c.provider] ?? { bg: "var(--tint-stone-bg)", fg: "var(--tint-stone-fg)" },
        icon: <Bot className="h-3.5 w-3.5" />,
      })),
      { id: "wt", label: "Git Worktrees", tint: { bg: "var(--tint-sage-bg)", fg: "var(--tint-sage-fg)" }, icon: <GitBranch className="h-3.5 w-3.5" /> },
      { id: "pr", label: "PR Watch", tint: { bg: "var(--tint-plum-bg)", fg: "var(--tint-plum-fg)" }, icon: <GitPullRequest className="h-3.5 w-3.5" /> },
      { id: "mk", label: "Make Studio", tint: { bg: "var(--tint-amber-bg)", fg: "var(--tint-amber-fg)" }, icon: <Layers className="h-3.5 w-3.5" /> },
      { id: "ts", label: "Tailscale", tint: { bg: "var(--tint-cyan-bg)", fg: "var(--tint-cyan-fg)" }, icon: <Globe className="h-3.5 w-3.5" /> },
      { id: "sc", label: "Schedules", tint: { bg: "var(--tint-plum-soft-bg)", fg: "var(--tint-plum-soft-fg)" }, icon: <CalendarClock className="h-3.5 w-3.5" /> },
      { id: "up", label: "Photos & Files", tint: { bg: "var(--tint-blue-bg)", fg: "var(--tint-blue-fg)" }, icon: <ImageIcon className="h-3.5 w-3.5" /> },
      { id: "dv", label: "Simulators", tint: { bg: "var(--tint-stone-bg)", fg: "var(--tint-stone-fg)" }, icon: <Smartphone className="h-3.5 w-3.5" /> },
      { id: "rl", label: "Standing Rules", tint: { bg: "var(--tint-plum-soft-bg)", fg: "var(--tint-plum-soft-fg)" }, icon: <Wrench className="h-3.5 w-3.5" /> },
    ];
    if (shuffleSeed === 0) return base;
    const copy = [...base];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = (i * 7 + shuffleSeed * 3) % (i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }, [snapshot.t3.capabilities, shuffleSeed]);

  const row1 = showcaseChips.filter((_, i) => i % 2 === 0);
  const row2 = showcaseChips.filter((_, i) => i % 2 === 1);

  const filteredPlugins = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plugins.filter((p) => {
      if (filter === "Connected" && !p.connected) return false;
      if (filter !== "All" && filter !== "Connected" && p.category !== filter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.meta || "").toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [plugins, filter, query]);

  const tabs: Array<typeof filter> = ["All", "Connected", "T3 Providers", "Files and documents", "Tools & MCP"];

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}
    >
      {/* Top Floating Bar */}
      <div
        className="mx-auto flex w-full max-w-2xl shrink-0 items-center justify-between px-4 pb-3"
        style={{ paddingTop: "var(--bar-top)" }}
      >
        <button
          onClick={onClose}
          className="duet-glass flex h-11 w-11 items-center justify-center rounded-full transition active:scale-95"
          style={{ color: "var(--text-primary)" }}
          aria-label="Close plugins"
        >
          <X className="h-5 w-5" />
        </button>

        <button
          onClick={() => setFilter((f) => (f === "Connected" ? "All" : "Connected"))}
          className="duet-glass flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition active:scale-95"
          style={{ color: "var(--text-primary)" }}
        >
          <span
            className="flex h-6 w-6 items-center justify-center rounded-lg text-[11px] font-bold"
            style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {connectedCount}
          </span>
          <span>
            <strong>{connectedCount}</strong> connected
          </span>
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto pb-28">
        <div className="mx-auto w-full max-w-2xl">
          {/* Heading + Pause/Shuffle Pill */}
          <div className="flex items-center justify-between px-5 pt-2 pb-4">
            <h1 className="text-[28px] font-bold tracking-tight">Plugins</h1>
            <div
              className="flex items-center overflow-hidden rounded-full border"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
            >
              <button
                onClick={() => setMarqueePaused((p) => !p)}
                className="flex h-9 w-11 items-center justify-center transition hover:opacity-75"
                style={{ color: "var(--text-primary)" }}
                title={marqueePaused ? "Resume marquee" : "Pause marquee"}
              >
                {marqueePaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
              </button>
              <div className="h-4 w-px" style={{ background: "var(--border-subtle)" }} />
              <button
                onClick={() => setShuffleSeed((s) => s + 1)}
                className="flex h-9 w-11 items-center justify-center transition hover:opacity-75"
                style={{ color: "var(--text-primary)" }}
                title="Shuffle showcase"
              >
                <Shuffle className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* 2-Row Horizontal Showcase Chips */}
          <div className="space-y-2.5 overflow-hidden py-1">
            {[
              { items: row1, cls: "animate-marquee-slow" },
              { items: row2, cls: "animate-marquee-reverse" },
            ].map((row, rIdx) => (
              <div key={rIdx} className="no-scrollbar flex overflow-x-auto px-4">
                <div
                  className={`flex shrink-0 gap-2.5 ${marqueePaused ? "" : row.cls}`}
                  style={{ animationPlayState: marqueePaused ? "paused" : "running" }}
                >
                  {[...row.items, ...row.items].map((chip, idx) => (
                    <button
                      key={`${chip.id}-${idx}`}
                      onClick={() => setQuery(chip.label)}
                      className="flex shrink-0 items-center gap-2.5 rounded-full border px-4 py-2.5 text-[15px] font-medium shadow-xs transition hover:scale-[1.02]"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <span
                        className="flex h-6 w-6 items-center justify-center rounded-lg"
                        style={{ background: chip.tint.bg, color: chip.tint.fg }}
                      >
                        {chip.icon}
                      </span>
                      <span>{chip.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Filter Pill Tabs */}
          <div className="no-scrollbar mt-5 flex items-center gap-2 overflow-x-auto px-5 pb-2">
            {tabs.map((t) => {
              const active = filter === t;
              return (
                <button
                  key={t}
                  onClick={() => setFilter(t)}
                  className="shrink-0 rounded-full px-4 py-2 text-[15px] font-medium transition"
                  style={{
                    background: active ? "var(--text-primary)" : "transparent",
                    color: active ? "var(--bg-surface)" : "var(--text-secondary)",
                  }}
                >
                  {t}
                </button>
              );
            })}
          </div>

          {/* Section Title: Start here > */}
          <div className="mt-4 flex items-center gap-1 px-5 pb-2">
            <h2 className="text-[17px] font-semibold">
              {filter === "All" ? "Start here" : filter}
            </h2>
            <ChevronRight className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
          </div>

          {/* Vertical Plugin List */}
          <div className="divide-y px-5" style={{ borderColor: "var(--border-subtle)" }}>
            {filteredPlugins.length === 0 ? (
              <div className="py-12 text-center text-sm" style={{ color: "var(--text-muted)" }}>
                No matching plugins or T3 providers for &ldquo;{query}&rdquo;.
              </div>
            ) : (
              filteredPlugins.map((item) => {
                const isBusy = busyId === item.id;
                const isActiveBrain = item.actionLabel === "Active Brain";
                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-3.5 py-4"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <div
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl"
                      style={{ background: item.tintBg, color: item.tintFg }}
                    >
                      {item.icon}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[16px] font-semibold leading-snug">{item.name}</div>
                      <p
                        className="mt-0.5 line-clamp-2 text-[13.5px] leading-snug"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {item.description}
                      </p>
                      {item.meta && (
                        <div className="mt-1 flex items-center gap-1.5 text-[12px]" style={{ color: "var(--text-muted)" }}>
                          <Sparkles className="h-3 w-3" style={{ color: "var(--accent)" }} />
                          <span>{item.meta}</span>
                        </div>
                      )}
                    </div>

                    <button
                      onClick={item.onAction}
                      disabled={isBusy}
                      className="shrink-0 rounded-full border px-4 py-1.5 text-[14px] font-medium transition active:scale-95 disabled:opacity-50"
                      style={{
                        background: isActiveBrain ? "var(--accent-soft)" : "var(--bg-surface)",
                        borderColor: isActiveBrain ? "var(--accent)" : "var(--border-strong)",
                        color: isActiveBrain ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      {isBusy ? (
                        "Applying…"
                      ) : isActiveBrain ? (
                        <span className="inline-flex items-center gap-1">
                          <Check className="h-3.5 w-3.5" />
                          Brain
                        </span>
                      ) : (
                        item.actionLabel
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Floating Bottom Search Bar Pill */}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 px-3 pt-4 sm:px-6"
        style={{
          paddingBottom: "max(10px, env(safe-area-inset-bottom))",
          background: "linear-gradient(to top, var(--bg-canvas) 66%, transparent 100%)",
        }}
      >
        <div className="pointer-events-auto mx-auto max-w-2xl">
          <div className="duet-composer-pill flex min-h-[48px] items-center gap-3 rounded-full px-4 py-2.5">
            <Search className="h-5 w-5 shrink-0" style={{ color: "var(--text-muted)" }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${plugins.length} T3 providers & plugins`}
              className="duet-composer-input flex-1 border-0 bg-transparent text-base shadow-none outline-none focus:ring-0 sm:text-[15px]"
              style={{ color: "var(--text-primary)" }}
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="rounded-full p-1"
                style={{ color: "var(--text-muted)" }}
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
