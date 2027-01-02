export type T3ConnectionMode = "local" | "remote";

export interface T3ConnectionConfig {
  mode: T3ConnectionMode;
  origin: string; // e.g. http://127.0.0.1:3773 or https://xxx.t3coderelay.com
  accessToken: string;
  expiresAt?: string;
  environmentId?: string;
  environmentName?: string;
  serverVersion?: string;
  connectedAt: string;
}

export interface T3Project {
  id: string;
  title: string;
  workspaceRoot: string;
  /** The computer it is on. Only set when T3 is linked to others. */
  computer?: string;
  /** Its computer can't be reached now, so this is how it was last seen. */
  outOfDate?: boolean;
  defaultModelSelection?: {
    provider?: string;
    instanceId?: string;
    model?: string;
  };
}

export interface T3PullRequestRef {
  host?: string;
  repository?: string;
  number: number;
  title?: string;
  url?: string;
  state?: string;
  checksState?: string;
}

export interface T3Thread {
  threadId: string;
  projectId: string | null;
  projectTitle?: string;
  /** As in T3Project. */
  computer?: string;
  outOfDate?: boolean;
  title: string;
  link?: string;
  status: string; // running | idle | completed | failed | waiting | needs_input | etc.
  latestRunId?: string | null;
  providerInstanceId?: string | null;
  model?: string | null;
  runtimeMode?: string | null;
  interactionMode?: string | null;
  branch?: string | null;
  worktreePath?: string | null;
  settled?: boolean;
  snoozed?: boolean;
  parentThreadId?: string | null;
  /** What a thread with a parent is to it, as T3 says: a helper it started (`subagent`) or a copy somebody made (`fork`). Null when T3 does not say. */
  relationshipToParent?: "fork" | "subagent" | null;
  itemCount?: number;
  pullRequests?: T3PullRequestRef[];
  hasPendingRequest?: boolean;
  /** Its reply has ended, and work it started goes on. Set only on what is shown, never kept. See docs/background-dot.md. */
  background?: boolean;
  pendingRequestCount?: number;
  /** T3's own count of requests open on the thread, approvals included. Set only when T3 sends one. */
  openRequests?: number;
  /** What the user has to answer, in words. Set while the session waits on them. */
  waitingFor?: string;
  /** What its last reply asks of Zeus and not of the user, such as a turn to run tests. Set until it runs again. */
  asksZeus?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** A card T3 keeps open in a session that only the user can close there. */
export interface T3Wait {
  kind: "secret" | "approval";
  id: string;
  position: number;
  label: string;
  /** Approvals only: everything T3 gave for the command, the reason it asked, and whether part is missing. */
  command?: string;
  reason?: string;
  cut?: boolean;
}

export interface T3TimelineItem {
  itemId?: string;
  position?: number;
  runId?: string;
  kind?: string;
  type?: string;
  role?: string;
  text?: string;
  content?: string;
  textTruncated?: boolean;
  nextTextOffset?: number | null;
  title?: string;
  toolName?: string;
  status?: string;
  createdAt?: string;
  /** Who T3 records as the author of a message (`user`, `agent`, `system`) and through what it came (`web`, `mobile`, `mcp`, `provider`, `server`). Null when T3 does not say. */
  createdBy?: string | null;
  creationSource?: string | null;
  /** The session that sent a message, when one did. */
  senderThreadId?: string | null;
  raw?: unknown;
}

export interface T3PendingQuestionOption {
  value?: string;
  label: string;
  description?: string;
}

export interface T3PendingQuestion {
  id: string;
  header?: string;
  question: string;
  multiSelect?: boolean;
  required?: boolean;
  allowCustomAnswer?: boolean;
  options?: T3PendingQuestionOption[];
}

export interface T3PendingRequest {
  requestId: string;
  threadId: string;
  threadTitle?: string;
  projectTitle?: string;
  computer?: string;
  kind?: string;
  title?: string;
  message?: string;
  questions?: T3PendingQuestion[];
  raw?: unknown;
  createdAt?: string;
}

export interface T3ProviderCapability {
  provider: string;
  instanceId: string;
  label?: string;
  status?: string;
  enabled?: boolean;
  models: Array<{
    slug: string;
    name?: string;
    supportsThinking?: boolean;
    options?: Array<{
      id: string;
      values?: unknown[];
      default?: unknown;
    }>;
  }>;
}

export interface T3ScheduledTask {
  id: string;
  title?: string;
  prompt: string;
  projectId?: string;
  enabled?: boolean;
  schedule?: {
    type: string;
    everyMs?: number;
    timeOfDay?: string;
    weekdays?: number[];
    runAt?: string;
  };
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  webhookUrl?: string | null;
}

/** Another computer, as T3 lists it. */
export interface T3Link {
  environmentId: string;
  label: string;
  status: "reachable" | "unreachable" | "expired";
  /** What T3 there lets this one do. Below "full-access" it may change only sessions started from here. */
  access?: string;
  expiresAt?: string;
}

/** Another computer, as Zeus shows it. */
export interface T3LinkedEnvironment {
  environmentId: string;
  label: string;
  access?: string;
  /** Why its projects are out of date, in plain words. Not set while it answers. */
  problem?: string;
  /** When it last answered. Only set together with `problem`. */
  lastSeenAt?: string;
  capabilities: T3ProviderCapability[];
}

// ============================================================
// Duet Domain Models (Channels, Cards, Artifacts, Rules, Memory)
// ============================================================

export interface DuetChannelGroup {
  id: string;
  name: string;
  collapsed?: boolean;
  order: number;
}

export interface DuetChannel {
  id: string; // "everything" is the built-in primary feed
  name: string;
  icon: string; // lucide icon key or emoji
  description: string;
  groupId: string | null;
  isSystem?: boolean;
  linkedProjectId?: string | null;
  linkedThreadIds?: string[];
  systemInstructions?: string;
  unreadCount: number;
  /** The newest message the user really had on screen. Kept here so the phone and the computer agree. */
  lastReadMessageId?: string;
  /** When that message was written, for when it is no longer in the list. */
  lastReadAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type DuetCardKind =
  | "approval"
  | "session_event"
  | "morning_brief"
  | "artifact_created"
  | "t3_question"
  | "reminder";

export interface DuetApprovalAction {
  type:
    | "launch_session"
    | "send_message"
    | "interrupt_session"
    | "schedule_task"
    | "respond_t3_question"
    | "custom";
  summary: string;
  payload: Record<string, unknown>;
}

/** An answer tapped on a question card. It waits a few seconds, so it can be undone, before the session hears of it. */
export interface CardAnswer {
  /** Made by the phone, so a tap that is sent twice is one answer. */
  id: string;
  /** The option that was chosen, in the words on the card. Typed words are not kept: this then says "Your reply". */
  label: string;
  /** "waiting" can still be undone. "unsure" may have arrived, so it is never sent again by itself. */
  state: "waiting" | "sending" | "sent" | "failed" | "unsure";
  /** When it goes out. */
  sendAt: string;
  note?: string;
}

/** A session's question that Zeus was asked to answer. Kept on the card, so every device shows the same. */
export interface HandedQuestion {
  /** The tap's id, made by the phone, and the id of the chat message it wrote. */
  id: string;
  at: string;
  /** "sending": the answer is on its way. "unsure": it may have arrived. "back": Zeus came back without an answer. "failed": Zeus did not get to it. "queued": Zeus takes it by itself once it is free. */
  state: "queued" | "with" | "sending" | "answered" | "unsure" | "back" | "failed";
  note?: string;
  /** Zeus took it by itself, without a tap. */
  auto?: true;
  /** The user's alert for this question went out. Zeus holds it back while it may answer by itself. */
  told?: true;
  /** Zeus's own plain wording, when it leaves the question to the user. */
  ask?: string;
  /** When Zeus came back with it. Only what the user writes after this can be their yes. */
  backAt?: string;
  /** What Zeus held back an answer for, and told the user so. */
  held?: string[];
  /** The chat Zeus said so in, when that is not where the tap was. A yes right after it counts there. */
  askedIn?: string;
}

export interface DuetCard {
  id: string;
  kind: DuetCardKind;
  title: string;
  subtitle?: string;
  body?: string;
  status: "pending" | "approved" | "denied" | "resolved" | "info" | "running" | "completed" | "failed";
  recommendation?: string;
  threadId?: string;
  threadLink?: string;
  prUrl?: string;
  prNumber?: number;
  projectId?: string;
  projectTitle?: string;
  artifactId?: string;
  requestId?: string;
  questions?: T3PendingQuestion[];
  /** A t3_question card T3 has no request for. Only "reply" (asked in plain text) can be answered here. */
  wait?: T3Wait["kind"] | "reply";
  /** The answer on its way from this card, or the last one that went. */
  answer?: CardAnswer;
  /** Zeus was asked to answer it. */
  handed?: HandedQuestion;
  action?: DuetApprovalAction;
  rulePattern?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  resolvedAt?: string;
}

export interface DuetToolActivity {
  id: string;
  label: string;
  status: "running" | "done" | "error";
  detail?: string;
}

export interface DuetAttachment {
  id: string;
  type: "image" | "file";
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  t3AttachmentId?: string;
}

export interface DuetReaction {
  emoji: string;
  by: "user" | "zeus";
  at: string;
  /** When Zeus was told about the user's reaction. */
  toldAt?: string;
}

export interface ReactionAnswer {
  id: string;
  answer: "Yes" | "No";
  emoji: string;
  /** "waiting" can still be undone. "unsure" may have arrived, so it is never sent again. */
  state: "waiting" | "sending" | "sent" | "failed" | "unsure";
  to: "zeus" | "session";
  note?: string;
}

/** A passage the user highlighted in an earlier message and replies to. */
export interface DuetQuote {
  text: string;
  by: "user" | "assistant";
  /** The message it came from, when that is known. */
  messageId?: string;
  /** When that message was sent. */
  at?: string;
  /** The passage was longer; `text` holds its start. */
  shortened?: boolean;
}

export interface DuetMessage {
  id: string;
  channelId: string;
  role: "user" | "assistant" | "system";
  content: string;
  attachments?: DuetAttachment[];
  /** What the user cited. Never part of `content`. */
  quotes?: DuetQuote[];
  /** "waiting": sent while Zeus was busy, and not handed to it yet. */
  deliveryStatus?: "waiting" | "delivered" | "seen";
  /** On an unfinished reply: the user's messages it answers, while T3 has not been told of them. Empty when there are none to send again. */
  unsent?: string[];
  /** Sender's id, so a retried send is stored once. */
  clientId?: string;
  /** What T3 is told instead of `content`, for a message a button wrote. */
  told?: string;
  /** On a reply: the messages with a handed-over question it answers. */
  answersTo?: string[];
  reactions?: DuetReaction[];
  /** A thumb on a yes-or-no question, on its way to whoever asked. */
  reactionAnswer?: ReactionAnswer;
  streaming?: boolean;
  /** The turn failed, stopped, timed out or came back empty; content says why. */
  failed?: boolean;
  /** Zeus stopped waiting, but T3 may still finish. The reply takes this message's place when it does. */
  late?: boolean;
  /** Still in the live list although the messages around it have moved to the history, as with a card that waits. */
  apart?: boolean;
  /** Written detail behind a short spoken line. Shown in the chat, never read aloud. */
  detail?: string;
  /** Short replies the user can send with one tap. */
  suggestions?: string[];
  source?: "chat" | "voice" | "proactive" | "morning_brief" | "checkin";
  /** One event posted to several chats: its copies share this. Seen in one chat, it is seen in all. */
  sameAs?: string;
  activities?: DuetToolActivity[];
  cards?: DuetCard[];
  createdAt: string;
  updatedAt?: string;
}

/** Every kind a document can have. The prompt offers these, and saved ones are kept as they are. */
export const ARTIFACT_TYPES = ["doc", "brief", "plan", "digest", "dashboard", "html"] as const;
export type MakeArtifactType = (typeof ARTIFACT_TYPES)[number];

/** What a document looked like just before an edit replaced it. */
export interface MakeArtifactVersion {
  id: string;
  title: string;
  content: string;
  summary?: string;
  /** When it was replaced. */
  at: string;
  /** Who replaced it: Zeus, the user by hand, or a restore of an older version. */
  by: "zeus" | "user" | "restore";
}

export interface MakeArtifact {
  id: string;
  title: string;
  type: MakeArtifactType;
  content: string; // Markdown or HTML (when type === "html")
  summary?: string;
  channelId?: string;
  pinnedToSidebar: boolean;
  createdAt: string;
  updatedAt: string;
  /** Earlier versions, newest first. Kept on disk only; the snapshot carries `versionCount` instead. */
  versions?: MakeArtifactVersion[];
  versionCount?: number;
}

/** A document as the state lists it. Its text is fetched when it is opened, or every update would carry them all. */
export type DocumentSummary = Omit<MakeArtifact, "content" | "versions"> & {
  /** A web page's picture, when there is one: the last part of its address. */
  picture?: string;
};

export interface StandingRule {
  id: string;
  name: string;
  description: string;
  actionType: DuetApprovalAction["type"] | "any";
  matchPattern?: string; // optional substring/project filter
  mode: "auto_allow" | "always_ask";
  enabled: boolean;
  createdAt: string;
}

export interface DuetMemoryItem {
  id: string;
  /** The channel this note belongs to. Without one it is for every channel. */
  channelId?: string;
  category: "preference" | "project" | "workflow" | "fact";
  content: string;
  pinned?: boolean;
  createdAt: string;
  /** A short key, like "voice-plan". Only one active note can have it where both would be seen. */
  subject?: string;
  /** The document, file or session it sums up, to be read before it is stated. */
  sourceRef?: string;
  /** When it stopped being true. It is kept and can be found, but Zeus no longer goes by it. */
  endedAt?: string;
  /** The note that took its place. */
  replacedBy?: string;
}

export type DuetLoopStatus = "open" | "waiting" | "done";
export type DuetLoopPriority = "high" | "normal" | "low";
export type DuetLoopOwner = "user" | "zeus" | "t3_session";

export interface DuetLoop {
  id: string;
  /** The channel this task belongs to. The main chat still sees them all. */
  channelId?: string;
  title: string;
  notes?: string;
  status: DuetLoopStatus;
  priority: DuetLoopPriority;
  owner: DuetLoopOwner;
  dueAt?: string;
  threadId?: string;
  projectId?: string;
  source?: "chat" | "voice" | "manual" | "proactive";
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface DuetSettings {
  theme: "system" | "light" | "dark";
  userInitials?: string;
  coordinatorThreadId: string | null;
  coordinatorProjectId: string | null;
  coordinatorProviderInstanceId: string | null;
  coordinatorModel: string | null;
  morningBriefEnabled: boolean;
  morningBriefTime: string; // "08:30" (24h HH:MM)
  lastMorningBriefDate: string | null; // YYYY-MM-DD
  eodWrapEnabled?: boolean;
  eodWrapTime?: string; // "18:00" (24h HH:MM)
  /** A morning brief was asked for and its turn has not begun. A restart meanwhile starts it again. */
  briefAskedAt?: string | null;
  /** The same for the end-of-day wrap-up. */
  eodAskedAt?: string | null;
  lastEodWrapDate?: string | null; // YYYY-MM-DD
  proactiveCheckInEnabled: boolean;
  proactiveCheckInIntervalMin: number; // e.g., 30
  sessionWatchIntervalSec: number; // e.g., 4
  notifyOnSessionComplete: boolean;
  notifyOnSessionError: boolean;
  notifyOnNeedsInput: boolean;
  notifyOnPrChecks?: boolean;
  /** Zeus answers routine questions of finished sessions by itself. Off unless the user turns it on. See docs/zeus-answer.md. */
  answerRoutine?: boolean;
  /** A phone alert for each finished reply in a chat that no device has open. On unless the user turns it off. */
  notifyOnReply?: boolean;
  browserNotifications?: boolean;
  voiceId?: string;
  voiceRate?: number;
  voiceAutoListen?: boolean;
  /** Silence after a finished thought before a call sends it. Unfinished phrases wait longer. */
  voicePauseMs?: number;
  /** Voice the sentences after the first in groups of up to three. */
  voiceGrouping?: boolean;
  /** A test that changes nothing in a call: beside it, a directly asked Claude is timed. Off unless turned on. See docs/voice-shadow.md. */
  voiceShadow?: boolean;
  voiceCoordinatorThreadId?: string | null;
  /** The hidden session that puts a command into one plain sentence for an approval card. */
  commandReaderThreadId?: string | null;
  /** The hidden session that reads a finished reply the rules called clean. */
  outcomeReaderThreadId?: string | null;
  /** The hidden session that answers routine questions. */
  routineReaderThreadId?: string | null;
  voiceCoordinatorProviderInstanceId?: string | null;
  voiceCoordinatorModel?: string | null;
}

/** How many messages from Zeus the user has not seen. `rev` grows each time the number changes, so an older one is told apart. */
export interface IconBadge { count: number; rev: number }

export interface DuetWorkspaceSnapshot {
  /** Which run of Zeus made it, and its number there. An answer that was overtaken by a newer state is not shown. */
  made?: { run: string; n: number };
  connected: boolean;
  httpsUrl?: string | null;
  connection: Omit<T3ConnectionConfig, "accessToken"> | null;
  connectionError: string | null;
  coordinator: {
    threadId: string | null;
    title: string | null;
    status: string;
    providerInstanceId: string | null;
    model: string | null;
    link: string | null;
    busy: boolean;
  };
  voiceCoordinator?: {
    threadId: string | null;
    title: string | null;
    status: string;
    providerInstanceId: string | null;
    model: string | null;
    modelLabel?: string | null;
    busy: boolean;
  };
  settings: DuetSettings;
  /** The number for the app's icon. See `DuetStore.badge`. */
  badge?: IconBadge;
  groups: DuetChannelGroup[];
  channels: DuetChannel[];
  messagesByChannel: Record<string, DuetMessage[]>;
  artifacts: DocumentSummary[];
  rules: StandingRule[];
  memories: DuetMemoryItem[];
  loops: DuetLoop[];
  pendingCards: DuetCard[];
  /** Zeus's own-initiative work, in brief. The For you tab asks for the rest when `rev` changes. */
  proactive?: import("./duet/proactive.js").ProactiveSummary;
  /** Whether a T3 approval can be answered here, and in one sentence why not. */
  approvals?: import("./duet/approvals.js").ApprovalsStatus;
  t3: {
    projects: T3Project[];
    threads: T3Thread[];
    pendingRequests: T3PendingRequest[];
    capabilities: T3ProviderCapability[];
    scheduledTasks: T3ScheduledTask[];
    linkedEnvironments: T3LinkedEnvironment[];
    lastSyncedAt: string | null;
  };
}
