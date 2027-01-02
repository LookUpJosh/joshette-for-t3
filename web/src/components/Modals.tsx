import { capabilitiesFor, isHere, otherComputer } from "../computers";
import { isHelperThread } from "../../../server/src/t3/computerIds";
import { BACKGROUND_WORK, inBackground } from "../sessionState";
import { api, configurePush, preparePush, pushStatus, type BarkPushSetup, type PushSetup } from "../api";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AskFirst } from "./AskFirst";
import { draftNow, setDraft, unless, useDraft, useField } from "../drafts";
import {
  Bell,
  Brain,
  Check,
  CheckSquare,
  Cpu,
  FileText,
  FolderGit2,
  GitBranch,
  CalendarClock,
  Gauge,
  Globe,
  Hash,
  Layers,
  Link2,
  Loader2,
  Monitor,
  Moon,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Unplug,
  Volume2,
  Wifi,
  X,
} from "lucide-react";
import { useEscape } from "../useEscape";
import type {
  DuetApprovalAction,
  DuetSettings,
  DuetWorkspaceSnapshot,
  StandingRule,
} from "../../../server/src/types";
import type { PairingPayload } from "../api";
import type { ThemePreference } from "../theme";
import { sharedVoicePlayer } from "../voiceAudio";
import { useCopy } from "../useCopy";
import { DEFAULT_VOICE_ID, VOICE_OPTIONS } from "../voices";
import { AppearanceControl } from "./AppearanceControl";
import { ApprovalsPanel } from "./ApprovalsPanel";
import { CalendarPanel } from "./CalendarPanel";
import { ProactiveControlsPanel } from "./ProactiveControlsPanel";
import { LimitNotice, UsagePanel } from "./UsagePanel";
import type { ActiveNav } from "./Sidebar";

export type SettingsTab = "connection" | "brain" | "rules" | "proactive" | "memory" | "usage" | "calendar";

/* ============================================================================
 * Shared Modal Shell
 * ========================================================================== */

/** A problem is said at the top of a long window, where someone who just tapped a button lower down would miss it. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "center" });

/** Saves when the user is done, not at every digit: "30" begins with a 3, which is too few. */
const MinutesField: React.FC<{ value: number; onSave: (min: number) => void; className: string; style: React.CSSProperties }> = ({ value, onSave, ...look }) => {
  const [typed, setTyped] = useState<string | null>(null);
  const done = () => {
    const min = Math.min(240, Math.max(5, Math.round(Number(typed)) || value));
    if (typed !== null && min !== value) onSave(min);
    setTyped(null);
  };
  return <input type="number" min={5} max={240} value={typed ?? value} aria-label="Minutes between check-ins" onChange={(e) => setTyped(e.target.value)} onBlur={done}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} {...look} />;
};

const ModalShell: React.FC<{
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, subtitle, maxWidthClass = "max-w-xl", onClose, children }) => {
  useEscape(true, onClose);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(18, 16, 14, 0.55)", backdropFilter: "blur(3px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex max-h-[88vh] w-full ${maxWidthClass} flex-col overflow-hidden rounded-2xl border shadow-2xl`}
        style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
      >
        <div
          className="flex items-start justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div>
            <h2 className="font-serif-duet text-xl font-medium tracking-tight">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                {subtitle}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 transition hover:opacity-75"
            style={{ color: "var(--text-muted)" }}
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 1. New T3 Session Modal
 * ========================================================================== */

interface NewSessionModalProps {
  snapshot: DuetWorkspaceSnapshot;
  /** The project whose own "New session in …" was tapped. */
  explicitProjectId?: string | null;
  /** The project of the open channel. */
  defaultProjectId?: string | null;
  onClose: () => void;
  onLaunch: (payload: {
    title: string;
    projectId?: string;
    scratch?: boolean;
    message?: string;
    modelSelection?: { instanceId?: string; provider?: string; model: string };
    runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
    interactionMode?: "default" | "plan";
    workspaceStrategy?: {
      type: "root" | "worktree";
      baseRef?: string;
      branch?: string;
      startFromOrigin?: boolean;
    };
    clientRequestId?: string;
  }) => Promise<void>;
}

/** The project the kept words are for. */
const LAUNCH_PROJECT = "new-session:project";
/** The last launch that was tried and its id, until it has started. */
const LAUNCH_TRY = "new-session:try";

export const NewSessionModal: React.FC<NewSessionModalProps> = ({
  snapshot,
  explicitProjectId,
  defaultProjectId,
  onClose,
  onLaunch,
}) => {
  // Kept when the form is closed or the app is reloaded, until the session has started.
  const [title, keepTitle] = useDraft("new-session:title");
  const [message, keepMessage] = useDraft("new-session:message");
  // The words come back with the project they were for, and so with its computer, unless another one was asked for.
  const [projectId, chooseProject] = useState<string>(() => {
    if (explicitProjectId) return explicitProjectId;
    const kept = title || message ? draftNow(LAUNCH_PROJECT) : "";
    return kept === "__scratch__" || snapshot.t3.projects.some((p) => p.id === kept) ? kept
      : defaultProjectId ?? snapshot.t3.projects[0]?.id ?? "__scratch__";
  });
  const setProjectId = (id: string) => { chooseProject(id); setDraft(LAUNCH_PROJECT, id); };
  // With the words goes the project on screen, also when nobody touched that menu.
  const setTitle = (words: string) => { keepTitle(words); setDraft(LAUNCH_PROJECT, projectId); };
  const setMessage = (words: string) => { keepMessage(words); setDraft(LAUNCH_PROJECT, projectId); };
  useEffect(() => {
    if (explicitProjectId && (title || message)) setDraft(LAUNCH_PROJECT, explicitProjectId);
  }, []);
  const computer = otherComputer(snapshot, projectId);
  const capabilities = capabilitiesFor(snapshot, projectId);
  const [providerKey, setProviderKey] = useState<string>(
    capabilities[0]?.instanceId ?? "",
  );
  const [modelSlug, setModelSlug] = useState<string>(
    capabilities[0]?.models[0]?.slug ?? "",
  );
  const [workspaceType, setWorkspaceType] = useState<"root" | "worktree">("root");
  const [baseRef, setBaseRef] = useState("origin/main");
  const [branch, setBranch] = useState("");
  const [runtimeMode, setRuntimeMode] = useState<
    "approval-required" | "auto-accept-edits" | "auto" | "full-access"
  >("auto");
  const [interactionMode, setInteractionMode] = useState<"default" | "plan">("default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedProvider = capabilities.find((c) => c.instanceId === providerKey);

  // Another computer has its own accounts.
  useEffect(() => {
    if (!selectedProvider && capabilities.length) setProviderKey(capabilities[0].instanceId);
  }, [capabilities, selectedProvider]);

  useEffect(() => {
    if (selectedProvider && !selectedProvider.models.some((m) => m.slug === modelSlug)) {
      setModelSlug(selectedProvider.models[0]?.slug ?? "");
    }
  }, [providerKey, selectedProvider, modelSlug]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Please enter a session title.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const isScratch = projectId === "__scratch__" || !projectId;
      const launch: Parameters<typeof onLaunch>[0] = {
        title: title.trim(),
        projectId: isScratch ? undefined : projectId,
        scratch: isScratch,
        message: message.trim() || undefined,
        modelSelection:
          modelSlug && selectedProvider
            ? {
                instanceId: selectedProvider.instanceId,
                provider: selectedProvider.provider,
                model: modelSlug,
              }
            : undefined,
        runtimeMode,
        interactionMode,
        workspaceStrategy:
          !isScratch && workspaceType === "worktree"
            ? {
                type: "worktree",
                baseRef: baseRef.trim() || undefined,
                branch: branch.trim() || undefined,
                startFromOrigin: true,
              }
            : { type: "root" },
      };
      const what = JSON.stringify(launch);
      // The same launch tried again carries the same id, also after a reload, so an answer that got lost cannot start it twice.
      const [id, before] = draftNow(LAUNCH_TRY).split("\n");
      const attempt = before === what ? id : `zeus-launch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      setDraft(LAUNCH_TRY, `${attempt}\n${what}`);
      setDraft(LAUNCH_PROJECT, projectId);
      await onLaunch({ ...launch, clientRequestId: attempt });
      setDraft(LAUNCH_TRY, "");
      keepTitle(unless(title, ""));
      keepMessage(unless(message, ""));
      if (!draftNow("new-session:title") && !draftNow("new-session:message")) setDraft(LAUNCH_PROJECT, "");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title="Launch T3 Code Session"
      subtitle="Spin up an agent session across any provider & model configured in T3 Code."
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4 p-5 text-sm">
        {error && (
          <div
            role="alert"
            ref={intoView}
            className="rounded-xl border px-3 py-2 text-xs"
            style={{
              background: "var(--err-soft)",
              borderColor: "var(--err)",
              color: "var(--err)",
            }}
          >
            {error}
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            Project
          </label>
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {snapshot.t3.projects.map((p) => (
              <option key={p.id} value={p.id} disabled={p.outOfDate}>
                {p.computer ? `${p.computer}: ` : ""}{p.title} — {p.workspaceRoot}
              </option>
            ))}
            <option value="__scratch__">Scratchpad (No project directory)</option>
          </select>
          {computer?.access && computer.access !== "full-access" && (
            <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
              The link to {computer.label} allows {computer.access} at most, so the session starts with no more than that.
            </p>
          )}
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            Session Title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Fix flaky auth refresh tests"
            className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            autoFocus
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            Initial Prompt (optional)
          </label>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={4}
            placeholder="Describe the goal, constraints, or tests to run..."
            className="w-full resize-none rounded-xl border px-3 py-2 text-sm outline-none"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Provider
            </label>
            <select
              value={providerKey}
              onChange={(e) => setProviderKey(e.target.value)}
              className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {capabilities.length === 0 && <option value="">Default T3 provider</option>}
              {capabilities.map((cap) => (
                <option key={cap.instanceId} value={cap.instanceId}>
                  {cap.label || cap.provider} ({cap.provider})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Model
            </label>
            <select
              value={modelSlug}
              onChange={(e) => setModelSlug(e.target.value)}
              className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {!selectedProvider?.models.length && <option value="">Default model</option>}
              {selectedProvider?.models.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {m.name || m.slug}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Runtime Autonomy
            </label>
            <select
              value={runtimeMode}
              onChange={(e) =>
                setRuntimeMode(
                  e.target.value as "approval-required" | "auto-accept-edits" | "auto" | "full-access",
                )
              }
              className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="auto">Auto (Standard T3 autonomy)</option>
              <option value="full-access">Full Access (Unrestricted tools)</option>
              <option value="auto-accept-edits">Auto-Accept Edits</option>
              <option value="approval-required">Approval Required</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Interaction Mode
            </label>
            <select
              value={interactionMode}
              onChange={(e) => setInteractionMode(e.target.value as "default" | "plan")}
              className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="default">Default (Execute directly)</option>
              <option value="plan">Plan First</option>
            </select>
          </div>
        </div>

        {projectId !== "__scratch__" && (
          <div
            className="rounded-xl border p-3"
            style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium">
                <GitBranch className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                Workspace Strategy
              </div>
              <div className="flex items-center gap-1 rounded-lg border p-0.5 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
                <button
                  type="button"
                  onClick={() => setWorkspaceType("root")}
                  className="rounded-md px-2.5 py-1 transition"
                  style={{
                    background: workspaceType === "root" ? "var(--bg-surface)" : "transparent",
                    color: workspaceType === "root" ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  Project Root
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceType("worktree")}
                  className="rounded-md px-2.5 py-1 transition"
                  style={{
                    background: workspaceType === "worktree" ? "var(--bg-surface)" : "transparent",
                    color: workspaceType === "worktree" ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  Git Worktree
                </button>
              </div>
            </div>
            {workspaceType === "worktree" && (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={baseRef}
                  onChange={(e) => setBaseRef(e.target.value)}
                  placeholder="Base ref (e.g. origin/main)"
                  className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="New branch name (optional)"
                  className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
            )}
          </div>
        )}

        {!computer && <LimitNotice accountId={selectedProvider?.instanceId} model={modelSlug} />}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border px-4 py-2 text-xs font-medium transition hover:opacity-80"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !snapshot.connected}
            className="flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Terminal className="h-3.5 w-3.5" />}
            {snapshot.connected ? "Launch Session" : "T3 Code is not connected"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

/* ============================================================================
 * 2. New Channel Modal
 * ========================================================================== */

interface NewChannelModalProps {
  snapshot: DuetWorkspaceSnapshot;
  onClose: () => void;
  onCreateGroup: (name: string) => Promise<void>;
  onCreateChannel: (payload: {
    name: string;
    icon?: string;
    description?: string;
    groupId?: string | null;
    linkedProjectId?: string | null;
    systemInstructions?: string;
  }) => Promise<void>;
}

const CHANNEL_ICONS = [
  { key: "hash", label: "General", icon: Hash },
  { key: "git-branch", label: "Repo", icon: GitBranch },
  { key: "sparkles", label: "Focus", icon: Sparkles },
  { key: "sun", label: "Brief", icon: Sun },
];

export const NewChannelModal: React.FC<NewChannelModalProps> = ({
  snapshot,
  onClose,
  onCreateGroup,
  onCreateChannel,
}) => {
  const [name, setName] = useField<string>("/api/channels", "name", "");
  const [icon, setIcon] = useField<string>("/api/channels", "icon", "hash");
  const [groupId, setGroupId] = useField<string>("/api/channels", "group", snapshot.groups[0]?.id ?? "");
  const [linkedProjectId, setLinkedProjectId] = useField<string>("/api/channels", "project", "");
  const [description, setDescription] = useField<string>("/api/channels", "about", "");
  const [systemInstructions, setSystemInstructions] = useField<string>("/api/channels", "instructions", "");
  const [newGroupName, setNewGroupName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [addingGroup, setAddingGroup] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleAddGroup = async () => {
    if (!newGroupName.trim()) return;
    setError(null);
    try {
      await onCreateGroup(newGroupName.trim());
      setNewGroupName("");
      setAddingGroup(false);
    } catch (err) {
      setError(`The group was not added. ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreateChannel({
        name: name.trim(),
        icon,
        description: description.trim() || undefined,
        groupId: groupId || null,
        linkedProjectId: linkedProjectId || null,
        systemInstructions: systemInstructions.trim() || undefined,
      });
      setName("");
      setIcon("hash");
      setGroupId(snapshot.groups[0]?.id ?? "");
      setLinkedProjectId("");
      setDescription("");
      setSystemInstructions("");
      onClose();
    } catch (err) {
      setError(`The channel was not made. ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title="New Channel"
      subtitle="Create a focused project or topic channel backed by your Chief of Staff."
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4 p-5 text-sm">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Channel Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. mobile-launch, backend-perf"
              className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
              autoFocus
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Icon
            </label>
            <div className="flex items-center gap-1.5">
              {CHANNEL_ICONS.map((opt) => {
                const Icon = opt.icon;
                const active = icon === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setIcon(opt.key)}
                    title={opt.label}
                    className="flex h-9 w-9 items-center justify-center rounded-xl border transition"
                    style={{
                      background: active ? "var(--accent-soft)" : "var(--bg-elevated)",
                      borderColor: active ? "var(--accent)" : "var(--border-subtle)",
                      color: active ? "var(--accent)" : "var(--text-muted)",
                    }}
                  >
                    <Icon className="h-4 w-4" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Sidebar Group
              </label>
              <button
                type="button"
                onClick={() => setAddingGroup((v) => !v)}
                className="text-[11px] font-medium hover:underline"
                style={{ color: "var(--accent)" }}
              >
                + New group
              </button>
            </div>
            <select
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">Ungrouped</option>
              {snapshot.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            {addingGroup && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  type="text"
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="Group name"
                  className="flex-1 rounded-lg border px-2.5 py-1 text-xs outline-none"
                  style={{
                    background: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="button"
                  onClick={handleAddGroup}
                  className="rounded-lg px-2.5 py-1 text-xs font-medium text-white"
                  style={{ background: "var(--accent)" }}
                >
                  Add
                </button>
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Linked T3 Project (optional)
            </label>
            <select
              value={linkedProjectId}
              onChange={(e) => setLinkedProjectId(e.target.value)}
              className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">None (Cross-project)</option>
              {snapshot.t3.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.computer ? `${p.computer}: ` : ""}{p.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            Description
          </label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What lives in this channel?"
            className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            Channel Instructions for Zeus (optional)
          </label>
          <textarea
            value={systemInstructions}
            onChange={(e) => setSystemInstructions(e.target.value)}
            rows={3}
            placeholder="e.g. Always launch sessions in isolated worktrees and summarize PR checks first."
            className="w-full resize-none rounded-xl border px-3 py-2 text-xs outline-none"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
        </div>

        {error && <p role="alert" className="text-xs" style={{ color: "var(--err)" }}>{error}</p>}
        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border px-4 py-2 text-xs font-medium"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Create Channel
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

const BarkPushSection: React.FC<{
  webPushEnabled: boolean;
  onDisableWeb: () => Promise<void>;
}> = ({ webPushEnabled, onDisableWeb }) => {
  const [setup, setSetup] = useState<BarkPushSetup | null>(null);
  const [oneTime, setOneTime] = useState<{ aesKey?: string; serverUrl?: string; addServerUrl?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [confirmAction, setConfirmAction] = useState<"unlink" | "replace" | "clearWeb" | null>(null);
  const [copiedKey, copyKey] = useCopy();
  const [copiedUrl, copyUrl] = useCopy();

  const refreshStatus = async () => {
    setError("");
    setBusy("Checking Bark status...");
    try {
      const next = await api.barkSetup();
      setSetup(next);
      if (next.paired) {
        setOneTime(null);
        setNote("Bark is connected.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const startSetup = async (rotate: boolean) => {
    setError("");
    setNote("");
    setConfirmAction(null);
    setBusy(rotate ? "Making new setup keys..." : "Creating Bark setup...");
    try {
      const next = await api.barkCreateSetup(rotate);
      const { aesKey, pairToken: _pairToken, serverUrl, addServerUrl, ...status } = next;
      setSetup(status);
      if (next.aesKey || next.serverUrl || next.addServerUrl) {
        setOneTime({ aesKey, serverUrl, addServerUrl });
        setNote("Copy the encryption key into Bark first, then tap Add Server in Bark.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    if (busy) return;
    setError("");
    setNote("");
    setBusy(enabled ? "Turning Bark alerts on..." : "Turning Bark alerts off...");
    try {
      const next = await api.barkSetEnabled(enabled);
      setSetup(next);
      setNote(enabled ? "Bark alerts are on." : "Bark alerts are paused. Your setup is kept.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const disableWebAlerts = async () => {
    setError("");
    setNote("");
    setBusy("Turning off Home Screen / web alerts...");
    try {
      await onDisableWeb();
      setConfirmAction(null);
      setNote("Home Screen / web alerts are turned off. Bark alerts stay on.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    api.barkSetup().then((next) => {
      if (live) setSetup(next);
    }).catch((e) => {
      if (live) setError(e instanceof Error ? e.message : String(e));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, []);

  const sendTest = async () => {
    if (busy) return;
    setError("");
    setNote("");
    setBusy("Sending test alert...");
    try {
      const res = await api.barkTest();
      setSetup((prev) => (prev ? { ...prev, paired: res.paired, enabled: res.enabled, last: res.last } : prev));
      setNote("Apple accepted the test alert. Check your iPhone. If Bark says Decryption Failed, tap Replace key and repeat both setup steps.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      api.barkSetup().then(setSetup).catch(() => {});
    } finally {
      setBusy("");
    }
  };

  const unlink = async () => {
    setError("");
    setNote("");
    setBusy("Removing Bark setup...");
    try {
      await api.barkUnlink();
      setSetup((prev) => ({
        configured: false,
        paired: false,
        enabled: false,
        isHttps: prev?.isHttps,
        webPushDeviceCount: prev?.webPushDeviceCount,
      }));
      setOneTime(null);
      setConfirmAction(null);
      setNote("Bark removed. Its pairing address and encryption key were erased.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const paired = Boolean(setup?.paired);
  const active = Boolean(setup?.paired && setup?.enabled);
  const webDevices = webPushEnabled ? setup?.webPushDeviceCount ?? 0 : 0;
  const statusColor = active ? "var(--ok)" : setup?.configured ? "var(--warn, #d97706)" : "var(--text-muted)";
  const statusText = loading
    ? "Checking..."
    : active
      ? `On${setup?.deviceType ? ` (${setup.deviceType === "watchos" ? "Apple Watch" : "iPhone"})` : ""}`
      : paired
        ? "Paused (off)"
        : setup?.configured
          ? "Waiting for Bark app"
          : "Off";

  return (
    <div
      className="space-y-3 rounded-xl border p-4"
      style={{ borderColor: "var(--border-subtle)" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <ShieldCheck className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          <span>iPhone Alerts (Bark)</span>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
          <span className="h-2 w-2 rounded-full" style={{ background: statusColor }} />
          <span>{statusText}</span>
        </div>
      </div>

      <p className="text-xs" style={{ color: "var(--text-muted)" }}>
        Send Zeus lock-screen alerts to the free Bark app on your iPhone. Alerts are encrypted on this computer before
        they go to Apple, so Apple cannot read your message text. Each alert includes a link to the Zeus iPhone app.
      </p>

      {error && (
        <p role="alert" className="text-xs" style={{ color: "var(--err)" }}>
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="text-xs" style={{ color: "var(--ok)" }}>
          {note}
        </p>
      )}
      {busy && (
        <p className="flex items-center gap-1.5 text-xs" style={{ color: "var(--text-muted)" }}>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {busy}
        </p>
      )}

      {!loading && !setup?.configured && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void startSetup(false)}
            className="flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium disabled:opacity-50"
            style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
          >
            <Bell className="h-3.5 w-3.5" />
            Set up Bark alerts
          </button>
        </div>
      )}

      {setup?.configured && (
        <div className="space-y-3 text-xs">
          {paired && (
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2" style={{ borderColor: "var(--border-subtle)", background: "var(--bg-subtle)" }}>
              <span className="font-medium">Send alerts to this iPhone via Bark</span>
              <input
                type="checkbox"
                checked={active}
                disabled={!!busy}
                onChange={(e) => void toggleEnabled(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>
          )}

          {active && webDevices > 0 && (
            <div className="space-y-2 rounded-lg border px-3 py-2.5 text-[11px]" style={{ borderColor: "var(--warn, #d97706)", color: "var(--text-secondary)" }}>
              <p>
                Home Screen / web alerts are also turned on ({webDevices} {webDevices === 1 ? "device" : "devices"}).
                While both are on, you may receive two copies of each alert. You can turn off Home Screen / web alerts below without
                turning off Bark.
              </p>
              <button
                type="button"
                disabled={!!busy}
                onClick={() => setConfirmAction("clearWeb")}
                className="rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{ borderColor: "var(--border-strong)", background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                Turn off Home Screen / web alerts
              </button>
            </div>
          )}

          {setup.isHttps === false && (
            <p className="rounded-lg border px-2.5 py-2 text-[11px]" style={{ borderColor: "var(--warn, #d97706)", color: "var(--text-secondary)" }}>
              This address is HTTP. On iPhone, open Zeus over your private HTTPS address (Tailscale) before pairing Bark.
            </p>
          )}

          {oneTime && (
            <div className="space-y-2.5 rounded-lg border p-3" style={{ borderColor: "var(--accent)", background: "var(--bg-subtle)" }}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">One-time setup (shown once)</span>
                <button
                  type="button"
                  onClick={() => setOneTime(null)}
                  className="text-[11px] underline"
                  style={{ color: "var(--text-muted)" }}
                >
                  Hide keys
                </button>
              </div>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                For safety, this encryption key and pairing link will not be shown again after you leave this screen.
              </p>

              {oneTime.aesKey && (
                <div className="space-y-1.5 rounded-lg border p-2.5" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
                  <div className="font-medium">1. Copy this encryption key into Bark</div>
                  <div className="flex items-center gap-2">
                    <code
                      className="font-mono-duet flex-1 select-all break-all rounded-md border px-2 py-1.5 text-[11px]"
                      style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
                    >
                      {oneTime.aesKey}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyKey(oneTime.aesKey!)}
                      className="shrink-0 rounded-xl border px-3 py-1.5 text-xs font-medium"
                      style={{ borderColor: "var(--border-strong)", background: "var(--bg-surface)" }}
                    >
                      {copiedKey || "Copy key"}
                    </button>
                  </div>
                  <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    In Bark: tap <strong>Settings</strong> &gt; <strong>Push Encryption</strong> &gt; Algorithm: <strong>AES256</strong>,
                    Mode: <strong>CBC</strong>, Padding: <strong>pkcs7</strong>, paste the key, then tap <strong>Done</strong>.
                    (No IV is needed — Zeus creates a fresh random IV for every alert.)
                  </p>
                </div>
              )}

              {(oneTime.addServerUrl || oneTime.serverUrl) && (
                <div className="space-y-1.5 rounded-lg border p-2.5" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
                  <div className="font-medium">2. Connect Zeus in the Bark app</div>
                  <div className="flex flex-wrap items-center gap-2">
                    {oneTime.addServerUrl && (
                      <a
                        href={oneTime.addServerUrl}
                        className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium"
                        style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        Add Server in Bark (1 tap)
                      </a>
                    )}
                    {oneTime.serverUrl && (
                      <button
                        type="button"
                        onClick={() => void copyUrl(oneTime.serverUrl!)}
                        className="rounded-xl border px-3 py-2 text-xs font-medium"
                        style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
                      >
                        {copiedUrl || "Copy server address"}
                      </button>
                    )}
                  </div>
                  <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    After Bark saves the server, come back here and tap <strong>Check status</strong>, then <strong>Send test alert</strong>.
                  </p>
                </div>
              )}
            </div>
          )}

          {!oneTime && (
            <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              Encryption key saved{setup.aesKeyHint ? ` (${setup.aesKeyHint})` : ""} — hidden for safety.
              {!paired ? " Bark has not connected yet. If you closed this screen before copying the key, tap Replace key below." : ""}
            </p>
          )}

          {setup.last && (
            <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              Last alert ({setup.last.test ? "test" : setup.last.kind}):{" "}
              {setup.last.error
                ? `failed (${setup.last.error})`
                : setup.last.skipped
                  ? `skipped (${setup.last.skipped})`
                  : setup.last.accepted
                    ? `accepted by Apple at ${new Date(setup.last.accepted).toLocaleString()}`
                    : "queued"}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!!busy || !active}
              onClick={() => void sendTest()}
              className="flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              style={{ borderColor: "var(--border-strong)", background: "var(--bg-surface)" }}
            >
              <Check className="h-3.5 w-3.5" />
              Send test alert
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void refreshStatus()}
              className="flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Check status
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => (paired ? setConfirmAction("replace") : void startSetup(true))}
              className="flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
            >
              <Link2 className="h-3.5 w-3.5" />
              Replace key
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => setConfirmAction("unlink")}
              className="flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              style={{ borderColor: "var(--err)", color: "var(--err)", background: "var(--err-soft)" }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove Bark
            </button>
          </div>

          {confirmAction === "clearWeb" && (
            <AskFirst
              label="Turn off Home Screen / web alerts?"
              ask="This pauses browser and Home Screen alerts on all devices. You can turn them back on above."
              yes="Turn off web alerts"
              doing="Turning off..."
              keep="Keep both"
              onYes={disableWebAlerts}
              onKeep={() => setConfirmAction(null)}
            />
          )}

          {confirmAction === "replace" && (
            <AskFirst
              label="Replace Bark key?"
              ask="Bark alerts will pause until you paste the new key and add the new server link in the Bark app."
              yes="Replace key"
              doing="Making new key..."
              keep="Keep current"
              onYes={() => startSetup(true)}
              onKeep={() => setConfirmAction(null)}
            />
          )}

          {confirmAction === "unlink" && (
            <AskFirst
              label="Remove Bark alerts?"
              ask="This erases the pairing link and encryption key and stops sending alerts through Bark until you set it up again."
              yes="Remove Bark"
              doing="Removing..."
              keep="Keep Bark"
              onYes={unlink}
              onKeep={() => setConfirmAction(null)}
            />
          )}
        </div>
      )}
    </div>
  );
};

/* ============================================================================
 * 3. Settings & Rules Modal
 * ========================================================================== */

interface SettingsModalProps {
  snapshot: DuetWorkspaceSnapshot;
  initialTab: SettingsTab;
  themePreference: ThemePreference;
  onChangeTheme: (pref: ThemePreference) => void;
  onClose: () => void;
  onConnectLocal: () => Promise<void>;
  onConnectRemote: (origin: string, pairingCode: string) => Promise<void>;
  onDisconnect: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  onUpdateSettings: (patch: Partial<DuetSettings>) => Promise<void>;
  onSetCoordinatorModel: (providerInstanceId: string, model: string) => Promise<void>;
  onBindCoordinatorThread: (threadId: string | null) => Promise<void>;
  onAddRule: (rule: Omit<StandingRule, "id" | "createdAt">) => Promise<void>;
  onUpdateRule: (id: string, patch: Partial<StandingRule>) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onAddMemory: (category: "preference" | "project" | "workflow" | "fact", content: string) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onRunMorningBrief: () => Promise<void>;
  onRunEndOfDayWrapUp: () => Promise<void>;
  onRunCheckIn: () => Promise<void>;
  onLogout?: () => Promise<void>;
  onCreatePairing?: () => Promise<PairingPayload>;
  onRotateToken?: () => Promise<string>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  snapshot,
  initialTab,
  themePreference,
  onChangeTheme,
  onClose,
  onConnectLocal,
  onConnectRemote,
  onDisconnect,
  onSyncNow,
  onUpdateSettings,
  onSetCoordinatorModel,
  onBindCoordinatorThread,
  onAddRule,
  onUpdateRule,
  onDeleteRule,
  onAddMemory,
  onDeleteMemory,
  onRunMorningBrief,
  onRunEndOfDayWrapUp,
  onRunCheckIn,
  onLogout,
  onCreatePairing,
  onRotateToken,
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rotatedToken, setRotatedToken] = useState<string | null>(null);
  /** What is being asked about before it is done: a rule or memory by its id, or the access token. */
  const [asking, setAsking] = useState<string | null>(null);
  const [pairing, setPairing] = useState<PairingPayload | null>(null);

  // Remote connection form
  const [remoteOrigin, setRemoteOrigin] = useState("");
  const [pairingCode, setPairingCode] = useState("");

  // Coordinator model selection
  const [brainProvider, setBrainProvider] = useState(
    snapshot.coordinator.providerInstanceId || snapshot.t3.capabilities[0]?.instanceId || "",
  );
  const [brainModel, setBrainModel] = useState(
    snapshot.coordinator.model || snapshot.t3.capabilities[0]?.models[0]?.slug || "",
  );
  const [bindThreadId, setBindThreadId] = useState(snapshot.coordinator.threadId || "");

  // New rule form
  const [ruleName, setRuleName] = useField<string>("/api/rules", "name", "");
  const [ruleDesc, setRuleDesc] = useField<string>("/api/rules", "note", "");
  const [ruleActionType, setRuleActionType] = useField<StandingRule["actionType"]>("/api/rules", "action", "launch_session");
  const [rulePattern, setRulePattern] = useField<string>("/api/rules", "words", "");
  const [ruleMode, setRuleMode] = useField<"auto_allow" | "always_ask">("/api/rules", "mode", "auto_allow");

  // New memory form
  const [memCategory, setMemCategory] = useField<"preference" | "project" | "workflow" | "fact">("/api/memories", "kind", "preference");
  const [memContent, setMemContent] = useField<string>("/api/memories", "text", "");

  const selectedBrainCap = snapshot.t3.capabilities.find((c) => c.instanceId === brainProvider);

  useEffect(() => {
    if (selectedBrainCap && !selectedBrainCap.models.some((m) => m.slug === brainModel)) {
      setBrainModel(selectedBrainCap.models[0]?.slug ?? "");
    }
  }, [brainProvider, selectedBrainCap, brainModel]);

  const [pushSetup, setPushSetup] = useState<PushSetup | null>(null);
  const [pushError, setPushError] = useState("");
  const [pushBusy, setPushBusy] = useState("");
  const [pushAttempt, setPushAttempt] = useState(0);
  const permission = typeof Notification === "undefined" ? "unavailable" : Notification.permission;
  const devicePush = permission === "granted" && !!pushSetup?.status.registered;
  useEffect(() => {
    if (tab !== "proactive") return;
    let live = true;
    setPushSetup(null);
    setPushError("");
    setPushBusy("Checking device...");
    preparePush().then(setup => {
      if (live) setPushSetup(setup);
    }).catch(e => {
      if (live) setPushError(e.message);
    }).finally(() => { if (live) setPushBusy(""); });
    return () => { live = false; };
  }, [tab, pushAttempt]);

  const changePush = async (enable: boolean, test = false) => {
    if (!pushSetup || pushBusy) return;
    setPushError("");
    setPushBusy(test ? "Sending test..." : enable ? "Registering device..." : "Removing device...");
    try {
      if (test && pushSetup.sub) {
        pushSetup.status = await pushStatus(pushSetup.sub, true);
        setPushSetup({ ...pushSetup });
        setPushBusy("Waiting for device confirmation...");
        for (let i = 0; i < 8 && !pushSetup.status.last?.displayed; i++) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          pushSetup.status = await pushStatus(pushSetup.sub);
        }
      } else {
        await configurePush(enable, pushSetup);
      }
      setPushSetup({ ...pushSetup });
    } catch (e) {
      setPushError(e instanceof Error ? e.message : String(e));
    } finally { setPushBusy(""); }
  };
  const lastPush = pushSetup?.status.last;
  const [copied, copy] = useCopy();
  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: "connection", label: "Connection", icon: Wifi },
    { id: "usage", label: "Usage", icon: Gauge },
    { id: "calendar", label: "Calendar", icon: CalendarClock },
    { id: "brain", label: "Zeus's model", icon: Cpu },
    { id: "rules", label: "Rules", icon: ShieldCheck },
    { id: "proactive", label: "Alerts & briefs", icon: Bell },
    { id: "memory", label: "What Zeus knows", icon: Brain },
  ];

  return (
    <ModalShell
      title="Zeus Workspace Settings"
      subtitle="Attach to T3 Code, manage workspace security, configure your Chief of Staff brain, and set standing rules."
      maxWidthClass="max-w-3xl"
      onClose={onClose}
    >
      <div className="flex min-h-[460px] flex-col sm:flex-row">
        {/* Left Tabs */}
        <div
          className="flex shrink-0 gap-1 overflow-x-auto border-b p-3 sm:w-48 sm:flex-col sm:border-b-0 sm:border-r"
          style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => { setTab(item.id); setErr(null); setAsking(null); }}
                className="flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-xs font-medium transition"
                style={{
                  background: active ? "var(--bg-surface)" : "transparent",
                  color: active ? "var(--text-primary)" : "var(--text-muted)",
                  boxShadow: active ? "0 1px 2px rgba(0,0,0,0.05)" : "none",
                }}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Right Panel */}
        <div className="flex-1 space-y-5 p-5 text-sm">
          {err && (
            <div
              role="alert"
              ref={intoView}
              className="rounded-xl border px-3 py-2 text-xs"
              style={{
                background: "var(--err-soft)",
                borderColor: "var(--err)",
                color: "var(--err)",
              }}
            >
              {err}
            </div>
          )}

          {tab === "usage" && <UsagePanel />}
          {tab === "calendar" && <CalendarPanel httpsUrl={snapshot.httpsUrl} />}

          {/* TAB 1: T3 CONNECTION */}
          {tab === "connection" && (
            <div className="space-y-5">
              <div
                className="rounded-xl border p-4"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ background: snapshot.connected ? "var(--ok)" : "var(--err)" }}
                      />
                      {snapshot.connected
                        ? `Connected to ${snapshot.connection?.environmentName || "your computer"}`
                        : "Not connected to T3 Code"}
                    </div>
                    {snapshot.connection && (
                      <div className="mt-1 space-y-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                        <div>
                          Origin: <code>{snapshot.connection.origin}</code> ({snapshot.connection.mode})
                        </div>
                        {snapshot.connection.serverVersion && (
                          <div>Server version: {snapshot.connection.serverVersion}</div>
                        )}
                      </div>
                    )}
                    {snapshot.connectionError && (
                      <div className="mt-1 text-xs" style={{ color: "var(--err)" }}>
                        {snapshot.connectionError}
                      </div>
                    )}
                  </div>
                  <div data-connection-actions className="flex max-w-full flex-wrap items-center gap-2">
                    <button
                      onClick={() => runAction("local", onConnectLocal)}
                      disabled={busy !== null}
                      className="flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium disabled:opacity-50"
                      style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
                    >
                      {busy === "local" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Wifi className="h-3.5 w-3.5" />
                      )}
                      Connect to this computer
                    </button>
                    {snapshot.connected && (
                      <>
                        <button
                          onClick={() => runAction("sync", onSyncNow)}
                          disabled={busy !== null}
                          className="flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-medium"
                          style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${busy === "sync" ? "animate-spin" : ""}`} />
                          Sync
                        </button>
                        <button
                          onClick={() => runAction("disconnect", onDisconnect)}
                          disabled={busy !== null}
                          className="flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-medium"
                          style={{ borderColor: "var(--border-subtle)", color: "var(--err)" }}
                        >
                          <Unplug className="h-3.5 w-3.5" />
                          Disconnect
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {snapshot.approvals && <ApprovalsPanel status={snapshot.approvals} />}

              {/* Appearance: System / Light / Dark */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div>
                  <div className="text-xs font-semibold">Appearance</div>
                  <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    Follows your iPhone or system Night Mode automatically when set to System.
                  </div>
                </div>
                <AppearanceControl value={themePreference} onChange={onChangeTheme} />
              </div>

              {/* Profile Initials Badge */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div>
                  <div className="text-xs font-semibold">Profile Badge Initials</div>
                  <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    Shown in the top-right glass pill (e.g. JT, AB, ME).
                  </div>
                </div>
                <input
                  type="text"
                  maxLength={2}
                  defaultValue={snapshot.settings.userInitials || "ME"}
                  onBlur={(e) => {
                    const val = e.target.value.trim().toUpperCase().slice(0, 2) || "ME";
                    if (val !== (snapshot.settings.userInitials || "ME")) {
                      void runAction("initials", () => onUpdateSettings({ userInitials: val }));
                    }
                  }}
                  className="w-16 rounded-xl border px-3 py-1.5 text-center text-xs font-semibold uppercase outline-none"
                  style={{
                    background: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              {/* Remote Connect */}
              <div
                className="rounded-xl border p-4"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Globe className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  Attach to Remote T3 Code Server (Tailscale / Relay)
                </div>
                <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                  Run <code>t3 auth pairing create --ttl 5m</code> on the remote machine and paste its origin URL and pairing code below.
                </p>
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={remoteOrigin}
                    onChange={(e) => setRemoteOrigin(e.target.value)}
                    placeholder="https://my-host.t3coderelay.com"
                    className="rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <input
                    type="text"
                    value={pairingCode}
                    onChange={(e) => setPairingCode(e.target.value)}
                    placeholder="Pairing code"
                    className="rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <button
                  onClick={() =>
                    runAction("remote", async () => {
                      await onConnectRemote(remoteOrigin.trim(), pairingCode.trim());
                      setPairingCode("");
                    })
                  }
                  disabled={busy !== null || !remoteOrigin.trim() || !pairingCode.trim()}
                  className="mt-3 flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                  style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                >
                  {busy === "remote" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
                  Pair Remote Server
                </button>
              </div>

              {/* Linked Environments */}
              {snapshot.t3.linkedEnvironments.length > 0 && (
                <div>
                  <div className="mb-2 text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                    Linked T3 Environments ({snapshot.t3.linkedEnvironments.length})
                  </div>
                  <div className="space-y-1.5">
                    {snapshot.t3.linkedEnvironments.map((env) => (
                      <div
                        key={env.environmentId}
                        className="flex items-center justify-between rounded-xl border px-3 py-2 text-xs"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        <div className="font-medium">{env.label}</div>
                        <span
                          className="rounded-full px-2 py-0.5 text-[11px]"
                          style={{
                            background: env.problem ? "var(--err-soft)" : "var(--ok-soft)",
                            color: env.problem ? "var(--err)" : "var(--ok)",
                          }}
                        >
                          {env.problem || "Reachable"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {/* Workspace Security */}
              {(onLogout || onRotateToken || onCreatePairing) && (
                <div
                  className="space-y-3 rounded-xl border p-4"
                  style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <ShieldCheck className="h-4 w-4" style={{ color: "var(--accent)" }} />
                    Workspace Security &amp; Phone Pairing
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                    Protected by an <code className="font-mono-duet">HttpOnly</code> SameSite=Strict session
                    cookie, strict Origin/Host guards, and brute-force rate limiting. Pair a phone with a
                    single-use 5-minute QR code or short code — no need to copy long tokens.
                  </p>
                  {pairing && (
                    <div
                      className="flex flex-col items-center gap-3 rounded-2xl border p-4 text-center sm:flex-row sm:text-left"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--accent)" }}
                    >
                      <img
                        src={pairing.qrDataUrl}
                        alt="Scan to pair phone"
                        className="h-36 w-36 shrink-0 rounded-xl border p-1"
                        style={{ borderColor: "var(--border-subtle)", background: "#FFFFFF" }}
                      />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="text-xs font-semibold" style={{ color: "var(--accent)" }}>
                          Scan with your phone camera (single-use, 5 min)
                        </div>
                        <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                          Or open Zeus on your phone and enter this one-time code:
                        </div>
                        <div className="flex items-center justify-center gap-2 sm:justify-start">
                          <code
                            className="font-mono-duet rounded-lg border px-2.5 py-1 text-base font-bold tracking-widest"
                            style={{
                              background: "var(--bg-canvas)",
                              borderColor: "var(--border-strong)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {pairing.code}
                          </code>
                          <button
                            type="button"
                            onClick={() => void copy(pairing.code)}
                            className="rounded-lg border px-2 py-1 text-[11px] font-medium"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            {copied || "Copy"}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                  {rotatedToken && (
                    <div
                      className="rounded-xl border p-3 text-xs"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--accent)" }}
                    >
                      <div className="font-semibold" style={{ color: "var(--accent)" }}>
                        New Workspace Access Token (save this now):
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <code className="font-mono-duet break-all text-[11px]">{rotatedToken}</code>
                        <button
                          type="button"
                          onClick={() => void copy(rotatedToken)}
                          className="shrink-0 rounded-lg border px-2 py-1 text-[11px] font-medium"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          {copied || "Copy"}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    {onCreatePairing && (
                      <button
                        type="button"
                        onClick={() =>
                          runAction("pair-phone", async () => {
                            const grant = await onCreatePairing();
                            setPairing(grant);
                          })
                        }
                        disabled={busy !== null}
                        className="flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                        style={{ background: "var(--accent)" }}
                      >
                        {busy === "pair-phone" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <QrCode className="h-3.5 w-3.5" />
                        )}
                        {pairing ? "New Pairing QR" : "Pair Phone (QR Code)"}
                      </button>
                    )}
                    {onRotateToken && (
                      <button
                        type="button"
                        onClick={() => setAsking("rotate-token")}
                        disabled={busy !== null}
                        className="flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                        style={{
                          borderColor: "var(--border-strong)",
                          background: "var(--bg-surface)",
                          color: "var(--text-primary)",
                        }}
                      >
                        Rotate Access Token &amp; Revoke Other Devices
                      </button>
                    )}
                    {onLogout && (
                      <button
                        type="button"
                        onClick={() => runAction("logout", onLogout)}
                        disabled={busy !== null}
                        className="rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                        style={{
                          borderColor: "var(--err)",
                          color: "var(--err)",
                          background: "var(--err-soft)",
                        }}
                      >
                        Lock Workspace
                      </button>
                    )}
                  </div>
                  {asking === "rotate-token" && onRotateToken && (
                    <AskFirst label="Rotate the access token?" yes="Rotate" doing="Rotating…" keep="Leave it"
                      ask="This signs out every other device and turns off phone alerts. They then need pairing again, and alerts need turning on again under Alerts & briefs. The old token stops working."
                      onYes={async () => {
                        const next = await onRotateToken();
                        setPairing(null);
                        setRotatedToken(next);
                      }} onKeep={() => setAsking(null)} />
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: ZEUS BRAIN */}
          {tab === "brain" && (
            <div className="space-y-5">
              <div
                className="rounded-xl border p-4"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
              >
                <div className="text-xs font-semibold">Dedicated T3 Coordinator Thread</div>
                <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                  Zeus runs its Master Chief of Staff brain inside a live T3 Code thread, inheriting all of T3 Code&apos;s native MCP orchestration tools across every provider configured in your T3 Code instance.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className="rounded-lg border px-2.5 py-1 font-medium"
                    style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                  >
                    Thread: {snapshot.coordinator.title || "Auto-created on first message"}
                  </span>
                  {[
                    ["Chat model", snapshot.coordinator.model],
                    ["Voice model", snapshot.voiceCoordinator?.model],
                  ].map(([label, model]) => (
                    <span
                      key={label}
                      className="min-w-0 break-all rounded-lg px-2.5 py-1 font-medium"
                      style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      {label}: {model || "Not yet selected"}
                    </span>
                  ))}
                </div>
              </div>

              {/* Switch Model */}
              <div className="space-y-3 rounded-xl border p-4" style={{ borderColor: "var(--border-subtle)" }}>
                <div className="text-xs font-semibold">Chat provider & model</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <select
                    aria-label="Chat provider"
                    value={brainProvider}
                    onChange={(e) => setBrainProvider(e.target.value)}
                    className="min-h-[44px] min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {snapshot.t3.capabilities.map((cap) => (
                      <option key={cap.instanceId} value={cap.instanceId}>
                        {cap.label || cap.provider} ({cap.provider})
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Chat model"
                    value={brainModel}
                    onChange={(e) => setBrainModel(e.target.value)}
                    className="min-h-[44px] min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {selectedBrainCap?.models.map((m) => (
                      <option key={m.slug} value={m.slug}>
                        {m.name || m.slug}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  onClick={() =>
                    runAction("brain-model", () => onSetCoordinatorModel(brainProvider, brainModel))
                  }
                  disabled={busy !== null || !brainProvider || !brainModel}
                  className="flex min-h-[44px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50"
                  style={{ background: "var(--accent)" }}
                >
                  {busy === "brain-model" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  Apply chat model
                </button>
              </div>

              {/* Bind existing thread */}
              <div className="space-y-3 rounded-xl border p-4" style={{ borderColor: "var(--border-subtle)" }}>
                <div className="text-xs font-semibold">Bind to Specific T3 Thread</div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={bindThreadId}
                    onChange={(e) => setBindThreadId(e.target.value)}
                    className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="">Auto-create fresh &ldquo;Zeus Chief of Staff&rdquo; thread</option>
                    {snapshot.t3.threads.filter((t) => isHere(t.threadId)).map((t) => (
                      <option key={t.threadId} value={t.threadId}>
                        {t.title} {t.projectTitle ? `(${t.projectTitle})` : ""}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() =>
                      runAction("bind-thread", () => onBindCoordinatorThread(bindThreadId || null))
                    }
                    disabled={busy !== null}
                    className="rounded-xl border px-3 py-2 text-xs font-medium"
                    style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                  >
                    Bind
                  </button>
                </div>
              </div>

              {/* Neural Voice & Conversation Settings */}
              <div className="space-y-3 rounded-xl border p-4" style={{ borderColor: "var(--border-subtle)" }}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Volume2 className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    Zeus Neural Voice
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      sharedVoicePlayer.unlock();
                      void sharedVoicePlayer.speak(
                        "Hey! I'm Zeus. Tap the waveform button anytime and we can talk hands-free.",
                        {
                          voiceId: snapshot.settings.voiceId || DEFAULT_VOICE_ID,
                          rate: snapshot.settings.voiceRate ?? 1.04,
                        },
                      );
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition hover:opacity-85"
                    style={{ borderColor: "var(--border-strong)", color: "var(--accent)" }}
                  >
                    <Volume2 className="h-3 w-3" />
                    Preview Voice
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                  Used in Live Voice Mode (waveform button) and when tapping <strong>Listen</strong> on any reply.
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <select
                    value={snapshot.settings.voiceId || DEFAULT_VOICE_ID}
                    onChange={(e) => {
                      const voiceId = e.target.value;
                      sharedVoicePlayer.stop();
                      runAction("voice-id", () => onUpdateSettings({ voiceId }));
                    }}
                    className="rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {VOICE_OPTIONS.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.accent} — {v.style})
                      </option>
                    ))}
                  </select>
                  <select
                    value={String(snapshot.settings.voiceRate ?? 1.04)}
                    onChange={(e) =>
                      runAction("voice-rate", () => onUpdateSettings({ voiceRate: Number(e.target.value) }))
                    }
                    className="rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="0.92">Speaking Speed: Relaxed (0.9×)</option>
                    <option value="1.04">Speaking Speed: Natural (1.0×)</option>
                    <option value="1.18">Speaking Speed: Brisk (1.2×)</option>
                  </select>
                </div>
                <label className="flex cursor-pointer items-center justify-between pt-1 text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>
                    Hands-free auto-listen after Zeus finishes speaking
                  </span>
                  <input
                    type="checkbox"
                    checked={snapshot.settings.voiceAutoListen ?? true}
                    onChange={(e) =>
                      runAction("voice-auto", () =>
                        onUpdateSettings({ voiceAutoListen: e.target.checked }),
                      )
                    }
                  />
                </label>
              </div>
            </div>
          )}

          {/* TAB 3: STANDING RULES */}
          {tab === "rules" && (
            <div className="space-y-4">
              {/* Existing rules */}
              <div className="space-y-2">
                {snapshot.rules.map((rule) => (
                  <div
                    key={rule.id}
                    className="flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 text-xs font-semibold [overflow-wrap:anywhere]">{rule.name}</span>
                        <span
                          className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                          style={{
                            background: rule.mode === "auto_allow" ? "var(--ok-soft)" : "var(--warn-soft)",
                            color: rule.mode === "auto_allow" ? "var(--ok)" : "var(--warn)",
                          }}
                        >
                          {rule.mode === "auto_allow" ? "Auto-allow" : "Always ask"}
                        </span>
                        <span
                          className="rounded-md px-1.5 py-0.5 text-[10px]"
                          style={{ background: "var(--bg-subtle)", color: "var(--text-muted)" }}
                        >
                          {rule.actionType}
                        </span>
                        {rule.matchPattern && (
                          <code className="min-w-0 text-[10px] [overflow-wrap:anywhere]" style={{ color: "var(--text-muted)" }}>
                            *{rule.matchPattern}*
                          </code>
                        )}
                      </div>
                      {rule.description && (
                        <p className="mt-1 text-xs [overflow-wrap:anywhere]" style={{ color: "var(--text-muted)" }}>
                          {rule.description}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(e) =>
                          runAction(`rule-${rule.id}`, () =>
                            onUpdateRule(rule.id, { enabled: e.target.checked }),
                          )
                        }
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      <button
                        onClick={() => setAsking(rule.id)}
                        aria-label={`Delete rule: ${rule.name}`}
                        className="rounded p-1 transition hover:opacity-75"
                        style={{ color: "var(--text-muted)" }}
                        title="Delete rule"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {asking === rule.id && <AskFirst label={`Delete rule: ${rule.name}?`} ask="Delete this rule?" onYes={() => onDeleteRule(rule.id)} onKeep={() => setAsking(null)} />}
                  </div>
                ))}
              </div>

              {/* Add Rule */}
              <div
                className="space-y-2.5 rounded-xl border p-3.5"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
              >
                <div className="text-xs font-semibold">Add a rule</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="Rule name (e.g. Auto-launch worktree tests)"
                    className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <input
                    type="text"
                    value={rulePattern}
                    onChange={(e) => setRulePattern(e.target.value)}
                    placeholder="Match substring (optional, e.g. staging)"
                    className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <select
                    value={ruleActionType}
                    onChange={(e) => {
                      setRuleActionType(e.target.value as DuetApprovalAction["type"] | "any");
                      // Nothing is allowed by a rule for just any action.
                      if (e.target.value === "any") setRuleMode("always_ask");
                    }}
                    className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="launch_session">Launch Session</option>
                    <option value="send_message">Send Message to Session</option>
                    <option value="interrupt_session">Interrupt Session</option>
                    <option value="schedule_task">Schedule Task</option>
                    <option value="any">Any Action</option>
                  </select>
                  <select
                    value={ruleMode}
                    onChange={(e) => setRuleMode(e.target.value as "auto_allow" | "always_ask")}
                    className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="auto_allow" disabled={ruleActionType === "any"}>Auto-Allow{ruleActionType === "any" ? " (pick one action)" : ""}</option>
                    <option value="always_ask">Always Ask First</option>
                  </select>
                </div>
                <input
                  type="text"
                  value={ruleDesc}
                  onChange={(e) => setRuleDesc(e.target.value)}
                  placeholder="Short rationale or note (optional)"
                  className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  onClick={() =>
                    runAction("add-rule", async () => {
                      if (!ruleName.trim()) return;
                      await onAddRule({
                        name: ruleName.trim(),
                        description: ruleDesc.trim() || `${ruleMode === "auto_allow" ? "Runs without asking" : "Always asks first"}: ${ruleActionType === "any" ? "any action" : ruleActionType.replace(/_/g, " ")}`,
                        actionType: ruleActionType,
                        matchPattern: rulePattern.trim() || undefined,
                        mode: ruleMode,
                        enabled: true,
                      });
                      setRuleName(unless(ruleName, ""));
                      setRuleDesc(unless(ruleDesc, ""));
                      setRulePattern(unless(rulePattern, ""));
                    })
                  }
                  disabled={busy !== null || !ruleName.trim()}
                  className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  style={{ background: "var(--accent)" }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Save Rule
                </button>
              </div>
            </div>
          )}

          {/* TAB 4: PROACTIVE & MORNING BRIEF */}
          {tab === "proactive" && (
            <div className="space-y-4">
              <ProactiveControlsPanel
                summary={snapshot.proactive}
                defaultExpanded={false}
                heading="Background reviews (How I work)"
              />

              <div
                className="space-y-3 rounded-xl border p-4"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold">Daily Morning Brief</div>
                    <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      Summarizes active T3 sessions, overnight completions, pending questions, and Make updates.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={snapshot.settings.morningBriefEnabled}
                    onChange={(e) =>
                      runAction("mb-en", () =>
                        onUpdateSettings({ morningBriefEnabled: e.target.checked }),
                      )
                    }
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <span style={{ color: "var(--text-muted)" }}>Time:</span>
                    <input
                      type="time"
                      value={snapshot.settings.morningBriefTime}
                      onChange={(e) =>
                        runAction("mb-time", () =>
                          onUpdateSettings({ morningBriefTime: e.target.value }),
                        )
                      }
                      className="rounded-lg border px-2 py-1 text-xs outline-none"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </div>
                  <button
                    onClick={() => runAction("mb-now", onRunMorningBrief)}
                    disabled={busy !== null || !snapshot.connected}
                    className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    style={{ background: "var(--accent)" }}
                  >
                    <Sun className="h-3.5 w-3.5" />
                    Run Morning Brief Now
                  </button>
                </div>
              </div>

              <div
                className="space-y-3 rounded-xl border p-4"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold">Evening summary</div>
                    <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      Synthesizes what shipped today, what&apos;s still running overnight, and tomorrow&apos;s highest-leverage first move.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(snapshot.settings.eodWrapEnabled)}
                    onChange={(e) =>
                      runAction("eod-en", () =>
                        onUpdateSettings({ eodWrapEnabled: e.target.checked }),
                      )
                    }
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <span style={{ color: "var(--text-muted)" }}>Time:</span>
                    <input
                      type="time"
                      value={snapshot.settings.eodWrapTime || "17:30"}
                      onChange={(e) =>
                        runAction("eod-time", () =>
                          onUpdateSettings({ eodWrapTime: e.target.value }),
                        )
                      }
                      className="rounded-lg border px-2 py-1 text-xs outline-none"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </div>
                  <button
                    onClick={() => runAction("eod-now", onRunEndOfDayWrapUp)}
                    disabled={busy !== null || !snapshot.connected}
                    className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                  >
                    <Moon className="h-3.5 w-3.5" />
                    Run the evening summary now
                  </button>
                </div>
              </div>

              <div
                className="space-y-3 rounded-xl border p-4"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold">Proactive Chief-of-Staff Check-In</div>
                    <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      Periodically scans live T3 Code sessions and surfaces recommendations if anything needs attention.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={snapshot.settings.proactiveCheckInEnabled}
                    onChange={(e) =>
                      runAction("ci-en", () =>
                        onUpdateSettings({ proactiveCheckInEnabled: e.target.checked }),
                      )
                    }
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <span style={{ color: "var(--text-muted)" }}>Every (minutes):</span>
                    <MinutesField
                      value={snapshot.settings.proactiveCheckInIntervalMin}
                      onSave={(min) => runAction("ci-int", () => onUpdateSettings({ proactiveCheckInIntervalMin: min }))}
                      className="w-20 rounded-lg border px-2 py-1 text-xs outline-none"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </div>
                  <button
                    onClick={() => runAction("ci-now", onRunCheckIn)}
                    disabled={busy !== null || !snapshot.connected}
                    className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    style={{ borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Run Check-In Now
                  </button>
                </div>
              </div>

              <div
                className="space-y-2.5 rounded-xl border p-4"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="text-xs font-semibold">Session, PR & Desktop Alerts</div>
                {[
                  {
                    key: "notifyOnSessionComplete" as const,
                    label: "Tell me when a session finishes, with its outcome",
                  },
                  {
                    key: "notifyOnSessionError" as const,
                    label: "Tell me when a session stops or fails",
                  },
                  {
                    key: "notifyOnNeedsInput" as const,
                    label: "Show questions from sessions in Everything, and alert me",
                  },
                  {
                    key: "notifyOnPrChecks" as const,
                    label: "PR & CI Watchtower: alert on failing checks, green checks, or merges",
                  },
                  {
                    key: "answerRoutine" as const,
                    label: "Zeus answers routine questions from sessions for me, and shows each one in Everything",
                  },
                ].map((opt) => (
                  <label key={opt.key} className="flex cursor-pointer items-center justify-between text-xs">
                    <span style={{ color: "var(--text-secondary)" }}>{opt.label}</span>
                    <input
                      type="checkbox"
                      checked={snapshot.settings[opt.key] ?? opt.key !== "answerRoutine"}
                      onChange={(e) =>
                        runAction(opt.key, () => onUpdateSettings({ [opt.key]: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                  </label>
                ))}
                <label className="flex cursor-pointer items-center justify-between text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>
                    Alert me when Zeus replies (keeps the number on the iPhone icon up to date)
                  </span>
                  <input
                    type="checkbox"
                    checked={snapshot.settings.notifyOnReply !== false}
                    onChange={(e) => runAction("notifyOnReply", () => onUpdateSettings({ notifyOnReply: e.target.checked }))}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>
                    Browser notifications and session push (all devices)
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(snapshot.settings.browserNotifications)}
                    onChange={(e) => {
                      const nextVal = e.target.checked;
                      void runAction("browser-notif", async () => {
                        if (nextVal && typeof Notification !== "undefined" && Notification.permission === "default") {
                          await Notification.requestPermission();
                        }
                        await onUpdateSettings({ browserNotifications: nextVal });
                      });
                    }}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
                <label className="flex items-center justify-between text-xs">
                  Session alerts on this device, even when Zeus is closed
                  <input type="checkbox" checked={devicePush} aria-describedby="device-push-status"
                    disabled={!!pushBusy || !pushSetup || (!devicePush && !snapshot.settings.browserNotifications)}
                    onChange={e => void changePush(e.target.checked)} />
                </label>
                <div id="device-push-status" className="space-y-2 text-xs break-words" aria-live="polite">
                  <p>Alerts 04 / Permission {permission} / {devicePush ? "Registered" : "Not registered"}</p>
                  {!snapshot.settings.browserNotifications && <p>Enable browser notifications above.</p>}
                  {permission === "denied" && <p>Allow Zeus in Settings &gt; Notifications, then retry.</p>}
                  {pushBusy && <p>{pushBusy}</p>}
                  {pushError && <p role="alert" style={{ color: "var(--err)" }}>{pushError}</p>}
                  {lastPush && <p>{lastPush.test ? "Test" : "Session"} {lastPush.displayed
                    ? "display confirmed by worker " + new Date(lastPush.displayed).toLocaleString()
                    : lastPush.error ? "provider error " + lastPush.error
                    : lastPush.accepted ? "accepted by provider. Display unconfirmed." : "sending..."}</p>}
                  {devicePush && snapshot.settings.browserNotifications &&
                    <button type="button" className="rounded-full border px-3 py-2" disabled={!!pushBusy}
                      onClick={() => void changePush(true, true)}>Send test alert</button>}
                  <button type="button" className="rounded-full border px-3 py-2" disabled={!!pushBusy}
                    onClick={() => setPushAttempt(n => n + 1)}>Recheck device</button>
                </div>
                <p className="text-xs">On iPhone, open Zeus from the Home Screen over HTTPS. With two Zeus icons on one iPhone, alerts go to the one where you turned them on last. Alerts may show result text on your lock screen.</p>
              </div>
              <BarkPushSection
                webPushEnabled={Boolean(snapshot.settings.browserNotifications)}
                onDisableWeb={() => onUpdateSettings({ browserNotifications: false })}
              />
            </div>
          )}

          {/* TAB 5: SHARED MEMORY */}
          {tab === "memory" && (
            <div className="space-y-4">
              <div
                className="space-y-2.5 rounded-xl border p-3.5"
                style={{ background: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
              >
                <div className="text-xs font-semibold">Add something Zeus should know</div>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={memCategory}
                    onChange={(e) =>
                      setMemCategory(e.target.value as "preference" | "project" | "workflow" | "fact")
                    }
                    className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="preference">Preference</option>
                    <option value="project">Project</option>
                    <option value="workflow">Workflow</option>
                    <option value="fact">Fact</option>
                  </select>
                  <input
                    type="text"
                    value={memContent}
                    onChange={(e) => setMemContent(e.target.value)}
                    placeholder="e.g. Prefer Vitest over Jest and run typecheck before opening PRs"
                    className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    onClick={() =>
                      runAction("add-mem", async () => {
                        if (!memContent.trim()) return;
                        await onAddMemory(memCategory, memContent.trim());
                        setMemContent(unless(memContent, ""));
                      })
                    }
                    disabled={busy !== null || !memContent.trim()}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    style={{ background: "var(--accent)" }}
                  >
                    Add
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {snapshot.memories.length === 0 ? (
                  <p className="py-6 text-center text-xs" style={{ color: "var(--text-muted)" }}>
                    No shared memories yet. Zeus automatically learns preferences or you can add them above.
                  </p>
                ) : (
                  snapshot.memories.map((m) => (
                    <div
                      key={m.id}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <span
                          className="mr-2 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
                          style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                        >
                          {m.category}
                        </span>
                        <span style={{ color: "var(--text-primary)" }}>{m.content}</span>
                      </div>
                      <button
                        onClick={() => setAsking(m.id)}
                        aria-label={`Delete memory: ${m.content.slice(0, 60)}`}
                        className="shrink-0 rounded p-1 transition hover:opacity-75"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                      {asking === m.id && <AskFirst label={`Delete memory: ${m.content.slice(0, 60)}?`} ask="Delete this memory?" onYes={() => onDeleteMemory(m.id)} onKeep={() => setAsking(null)} />}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
};

/* ============================================================================
 * 4. Command Palette (Ctrl/Cmd + K)
 * ========================================================================== */

interface CommandPaletteModalProps {
  snapshot: DuetWorkspaceSnapshot;
  themePreference: ThemePreference;
  onClose: () => void;
  onSelectNav: (nav: ActiveNav) => void;
  onOpenNewSession: () => void;
  onOpenNewChannel: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onRunMorningBrief: () => Promise<void>;
  onRunEndOfDayWrapUp: () => Promise<void>;
  onRunCheckIn: () => Promise<void>;
  onToggleTheme: () => void;
}

interface PaletteItem {
  id: string;
  section: string;
  label: string;
  meta?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  snapshot,
  themePreference,
  onClose,
  onSelectNav,
  onOpenNewSession,
  onOpenNewChannel,
  onOpenSettings,
  onRunMorningBrief,
  onRunEndOfDayWrapUp,
  onRunCheckIn,
  onToggleTheme,
}) => {
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const items = useMemo<PaletteItem[]>(() => {
    const openLoopCount = (snapshot.loops ?? []).filter((l) => l.status !== "done").length;
    const nextThemeLabel =
      themePreference === "system"
        ? "Dark"
        : themePreference === "dark"
          ? "Light"
          : "System (Auto)";
    const list: PaletteItem[] = [
      {
        id: "act-new-session",
        section: "Actions",
        label: "Launch New T3 Code Session",
        meta: "Pick project, provider, model, or worktree",
        icon: <Terminal className="h-4 w-4" />,
        run: () => {
          onClose();
          onOpenNewSession();
        },
      },
      {
        id: "act-brief",
        section: "Actions",
        label: "Generate Morning Brief Now",
        meta: "Sum up all sessions, pull requests and tasks",
        icon: <Sun className="h-4 w-4" />,
        run: () => {
          onClose();
          void onRunMorningBrief();
        },
      },
      {
        id: "act-eod",
        section: "Actions",
        label: "Run the evening summary",
        meta: "Review what shipped today & tomorrow's first move",
        icon: <Moon className="h-4 w-4" />,
        run: () => {
          onClose();
          void onRunEndOfDayWrapUp();
        },
      },
      {
        id: "act-checkin",
        section: "Actions",
        label: "Run Proactive Check-In",
        meta: "Scan active sessions for blockers",
        icon: <Sparkles className="h-4 w-4" />,
        run: () => {
          onClose();
          void onRunCheckIn();
        },
      },
      {
        id: "act-new-channel",
        section: "Actions",
        label: "Create New Channel",
        icon: <Plus className="h-4 w-4" />,
        run: () => {
          onClose();
          onOpenNewChannel();
        },
      },
      {
        id: "act-settings",
        section: "Actions",
        label: "Open Settings and Rules",
        icon: <ShieldCheck className="h-4 w-4" />,
        run: () => {
          onClose();
          onOpenSettings("rules");
        },
      },
      {
        id: "act-usage",
        section: "Actions",
        label: "Show Usage",
        meta: "Limits, reset times and where it went",
        icon: <Gauge className="h-4 w-4" />,
        run: () => {
          onClose();
          onOpenSettings("usage");
        },
      },
      {
        id: "act-theme",
        section: "Actions",
        label: `Switch Appearance to ${nextThemeLabel}`,
        meta: `Currently: ${themePreference === "system" ? "System (Auto)" : themePreference === "dark" ? "Dark" : "Light"}`,
        icon:
          themePreference === "dark" ? (
            <Sun className="h-4 w-4" />
          ) : themePreference === "light" ? (
            <Monitor className="h-4 w-4" />
          ) : (
            <Moon className="h-4 w-4" />
          ),
        run: () => {
          onClose();
          onToggleTheme();
        },
      },
      {
        id: "nav-everything",
        section: "Workspace",
        label: "Everything Feed",
        meta: "Primary continuous Chief-of-Staff stream",
        icon: <Layers className="h-4 w-4" />,
        run: () => {
          onSelectNav({ kind: "channel", channelId: "everything" });
          onClose();
        },
      },
      {
        id: "nav-tasks",
        section: "Workspace",
        label: "Tasks",
        meta: `${openLoopCount} open tasks · ${snapshot.pendingCards.filter(c => c.kind === "approval").length} pending approvals · ${snapshot.t3.threads.length} sessions`,
        icon: <CheckSquare className="h-4 w-4" />,
        run: () => {
          onSelectNav({ kind: "tasks" });
          onClose();
        },
      },
      {
        id: "nav-make",
        section: "Workspace",
        label: "Documents",
        meta: `${snapshot.artifacts.length} living artifacts`,
        icon: <FileText className="h-4 w-4" />,
        run: () => {
          onSelectNav({ kind: "make" });
          onClose();
        },
      },
    ];

    for (const ch of snapshot.channels) {
      if (ch.id === "everything") continue;
      list.push({
        id: `ch-${ch.id}`,
        section: "Channels",
        label: `#${ch.name}`,
        meta: ch.description,
        icon: <Hash className="h-4 w-4" />,
        run: () => {
          onSelectNav({ kind: "channel", channelId: ch.id });
          onClose();
        },
      });
    }

    const coordId = snapshot.coordinator.threadId;
    const voiceCoordId = snapshot.voiceCoordinator?.threadId ?? null;
    const userThreads = snapshot.t3.threads.filter(
      (th) =>
        th.threadId !== coordId &&
        th.threadId !== voiceCoordId &&
        !isHelperThread(th.threadId) &&
        ![
          "Zeus Chief of Staff",
          "Joshette Chief of Staff",
          "Duet Chief of Staff",
          "Zeus Live Voice",
          "Joshette Live Voice",
        ].includes(th.title.trim()),
    );
    for (const th of userThreads.slice(0, 30)) {
      list.push({
        id: `th-${th.threadId}`,
        section: "T3 Code Sessions",
        label: th.title,
        meta: [th.projectTitle, th.computer, th.model, inBackground(th) ? BACKGROUND_WORK : th.status].filter(Boolean).join(" · "),
        icon: <FolderGit2 className="h-4 w-4" />,
        run: () => {
          onSelectNav({ kind: "session", threadId: th.threadId });
          onClose();
        },
      });
    }

    for (const art of snapshot.artifacts) {
      list.push({
        id: `art-${art.id}`,
        section: "Documents",
        label: art.title,
        meta: art.type,
        icon: <FileText className="h-4 w-4" />,
        run: () => {
          onSelectNav({ kind: "make", artifactId: art.id });
          onClose();
        },
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        (i.meta || "").toLowerCase().includes(q) ||
        i.section.toLowerCase().includes(q),
    );
  }, [
    snapshot,
    themePreference,
    query,
    onClose,
    onOpenNewSession,
    onRunMorningBrief,
    onRunEndOfDayWrapUp,
    onRunCheckIn,
    onOpenNewChannel,
    onOpenSettings,
    onToggleTheme,
    onSelectNav,
  ]);

  useEffect(() => {
    setIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setIdx((v) => Math.min(items.length - 1, v + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIdx((v) => Math.max(0, v - 1));
    } else if (e.key === "Enter" && items[idx]) {
      e.preventDefault();
      items[idx].run();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      style={{ background: "rgba(18, 16, 14, 0.5)", backdropFilter: "blur(3px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border shadow-2xl"
        style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
        onKeyDown={handleKeyDown}
      >
        <div
          className="flex items-center gap-2.5 border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a chat, a session or a document, or run an action…"
            className="flex-1 bg-transparent text-sm outline-none"
            style={{ color: "var(--text-primary)" }}
          />
          <kbd
            className="rounded border px-1.5 py-0.5 text-[10px]"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
          >
            ESC
          </kbd>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              No matching channels, sessions, or commands.
            </div>
          ) : (
            items.map((item, i) => {
              const selected = i === idx;
              return (
                <button
                  key={item.id}
                  onMouseEnter={() => setIdx(i)}
                  onClick={item.run}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition"
                  style={{
                    background: selected ? "var(--bg-subtle)" : "transparent",
                    color: "var(--text-primary)",
                  }}
                >
                  <span style={{ color: selected ? "var(--accent)" : "var(--text-muted)" }}>
                    {item.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium">{item.label}</div>
                    {item.meta && (
                      <div className="truncate text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {item.meta}
                      </div>
                    )}
                  </div>
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                    style={{ background: "var(--bg-elevated)", color: "var(--text-muted)" }}
                  >
                    {item.section}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
