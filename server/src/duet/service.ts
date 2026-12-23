import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { DuetStore, uid } from "../store/db.js";
import { T3McpClient } from "../t3/mcpClient.js";
import { autoConnectLocalT3, connectRemoteT3, type T3McpAccessLevel } from "../t3/oauth.js";
import { prepareTextForSpeech, warmVoiceTts } from "../voice.js";
import { isInternalSessionEvent, isInternalThreadTitle } from "./internalThreads.js";
import type {
  DuetApprovalAction,
  DuetAttachment,
  DuetCard,
  DuetMessage,
  DuetToolActivity,
  DuetWorkspaceSnapshot,
  MakeArtifact,
  MakeArtifactType,
  T3ConnectionConfig,
  T3LinkedEnvironment,
  T3PendingRequest,
  T3Project,
  T3ProviderCapability,
  T3ScheduledTask,
  T3Thread,
  T3TimelineItem,
} from "../types.js";
import { CoordinatorContextManager } from "./contextBuilder.js";

const TERMINAL_STATUSES = new Set(["idle", "completed", "failed", "cancelled", "interrupted", "error"]);
const RUNNING_STATUSES = new Set(["running", "working", "in_progress", "starting", "streaming"]);

export interface VoiceSentencePayload {
  messageId: string;
  channelId: string;
  seq: number;
  text: string;
  final: boolean;
}

export interface SseEvent {
  type: "snapshot" | "message" | "toast" | "heartbeat" | "voice_sentence";
  payload: unknown;
}

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export class DuetService {
  readonly events = new EventEmitter();
  private client: T3McpClient | null = null;
  private connectionError: string | null = null;
  private httpsUrl: string | null = null;
  private watchTimer: NodeJS.Timeout | null = null;
  private watchStopped = false;
  private syncInFlight = false;
  private coordinatorBusy = false;
  private voiceCoordinatorBusy = false;
  private voiceCoordinatorEnsurePromise: Promise<string> | null = null;
  private coordinatorHighWaterPos = new Map<string, number>();
  private contextManager = new CoordinatorContextManager();
  private voiceReasoningEnsuredFor = new Set<string>();

  // Efficiency & SSE state
  private activeSseClients = 0;
  private lastSnapshotHash = "";
  private lastProjectsSyncAtMs = 0;
  private lastScheduledTasksSyncAtMs = 0;

  // Live T3 cache
  private projects: T3Project[] = [];
  private threads: T3Thread[] = [];
  private pendingRequests: T3PendingRequest[] = [];
  private capabilities: T3ProviderCapability[] = [];
  private scheduledTasks: T3ScheduledTask[] = [];
  private linkedEnvironments: T3LinkedEnvironment[] = [];
  private lastSyncedAt: string | null = null;

  // Previous snapshot for proactive transition detection
  private prevThreadStates = new Map<string, { status: string; latestRunId: string | null; itemCount: number }>();
  private seenPendingRequestIds = new Set<string>();
  private hasInitialSync = false;
  private lastCheckInAtMs = Date.now();
  private lastCheckInFingerprint = "";
  private voiceStreamAbortGen = 0;

  constructor(readonly store: DuetStore) {}

  setActiveSseClients(count: number): void {
    const prev = this.activeSseClients;
    this.activeSseClients = Math.max(0, count);
    // If transitioning from headless idle (0 clients) to active UI (1+ clients), wake up watch loop promptly
    if (prev === 0 && this.activeSseClients > 0 && !this.watchStopped && this.client) {
      this.scheduleNextTick(350);
    }
  }

  async start(): Promise<void> {
    this.watchStopped = false;
    void this.detectTailscaleHttpsUrl();
    const saved = this.store.getState().connection;
    if (saved) {
      this.attachClient(saved);
      try {
        await this.syncFromT3(true);
      } catch (err) {
        console.warn("[Joshette] Saved T3 connection failed, attempting auto-reconnect:", err);
        if (saved.mode === "local") {
          await this.tryAutoConnectLocal();
        } else {
          this.connectionError = err instanceof Error ? err.message : String(err);
        }
      }
    } else {
      await this.tryAutoConnectLocal();
    }

    this.startWatchLoop();
  }

  private detectTailscaleHttpsUrl(): Promise<void> {
    return new Promise((resolve) => {
      execFile("tailscale", ["serve", "status"], { timeout: 3000 }, (err, stdout) => {
        if (!err && stdout) {
          const match = stdout.match(/https:\/\/[a-zA-Z0-9.-]+\.ts\.net\b/);
          if (match) {
            this.httpsUrl = match[0];
            this.emitSnapshot();
          }
        }
        resolve();
      });
    });
  }

  stop(): void {
    this.watchStopped = true;
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    void this.client?.close();
    this.store.flush();
  }

  private emit(event: SseEvent): void {
    this.events.emit("event", event);
  }

  private emitMessage(msg: DuetMessage): void {
    if (this.activeSseClients === 0) return;
    this.emit({ type: "message", payload: msg });
  }

  private emitSnapshot(force = false): void {
    if (this.activeSseClients === 0) {
      this.lastSnapshotHash = "";
      return;
    }
    const snap = this.getSnapshot();
    const stablePayload = JSON.stringify({
      ...snap,
      t3: { ...snap.t3, lastSyncedAt: null },
    });
    const hash = crypto.createHash("sha1").update(stablePayload).digest("base64");
    if (!force && hash === this.lastSnapshotHash) {
      return;
    }
    this.lastSnapshotHash = hash;
    this.emit({ type: "snapshot", payload: snap });
  }

  private emitToast(title: string, body?: string, tone: "info" | "success" | "warning" | "error" = "info"): void {
    if (this.activeSseClients === 0) return;
    this.emit({ type: "toast", payload: { title, body, tone, id: uid("toast") } });
  }

  private attachClient(conn: T3ConnectionConfig): void {
    void this.client?.close();
    this.client = new T3McpClient(conn.origin, conn.accessToken);
    this.connectionError = null;
  }

  async tryAutoConnectLocal(): Promise<boolean> {
    try {
      const conn = await autoConnectLocalT3();
      this.store.setConnection(conn);
      this.attachClient(conn);
      await this.syncFromT3(true);
      this.emitToast("Connected to T3 Code", `Attached locally at ${conn.origin}`, "success");
      this.emitSnapshot(true);
      return true;
    } catch (err) {
      this.connectionError = err instanceof Error ? err.message : String(err);
      this.emitSnapshot(true);
      return false;
    }
  }

  async connectRemote(origin: string, pairingCode: string, access: T3McpAccessLevel = "full-access"): Promise<void> {
    const conn = await connectRemoteT3({ origin, pairingCode, access });
    this.store.setConnection(conn);
    this.attachClient(conn);
    await this.syncFromT3(true);
    this.emitToast("Connected to remote T3 Code", `Attached to ${conn.origin}`, "success");
    this.emitSnapshot(true);
  }

  async disconnect(): Promise<void> {
    await this.client?.close();
    this.client = null;
    this.store.setConnection(null);
    this.projects = [];
    this.threads = [];
    this.pendingRequests = [];
    this.capabilities = [];
    this.scheduledTasks = [];
    this.linkedEnvironments = [];
    this.connectionError = null;
    this.hasInitialSync = false;
    this.lastProjectsSyncAtMs = 0;
    this.lastScheduledTasksSyncAtMs = 0;
    this.lastSnapshotHash = "";
    this.voiceReasoningEnsuredFor.clear();
    const settings = this.store.getState().settings;
    if (settings.coordinatorThreadId) this.contextManager.resetThread(settings.coordinatorThreadId);
    if (settings.voiceCoordinatorThreadId) this.contextManager.resetThread(settings.voiceCoordinatorThreadId);
    this.emitSnapshot(true);
  }

  private computeNextWatchIntervalMs(): number {
    if (this.activeSseClients === 0) {
      return 30_000;
    }
    const baseMs = Math.max(2500, (this.store.getState().settings.sessionWatchIntervalSec || 4) * 1000);
    const hasActiveWork =
      this.coordinatorBusy ||
      this.voiceCoordinatorBusy ||
      this.pendingRequests.length > 0 ||
      this.threads.some((t) => RUNNING_STATUSES.has(t.status.toLowerCase()) || t.hasPendingRequest);
    if (hasActiveWork) return baseMs;
    // UI open, workspace idle: ease polling to ~12s (3× less MCP traffic, still super snappy)
    return Math.max(10_000, Math.min(15_000, baseMs * 3));
  }

  private scheduleNextTick(overrideMs?: number): void {
    if (this.watchStopped) return;
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    const delayMs = overrideMs ?? this.computeNextWatchIntervalMs();
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null;
      void this.tick().finally(() => {
        this.scheduleNextTick();
      });
    }, delayMs);
  }

  private startWatchLoop(): void {
    this.scheduleNextTick();
  }

  private async tick(): Promise<void> {
    if (!this.client) return;
    // Avoid contending with an actively streaming live voice turn
    if (this.voiceCoordinatorBusy) return;
    try {
      await this.syncFromT3(false);
      await this.checkScheduledProactiveJobs();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== this.connectionError) {
        this.connectionError = msg;
        this.emitSnapshot(true);
      }
    }
  }

  async syncFromT3(includeStaticMetadata = false): Promise<void> {
    if (!this.client || this.syncInFlight) return;
    this.syncInFlight = true;
    try {
      const client = this.client;
      const nowMs = Date.now();
      const shouldRefreshProjects =
        includeStaticMetadata || this.projects.length === 0 || nowMs - this.lastProjectsSyncAtMs > 30_000;

      let projects = this.projects;
      let threads: T3Thread[];
      if (shouldRefreshProjects) {
        const [freshProjects, freshThreads] = await Promise.all([
          client.listProjects(),
          client.listThreads({ allProjects: true, limit: 80 }),
        ]);
        projects = freshProjects;
        threads = freshThreads;
        this.lastProjectsSyncAtMs = nowMs;
      } else {
        threads = await client.listThreads({ allProjects: true, limit: 80 });
        // If any thread references a brand-new project not in cache, refresh projects right away
        const cachedIds = new Set(projects.map((p) => p.id));
        if (threads.some((t) => t.projectId && !cachedIds.has(t.projectId))) {
          projects = await client.listProjects();
          this.lastProjectsSyncAtMs = nowMs;
        }
      }

      const projectMap = new Map(projects.map((p) => [p.id, p]));
      for (const t of threads) {
        if (t.projectId && projectMap.has(t.projectId)) {
          t.projectTitle = projectMap.get(t.projectId)!.title;
        }
      }

      if (includeStaticMetadata || this.capabilities.length === 0) {
        const [caps, env, links] = await Promise.all([
          client.getCapabilities().catch(() => this.capabilities),
          client.readEnvironment().catch(() => null),
          client.listEnvironmentLinks().catch(() => []),
        ]);
        this.capabilities = caps;
        this.linkedEnvironments = links;
        if (env && this.store.getState().connection) {
          const current = this.store.getState().connection!;
          const envId = typeof env.environmentId === "string" ? env.environmentId : current.environmentId;
          const envName =
            typeof env.label === "string"
              ? env.label
              : typeof env.name === "string"
                ? env.name
                : typeof env.hostname === "string"
                  ? env.hostname
                  : current.environmentName;
          if (envId !== current.environmentId || envName !== current.environmentName) {
            this.store.setConnection({ ...current, environmentId: envId, environmentName: envName });
          }
        }
      }

      // Refresh scheduled tasks on full sync or every ~60s (tracked independently of lastSyncedAt)
      if (includeStaticMetadata || nowMs - this.lastScheduledTasksSyncAtMs > 60_000) {
        const allTasks: T3ScheduledTask[] = [];
        const seen = new Set<string>();
        const taskPromises = [
          client.listScheduledTasks().catch(() => []),
          ...projects.slice(0, 6).map((p) => client.listScheduledTasks(p.id).catch(() => [])),
        ];
        const results = await Promise.all(taskPromises);
        for (const batch of results) {
          for (const task of batch) {
            if (task.id && !seen.has(task.id)) {
              seen.add(task.id);
              allTasks.push(task);
            }
          }
        }
        this.scheduledTasks = allTasks;
        this.lastScheduledTasksSyncAtMs = nowMs;
      }

      // Check pending user questions on threads that are waiting/needs_input or active
      const candidateThreads = threads
        .filter((t) => {
          const s = t.status.toLowerCase();
          return (
            s.includes("wait") ||
            s.includes("input") ||
            s.includes("approval") ||
            s.includes("question") ||
            RUNNING_STATUSES.has(s)
          );
        })
        .slice(0, 12);

      const pendingBatches = await Promise.all(
        candidateThreads.map(async (t) => {
          const reqs = await client.listPendingRequests(t.threadId);
          return reqs.map((r) => ({
            ...r,
            threadTitle: t.title,
            projectTitle: t.projectTitle,
          }));
        }),
      );
      const pendingRequests = pendingBatches.flat();
      const pendingByThread = new Map<string, number>();
      for (const req of pendingRequests) {
        pendingByThread.set(req.threadId, (pendingByThread.get(req.threadId) ?? 0) + 1);
      }
      for (const t of threads) {
        const cnt = pendingByThread.get(t.threadId) ?? 0;
        t.pendingRequestCount = cnt;
        t.hasPendingRequest = cnt > 0;
      }

      this.projects = projects;
      this.threads = threads;
      this.pendingRequests = pendingRequests;
      this.lastSyncedAt = new Date().toISOString();
      this.connectionError = null;

      this.detectProactiveEvents(threads, pendingRequests);
      this.emitSnapshot(false);
    } finally {
      this.syncInFlight = false;
    }
  }

  private detectProactiveEvents(threads: T3Thread[], pendingRequests: T3PendingRequest[]): void {
    const settings = this.store.getState().settings;
    const coordId = settings.coordinatorThreadId;
    const voiceCoordId = settings.voiceCoordinatorThreadId;

    // Surface new T3 pending question requests as interactive Duet cards
    for (const req of pendingRequests) {
      if (this.seenPendingRequestIds.has(req.requestId)) continue;
      this.seenPendingRequestIds.add(req.requestId);
      if (this.store.findCardByRequestId(req.requestId)) continue;
      if (!settings.notifyOnNeedsInput) continue;

      const thread = threads.find((t) => t.threadId === req.threadId);
      const card: DuetCard = {
        id: uid("card"),
        kind: "t3_question",
        title: req.title || `Input needed: ${req.threadTitle || "T3 Session"}`,
        subtitle: `${req.projectTitle ? `${req.projectTitle} · ` : ""}${req.threadTitle || req.threadId}`,
        body: req.message,
        status: "pending",
        threadId: req.threadId,
        threadLink: thread?.link,
        projectTitle: req.projectTitle,
        requestId: req.requestId,
        questions: req.questions,
        createdAt: new Date().toISOString(),
      };

      this.store.addMessage(
        {
          channelId: "everything",
          role: "assistant",
          source: "proactive",
          content: `**${req.threadTitle || "A T3 Code session"}** paused and needs your input before continuing.`,
          cards: [card],
        },
        true,
      );
      this.emitToast("T3 Session Needs Input", req.threadTitle || req.threadId, "warning");
    }

    // Mark resolved T3 question cards if they disappeared from active pendingRequests
    const activeReqIds = new Set(pendingRequests.map((r) => r.requestId));
    for (const card of this.store.getAllPendingCards()) {
      if (card.kind === "t3_question" && card.requestId && !activeReqIds.has(card.requestId)) {
        this.store.updateCard(card.id, { status: "resolved", resolvedAt: new Date().toISOString() });
      }
    }

    // Track thread status transitions (skip initial sync so we don't spam historical state)
    if (this.hasInitialSync) {
      for (const t of threads) {
        if (t.threadId === coordId || t.threadId === voiceCoordId) continue;
        if (isInternalThreadTitle(t.title)) continue;
        const prev = this.prevThreadStates.get(t.threadId);
        const curStatus = t.status.toLowerCase();
        if (prev) {
          const wasRunning = RUNNING_STATUSES.has(prev.status.toLowerCase());
          const nowFailed = curStatus === "failed" || curStatus === "error";
          const nowDone = TERMINAL_STATUSES.has(curStatus) && !nowFailed;

          if (wasRunning && nowDone && settings.notifyOnSessionComplete) {
            const card: DuetCard = {
              id: uid("card"),
              kind: "session_event",
              title: `Finished: ${t.title}`,
              subtitle: [t.projectTitle, t.providerInstanceId, t.model].filter(Boolean).join(" · "),
              body: `Session completed its run and is now **${t.status}**.`,
              status: "completed",
              threadId: t.threadId,
              threadLink: t.link,
              projectId: t.projectId ?? undefined,
              projectTitle: t.projectTitle,
              createdAt: new Date().toISOString(),
            };
            this.postSessionEvent(t, `**${t.title}** finished running in T3 Code.`, card);
            this.emitToast("Session Completed", t.title, "success");
          } else if (wasRunning && nowFailed && settings.notifyOnSessionError) {
            const card: DuetCard = {
              id: uid("card"),
              kind: "session_event",
              title: `Attention: ${t.title} stopped with ${t.status}`,
              subtitle: [t.projectTitle, t.providerInstanceId, t.model].filter(Boolean).join(" · "),
              body: `The T3 Code run ended in **${t.status}**. Open the session inspector or ask Duet to diagnose and retry.`,
              status: "failed",
              threadId: t.threadId,
              threadLink: t.link,
              projectId: t.projectId ?? undefined,
              projectTitle: t.projectTitle,
              createdAt: new Date().toISOString(),
            };
            this.postSessionEvent(t, `**${t.title}** ran into an issue (${t.status}).`, card);
            this.emitToast("Session Needs Attention", t.title, "error");
          }
        }
        this.prevThreadStates.set(t.threadId, {
          status: t.status,
          latestRunId: t.latestRunId ?? null,
          itemCount: t.itemCount ?? 0,
        });
      }
    } else {
      for (const t of threads) {
        this.prevThreadStates.set(t.threadId, {
          status: t.status,
          latestRunId: t.latestRunId ?? null,
          itemCount: t.itemCount ?? 0,
        });
      }
      this.hasInitialSync = true;
    }
  }

  private postSessionEvent(thread: T3Thread, text: string, card: DuetCard): void {
    this.store.addMessage(
      {
        channelId: "everything",
        role: "assistant",
        source: "proactive",
        content: text,
        cards: [card],
      },
      true,
    );

    // Also mirror into any channel explicitly linked to this project
    if (thread.projectId) {
      const linked = this.store
        .getState()
        .channels.filter((c) => c.id !== "everything" && c.linkedProjectId === thread.projectId);
      for (const ch of linked) {
        this.store.addMessage(
          {
            channelId: ch.id,
            role: "assistant",
            source: "proactive",
            content: text,
            cards: [{ ...card, id: uid("card") }],
          },
          true,
        );
      }
    }
  }

  private async checkScheduledProactiveJobs(): Promise<void> {
    if (this.coordinatorBusy) return;
    const settings = this.store.getState().settings;
    const now = new Date();

    // Daily Morning Brief check (use local calendar date to match local getHours/getMinutes)
    if (settings.morningBriefEnabled && settings.morningBriefTime) {
      const today = formatLocalDate(now);
      if (settings.lastMorningBriefDate !== today) {
        const [hh, mm] = settings.morningBriefTime.split(":").map(Number);
        if (!Number.isNaN(hh) && !Number.isNaN(mm)) {
          const targetMin = hh * 60 + mm;
          const nowMin = now.getHours() * 60 + now.getMinutes();
          if (nowMin >= targetMin && nowMin <= targetMin + 15) {
            this.store.updateSettings({ lastMorningBriefDate: today });
            void this.runMorningBrief().catch((err) => console.warn("[Duet] Scheduled morning brief failed:", err));
            return;
          }
        }
      }
    }

    // Periodic Proactive Check-in:
    // Only burn an LLM turn when a UI client is connected AND active/waiting threads actually changed
    // since the last check-in (eliminates idle/overnight/duplicate token burn).
    if (settings.proactiveCheckInEnabled && settings.proactiveCheckInIntervalMin > 0) {
      const elapsedMin = (Date.now() - this.lastCheckInAtMs) / 60_000;
      if (elapsedMin >= settings.proactiveCheckInIntervalMin) {
        this.lastCheckInAtMs = Date.now();
        const activeThreads = this.threads.filter(
          (t) =>
            t.threadId !== settings.coordinatorThreadId &&
            t.threadId !== settings.voiceCoordinatorThreadId &&
            (!isInternalThreadTitle(t.title) || t.hasPendingRequest) &&
            (RUNNING_STATUSES.has(t.status.toLowerCase()) || t.hasPendingRequest),
        );
        if (activeThreads.length === 0) {
          this.lastCheckInFingerprint = "";
          return;
        }
        if (this.activeSseClients === 0) {
          return;
        }
        const fingerprint = activeThreads
          .map(
            (t) =>
              `${t.threadId}:${t.status}:${t.latestRunId ?? ""}:${t.itemCount ?? 0}:${t.pendingRequestCount ?? 0}`,
          )
          .sort()
          .join("|");
        if (fingerprint === this.lastCheckInFingerprint) {
          return;
        }
        this.lastCheckInFingerprint = fingerprint;
        void this.runProactiveCheckIn().catch((err) => console.warn("[Duet] Proactive check-in failed:", err));
      }
    }
  }

  // ============================================================
  // Dedicated T3 Code Coordinator Thread ("Duet Chief of Staff")
  // ============================================================

  async ensureCoordinatorThread(): Promise<string> {
    if (!this.client) throw new Error("Not connected to T3 Code. Connect in Settings first.");
    const settings = this.store.getState().settings;

    if (settings.coordinatorThreadId) {
      const existing = this.threads.find((t) => t.threadId === settings.coordinatorThreadId);
      if (existing) return existing.threadId;
      // Double check directly via readThread in case listThreads didn't include older thread
      try {
        await this.client.readThread(settings.coordinatorThreadId, { limit: 1 });
        return settings.coordinatorThreadId;
      } catch {
        // Thread no longer exists; recreate below
      }
    }

    // Check if an existing "Duet Chief of Staff" thread already exists so we don't proliferate threads
    const existingByTitle = this.threads.find((t) => t.title === "Duet Chief of Staff");
    if (existingByTitle) {
      this.store.updateSettings({
        coordinatorThreadId: existingByTitle.threadId,
        coordinatorProviderInstanceId: existingByTitle.providerInstanceId ?? null,
        coordinatorModel: existingByTitle.model ?? null,
      });
      return existingByTitle.threadId;
    }

    let chosenInstanceId = settings.coordinatorProviderInstanceId ?? undefined;
    let chosenProvider: string | undefined;
    let chosenModel = settings.coordinatorModel ?? undefined;

    if (chosenModel) {
      const cap =
        this.capabilities.find((c) => c.instanceId === chosenInstanceId) ??
        this.capabilities.find((c) => c.models.some((m) => m.slug === chosenModel));
      if (cap) {
        chosenInstanceId = cap.instanceId;
        chosenProvider = cap.provider;
      }
    } else {
      // Auto-pick the best available model from live T3 Code capabilities
      // (prefer recent active thread's model if available, otherwise Claude / Antigravity / Codex / first available)
      const recentThread = this.threads.find(
        (t) =>
          t.model &&
          this.capabilities.some(
            (c) =>
              (!t.providerInstanceId || c.instanceId === t.providerInstanceId) &&
              c.models.some((m) => m.slug === t.model),
          ),
      );
      if (recentThread?.model) {
        const cap = this.capabilities.find(
          (c) =>
            (!recentThread.providerInstanceId || c.instanceId === recentThread.providerInstanceId) &&
            c.models.some((m) => m.slug === recentThread.model),
        );
        if (cap) {
          chosenInstanceId = cap.instanceId;
          chosenProvider = cap.provider;
          chosenModel = recentThread.model;
        }
      }

      if (!chosenModel) {
        const preferredOrder = ["claudeAgent", "antigravity", "codex", "grok"];
        const cap =
          preferredOrder
            .map((p) => this.capabilities.find((c) => c.provider === p && c.models.length > 0))
            .find(Boolean) ?? this.capabilities.find((c) => c.models.length > 0);
        if (cap) {
          chosenInstanceId = cap.instanceId;
          chosenProvider = cap.provider;
          chosenModel =
            cap.models.find((m) => m.slug.toLowerCase().includes("sonnet"))?.slug ??
            cap.models[0]?.slug;
        }
      }
    }

    const modelSelection = chosenModel
      ? {
          model: chosenModel,
          ...(chosenInstanceId ? { instanceId: chosenInstanceId } : {}),
          ...(chosenProvider ? { provider: chosenProvider } : {}),
        }
      : undefined;

    const launched = await this.client.launchThread({
      title: "Duet Chief of Staff",
      ...(settings.coordinatorProjectId ? { projectId: settings.coordinatorProjectId } : { scratch: true }),
      ...(modelSelection ? { modelSelection } : {}),
      runtimeMode: "full-access",
      interactionMode: "default",
    });

    this.store.updateSettings({
      coordinatorThreadId: launched.threadId,
      coordinatorProjectId: launched.projectId ?? settings.coordinatorProjectId,
      coordinatorProviderInstanceId: chosenInstanceId ?? settings.coordinatorProviderInstanceId,
      coordinatorModel: chosenModel ?? settings.coordinatorModel,
    });
    await this.syncFromT3(false);
    return launched.threadId;
  }

  async configureCoordinatorModel(providerInstanceId: string, model: string): Promise<void> {
    if (!this.client) throw new Error("Not connected to T3 Code");
    const cap = this.capabilities.find((c) => c.instanceId === providerInstanceId);
    this.store.updateSettings({
      coordinatorProviderInstanceId: providerInstanceId,
      coordinatorModel: model,
    });
    const coordId = this.store.getState().settings.coordinatorThreadId;
    if (coordId) {
      this.contextManager.resetThread(coordId);
      await this.client.configureThread(coordId, {
        instanceId: providerInstanceId,
        ...(cap?.provider ? { provider: cap.provider } : {}),
        model,
      });
      await this.syncFromT3(false);
    }
    this.emitSnapshot(true);
  }

  async bindCoordinatorThread(threadId: string | null): Promise<void> {
    const prevCoordId = this.store.getState().settings.coordinatorThreadId;
    if (prevCoordId) this.contextManager.resetThread(prevCoordId);
    if (threadId) this.contextManager.resetThread(threadId);
    this.store.updateSettings({ coordinatorThreadId: threadId });
    if (threadId) {
      const t = this.threads.find((x) => x.threadId === threadId);
      if (t) {
        this.store.updateSettings({
          coordinatorProjectId: t.projectId,
          coordinatorProviderInstanceId: t.providerInstanceId ?? null,
          coordinatorModel: t.model ?? null,
        });
      }
    }
    this.emitSnapshot(true);
  }

  // ============================================================
  // Dedicated Fast Voice Coordinator Thread ("Joshette Live Voice")
  // ============================================================

  pickFastVoiceModel(
    preferredInstanceId?: string | null,
    preferredModel?: string | null,
  ): {
    provider: string;
    instanceId: string;
    model: string;
    modelLabel: string;
    options?: Record<string, unknown>;
  } | null {
    const enabledCaps = this.capabilities.filter((c) => c.enabled !== false && c.models.length > 0);
    const pool = enabledCaps.length > 0 ? enabledCaps : this.capabilities.filter((c) => c.models.length > 0);
    if (pool.length === 0) return null;

    if (preferredModel) {
      const matchingCap =
        (preferredInstanceId
          ? pool.find((c) => c.instanceId === preferredInstanceId && c.models.some((m) => m.slug === preferredModel))
          : undefined) ??
        pool.find((c) => c.models.some((m) => m.slug === preferredModel)) ??
        this.capabilities.find(
          (c) =>
            (!preferredInstanceId || c.instanceId === preferredInstanceId) &&
            c.models.some((m) => m.slug === preferredModel),
        );
      if (matchingCap) {
        const modelDef = matchingCap.models.find((m) => m.slug === preferredModel);
        if (modelDef) {
          return {
            provider: matchingCap.provider,
            instanceId: matchingCap.instanceId,
            model: modelDef.slug,
            modelLabel: modelDef.name || modelDef.slug,
            options: buildLowReasoningOptions(modelDef),
          };
        }
      }
    }

    let best: {
      score: number;
      provider: string;
      instanceId: string;
      model: string;
      modelLabel: string;
      options?: Record<string, unknown>;
    } | null = null;

    for (const cap of pool) {
      const primaryInstanceBonus = cap.instanceId === cap.provider ? 15 : 0;
      const nativeClaudeBonus = cap.provider === "claudeAgent" ? 30 : 0;
      for (const modelDef of cap.models) {
        const slug = modelDef.slug.toLowerCase();
        const name = (modelDef.name || "").toLowerCase();
        let score = 100;

        if (slug.includes("opus")) {
          if (slug.includes("5-5") || slug.includes("5.5")) score = 1100;
          else if (slug.includes("5-6") || slug.includes("5.6")) score = 1080;
          else score = 1040;
        } else if (slug.includes("sonnet")) {
          if (slug.includes("5-6") || slug.includes("5.6")) score = 960;
          else if (slug.includes("5-5") || slug.includes("5.5")) score = 940;
          else score = 900;
        } else if (slug.includes("neon") || slug.includes("astra")) {
          score = 840;
        } else if (slug.includes("flash") || name.includes("flash")) {
          score = 720;
        } else if (slug.includes("haiku")) {
          score = 600;
        } else if (slug.includes("mini") || slug.includes("nano")) {
          score = 550;
        }

        score += primaryInstanceBonus + (slug.includes("claude") ? nativeClaudeBonus : 0);

        if (!best || score > best.score) {
          best = {
            score,
            provider: cap.provider,
            instanceId: cap.instanceId,
            model: modelDef.slug,
            modelLabel: modelDef.name || modelDef.slug,
            options: buildLowReasoningOptions(modelDef),
          };
        }
      }
    }

    if (!best) return null;
    return {
      provider: best.provider,
      instanceId: best.instanceId,
      model: best.model,
      modelLabel: best.modelLabel,
      options: best.options,
    };
  }

  private async ensureVoiceLowReasoning(
    threadId: string,
    providerInstanceId?: string | null,
    model?: string | null,
  ): Promise<void> {
    if (!this.client || this.voiceReasoningEnsuredFor.has(threadId)) return;
    this.voiceReasoningEnsuredFor.add(threadId);
    const settings = this.store.getState().settings;
    const targetModel = model ?? settings.voiceCoordinatorModel;
    const targetInstanceId = providerInstanceId ?? settings.voiceCoordinatorProviderInstanceId;
    if (!targetModel) return;

    const cap =
      (targetInstanceId
        ? this.capabilities.find(
            (c) => c.instanceId === targetInstanceId && c.models.some((m) => m.slug === targetModel),
          )
        : undefined) ?? this.capabilities.find((c) => c.models.some((m) => m.slug === targetModel));
    if (!cap) return;
    const modelDef = cap.models.find((m) => m.slug === targetModel);
    const options = buildLowReasoningOptions(modelDef);
    if (!options) return;

    try {
      await this.client.configureThread(threadId, {
        instanceId: cap.instanceId,
        provider: cap.provider,
        model: targetModel,
        options,
      });
    } catch (err) {
      // Non-fatal: voice still works even if provider ignores reasoning options
      console.warn("[Joshette] Failed to apply low-reasoning options on voice thread:", err);
    }
  }

  async ensureVoiceCoordinatorThread(): Promise<string> {
    if (!this.client) throw new Error("Not connected to T3 Code. Connect in Settings first.");
    if (this.voiceCoordinatorEnsurePromise) return this.voiceCoordinatorEnsurePromise;

    const run = async (): Promise<string> => {
      const client = this.client;
      if (!client) throw new Error("Not connected to T3 Code. Connect in Settings first.");
      const settings = this.store.getState().settings;
      const mainCoordId = settings.coordinatorThreadId;

      if (this.capabilities.length === 0) {
        this.capabilities = await client.getCapabilities().catch(() => this.capabilities);
      }

      const savedVoiceId = settings.voiceCoordinatorThreadId;
      if (savedVoiceId && savedVoiceId !== mainCoordId) {
        const existing = this.threads.find((t) => t.threadId === savedVoiceId);
        if (existing) {
          await this.ensureVoiceLowReasoning(existing.threadId, existing.providerInstanceId, existing.model);
          return existing.threadId;
        }
        try {
          await client.readThread(savedVoiceId, { limit: 1 });
          await this.ensureVoiceLowReasoning(
            savedVoiceId,
            settings.voiceCoordinatorProviderInstanceId,
            settings.voiceCoordinatorModel,
          );
          return savedVoiceId;
        } catch {
          // Thread no longer exists; recreate below
        }
      }

      const existingByTitle = this.threads.find(
        (t) => t.title === "Joshette Live Voice" && t.threadId !== mainCoordId,
      );
      if (existingByTitle) {
        this.store.updateSettings({
          voiceCoordinatorThreadId: existingByTitle.threadId,
          voiceCoordinatorProviderInstanceId:
            existingByTitle.providerInstanceId ?? settings.voiceCoordinatorProviderInstanceId ?? null,
          voiceCoordinatorModel: existingByTitle.model ?? settings.voiceCoordinatorModel ?? null,
        });
        await this.ensureVoiceLowReasoning(
          existingByTitle.threadId,
          existingByTitle.providerInstanceId,
          existingByTitle.model,
        );
        this.emitSnapshot(true);
        return existingByTitle.threadId;
      }

      const picked = this.pickFastVoiceModel(
        settings.voiceCoordinatorProviderInstanceId,
        settings.voiceCoordinatorModel,
      );

      const modelSelection = picked
        ? {
            provider: picked.provider,
            instanceId: picked.instanceId,
            model: picked.model,
            ...(picked.options ? { options: picked.options } : {}),
          }
        : undefined;

      const launched = await client.launchThread({
        title: "Joshette Live Voice",
        ...(settings.coordinatorProjectId ? { projectId: settings.coordinatorProjectId } : { scratch: true }),
        ...(modelSelection ? { modelSelection } : {}),
        runtimeMode: "full-access",
        interactionMode: "default",
      });

      this.voiceReasoningEnsuredFor.add(launched.threadId);
      this.store.updateSettings({
        voiceCoordinatorThreadId: launched.threadId,
        voiceCoordinatorProviderInstanceId:
          picked?.instanceId ?? settings.voiceCoordinatorProviderInstanceId ?? null,
        voiceCoordinatorModel: picked?.model ?? settings.voiceCoordinatorModel ?? null,
      });
      this.emitSnapshot(true);
      void this.syncFromT3(false).catch(() => {});
      return launched.threadId;
    };

    const promise = run().finally(() => {
      if (this.voiceCoordinatorEnsurePromise === promise) {
        this.voiceCoordinatorEnsurePromise = null;
      }
    });
    this.voiceCoordinatorEnsurePromise = promise;
    return promise;
  }

  async configureVoiceCoordinatorModel(providerInstanceId: string, model: string): Promise<void> {
    if (!this.client) throw new Error("Not connected to T3 Code");
    if (this.capabilities.length === 0) {
      this.capabilities = await this.client.getCapabilities().catch(() => this.capabilities);
    }
    const cap = this.capabilities.find((c) => c.instanceId === providerInstanceId);
    const modelDef = cap?.models.find((m) => m.slug === model);
    const options = buildLowReasoningOptions(modelDef);

    this.store.updateSettings({
      voiceCoordinatorProviderInstanceId: providerInstanceId,
      voiceCoordinatorModel: model,
    });

    const voiceCoordId = this.store.getState().settings.voiceCoordinatorThreadId;
    if (voiceCoordId) {
      this.contextManager.resetThread(voiceCoordId);
      this.voiceReasoningEnsuredFor.add(voiceCoordId);
      await this.client.configureThread(voiceCoordId, {
        instanceId: providerInstanceId,
        ...(cap?.provider ? { provider: cap.provider } : {}),
        model,
        ...(options ? { options } : {}),
      });
      await this.syncFromT3(false);
    }
    this.emitSnapshot(true);
  }

  async prewarmVoiceSession(): Promise<DuetWorkspaceSnapshot> {
    warmVoiceTts(this.store.getState().settings.voiceId);
    if (this.client) {
      try {
        await this.ensureVoiceCoordinatorThread();
      } catch (err) {
        console.warn("[Joshette] Voice coordinator prewarm failed:", err);
      }
    }
    return this.getSnapshot();
  }

  saveUpload(params: { name: string; mimeType: string; buffer: Buffer }): DuetAttachment {
    return this.store.saveUpload(params);
  }

  findUpload(id: string) {
    return this.store.findUpload(id);
  }

  async sendChatMessage(params: {
    channelId: string;
    content: string;
    attachments?: DuetAttachment[];
    source?: DuetMessage["source"];
    extraDirective?: string;
    skipUserEcho?: boolean;
  }): Promise<DuetMessage> {
    const isVoice = params.source === "voice";
    if (!this.client) {
      throw new Error("Joshette is not connected to T3 Code yet. Open Settings or Plugins to connect.");
    }
    if (isVoice ? this.voiceCoordinatorBusy : this.coordinatorBusy) {
      throw new Error(
        isVoice
          ? "Joshette is currently finishing a voice reply. Wait a moment or tap Stop."
          : "Joshette is currently finishing a turn. Wait a moment or tap Stop.",
      );
    }

    const channelId = params.channelId || "everything";
    const userAttachments = params.attachments?.length ? params.attachments : undefined;
    let userMsg: DuetMessage | null = null;
    if (!params.skipUserEcho) {
      userMsg = this.store.addMessage({
        channelId,
        role: "user",
        source: params.source ?? "chat",
        content: params.content,
        attachments: userAttachments,
        deliveryStatus: "delivered",
      });
    }

    const assistantMsg = this.store.addMessage({
      channelId,
      role: "assistant",
      source: params.source ?? "chat",
      content: "",
      streaming: true,
      activities: [{ id: uid("act"), label: "Getting ready", status: "running" }],
    });

    if (isVoice) {
      this.voiceCoordinatorBusy = true;
      // Pre-warm the persistent Edge TTS WebSocket right away while T3 prepares sentence 1
      warmVoiceTts(this.store.getState().settings.voiceId);
    } else {
      this.coordinatorBusy = true;
    }
    // Single snapshot updates user/assistant bubbles + coordinator.busy flag together
    this.emitSnapshot(true);

    const myVoiceAbortGen = this.voiceStreamAbortGen;

    try {
      const coordId = isVoice
        ? await this.ensureVoiceCoordinatorThread()
        : await this.ensureCoordinatorThread();

      // Transition latest user message from "Delivered" -> "• Seen" via lightweight message SSE
      if (userMsg) {
        const seenMsg = this.store.updateMessage(channelId, userMsg.id, { deliveryStatus: "seen" });
        if (seenMsg) this.emitMessage(seenMsg);
      }

      // Page all the way to the true tail of the coordinator thread so threads with 50+ items
      // never compute a stale baseline or repeat an earlier assistant reply.
      const knownHighWater = this.coordinatorHighWaterPos.get(coordId) ?? 0;
      const before = await this.client.readThreadFromPosition(coordId, {
        view: "activity",
        afterPosition: knownHighWater > 0 ? knownHighWater : undefined,
        pageLimit: 100,
      });
      const baselinePositions = new Set(before.items.map((i) => i.position ?? -1));
      const baselineMaxPos = Math.max(
        knownHighWater,
        before.latestPosition,
        before.items.reduce((acc, i) => Math.max(acc, i.position ?? -1), -1),
      );
      this.coordinatorHighWaterPos.set(coordId, baselineMaxPos);

      // Upload any attached photos/files to T3 Code so the Coordinator AI can inspect them
      const uploadedForT3: Array<{
        id: string;
        type: "image" | "file";
        name: string;
        mimeType: string;
        sizeBytes: number;
      }> = [];
      const uploadNotes: string[] = [];

      if (userAttachments && userAttachments.length > 0) {
        const uploadingMsg = this.store.updateMessage(
          channelId,
          assistantMsg.id,
          {
            activities: [
              {
                id: uid("act"),
                label: `Uploading ${userAttachments.length} attachment${userAttachments.length === 1 ? "" : "s"}…`,
                status: "running",
              },
            ],
          },
          true,
        );
        if (uploadingMsg) this.emitMessage(uploadingMsg);

        for (const att of userAttachments) {
          const stored = this.store.findUpload(att.id);
          if (!stored) {
            uploadNotes.push(`Attachment "${att.name}" could not be found on disk.`);
            continue;
          }
          try {
            const buf = fs.readFileSync(stored.filePath);
            const t3Att = await this.client.uploadAttachmentToT3(buf, {
              type: stored.type,
              name: stored.name,
              mimeType: stored.mimeType,
            });
            uploadedForT3.push(t3Att);
            att.t3AttachmentId = t3Att.id;
          } catch (uploadErr) {
            const reason = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
            console.warn(`[Joshette for T3] Failed to upload attachment "${att.name}" to T3 Code: ${reason}`);
            uploadNotes.push(`Could not upload "${att.name}" to T3 Code (${reason}).`);
          }
        }
      }

      const attachmentContext =
        userAttachments && userAttachments.length > 0
          ? [
              `User attached ${userAttachments.length} file(s): ${userAttachments.map((a) => `${a.name} (${a.mimeType}, ${a.sizeBytes} bytes)`).join(", ")}.`,
              ...uploadNotes,
            ].join("\n")
          : "";

      const promptBody =
        params.content ||
        (userAttachments?.length
          ? "Please inspect the attached photo(s)/file(s) and help me with them."
          : "");
      const combinedDirective =
        [params.extraDirective, attachmentContext].filter(Boolean).join("\n\n") || undefined;
      const excludeIds = new Set<string>([assistantMsg.id, ...(userMsg ? [userMsg.id] : [])]);

      const state = this.store.getState();
      const channel = state.channels.find((c) => c.id === channelId) ?? state.channels[0];
      const built = this.contextManager.buildEnvelope({
        mode: isVoice ? "voice" : "chat",
        coordId,
        channel,
        userMessage: promptBody,
        extraDirective: combinedDirective,
        projects: this.projects,
        threads: this.threads,
        memories: state.memories,
        rules: state.rules,
        channelMessages: state.messagesByChannel[channelId] ?? [],
        excludeMessageIds: excludeIds,
        coordThreadId: state.settings.coordinatorThreadId,
        voiceCoordThreadId: state.settings.voiceCoordinatorThreadId,
        existingThreadItemCount: baselineMaxPos,
        hasAttachments: uploadedForT3.length > 0,
      });

      let sendRes: Record<string, unknown>;
      try {
        if (uploadedForT3.length > 0) {
          sendRes = await this.client.sendThreadAttachments(coordId, uploadedForT3, built.message);
        } else {
          sendRes = await this.client.sendMessage(coordId, built.message, {
            clientRequestId: uid("duetreq"),
            ...(built.freshContext ? { freshContext: true } : {}),
          });
        }
      } catch (sendErr) {
        // If sending failed (especially on bootstrap/rollover), reset context state so next turn re-bootstraps cleanly
        if (built.isBootstrap) {
          this.contextManager.resetThread(coordId);
        }
        throw sendErr;
      }

      this.contextManager.markTurnMessagesHandled(
        coordId,
        channelId,
        [userMsg?.id ?? "", assistantMsg.id].filter(Boolean),
      );
      const sentRunId = typeof sendRes.runId === "string" && sendRes.runId ? sendRes.runId : null;

      // Live incremental sentence streamer for voice turns
      let voiceSpokenOffset = 0;
      let voiceSeq = 0;
      let voiceStreamClosed = false;
      let lastVoiceRawText = "";
      const emittedVoiceChunks: string[] = [];

      const isVoiceAborted = () => isVoice && this.voiceStreamAbortGen !== myVoiceAbortGen;

      const emitVoiceSentence = (text: string, isFinal: boolean) => {
        if (!isVoice || voiceStreamClosed) return;
        if (isVoiceAborted()) {
          voiceStreamClosed = true;
          return;
        }
        const clean = text ? prepareTextForSpeech(text) : "";
        if (!clean && !isFinal) return;
        if (clean) emittedVoiceChunks.push(clean);
        if (isFinal) voiceStreamClosed = true;
        this.emit({
          type: "voice_sentence",
          payload: {
            messageId: assistantMsg.id,
            channelId,
            seq: voiceSeq++,
            text: clean,
            final: isFinal,
          } satisfies VoiceSentencePayload,
        });
      };

      const pumpVoiceSentences = (rawLiveText: string) => {
        if (!isVoice || voiceStreamClosed || !rawLiveText) return;
        if (isVoiceAborted()) {
          voiceStreamClosed = true;
          return;
        }
        const streamable = getStreamableVoicePrefix(rawLiveText);
        if (streamable.length <= voiceSpokenOffset) return;
        // If T3 rewrote the prefix unexpectedly, clamp safely rather than re-speaking
        if (lastVoiceRawText && !streamable.startsWith(lastVoiceRawText.slice(0, Math.min(voiceSpokenOffset, 40)))) {
          voiceSpokenOffset = Math.min(voiceSpokenOffset, streamable.length);
        }
        lastVoiceRawText = streamable;

        while (true) {
          const next = extractNextStreamableVoiceChunk(streamable, voiceSpokenOffset, voiceSeq === 0);
          if (!next) break;
          voiceSpokenOffset = next.nextOffset;
          emitVoiceSentence(next.chunk, false);
        }
      };

      // Stream progress by paging from baselineMaxPos all the way to the tail until terminal state
      let finalText = "";
      let activities: DuetToolActivity[] = [{ id: uid("act"), label: "Thinking…", status: "running" }];
      let sawRunning = false;
      let pollCount = 0;
      let lastPreviewText = "";
      let lastActivitySig = "";
      let lastStreamEmitAtMs = 0;
      const startedAt = Date.now();
      const maxWaitMs = 5 * 60 * 1000;

      while (Date.now() - startedAt < maxWaitMs) {
        if (isVoiceAborted()) {
          voiceStreamClosed = true;
          break;
        }
        // Voice polls fast (a read takes ~10ms) and eases off only during long silent tool work
        const waitMs = !isVoice ? 1100 : finalText || Date.now() - startedAt < 20_000 ? 60 : 220;
        await sleep(waitMs);
        if (isVoiceAborted()) {
          voiceStreamClosed = true;
          break;
        }
        pollCount += 1;
        const snap = await this.client.readThreadFromPosition(coordId, {
          view: "activity",
          afterPosition: baselineMaxPos,
          pageLimit: 100,
        });
        if (snap.latestPosition > baselineMaxPos) {
          this.coordinatorHighWaterPos.set(coordId, snap.latestPosition);
        }

        const newItems = snap.items.filter(
          (it) => (it.position ?? 0) > baselineMaxPos || !baselinePositions.has(it.position ?? -1),
        );
        const scopedItems =
          sentRunId && newItems.some((it) => it.runId === sentRunId)
            ? newItems.filter((it) => it.runId === sentRunId)
            : newItems;

        const extracted = extractAssistantAndActivities(scopedItems);
        if (extracted.activities.length > 0) activities = extracted.activities;
        if (extracted.assistantText) {
          finalText = extracted.assistantText;
          if (isVoice) {
            pumpVoiceSentences(finalText);
          }
        }

        const status = snap.thread.status.toLowerCase();
        if (RUNNING_STATUSES.has(status)) sawRunning = true;

        const preview = stripStructuredBlocksForPreview(finalText);
        const actSig = activities.map((a) => `${a.id}:${a.status}:${a.label}`).join("|");
        const actChanged = actSig !== lastActivitySig;
        if (preview !== lastPreviewText || actChanged) {
          const nowMs = Date.now();
          const shouldEmitPreview = actChanged || nowMs - lastStreamEmitAtMs >= 200;
          lastPreviewText = preview;
          lastActivitySig = actSig;
          // Skip disk persistence on transient streaming deltas; final state always persists
          const streamingMsg = this.store.updateMessage(
            channelId,
            assistantMsg.id,
            {
              content: preview,
              activities,
              streaming: true,
            },
            true,
          );
          if (streamingMsg && shouldEmitPreview) {
            lastStreamEmitAtMs = nowMs;
            this.emitMessage(streamingMsg);
          }
        }

        const isTerminal = TERMINAL_STATUSES.has(status);
        if (isTerminal && (sawRunning || finalText.length > 0 || Date.now() - startedAt > 5000)) {
          const hasTruncatedAssistant = scopedItems.some(
            (it) =>
              it.textTruncated &&
              (it.role === "assistant" || (it.kind || it.type || "").toLowerCase().includes("assistant")),
          );
          if (!isVoice || !finalText || hasTruncatedAssistant) {
            const latestReply = await this.readLatestAssistantReply(coordId, baselineMaxPos, sentRunId);
            if (latestReply) {
              finalText = latestReply;
            }
          }
          break;
        }
      }

      // If the user barged in mid-turn, finalize the partial message cleanly without emitting more audio
      if (isVoiceAborted()) {
        voiceStreamClosed = true;
        const partialPreview = stripStructuredBlocksForPreview(finalText).trim();
        const doneActivities = activities.map((a) => ({ ...a, status: "done" as const }));
        if (partialPreview) {
          const updated = this.store.updateMessage(channelId, assistantMsg.id, {
            content: partialPreview,
            activities: doneActivities,
            streaming: false,
          });
          this.emitSnapshot(true);
          return updated ?? assistantMsg;
        }
        this.store.removeMessage(channelId, assistantMsg.id);
        this.emitSnapshot(true);
        return userMsg ?? assistantMsg;
      }

      const targetUserMsgId = userMsg?.id ?? this.store.findLatestUserMessage(channelId)?.id ?? null;
      const parsed = await this.processStructuredOutputs(channelId, finalText || "Done.", targetUserMsgId);

      // Pure emoji reaction acknowledgment (e.g. only ```duet-react with no text/cards):
      // remove the placeholder assistant bubble so it renders cleanly like IMG_6433!
      if (parsed.reactions.length > 0 && !parsed.cleanText && parsed.cards.length === 0) {
        if (isVoice) emitVoiceSentence("", true);
        this.store.removeMessage(channelId, assistantMsg.id);
        this.emitSnapshot(true);
        void this.syncFromT3(false).catch(() => {});
        return userMsg ?? assistantMsg;
      }

      const finalCleanContent =
        parsed.cleanText || (parsed.cards.length > 0 ? "Prepared the following update:" : "Done.");

      // Flush any remaining unspoken sentences/tail cleanly with zero duplication
      if (isVoice && !voiceStreamClosed && !isVoiceAborted()) {
        const remainingRaw = computeRemainingUnspokenTail(finalCleanContent, voiceSpokenOffset, emittedVoiceChunks);
        // If multiple sentences arrived all at once at completion, still stream sentence-by-sentence
        let tailOffset = 0;
        while (remainingRaw && tailOffset < remainingRaw.length) {
          if (isVoiceAborted()) {
            voiceStreamClosed = true;
            break;
          }
          const next = extractNextStreamableVoiceChunk(remainingRaw, tailOffset, voiceSeq === 0);
          if (!next) break;
          tailOffset = next.nextOffset;
          const tailLeft = remainingRaw.slice(tailOffset).trim();
          if (!tailLeft) {
            emitVoiceSentence(next.chunk, true);
            break;
          }
          emitVoiceSentence(next.chunk, false);
        }
        if (!voiceStreamClosed && !isVoiceAborted()) {
          const leftover = remainingRaw ? remainingRaw.slice(tailOffset).trim() : "";
          emitVoiceSentence(leftover, true);
        }
      }

      const doneActivities = activities.map((a) => ({ ...a, status: "done" as const }));
      const updated = this.store.updateMessage(channelId, assistantMsg.id, {
        content: finalCleanContent,
        activities: doneActivities,
        cards: parsed.cards.length > 0 ? parsed.cards : undefined,
        streaming: false,
      });

      // Emit final reply immediately so chat feed updates cleanly with zero sync delay
      this.emitSnapshot(true);
      if (isVoice) {
        void this.syncFromT3(false).catch(() => {});
      } else {
        await this.syncFromT3(false);
        this.emitSnapshot();
      }
      return updated ?? assistantMsg;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (params.source === "voice" && this.voiceStreamAbortGen === myVoiceAbortGen) {
        this.emit({
          type: "voice_sentence",
          payload: {
            messageId: assistantMsg.id,
            channelId,
            seq: 9999,
            text: "",
            final: true,
          } satisfies VoiceSentencePayload,
        });
      }
      const updated = this.store.updateMessage(channelId, assistantMsg.id, {
        content: `I hit an issue talking to the T3 Code Coordinator Thread:\n\n> ${errMsg}`,
        streaming: false,
        activities: [{ id: uid("act"), label: "Coordinator turn failed", status: "error", detail: errMsg }],
      });
      this.emitSnapshot(true);
      return updated ?? assistantMsg;
    } finally {
      if (isVoice) {
        if (this.voiceStreamAbortGen === myVoiceAbortGen) {
          this.voiceCoordinatorBusy = false;
        }
      } else {
        this.coordinatorBusy = false;
      }
      this.emitSnapshot(true);
    }
  }

  /**
   * Read the brand-new assistant reply from the coordinator thread by paging from
   * `baselineMaxPos` all the way to the tail (`hasMore === false`), filtering by `sentRunId`
   * when present, and resolving any truncated chunks via `itemId` + `textOffset`.
   */
  private async readLatestAssistantReply(
    coordId: string,
    baselineMaxPos: number,
    sentRunId: string | null,
  ): Promise<string> {
    if (!this.client) return "";
    const msgPage = await this.client.readThreadFromPosition(coordId, {
      view: "messages",
      afterPosition: baselineMaxPos,
      pageLimit: 100,
      maxCharsPerItem: 50_000,
    });
    if (msgPage.latestPosition > baselineMaxPos) {
      this.coordinatorHighWaterPos.set(coordId, msgPage.latestPosition);
    }

    const freshItems = msgPage.items.filter((it) => (it.position ?? 0) > baselineMaxPos);
    const assistantItems = freshItems.filter((it) => {
      const kind = (it.kind || it.type || "").toLowerCase();
      return (
        (it.role === "assistant" || kind === "assistant_message" || kind.includes("assistant")) &&
        (it.text?.trim().length ?? 0) > 0
      );
    });

    if (assistantItems.length === 0) return "";

    // Prefer items explicitly belonging to `sentRunId` if available
    const runMatched = sentRunId ? assistantItems.filter((it) => it.runId === sentRunId) : [];
    const targetItems = runMatched.length > 0 ? runMatched : [assistantItems[assistantItems.length - 1]];

    const resolvedParts: string[] = [];
    for (const item of targetItems) {
      const fullText = await this.client.readFullItemText(coordId, item);
      if (fullText.trim()) resolvedParts.push(fullText.trim());
    }

    return resolvedParts.join("\n\n");
  }

  async interruptCoordinator(target: "auto" | "text" | "voice" = "auto", silent = false): Promise<void> {
    const settings = this.store.getState().settings;
    const coordId = settings.coordinatorThreadId;
    const voiceCoordId = settings.voiceCoordinatorThreadId;

    const idsToInterrupt = new Set<string>();
    if (target === "voice") {
      this.voiceStreamAbortGen += 1;
      this.voiceCoordinatorBusy = false;
      if (voiceCoordId) idsToInterrupt.add(voiceCoordId);
    } else if (target === "text") {
      if (coordId) idsToInterrupt.add(coordId);
    } else {
      if (this.voiceCoordinatorBusy && voiceCoordId) {
        this.voiceStreamAbortGen += 1;
        this.voiceCoordinatorBusy = false;
        idsToInterrupt.add(voiceCoordId);
      }
      if (this.coordinatorBusy && coordId) idsToInterrupt.add(coordId);
      if (idsToInterrupt.size === 0 && coordId) idsToInterrupt.add(coordId);
    }

    if (!this.client || idsToInterrupt.size === 0) {
      this.emitSnapshot();
      return;
    }

    await Promise.all(
      [...idsToInterrupt].map((id) =>
        this.client!.interruptThread(id, silent ? "Voice barge-in interruption" : "Interrupted from Joshette UI").catch(
          () => {},
        ),
      ),
    );
    if (voiceCoordId && idsToInterrupt.has(voiceCoordId)) this.voiceCoordinatorBusy = false;
    if (coordId && idsToInterrupt.has(coordId)) this.coordinatorBusy = false;
    if (!silent) {
      this.emitToast("Joshette Stopped", "Coordinator turn interrupted.", "info");
    }
    this.emitSnapshot();
  }

  private async processStructuredOutputs(
    channelId: string,
    rawText: string,
    targetUserMsgId?: string | null,
  ): Promise<{ cleanText: string; cards: DuetCard[]; reactions: string[] }> {
    const cards: DuetCard[] = [];
    const reactions: string[] = [];
    let cleanText = rawText;

    // 0. Extract ```duet-react blocks (quick emoji acknowledgment on the latest user message)
    const reactRegex = /```duet-react\s*\r?\n([\s\S]*?)```/g;
    cleanText = cleanText.replace(reactRegex, (_full, inner: string) => {
      try {
        const parsed = JSON.parse(inner.trim()) as { emoji?: string };
        const emoji = typeof parsed.emoji === "string" ? parsed.emoji.trim() : "";
        if (emoji && emoji.length <= 16) {
          reactions.push(emoji);
          const msgId = targetUserMsgId ?? this.store.findLatestUserMessage(channelId)?.id ?? null;
          if (msgId) {
            this.store.addMessageReaction(channelId, msgId, emoji);
            this.emitSnapshot();
          }
        }
      } catch {
        // ignore malformed reaction block
      }
      return "";
    });

    // 1. Extract ```duet-artifact blocks
    const artifactRegex = /```duet-artifact\s*\r?\n([\s\S]*?)```/g;
    cleanText = cleanText.replace(artifactRegex, (_full, inner: string) => {
      try {
        const sepIdx = inner.indexOf("\n---");
        const metaRaw = sepIdx >= 0 ? inner.slice(0, sepIdx).trim() : inner.trim();
        const bodyRaw = sepIdx >= 0 ? inner.slice(sepIdx + 4).replace(/^\r?\n/, "").trim() : "";
        const meta = JSON.parse(metaRaw) as {
          title?: string;
          type?: MakeArtifactType;
          summary?: string;
        };
        const artifact = this.store.createArtifact({
          title: meta.title || "Untitled Artifact",
          type: meta.type || "doc",
          summary: meta.summary || "",
          content: bodyRaw || meta.summary || "",
          channelId,
          pinnedToSidebar: false,
        });
        cards.push({
          id: uid("card"),
          kind: "artifact_created",
          title: artifact.title,
          subtitle: `Make · ${artifact.type}`,
          body: artifact.summary || "Living artifact created in Make.",
          status: "info",
          artifactId: artifact.id,
          createdAt: new Date().toISOString(),
        });
      } catch {
        // leave unparsed block invisible or safe
      }
      return "";
    });

    // 2. Extract ```duet-memory blocks
    const memRegex = /```duet-memory\s*\r?\n([\s\S]*?)```/g;
    cleanText = cleanText.replace(memRegex, (_full, inner: string) => {
      try {
        const mem = JSON.parse(inner.trim()) as {
          category?: "preference" | "project" | "workflow" | "fact";
          content?: string;
        };
        if (mem.content) {
          this.store.addMemory({
            category: mem.category || "fact",
            content: mem.content,
          });
        }
      } catch {
        // ignore
      }
      return "";
    });

    // 3. Extract ```duet-approval blocks and evaluate Standing Rules
    const approvalBlocks: Array<Record<string, unknown>> = [];
    const approvalRegex = /```duet-approval\s*\r?\n([\s\S]*?)```/g;
    cleanText = cleanText.replace(approvalRegex, (_full, inner: string) => {
      try {
        approvalBlocks.push(JSON.parse(inner.trim()) as Record<string, unknown>);
      } catch {
        // ignore
      }
      return "";
    });

    for (const block of approvalBlocks) {
      const actionType = (String(block.actionType || "custom") as DuetApprovalAction["type"]);
      const summary = String(block.summary || block.title || "Execute T3 action");
      const payload = (block.payload && typeof block.payload === "object"
        ? (block.payload as Record<string, unknown>)
        : {}) as Record<string, unknown>;

      const action: DuetApprovalAction = { type: actionType, summary, payload };
      const autoRule = this.findMatchingRule(action);

      if (autoRule && autoRule.mode === "auto_allow") {
        let execResult = "Auto-executed via standing rule.";
        let status: DuetCard["status"] = "approved";
        try {
          execResult = await this.executeApprovalAction(action);
        } catch (err) {
          status = "failed";
          execResult = err instanceof Error ? err.message : String(err);
        }
        cards.push({
          id: uid("card"),
          kind: "approval",
          title: String(block.title || summary),
          subtitle: `Auto-allowed by rule: ${autoRule.name}`,
          body: execResult,
          recommendation: typeof block.recommendation === "string" ? block.recommendation : undefined,
          status,
          action,
          createdAt: new Date().toISOString(),
          resolvedAt: new Date().toISOString(),
        });
      } else {
        cards.push({
          id: uid("card"),
          kind: "approval",
          title: String(block.title || summary),
          subtitle: `Recommendation · ${actionType.replace(/_/g, " ")}`,
          body: summary,
          recommendation: typeof block.recommendation === "string" ? block.recommendation : undefined,
          status: "pending",
          action,
          threadId: typeof payload.threadId === "string" ? payload.threadId : undefined,
          projectId: typeof payload.projectId === "string" ? payload.projectId : undefined,
          createdAt: new Date().toISOString(),
        });
      }
    }

    return { cleanText: cleanText.trim(), cards, reactions };
  }

  private findMatchingRule(action: DuetApprovalAction) {
    const rules = this.store.getState().rules.filter((r) => r.enabled);
    // Specific actionType matches take priority over "any"
    const exact = rules.find(
      (r) =>
        r.actionType === action.type &&
        (!r.matchPattern || action.summary.toLowerCase().includes(r.matchPattern.toLowerCase())),
    );
    if (exact) return exact;
    return rules.find(
      (r) =>
        r.actionType === "any" &&
        r.matchPattern &&
        action.summary.toLowerCase().includes(r.matchPattern.toLowerCase()),
    );
  }

  private async executeApprovalAction(action: DuetApprovalAction): Promise<string> {
    if (!this.client) throw new Error("Not connected to T3 Code");
    const p = action.payload;
    switch (action.type) {
      case "launch_session": {
        const res = await this.client.launchThread({
          title: String(p.title || "Duet Session"),
          projectId: typeof p.projectId === "string" ? p.projectId : undefined,
          scratch: Boolean(p.scratch),
          message: typeof p.message === "string" ? p.message : undefined,
          runtimeMode: (p.runtimeMode as "full-access" | "auto" | "auto-accept-edits" | "approval-required") || undefined,
        });
        await this.syncFromT3(false);
        return `Launched T3 Code session (${res.threadId}).`;
      }
      case "send_message": {
        const threadId = String(p.threadId || "");
        const message = String(p.message || "");
        if (!threadId || !message) throw new Error("Missing threadId or message");
        await this.client.sendMessage(threadId, message);
        await this.syncFromT3(false);
        return `Sent message to session ${threadId}.`;
      }
      case "interrupt_session": {
        const threadId = String(p.threadId || "");
        if (!threadId) throw new Error("Missing threadId");
        await this.client.interruptThread(threadId, String(p.reason || "Approved interrupt from Duet"));
        await this.syncFromT3(false);
        return `Stopped running turn on session ${threadId}.`;
      }
      case "schedule_task": {
        await this.client.scheduleTask({
          title: typeof p.title === "string" ? p.title : undefined,
          prompt: String(p.prompt || ""),
          projectId: typeof p.projectId === "string" ? p.projectId : undefined,
          schedule: (p.schedule as Record<string, unknown>) || { type: "interval", everyMs: 3600_000 },
        });
        await this.syncFromT3(true);
        return `Scheduled T3 Code task.`;
      }
      default:
        return `Approved: ${action.summary}`;
    }
  }

  async resolveCard(params: {
    cardId: string;
    decision: "allow_once" | "always_allow" | "deny" | "respond";
    answers?: Record<string, unknown>;
    ruleName?: string;
  }): Promise<DuetCard> {
    const found = this.store.findCard(params.cardId);
    if (!found) throw new Error("Card not found");
    const { card } = found;

    if (params.decision === "deny") {
      this.store.updateCard(card.id, { status: "denied", resolvedAt: new Date().toISOString() });
      this.emitSnapshot();
      return card;
    }

    if (card.kind === "t3_question") {
      if (!this.client) throw new Error("Not connected to T3 Code");
      if (!card.threadId || !card.requestId) throw new Error("Missing threadId/requestId on T3 question card");
      await this.client.respondPendingRequest(card.threadId, card.requestId, params.answers ?? {});
      this.store.updateCard(card.id, {
        status: "resolved",
        resolvedAt: new Date().toISOString(),
        body: `Answered and sent back to T3 Code session.`,
      });
      await this.syncFromT3(false);
      this.emitToast("Sent answer to T3 session", card.title, "success");
      this.emitSnapshot();
      return card;
    }

    if (card.action) {
      if (params.decision === "always_allow") {
        this.store.addRule({
          name: params.ruleName || `Always allow ${card.action.type.replace(/_/g, " ")}`,
          description: `Created from card "${card.title}"`,
          actionType: card.action.type,
          mode: "auto_allow",
          enabled: true,
        });
      }
      const resultText = await this.executeApprovalAction(card.action);
      this.store.updateCard(card.id, {
        status: "approved",
        body: resultText,
        resolvedAt: new Date().toISOString(),
      });
      this.emitToast("Action Approved", resultText, "success");
      this.emitSnapshot();
      return card;
    }

    this.store.updateCard(card.id, { status: "approved", resolvedAt: new Date().toISOString() });
    this.emitSnapshot();
    return card;
  }

  // ============================================================
  // Morning Brief & Proactive Check-In
  // ============================================================

  async runMorningBrief(): Promise<DuetMessage> {
    if (!this.client) throw new Error("Not connected to T3 Code");
    await this.syncFromT3(true);
    const today = new Date().toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    });

    const prompt = `Prepare my **Morning Brief for ${today}**.
1. Inspect my active, recently updated, and waiting T3 Code sessions across all projects (and check any linked PRs or scheduled tasks).
2. Summarize:
   - **Top Priorities & Decisions Waiting on Me** (anything paused, errored, or needing review)
   - **Active & Recent Session Progress** (with thread titles and links)
   - **Recommended Next Moves** (concrete suggestions I can kick off in T3 Code today)
3. Also emit a \`\`\`duet-artifact block with type "brief" and title "Morning Brief — ${today}" so it's saved in my Make workspace.`;

    const msg = await this.sendChatMessage({
      channelId: "everything",
      content: prompt,
      source: "morning_brief",
      skipUserEcho: true,
    });

    // Tag with a morning_brief card for rich formatting
    const briefCard: DuetCard = {
      id: uid("card"),
      kind: "morning_brief",
      title: `Morning Brief — ${today}`,
      subtitle: `${this.threads.length} sessions · ${this.projects.length} projects · ${this.pendingRequests.length} waiting`,
      status: "info",
      createdAt: new Date().toISOString(),
    };
    const existingCards = msg.cards ?? [];
    this.store.updateMessage("everything", msg.id, {
      cards: [briefCard, ...existingCards],
    });
    this.store.updateSettings({ lastMorningBriefDate: formatLocalDate(new Date()) });

    // Also mirror into #morning-brief if it exists
    if (this.store.getState().channels.some((c) => c.id === "ch_morning_brief")) {
      this.store.addMessage(
        {
          channelId: "ch_morning_brief",
          role: "assistant",
          source: "morning_brief",
          content: msg.content,
          cards: [briefCard, ...existingCards],
        },
        true,
      );
    }

    this.emitToast("Morning Brief Ready", today, "success");
    this.emitSnapshot();
    return msg;
  }

  async runProactiveCheckIn(): Promise<DuetMessage> {
    if (!this.client) throw new Error("Not connected to T3 Code");
    await this.syncFromT3(false);
    const prompt = `Run a quick proactive check-in across my T3 Code sessions. Highlight only what changed, what's currently running, anything stalled or waiting for input, and suggest the single highest-leverage next step. Keep it crisp and scannable.`;
    return this.sendChatMessage({
      channelId: "everything",
      content: prompt,
      source: "checkin",
      skipUserEcho: true,
    });
  }

  // ============================================================
  // Direct T3 Code Session Actions (from UI Sessions & Tasks views)
  // ============================================================

  requireClient(): T3McpClient {
    if (!this.client) throw new Error("Not connected to T3 Code");
    return this.client;
  }

  async getThreadDetail(threadId: string, view: "messages" | "activity" = "messages") {
    const client = this.requireClient();
    const [detail, pending] = await Promise.all([
      client.readThread(threadId, { view, limit: 80 }),
      client.listPendingRequests(threadId),
    ]);
    return { ...detail, pendingRequests: pending };
  }

  async launchSession(params: Parameters<T3McpClient["launchThread"]>[0]) {
    const client = this.requireClient();
    const res = await client.launchThread(params);
    await this.syncFromT3(false);
    this.emitToast("Launched T3 Session", params.title, "success");
    return res;
  }

  async sendToSession(threadId: string, message: string, freshSession = false) {
    const client = this.requireClient();
    const res = await client.sendMessage(threadId, message, { freshSession });
    await this.syncFromT3(false);
    return res;
  }

  async interruptSession(threadId: string, reason?: string) {
    const client = this.requireClient();
    const res = await client.interruptThread(threadId, reason);
    await this.syncFromT3(false);
    return res;
  }

  async configureSession(
    threadId: string,
    modelSelection: { instanceId?: string; provider?: string; model: string },
  ) {
    const client = this.requireClient();
    const res = await client.configureThread(threadId, modelSelection);
    await this.syncFromT3(false);
    return res;
  }

  async respondToPendingRequest(threadId: string, requestId: string, answers: Record<string, unknown>) {
    const client = this.requireClient();
    const res = await client.respondPendingRequest(threadId, requestId, answers);
    const matchingCard = this.store.findCardByRequestId(requestId);
    if (matchingCard) {
      this.store.updateCard(matchingCard.id, { status: "resolved", resolvedAt: new Date().toISOString() });
    }
    await this.syncFromT3(false);
    return res;
  }

  async createScheduledTask(params: Parameters<T3McpClient["scheduleTask"]>[0]) {
    const client = this.requireClient();
    const res = await client.scheduleTask(params);
    await this.syncFromT3(true);
    return res;
  }

  async deleteScheduledTask(id: string) {
    const client = this.requireClient();
    const res = await client.deleteScheduledTask(id);
    await this.syncFromT3(true);
    return res;
  }

  async runScheduledTaskNow(id: string) {
    const client = this.requireClient();
    const res = await client.runScheduledTaskNow(id);
    await this.syncFromT3(false);
    return res;
  }

  async generateMakeArtifact(params: { title: string; type: MakeArtifactType; prompt: string }): Promise<MakeArtifact> {
    if (!this.client) {
      return this.store.createArtifact({
        title: params.title,
        type: params.type,
        summary: params.prompt.slice(0, 120),
        content: `# ${params.title}\n\n${params.prompt}`,
        pinnedToSidebar: false,
      });
    }
    const beforeIds = new Set(this.store.getState().artifacts.map((a) => a.id));
    const msg = await this.sendChatMessage({
      channelId: "everything",
      content: `Create a living **Make** artifact titled "${params.title}" of type "${params.type}".\n\nInstructions:\n${params.prompt}\n\nYou MUST output a \`\`\`duet-artifact block containing the complete artifact.`,
      source: "chat",
      skipUserEcho: true,
    });
    const created = this.store.getState().artifacts.find((a) => !beforeIds.has(a.id));
    if (created) return created;
    return this.store.createArtifact({
      title: params.title,
      type: params.type,
      summary: params.prompt.slice(0, 120),
      content: msg.content,
      pinnedToSidebar: false,
    });
  }

  // ============================================================
  // Snapshot for Frontend
  // ============================================================

  getSnapshot(): DuetWorkspaceSnapshot {
    const state = this.store.getState();
    const conn = state.connection
      ? {
          mode: state.connection.mode,
          origin: state.connection.origin,
          expiresAt: state.connection.expiresAt,
          environmentId: state.connection.environmentId,
          environmentName: state.connection.environmentName,
          serverVersion: state.connection.serverVersion,
          connectedAt: state.connection.connectedAt,
        }
      : null;

    const coordThread = state.settings.coordinatorThreadId
      ? this.threads.find((t) => t.threadId === state.settings.coordinatorThreadId)
      : undefined;

    const voiceCoordThread = state.settings.voiceCoordinatorThreadId
      ? this.threads.find((t) => t.threadId === state.settings.voiceCoordinatorThreadId)
      : undefined;
    const autoVoiceModel = this.pickFastVoiceModel(
      state.settings.voiceCoordinatorProviderInstanceId,
      state.settings.voiceCoordinatorModel,
    );
    const activeVoiceInstanceId =
      voiceCoordThread?.providerInstanceId ??
      state.settings.voiceCoordinatorProviderInstanceId ??
      autoVoiceModel?.instanceId ??
      null;
    const activeVoiceModelSlug =
      voiceCoordThread?.model ??
      state.settings.voiceCoordinatorModel ??
      autoVoiceModel?.model ??
      null;
    const activeVoiceCap = activeVoiceInstanceId
      ? this.capabilities.find((c) => c.instanceId === activeVoiceInstanceId)
      : undefined;
    const activeVoiceModelLabel =
      activeVoiceCap?.models.find((m) => m.slug === activeVoiceModelSlug)?.name ??
      autoVoiceModel?.modelLabel ??
      activeVoiceModelSlug;

    return {
      connected: Boolean(this.client && !this.connectionError),
      connection: conn,
      connectionError: this.connectionError,
      httpsUrl: this.httpsUrl,
      coordinator: {
        threadId: state.settings.coordinatorThreadId,
        title: coordThread?.title ?? (state.settings.coordinatorThreadId ? "Joshette Chief of Staff" : null),
        status: this.coordinatorBusy ? "running" : coordThread?.status ?? "uninitialized",
        providerInstanceId: coordThread?.providerInstanceId ?? state.settings.coordinatorProviderInstanceId,
        model: coordThread?.model ?? state.settings.coordinatorModel,
        link: coordThread?.link ?? null,
        busy: this.coordinatorBusy,
      },
      voiceCoordinator: {
        threadId: state.settings.voiceCoordinatorThreadId ?? null,
        title: voiceCoordThread?.title ?? (state.settings.voiceCoordinatorThreadId ? "Joshette Live Voice" : null),
        status: this.voiceCoordinatorBusy ? "running" : voiceCoordThread?.status ?? "ready",
        providerInstanceId: activeVoiceInstanceId,
        model: activeVoiceModelSlug,
        modelLabel: activeVoiceModelLabel,
        busy: this.voiceCoordinatorBusy,
      },
      settings: state.settings,
      groups: state.groups,
      channels: state.channels,
      messagesByChannel: Object.fromEntries(
        Object.entries(state.messagesByChannel).map(([id, msgs]) => [
          id,
          msgs.some(isInternalSessionEvent) ? msgs.filter((m) => !isInternalSessionEvent(m)) : msgs,
        ]),
      ),
      artifacts: state.artifacts,
      rules: state.rules,
      memories: state.memories,
      pendingCards: this.store.getAllPendingCards(),
      t3: {
        projects: this.projects,
        threads: this.threads,
        pendingRequests: this.pendingRequests,
        capabilities: this.capabilities,
        scheduledTasks: this.scheduledTasks,
        linkedEnvironments: this.linkedEnvironments,
        lastSyncedAt: this.lastSyncedAt,
      },
    };
  }
}

function buildLowReasoningOptions(
  modelDef?: T3ProviderCapability["models"][number],
): Record<string, unknown> | undefined {
  if (!modelDef?.options?.length) return undefined;
  const out: Record<string, unknown> = {};
  for (const opt of modelDef.options) {
    const id = opt.id;
    const idLower = id.toLowerCase();
    const values = Array.isArray(opt.values) ? opt.values : [];
    if (idLower === "thinking" && values.includes(false)) {
      out[id] = false;
      continue;
    }
    if (
      idLower === "effort" ||
      idLower === "reasoningeffort" ||
      idLower === "thinking_level" ||
      idLower === "thinkinglevel" ||
      idLower === "reasoning"
    ) {
      const preferredOrder = ["none", "minimal", "off", "low", "fast"];
      const matched = preferredOrder.find((p) =>
        values.some((v) => typeof v === "string" && v.toLowerCase() === p),
      );
      if (matched) {
        const exact = values.find((v) => typeof v === "string" && v.toLowerCase() === matched);
        if (exact !== undefined) out[id] = exact;
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractAssistantAndActivities(items: T3TimelineItem[]): {
  assistantText: string;
  activities: DuetToolActivity[];
} {
  const activities: DuetToolActivity[] = [];
  const assistantChunks: string[] = [];

  for (const it of items) {
    const kind = (it.kind || it.type || "").toLowerCase();
    if (it.role === "user" || kind.includes("user_message")) continue;

    if (it.role === "assistant" || kind.includes("assistant") || kind.includes("plan")) {
      if (it.text && it.text.trim()) {
        assistantChunks.push(it.text);
      }
    } else {
      const label = it.title || it.toolName || it.kind || "Working in T3 Code";
      activities.push({
        id: it.itemId || uid("act"),
        label: humanizeActivityLabel(label),
        status: it.status === "failed" || it.status === "error" ? "error" : it.status === "running" ? "running" : "done",
        detail: it.text ? it.text.slice(0, 140) : undefined,
      });
    }
  }

  return {
    assistantText: assistantChunks[assistantChunks.length - 1] ?? "",
    activities: activities.slice(-8),
  };
}

function humanizeActivityLabel(raw: string): string {
  const clean = raw.replace(/^mcp__t3-code__/i, "").replace(/_/g, " ");
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function stripStructuredBlocksForPreview(text: string): string {
  return text
    .replace(/```duet-react[\s\S]*?(```|$)/g, "")
    .replace(/```duet-(artifact|approval|memory)[\s\S]*?(```|$)/g, "\n_Drafting structured card…_\n")
    .trim();
}

const STREAM_ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "e.g",
  "i.e",
  "fig",
  "no",
]);

/**
 * Remove completed fenced/structured blocks and stop before any unclosed ``` fence
 * so raw JSON or code is never emitted into live spoken TTS.
 */
function getStreamableVoicePrefix(raw: string): string {
  let text = raw.replace(/```[\s\S]*?```/g, " ");
  const unclosedFence = text.indexOf("```");
  if (unclosedFence >= 0) {
    text = text.slice(0, unclosedFence);
  }
  return text;
}

/**
 * Extract the next complete sentence (or first clause >= 45 chars at a strong pause
 * when nothing has been spoken yet) starting from `offset`.
 */
function extractNextStreamableVoiceChunk(
  text: string,
  offset: number,
  isFirstChunk: boolean,
): { chunk: string; nextOffset: number } | null {
  let start = offset;
  while (start < text.length && /\s/.test(text[start])) start++;
  if (start >= text.length) return null;

  const remaining = text.slice(start);

  // 1. Scan for sentence-ending punctuation (. ! ?) followed by whitespace/newline, or a newline
  for (let i = 0; i < remaining.length; i++) {
    const ch = remaining[i];

    if (ch === "\n") {
      const candidate = remaining.slice(0, i).trim();
      if (candidate.length >= 2) {
        return { chunk: candidate, nextOffset: start + i + 1 };
      }
      continue;
    }

    if (ch === "." || ch === "!" || ch === "?") {
      const nextCh = remaining[i + 1];
      // Require whitespace/newline after punctuation so we don't split inside a streaming token or decimal/URL
      if (nextCh === undefined || !/[\s"')\]]/.test(nextCh)) continue;

      if (ch === ".") {
        // Avoid splitting on decimals (e.g. 3.5) or ellipsis (...)
        const prevCh = i > 0 ? remaining[i - 1] : "";
        if (/\d/.test(prevCh) && nextCh && /\d/.test(nextCh)) continue;
        if (prevCh === "." || nextCh === ".") continue;

        // Avoid splitting on common abbreviations (Mr., Dr., e.g., etc.)
        const before = remaining.slice(Math.max(0, i - 6), i);
        const wordMatch = before.match(/([a-zA-Z.]+)$/);
        if (wordMatch && STREAM_ABBREVIATIONS.has(wordMatch[1].toLowerCase())) continue;
      }

      // Consume any closing quote/paren right after punctuation
      let endIdx = i + 1;
      while (endIdx < remaining.length && /["')\]]/.test(remaining[endIdx])) endIdx++;
      const candidate = remaining.slice(0, endIdx).trim();
      if (candidate.length >= 2) {
        return { chunk: candidate, nextOffset: start + endIdx };
      }
    }
  }

  // 2. If nothing has been spoken yet and the opening sentence is long (>= 45 chars),
  // split at the first strong clause pause so voice starts immediately!
  if (isFirstChunk && remaining.length >= 45) {
    const clauseMatch = remaining.slice(32).match(/(?:,\s+|;\s+|:\s+|\s+—\s+|\s+-\s+)/);
    if (clauseMatch && typeof clauseMatch.index === "number") {
      const cut = 32 + clauseMatch.index + clauseMatch[0].length;
      const candidate = remaining.slice(0, cut).trim();
      if (candidate.length >= 30) {
        return { chunk: candidate, nextOffset: start + cut };
      }
    }
  }

  return null;
}

/**
 * Compute the unspoken tail of the finalized reply without ever duplicating sentences
 * that were already streamed during generation.
 */
function computeRemainingUnspokenTail(
  finalCleanContent: string,
  spokenOffset: number,
  emittedChunks: string[],
): string {
  if (!finalCleanContent.trim()) return "";
  if (emittedChunks.length === 0) return finalCleanContent.trim();

  // Fast path: offset-based slice when finalCleanContent aligns with streamed prefix
  if (spokenOffset > 0 && spokenOffset <= finalCleanContent.length) {
    const byOffset = finalCleanContent.slice(spokenOffset).trim();
    const lastEmitted = emittedChunks[emittedChunks.length - 1];
    // Verify the offset slice doesn't start by repeating the last emitted chunk
    const normalizedByOffset = prepareTextForSpeech(byOffset).toLowerCase();
    const normalizedLast = lastEmitted.toLowerCase();
    if (!normalizedLast || !normalizedByOffset.startsWith(normalizedLast)) {
      return byOffset;
    }
  }

  // Fallback: locate the end of the last emitted chunk inside the sanitized final text
  const sanitizedFinal = prepareTextForSpeech(finalCleanContent);
  const lastEmitted = emittedChunks[emittedChunks.length - 1];
  if (lastEmitted) {
    const idx = sanitizedFinal.toLowerCase().lastIndexOf(lastEmitted.toLowerCase());
    if (idx >= 0) {
      return sanitizedFinal.slice(idx + lastEmitted.length).trim();
    }
  }

  return "";
}

