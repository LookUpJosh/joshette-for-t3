import type {
  DuetAttachment,
  DuetCard,
  DuetQuote,
  DuetMessage,
  DuetSettings,
  DuetWorkspaceSnapshot,
  MakeArtifact,
  MakeArtifactType,
  StandingRule,
  T3PendingRequest,
  T3Thread,
  T3TimelineItem,
} from "../../server/src/types";

import { tryDone, tryId } from "./drafts";
import type { AnswerState } from "./answerFlow";
import type { ChatHit } from "../../server/src/store/history";
import type { ShadowAnswer } from "./voiceShadow";
import type { UsageReport } from "../../server/src/duet/usage";
import type { CalendarStatus } from "../../server/src/duet/calendarStore";
import type { ApprovalResult, ApprovalReview, ApprovalsStatus } from "../../server/src/duet/approvals";

/** Without HTTPS a browser has no randomUUID. */
export const newId = (): string => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

export interface CalendarExtras {
  uploadPath: string;
  googleBusy: boolean;
  accounts: Array<{ id: string; label: string }>;
}

export interface ToastNotice {
  questionId?: string;
  session?: boolean;
  id: string;
  title: string;
  body?: string;
  /** Shown only in the app's own toast, never in a system notification. */
  says?: string;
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

/** A filled-in form keeps its id until Zeus has it or it is changed. Sending it again after a lost answer is then once. */
async function sendForm<T>(url: string, payload: object): Promise<T> {
  const { id } = tryId(`form:${url}`, JSON.stringify(payload));
  const res = await req<T>(url, { method: "POST", body: JSON.stringify({ ...payload, formId: id }) });
  tryDone(`form:${url}`, id);
  return res;
}

/** Tries again while Zeus cannot be reached, as in a restart. What is sent must carry an id, so that twice is once. */
async function keepTrying<T>(work: () => Promise<T>, delays: number[], signal?: AbortSignal): Promise<T> {
  for (;; delays = delays.slice(1)) {
    try {
      return await work();
    } catch (err) {
      const status = (err as { status?: number }).status;
      const unreachable = err instanceof TypeError || (status !== undefined && status >= 502 && status <= 504);
      if (!unreachable) throw err;
      if (!delays.length) throw Object.assign(new Error("Zeus isn't reachable, so your message wasn't sent. Check the connection and try again."), { unsure: true });
      await new Promise<void>((resolve) => {
        const on = () => { clearTimeout(timer); globalThis.window?.removeEventListener("online", on); resolve(); };
        const timer = setTimeout(on, delays[0]);
        globalThis.window?.addEventListener("online", on);
        signal?.addEventListener("abort", on, { once: true });
      });
      if (signal?.aborted) throw new Error("Not sent.");
    }
  }
}

export class ApiAuthError extends Error {
  constructor(message = "Authentication required") {
    super(message);
    this.name = "ApiAuthError";
  }
}

export interface DocumentVersionRow {
  id: string;
  title: string;
  at: string;
  by: "zeus" | "user" | "restore";
  chars: number;
  preview: string;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  }).catch((err: unknown) => {
    // Browsers say "Failed to fetch" or "Load failed".
    throw err instanceof TypeError ? new TypeError("Zeus isn't reachable. Check the connection and try again.") : err;
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    throw new ApiAuthError((data as { error?: string }).error || "Authentication required");
  }
  if (!res.ok) {
    throw Object.assign(new Error((data as { error?: string }).error || `Request failed (${res.status})`), { status: res.status, code: (data as { code?: string }).code });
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

export interface BarkPushLast {
  id: string;
  kind: string;
  test?: boolean;
  queued: string;
  accepted?: string;
  error?: string;
  skipped?: string;
}

export interface BarkPushSetup {
  configured: boolean;
  paired: boolean;
  enabled: boolean;
  aesKeyHint?: string;
  deviceKeyHint?: string;
  pairToken?: string;
  aesKey?: string;
  serverUrl?: string;
  addServerUrl?: string;
  deviceType?: "ios" | "watchos";
  isHttps?: boolean;
  webPushDeviceCount?: number;
  pairedAt?: string;
  updatedAt?: string;
  last?: BarkPushLast;
}

export interface BarkPushTestResult {
  ok: true;
  paired: boolean;
  enabled: boolean;
  last?: BarkPushLast;
}

export interface VoiceCompareView { lines: string[]; labels: string[]; pick: string | null; revealed: string[] | null }

/** A request that stands for the user's own tap. The server takes these from Zeus's page only. */
const tap = <T>(path: string, body: object = {}) =>
  req<T>(`/api/approvals/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-zeus-tap": "1" }, body: JSON.stringify(body) });

const SPEAK_WITHIN_MS = 12_000;

/** The messages sent from this page, oldest first, by the id each keeps in the chat. */
export const sentFromHere: string[] = [];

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
  barkSetup: () => req<BarkPushSetup>("/api/push/bark/setup"),
  barkCreateSetup: (rotate = false) =>
    req<BarkPushSetup>("/api/push/bark/setup", {
      method: "POST",
      body: JSON.stringify({ rotate }),
    }),
  barkSetEnabled: (enabled: boolean) =>
    req<BarkPushSetup>("/api/push/bark/enabled", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  barkTest: () => req<BarkPushTestResult>("/api/push/bark/test", { method: "POST" }),
  barkUnlink: () =>
    req<{ ok: boolean; configured: boolean; paired: boolean; enabled: boolean }>("/api/push/bark", {
      method: "DELETE",
    }),

  getSnapshot: () => req<DuetWorkspaceSnapshot>("/api/snapshot"),
  olderMessages: (channelId: string, before?: string) =>
    req<{ messages: DuetMessage[]; more: boolean }>(`/api/channels/${encodeURIComponent(channelId)}/older${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  /** The messages around one that is not on the phone, or the ones that come after it. A connection that hangs counts as lost. */
  messagesNear: (channelId: string, id: string, onlyAfter = false) =>
    req<{ messages: DuetMessage[]; more: boolean; newer: boolean }>(`/api/channels/${encodeURIComponent(channelId)}/older?${onlyAfter ? "after" : "around"}=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(12_000) }),
  search: (q: string, signal?: AbortSignal) => req<{ hits: ChatHit[] }>(`/api/search?q=${encodeURIComponent(q)}`, { signal }),
  /** Totals come from the server. It only needs to know when the day began here. */
  usage: () => req<UsageReport>(`/api/usage?dayStart=${new Date().setHours(0, 0, 0, 0)}`),
  calendarStatus: () => req<CalendarStatus & CalendarExtras>("/api/calendar/status"),
  calendarGoogle: (change: { enabled?: boolean; account?: string }) =>
    req<CalendarStatus & CalendarExtras>("/api/calendar/google", { method: "POST", body: JSON.stringify(change) }),
  /** Reads Google now and waits. A failed read is in the status it returns, not an error. */
  calendarGoogleCheck: () => req<CalendarStatus & CalendarExtras>("/api/calendar/google/check", { method: "POST" }),
  calendarNewKey: () => req<{ key: string; uploadPath: string; status: CalendarStatus }>("/api/calendar/key", { method: "POST" }),
  calendarEnabled: (enabled: boolean) => req<CalendarStatus>("/api/calendar/enabled", { method: "POST", body: JSON.stringify({ enabled }) }),
  calendarForget: () => req<CalendarStatus>("/api/calendar", { method: "DELETE" }),
  approvalsConnect: (code?: string) => tap<ApprovalsStatus>("connect", code ? { code } : {}),
  approvalsCheck: () => tap<ApprovalsStatus>("check"),
  approvalsDisconnect: () => tap<ApprovalsStatus & { revoked: boolean }>("disconnect"),
  approvalReview: (cardId: string) => tap<ApprovalReview>(`cards/${encodeURIComponent(cardId)}/review`),
  approvalAnswer: (cardId: string, decision: "allow_once" | "deny", seen: string) =>
    tap<ApprovalResult>(`cards/${encodeURIComponent(cardId)}/answer`, { decision, seen }),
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
    quotes?: DuetQuote[],
    /** Gives up between two tries. A try that is on its way is still waited for: it may arrive. */
    signal?: AbortSignal,
    clientId = newId(),
    /** Only for what the user wrote in the message box and sent from there. */
    typed = false,
  ) => {
    sentFromHere.push(clientId);
    // Zeus may be restarting. The server ignores a repeated clientId, so a retry cannot send twice.
    const body = JSON.stringify({ channelId, content, source, attachments, quotes: quotes?.length ? quotes : undefined, clientId, ...(typed ? { typed } : {}) });
    // A call cannot wait long. In the chat the message is on screen meanwhile, so it may wait about a minute.
    return keepTrying(() => req<{ accepted: boolean }>("/api/chat", { method: "POST", body }), [400, 800, 1500, 2500, 4000, ...(source === "voice" ? [] : Array<number>(10).fill(5000))], signal);
  },

  /** Playback events only, never what was said. */
  voiceEvent: (event: string, detail = "") =>
    void req("/api/voice/event", { method: "POST", body: JSON.stringify({ event, detail }) }).catch(() => {}),
  /** Shadow test of a faster reply (docs/voice-shadow.md). Asked once, never again, and dropped when the user goes on talking. */
  voiceShadow: (body: { said: string; channelId: string; n: number }, signal: AbortSignal) =>
    req<{ replies: ShadowAnswer[]; ms: number; busy?: boolean }>("/api/voice/shadow", { method: "POST", body: JSON.stringify(body), signal }),

  runMorningBrief: () => req<{ accepted: boolean }>("/api/proactive/morning-brief", { method: "POST" }),
  runEndOfDayWrapUp: () => req<{ accepted: boolean }>("/api/proactive/eod-wrap", { method: "POST" }),
  runCheckIn: () => req<{ accepted: boolean }>("/api/proactive/checkin", { method: "POST" }),

  react: (messageId: string, emoji: string, on: boolean) =>
    req<{ message: DuetMessage; note?: string }>(`/api/messages/${encodeURIComponent(messageId)}/reactions`, {
      method: "POST",
      body: JSON.stringify({ emoji, on }),
      signal: AbortSignal.timeout?.(12_000),
    }),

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

  /** A tapped answer. The server holds it for a few seconds before the session hears of it; the same id is never sent twice. */
  answerCard: (cardId: string, id: string, answers: Record<string, unknown>, label: string) =>
    req<{ card: DuetCard; waitMs: number }>(`/api/cards/${encodeURIComponent(cardId)}/answer`, {
      method: "POST",
      body: JSON.stringify({ id, answers, label }),
      signal: AbortSignal.timeout?.(8_000),
    }),
  undoCardAnswer: (cardId: string, id: string, again = false) =>
    req<{ undone: boolean; card: DuetCard | null }>(`/api/cards/${encodeURIComponent(cardId)}/answer/undo`, {
      method: "POST",
      body: JSON.stringify({ id, again }),
      signal: AbortSignal.timeout?.(8_000),
    }),
  /** What became of one tap, by its id: asked when the tap's own request got no reply. */
  cardAnswerState: (cardId: string, id: string) =>
    req<{ state: AnswerState; waitMs: number; note?: string }>(`/api/cards/${encodeURIComponent(cardId)}/answer/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout?.(8_000) }),
  handToZeus: (cardId: string, id: string) =>
    req<{ card: DuetCard }>(`/api/cards/${encodeURIComponent(cardId)}/zeus`, { method: "POST", body: JSON.stringify({ id }), signal: AbortSignal.timeout?.(15_000) }),
  sealHand: (cardId: string, id: string) =>
    req<{ undone: boolean }>(`/api/cards/${encodeURIComponent(cardId)}/zeus/undo`, { method: "POST", body: JSON.stringify({ id }), signal: AbortSignal.timeout?.(15_000) }),
  handState: (cardId: string, id: string) =>
    req<{ state: AnswerState; waitMs: number }>(`/api/cards/${encodeURIComponent(cardId)}/zeus/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout?.(15_000) }),
  cardReply: (cardId: string) => req<{ reply: string }>(`/api/cards/${encodeURIComponent(cardId)}/reply`),
  setCardLater: (cardId: string, later: boolean) =>
    req<{ card: DuetCard }>(`/api/cards/${encodeURIComponent(cardId)}/later`, { method: "POST", body: JSON.stringify({ later }) }),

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
  /** With a message id it also saves how far the user has read, for every device. */
  /** Which chat this page shows, or null. Sent even as the page is being left. */
  viewing: (client: string, channelId: string | null) =>
    void req("/api/viewing", { method: "POST", body: JSON.stringify({ client, channelId }), keepalive: true }).catch(() => {}),

  markChannelRead: (channelId: string, messageId?: string) =>
    req<{ ok: true }>(`/api/channels/${encodeURIComponent(channelId)}/read`, {
      method: "POST",
      body: JSON.stringify(messageId ? { messageId } : {}),
    }),
  deleteChannel: (channelId: string) =>
    req<DuetWorkspaceSnapshot>(`/api/channels/${encodeURIComponent(channelId)}`, { method: "DELETE" }),

  /** One document with its text. */
  artifact: (id: string) => req<{ artifact: MakeArtifact }>(`/api/artifacts/${encodeURIComponent(id)}`),
  createArtifact: (payload: {
    /** May be left out with a `generatePrompt`: Zeus then names it. */
    title?: string;
    type: MakeArtifactType;
    content?: string;
    summary?: string;
    pinnedToSidebar?: boolean;
    generatePrompt?: string;
  }) =>
    sendForm<{ artifact: MakeArtifact; snapshot: DuetWorkspaceSnapshot }>("/api/artifacts", payload),
  updateArtifact: (id: string, patch: Partial<MakeArtifact>, base?: string, began?: string) =>
    req<{ artifact: MakeArtifact; snapshot: DuetWorkspaceSnapshot }>(
      `/api/artifacts/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify({ ...patch, base, began }) },
    ),
  /** Earlier versions of a document, newest first: when, by whom, and a few words of each. */
  artifactVersions: (id: string) =>
    req<{ versions: DocumentVersionRow[] }>(`/api/artifacts/${encodeURIComponent(id)}/versions`),
  restoreArtifact: (id: string, versionId: string) =>
    req<{ artifact: MakeArtifact; snapshot: DuetWorkspaceSnapshot }>(`/api/artifacts/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body: JSON.stringify({ versionId }),
    }),
  deleteArtifact: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/artifacts/${encodeURIComponent(id)}`, { method: "DELETE" }),

  addRule: (rule: Omit<StandingRule, "id" | "createdAt">) =>
    sendForm<{ snapshot: DuetWorkspaceSnapshot }>("/api/rules", rule),
  updateRule: (id: string, patch: Partial<StandingRule>) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>(`/api/rules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteRule: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/rules/${encodeURIComponent(id)}`, { method: "DELETE" }),

  addMemory: (category: "preference" | "project" | "workflow" | "fact", content: string, channelId?: string) =>
    sendForm<{ snapshot: DuetWorkspaceSnapshot }>("/api/memories", { category, content, channelId }),
  deleteMemory: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/memories/${encodeURIComponent(id)}`, { method: "DELETE" }),

  addLoop: (payload: {
    title: string;
    notes?: string;
    status?: "open" | "waiting" | "done";
    priority?: "high" | "normal" | "low";
    owner?: "user" | "zeus" | "t3_session";
    dueAt?: string;
    threadId?: string;
    projectId?: string;
    channelId?: string;
  }) =>
    sendForm<{ snapshot: DuetWorkspaceSnapshot }>("/api/loops", payload),
  updateLoop: (
    id: string,
    patch: Partial<{
      title: string;
      notes: string;
      status: "open" | "waiting" | "done";
      priority: "high" | "normal" | "low";
      owner: "user" | "zeus" | "t3_session";
      dueAt: string;
    }>,
    /** What those fields were when the form was filled in. */
    was?: Record<string, string>,
  ) =>
    req<{ snapshot: DuetWorkspaceSnapshot }>(`/api/loops/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ ...patch, was }),
    }),
  deleteLoop: (id: string) =>
    req<DuetWorkspaceSnapshot>(`/api/loops/${encodeURIComponent(id)}`, { method: "DELETE" }),

  getThreadDetail: (threadId: string, view: "messages" | "activity" = "messages") =>
    req<{
      thread: T3Thread;
      items: T3TimelineItem[];
      totalItems?: number;
      moreBefore?: boolean;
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
    clientRequestId?: string;
  }) =>
    req<{ launched: { threadId: string }; snapshot: DuetWorkspaceSnapshot }>("/api/t3/threads/launch", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  sendToThread: (
    threadId: string,
    message: string,
    freshSession = false,
    attachments?: DuetAttachment[],
    quotes?: DuetQuote[],
    id = newId(),
    /** An earlier try with this id may have arrived. */
    again = false,
  ) => {
    let tries = 0;
    return keepTrying(() => req<{ result: unknown }>(`/api/t3/threads/${encodeURIComponent(threadId)}/send`, {
      method: "POST",
      body: JSON.stringify({
        message,
        freshSession,
        id,
        again: again || tries++ > 0,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(quotes?.length ? { quotes } : {}),
      }),
    }), [400, 800, 1500, 2500, 4000]);
  },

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
    sendForm<{ snapshot: DuetWorkspaceSnapshot }>("/api/t3/scheduled-tasks", payload),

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

  voiceCompare: () => req<VoiceCompareView>("/api/voice/compare"),
  voiceCompareClip: (line: number, label: string) => req<{ chunks: string[]; rate: number }>(`/api/voice/compare/${line}/${label}`),
  voiceComparePick: (body: { pick: string } | { reset: true }) =>
    req<VoiceCompareView>("/api/voice/compare", { method: "POST", body: JSON.stringify(body) }),
  voiceCompareUse: () => req<{ snapshot: DuetWorkspaceSnapshot }>("/api/voice/compare/use", { method: "POST" }),

  voiceWarm: () => req<DuetWorkspaceSnapshot>("/api/voice/warm", { method: "POST" }),

  configureVoiceModel: (providerInstanceId: string, model: string) =>
    req<DuetWorkspaceSnapshot>("/api/voice/model", {
      method: "POST",
      body: JSON.stringify({ providerInstanceId, model }),
    }),

  voiceSpeak: async (
    text: string,
    opts?: { voiceId?: string; rate?: number; playbackHz?: number; signal?: AbortSignal; onServerMs?: (ms: number) => void },
  ): Promise<ArrayBuffer> => {
    const ask = async () => {
      // A voice service that never answers must not keep the call silent for good.
      const late = new AbortController(), stop = () => late.abort();
      const timer = setTimeout(stop, SPEAK_WITHIN_MS);
      opts?.signal?.addEventListener("abort", stop);
      try {
        const res = await fetch("/api/voice/speak", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text,
            voiceId: opts?.voiceId,
            rate: opts?.rate,
            playbackHz: opts?.playbackHz,
            compact: true,
          }),
          signal: late.signal,
        });
        return { res, sound: res.ok ? await res.arrayBuffer() : null };
      } catch (err) {
        opts?.signal?.throwIfAborted();
        throw late.signal.aborted ? new Error("The voice service did not answer.") : err;
      } finally {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", stop);
      }
    };
    // One failed try must not leave a sentence out of the reply.
    let tried = await ask().catch(() => null);
    if (!tried || tried.res.status >= 500) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      opts?.signal?.throwIfAborted();
      tried = await ask();
    }
    const { res, sound } = tried;
    if (res.status === 401) {
      throw new ApiAuthError("Authentication required");
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || `Voice synthesis failed (${res.status})`);
    }
    opts?.onServerMs?.(Number(res.headers.get("x-voice-ms")) || 0);
    return sound!;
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

const pushFlag = "zeus.sessionPush";
export function pushEnabled() {
  try {
    return localStorage.getItem(pushFlag) === "yes" && typeof Notification !== "undefined" &&
      Notification.permission === "granted";
  } catch { return false; }
}

type PushStatus = {
  registered: boolean;
  /** Alerts go to another Zeus icon on this phone now. */
  moved?: boolean;
  ref?: string;
  last?: { test: boolean; accepted?: string; displayed?: string; error?: string };
};
export type PushSetup = {
  manager: PushManager;
  key: Uint8Array<ArrayBuffer>;
  sub: PushSubscription | null;
  status: PushStatus;
};

async function pushStep<T>(label: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("Timed out. Check Tailscale and retry.")), 20000);
    })]);
  } catch (e) {
    if (e instanceof ApiAuthError) throw Error("Unlock Zeus again and retry.");
    if (e instanceof DOMException && e.name === "NotAllowedError") {
      throw Error("Notifications blocked. Allow Zeus in Settings > Notifications, then reopen from the Home Screen.");
    }
    throw Error(label + " failed. " + (e instanceof Error ? e.message : String(e)));
  } finally { clearTimeout(timer); }
}

export function pushStatus(sub: PushSubscription, test = false) {
  return pushStep(test ? "Test alert" : "Checking device", req<PushStatus>(test ? "/api/push/test" : "/api/push/status", {
    method: "POST", body: JSON.stringify({ endpoint: sub.endpoint, mine: true }),
  }));
}

/** Receipts the worker could not send at the time, because the phone was not connected to Zeus. */
export async function sendLateReceipts(): Promise<void> {
  if (typeof caches === "undefined" || !(await caches.has("zeus-push-receipts"))) return;
  const kept = await caches.open("zeus-push-receipts");
  for (const key of await kept.keys()) {
    const receipt = await (await kept.match(key))?.json();
    await req("/api/push/displayed", { method: "POST", body: JSON.stringify({ ...receipt, late: true }) });
    await kept.delete(key);
  }
}

/**
 * On opening the app: make sure this device can still get alerts, and write down what was found. iOS can drop a
 * registration without telling the app. Returns false when alerts were on here and could not be brought back.
 */
export async function checkPush(): Promise<boolean> {
  void sendLateReceipts().catch(() => {});
  if (typeof Notification === "undefined" || !navigator.serviceWorker) return true;
  let wanted = false;
  try { wanted = localStorage.getItem(pushFlag) === "yes"; } catch { /* private mode */ }
  const reg = await navigator.serviceWorker.getRegistration();
  const had = await reg?.pushManager?.getSubscription();
  if (!wanted && !had) return true;
  let result = "ok", ref = "none";
  try {
    if (Notification.permission !== "granted") throw Error("permission " + Notification.permission);
    if (await configurePush(true, undefined, true)) {
      api.voiceEvent("push-check", "alerts moved to another icon on this phone");
      return true;
    }
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    ref = (sub && (await pushStatus(sub)).ref) || "none";
  } catch (e) {
    result = "failed: " + (e instanceof Error ? e.message : String(e));
  }
  api.voiceEvent("push-check", `device ${ref} / subscription ${had ? "kept" : "missing"} / permission ${Notification.permission} / switch ${wanted ? "on" : "unset"} / ${result}`);
  return result === "ok";
}

export async function preparePush(): Promise<PushSetup> {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!window.isSecureContext) throw Error("Open Zeus using the private HTTPS URL.");
  if (ios && !(navigator as Navigator & { standalone?: boolean }).standalone &&
      !window.matchMedia("(display-mode: standalone)").matches) {
    throw Error("In Safari, tap Share > Add to Home Screen. Open Zeus from that icon to enable alerts.");
  }
  if (!navigator.serviceWorker || typeof Notification === "undefined") {
    throw Error("Web Push unavailable. Use the Home Screen app on iOS 16.4 or later, or a supported browser.");
  }
  await pushStep("Worker registration", navigator.serviceWorker.register("/push-worker.js", { updateViaCache: "none" }));
  const { pushManager: manager } = await pushStep("Worker startup", navigator.serviceWorker.ready);
  if (!manager) throw Error("Push unavailable. Reopen the installed Zeus app and check device notification settings.");
  const { key } = await pushStep("Loading push key", req<{ key: string }>("/api/push/key"));
  const bytes = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  const sub = await pushStep("Reading subscription", manager.getSubscription());
  const status = sub ? await pushStatus(sub) : { registered: false };
  return { manager, key: bytes, sub, status };
}

/** Which iPhone this is, by its screen only. It is the same for every Zeus icon on one phone. */
const phoneModel = () => /iPhone/.test(navigator.userAgent) && typeof screen !== "undefined" ? `iPhone ${screen.width}x${screen.height}@${devicePixelRatio}` : undefined;

/**
 * `auto`: the app does this by itself on opening, without the user having asked. Returns whether another Zeus icon on
 * this phone has the alerts now, so this one gave up its own.
 */
export async function configurePush(enable: boolean, prepared?: PushSetup, auto = false): Promise<boolean> {
  const setup = prepared ?? await preparePush();
  let sub = setup.sub;
  if (!enable) {
    if (sub) {
      await pushStep("Removing device", req("/api/push", { method: "DELETE", body: JSON.stringify({ endpoint: sub.endpoint }) }));
      await pushStep("Unsubscribing", sub.unsubscribe());
    }
    setup.sub = null;
    setup.status = { registered: false };
    try { localStorage.removeItem(pushFlag); } catch {}
    return false;
  }
  if (Notification.permission === "denied") {
    throw Error("Allow Zeus in Settings > Notifications, then reopen the Home Screen app.");
  }
  const existingKey = sub?.options?.applicationServerKey;
  if (sub && existingKey && String(new Uint8Array(existingKey)) !== String(setup.key)) {
    await pushStep("Replacing old subscription", sub.unsubscribe());
    setup.sub = null;
    throw Error("Old key removed. Tap the checkbox again to register this device.");
  }
  if (!sub) {
    // With permission already given, iOS may still allow this without a tap. If not, the caller asks for one.
    // Enter the browser permission flow directly in the checkbox gesture.
    sub = await pushStep("Subscribing", setup.manager.subscribe({
      userVisibleOnly: true, applicationServerKey: setup.key,
    }));
    setup.sub = sub;
  }
  const status = await pushStep("Saving device", req<PushStatus>("/api/push", {
    method: "POST", body: JSON.stringify({ ...sub.toJSON(), phone: phoneModel(), auto }),
  }));
  if (status.moved) {
    await pushStep("Unsubscribing", sub.unsubscribe());
    setup.sub = null;
    setup.status = { registered: false };
    try { localStorage.removeItem(pushFlag); } catch {}
    return true;
  }
  if (!status.registered) throw Error("Zeus did not confirm registration. Reload and retry.");
  setup.status = status;
  try { localStorage.setItem(pushFlag, "yes"); } catch {}
  return false;
}
