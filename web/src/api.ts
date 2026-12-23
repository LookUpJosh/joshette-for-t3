import type {
  DuetAttachment,
  DuetSettings,
  DuetWorkspaceSnapshot,
  MakeArtifact,
  MakeArtifactType,
  StandingRule,
  T3PendingRequest,
  T3Thread,
  T3TimelineItem,
} from "../../server/src/types";

export interface ToastNotice {
  id: string;
  title: string;
  body?: string;
  tone: "info" | "success" | "warning" | "error";
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(`Failed to read file "${file.name}"`));
    reader.readAsDataURL(file);
  });
}

export class ApiAuthError extends Error {
  constructor(message = "Authentication required") {
    super(message);
    this.name = "ApiAuthError";
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    throw new ApiAuthError((data as { error?: string }).error || "Authentication required");
  }
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export interface PairingPayload {
  code: string;
  qrToken: string;
  pairUrl: string;
  qrDataUrl: string;
  expiresAt: number;
  ttlSec: number;
}

export const api = {
  authStatus: () => req<{ authenticated: boolean; envManaged: boolean }>("/api/auth/status"),
  authLogin: (token: string) =>
    req<{ authenticated: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  authLogout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  authPair: (baseUrl?: string) =>
    req<PairingPayload>("/api/auth/pair", {
      method: "POST",
      body: JSON.stringify(baseUrl ? { baseUrl } : {}),
    }),
  authRotate: () => req<{ token: string }>("/api/auth/rotate", { method: "POST" }),

  getSnapshot: () => req<DuetWorkspaceSnapshot>("/api/snapshot"),
  connectLocal: () => req<DuetWorkspaceSnapshot>("/api/connection/local", { method: "POST" }),
  connectRemote: (origin: string, pairingCode: string, access = "full-access") =>
    req<DuetWorkspaceSnapshot>("/api/connection/remote", {
      method: "POST",
      body: JSON.stringify({ origin, pairingCode, access }),
    }),
  disconnect: () => req<DuetWorkspaceSnapshot>("/api/connection/disconnect", { method: "POST" }),
  syncNow: () => req<DuetWorkspaceSnapshot>("/api/sync", { method: "POST" }),

  updateSettings: (patch: Partial<DuetSettings>) =>
    req<DuetWorkspaceSnapshot>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }),

  setCoordinatorModel: (providerInstanceId: string, model: string) =>
    req<DuetWorkspaceSnapshot>("/api/coordinator/model", {
      method: "POST",
      body: JSON.stringify({ providerInstanceId, model }),
    }),

  bindCoordinatorThread: (threadId: string | null) =>
    req<DuetWorkspaceSnapshot>("/api/coordinator/bind", {
      method: "POST",
      body: JSON.stringify({ threadId }),
    }),

  interruptCoordinator: (target?: "auto" | "text" | "voice", silent = false) =>
    req<{ ok: boolean }>("/api/coordinator/interrupt", {
      method: "POST",
      body: JSON.stringify({ ...(target ? { target } : {}), ...(silent ? { silent: true } : {}) }),
    }),

  uploadFile: async (file: File): Promise<DuetAttachment> => {
    const dataBase64 = await readFileAsDataUrl(file);
    return req<DuetAttachment>("/api/uploads", {
      method: "POST",
      body: JSON.stringify({
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        dataBase64,
      }),
    });
  },

  sendChat: (
    channelId: string,
    content: string,
    source: "chat" | "voice" = "chat",
    attachments?: DuetAttachment[],
  ) =>
    req<{ accepted: boolean }>("/api/chat", {
      method: "POST",
      body: JSON.stringify({ channelId, content, source, attachments }),
    }),

  runMorningBrief: () => req<{ accepted: boolean }>("/api/proactive/morning-brief", { method: "POST" }),
  runCheckIn: () => req<{ accepted: boolean }>("/api/proactive/checkin", { method: "POST" }),

  resolveCard: (
    cardId: string,
    decision: "allow_once" | "always_allow" | "deny" | "respond",
    answers?: Record<string, unknown>,
    ruleName?: string,
  ) =>
    req<{ card: unknown }>(`/api/cards/${encodeURIComponent(cardId)}/resolve`, {
      method: "POST",
      body: JSON.stringify({ decision, answers, ruleName }),
    }),

  createGroup: (name: string) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>("/api/groups", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  toggleGroup: (groupId: string) =>
    req<DuetWorkspaceSnapshot>(`/api/groups/${encodeURIComponent(groupId)}/toggle`, { method: "POST" }),

  createChannel: (payload: {
    name: string;
    icon?: string;
    description?: string;
    groupId?: string | null;
    linkedProjectId?: string | null;
    systemInstructions?: string;
  }) =>
    req<{ channel: { id: string }; snapshot: DuetWorkspaceSnapshot }>("/api/channels", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  markChannelRead: (channelId: string) =>
    req<DuetWorkspaceSnapshot>(`/api/channels/${encodeURIComponent(channelId)}/read`, { method: "POST" }),
  deleteChannel: (channelId: string) =>
    req<DuetWorkspaceSnapshot>(`/api/channels/${encodeURIComponent(channelId)}`, { method: "DELETE" }),

  createArtifact: (payload: {
    title: string;
    type: MakeArtifactType;
    content?: string;
    summary?: string;
    pinnedToSidebar?: boolean;
    generatePrompt?: string;
  }) =>
    req<{ artifact: MakeArtifact; snapshot: DuetWorkspaceSnapshot }>("/api/artifacts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateArtifact: (id: string, patch: Partial<MakeArtifact>) =>
    req<{ artifact: MakeArtifact; snapshot: DuetWorkspaceSnapshot }>(
      `/api/artifacts/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),
  deleteArtifact: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/artifacts/${encodeURIComponent(id)}`, { method: "DELETE" }),

  addRule: (rule: Omit<StandingRule, "id" | "createdAt">) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>("/api/rules", { method: "POST", body: JSON.stringify(rule) }),
  updateRule: (id: string, patch: Partial<StandingRule>) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>(`/api/rules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteRule: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/rules/${encodeURIComponent(id)}`, { method: "DELETE" }),

  addMemory: (category: "preference" | "project" | "workflow" | "fact", content: string) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>("/api/memories", {
      method: "POST",
      body: JSON.stringify({ category, content }),
    }),
  deleteMemory: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/memories/${encodeURIComponent(id)}`, { method: "DELETE" }),

  getThreadDetail: (threadId: string, view: "messages" | "activity" = "messages") =>
    req<{
      thread: T3Thread;
      items: T3TimelineItem[];
      runs: Array<Record<string, unknown>>;
      pendingRequests: T3PendingRequest[];
    }>(`/api/t3/threads/${encodeURIComponent(threadId)}?view=${view}`),

  launchThread: (payload: {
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
  }) =>
    req<{ launched: { threadId: string }; snapshot: DuetWorkspaceSnapshot }>("/api/t3/threads/launch", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  sendToThread: (threadId: string, message: string, freshSession = false) =>
    req<{ result: unknown }>(`/api/t3/threads/${encodeURIComponent(threadId)}/send`, {
      method: "POST",
      body: JSON.stringify({ message, freshSession }),
    }),

  interruptThread: (threadId: string, reason?: string) =>
    req<{ result: unknown }>(`/api/t3/threads/${encodeURIComponent(threadId)}/interrupt`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  configureThread: (threadId: string, modelSelection: { instanceId?: string; provider?: string; model: string }) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>(`/api/t3/threads/${encodeURIComponent(threadId)}/configure`, {
      method: "POST",
      body: JSON.stringify(modelSelection),
    }),

  respondPendingRequest: (threadId: string, requestId: string, answers: Record<string, unknown>) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>(
      `/api/t3/threads/${encodeURIComponent(threadId)}/requests/${encodeURIComponent(requestId)}/respond`,
      { method: "POST", body: JSON.stringify({ answers }) },
    ),

  createScheduledTask: (payload: {
    title?: string;
    prompt: string;
    projectId?: string;
    schedule: Record<string, unknown>;
    enabled?: boolean;
  }) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>("/api/t3/scheduled-tasks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deleteScheduledTask: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/t3/scheduled-tasks/${encodeURIComponent(id)}`, { method: "DELETE" }),

  runScheduledTaskNow: (id: string) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>(`/api/t3/scheduled-tasks/${encodeURIComponent(id)}/run`, {
      method: "POST",
    }),

  voiceConfig: () =>
    req<{
      voices: Array<{
        id: string;
        name: string;
        accent: string;
        style: string;
        gender: "female" | "male";
      }>;
      defaultVoiceId: string;
      whisperEnabled: boolean;
      ttsProvider: "neural" | "openai";
    }>("/api/voice/config"),

  voiceWarm: () => req<DuetWorkspaceSnapshot>("/api/voice/warm", { method: "POST" }),

  configureVoiceModel: (providerInstanceId: string, model: string) =>
    req<DuetWorkspaceSnapshot>("/api/voice/model", {
      method: "POST",
      body: JSON.stringify({ providerInstanceId, model }),
    }),

  voiceSpeak: async (
    text: string,
    opts?: { voiceId?: string; rate?: number; signal?: AbortSignal },
  ): Promise<ArrayBuffer> => {
    const res = await fetch("/api/voice/speak", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text,
        voiceId: opts?.voiceId,
        rate: opts?.rate,
      }),
      signal: opts?.signal,
    });
    if (res.status === 401) {
      throw new ApiAuthError("Authentication required");
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || `Voice synthesis failed (${res.status})`);
    }
    return await res.arrayBuffer();
  },

  voiceTranscribe: async (blob: Blob): Promise<string> => {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("Failed to encode audio clip"));
      reader.readAsDataURL(blob);
    });
    const res = await req<{ text: string }>("/api/voice/transcribe", {
      method: "POST",
      body: JSON.stringify({
        dataBase64,
        mimeType: blob.type || "audio/webm",
      }),
    });
    return res.text;
  },
};
