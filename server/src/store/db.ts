import { LIVE_MESSAGES, MessageHistory } from "./history.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_VOICE_ID, resolveVoiceId } from "../voice.js";
import { loadReactions, withReaction } from "../duet/reactions.js";
import { recordVersion, restoreVersion } from "../duet/documents.js";
import { isInternalSessionEvent } from "../duet/internalThreads.js";
import { ARTIFACT_TYPES } from "../types.js";
import type {
  DuetAttachment,
  DuetCard,
  DuetChannel,
  DuetChannelGroup,
  DuetLoop,
  DuetMemoryItem,
  DuetMessage,
  DuetReaction,
  DuetSettings,
  IconBadge,
  MakeArtifact,
  StandingRule,
  T3ConnectionConfig,
} from "../types.js";
import { computerTimeZone, datesIn, dayInZone } from "../duet/dates.js";
import { settleDueDate } from "../duet/dueDate.js";
import { clashOf } from "../duet/notes.js";
import type { NoteRefusal } from "../duet/noteBlocks.js";

export interface PersistedDuetState {
  /** The icon's number. Only messages after `since` count, so an update does not start with hundreds. */
  badge?: IconBadge & { since: string };
  recoveries?: Record<string, import("../duet/recovery.js").Recovery>;
  usageWarned?: import("../duet/usage.js").UsageWarned;
  watch?: {
    at: string;
    /** The newest session seen on each other computer, by that computer's clock. A later one is new. Empty: it had none yet. */
    computers?: Record<string, string>;
    /** When a computer went out of T3's list of links. */
    unlinked?: Record<string, string>;
    threads: Record<string, { run: string | null; status: string; count: number; handled?: string; attempts?: number; zeus?: string; /** Zeus was woken for it. */ zeusTold?: true }>;
    /** Runs the user stopped from here, by session, until the stop is reported. */
    stopped?: Record<string, string | null>;
    /** Questions from final replies that the user has answered, by session. Never the answers. */
    answered?: Record<string, import("../duet/answered.js").AnsweredQuestion[]>;
  };
  push?: import("../duet/push.js").PushState;
  /** Which replies have reached the chat, by thread. */
  replies?: Record<string, import("../duet/replies.js").ReplyLedger>;
  /** Routines started with "Run now", by session, until they are told: these always show that they ran. */
  askedRuns?: Record<string, number>;
  /** Where a session ended before a message with files went to it: T3 takes no id with files. */
  fileSends?: Array<{ id: string; base: number }>;
  /** When Zeus took a question of a session by itself, by session, since the user last dealt with it. */
  routine?: Record<string, string[]>;
  /** Forms carried out lately, and what each one made, so that one sent again after a restart does not make it twice. */
  formsSent?: Array<{ id: string; made: string }>;
  /** Notes that were not saved and why, until the Zeus that wrote them, in the chat or in a call, has been told in that channel. */
  notesRefused?: Array<NoteRefusal & { voice: boolean; channelId: string }>;
  /** Requests that were carried out as a command on reviews, newest last. They outlive their messages. */
  commandsUsed?: string[];
  version: 1;
  connection: T3ConnectionConfig | null;
  settings: DuetSettings;
  groups: DuetChannelGroup[];
  channels: DuetChannel[];
  messagesByChannel: Record<string, DuetMessage[]>;
  artifacts: MakeArtifact[];
  rules: StandingRule[];
  memories: DuetMemoryItem[];
  loops: DuetLoop[];
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * A finished message from Zeus that the chat shows. A reply still being written, or still awaited, is not one yet,
 * and one spoken in a call was heard.
 */
const countsForBadge = (m: DuetMessage): boolean =>
  m.role === "assistant" && !m.streaming && !m.late && m.source !== "voice" && !isInternalSessionEvent(m) &&
  Boolean(m.content?.trim() || m.cards?.length || m.attachments?.length);

/** Brings saved reactions up to date. An answer cut off by a restart is never sent later, unseen. */
function loadMessages(channels: Record<string, DuetMessage[]>, replies: PersistedDuetState["replies"]): Record<string, DuetMessage[]> {
  const coming = new Set(Object.values(replies ?? {}).flatMap((r) => r.turns.filter((t) => !t.done).map((t) => t.messageId)));
  for (const [channelId, list] of Object.entries(channels)) {
    if (!Array.isArray(list)) continue;
    const again = new Set(list.flatMap((m) => (m.streaming && !coming.has(m.id) && m.unsent) || []));
    if (again.size) {
      // Zeus stopped before T3 heard of these, so they wait to be sent, as if it had been busy.
      channels[channelId] = list.filter((m) => !(m.streaming && m.unsent?.length));
      for (const m of list) if (again.has(m.id)) m.deliveryStatus = "waiting";
    }
    for (const msg of channels[channelId]) {
      if (msg.streaming) {
        // Nothing is left waiting for this reply, so it would show as thinking forever.
        const late = coming.has(msg.id);
        const note = msg.unsent && !late ? "**Zeus restarted before this was sent to T3, so nothing was done.** Ask again if you still want it."
          : late ? "**Zeus restarted before this reply finished.** If T3 finished it, it will appear here."
          : "**Zeus restarted before this reply finished.** The work may have carried on in T3.";
        Object.assign(msg, { streaming: false, failed: true, unsent: undefined, ...(late ? { late } : {}), content: [msg.content, note].filter(Boolean).join("\n\n"),
          activities: msg.activities?.map((a) => a.status === "running" ? { ...a, status: "error" as const } : a) });
      }
      if (msg.reactions) msg.reactions = loadReactions(msg.reactions, msg.updatedAt ?? msg.createdAt);
      for (const card of msg.cards ?? []) {
        // An answer that was still waiting out its undo time is not sent after a restart, and one on its way is not sent again.
        if (card.answer?.state === "waiting") Object.assign(card.answer, { state: "failed", note: "Zeus restarted before this was sent, so nothing went out. Answer again." });
        else if (card.answer?.state === "sending") {
          Object.assign(card.answer, { state: "unsure", note: "Zeus restarted while sending this. Check the session before answering again." });
          card.metadata = { ...card.metadata, unsure: true };
        }
        if (card.handed?.state === "sending") {
          Object.assign(card.handed, { state: "unsure", note: "Zeus restarted while sending its answer." });
          card.metadata = { ...card.metadata, unsure: true };
        }
      }
      const answer = msg.reactionAnswer;
      if (answer?.state === "waiting") {
        Object.assign(answer, { state: "failed", note: "Zeus restarted first, so no answer was sent." });
      } else if (answer?.state === "sending") {
        Object.assign(answer, { state: "unsure", note: "Zeus restarted while sending this. Check whether it arrived." });
      }
    }
  }
  return channels;
}

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

/** The words a new Zeus starts with. */
const WORDS = {
  everything: "Everything in one place: your sessions, the summaries, and what needs you.",
  brief: "The morning brief each day: what is running, what is stuck, and what needs your decision.",
  triage: "Start, follow and steer several sessions at once.",
  prs: "Pull requests: failing checks, review comments and the fixes that follow.",
  welcome: "Welcome to **Zeus**. I'm connected to T3 Code on your computer and keep an eye on your sessions.\n\nAsk me to start a session, tell you what is running or stuck, keep a task for you, or write the **Morning brief**. What a session asks, and what it finishes, shows up here.",
};
/** The same texts as older versions wrote them. Saved data that still has one word for word gets today's; anything the user changed is left alone. */
const WORDS_BEFORE: Record<string, string> = {
  "Your continuous chief-of-staff feed across all T3 Code projects, sessions, briefs, and approvals.": WORDS.everything,
  "Daily executive briefings synthesizing active T3 Code threads, PR checks, and priorities.": WORDS.brief,
  "Coordinate parallel coding sessions, worktrees, and cross-provider handoffs in T3 Code.": WORDS.triage,
  "Track open pull requests, CI checks, review comments, and follow-up fixes.": WORDS.prs,
  "Welcome to **Zeus for T3**. I'm attached to your T3 Code control plane and ready to act as your always-on Master Chief of Staff.\n\nAsk me to spin up parallel T3 Code sessions (across Claude, Codex, Antigravity, or any configured provider), track open loops and PR checks, run a **Morning Brief**, or draft a living brief in **Make**.": WORDS.welcome,
};
/** Swaps the starting texts of older versions for today's, in place. */
function renewWords(state: PersistedDuetState): PersistedDuetState {
  for (const c of state.channels) if (c.description && WORDS_BEFORE[c.description]) c.description = WORDS_BEFORE[c.description];
  const first = state.messagesByChannel.everything?.[0];
  if (first && WORDS_BEFORE[first.content]) first.content = WORDS_BEFORE[first.content];
  return state;
}

function createDefaultState(): PersistedDuetState {
  const now = nowIso();
  return {
    version: 1,
    connection: null,
    settings: {
      theme: "system",
      userInitials: "ME",
      coordinatorThreadId: null,
      coordinatorProjectId: null,
      coordinatorProviderInstanceId: null,
      coordinatorModel: null,
      morningBriefEnabled: true,
      morningBriefTime: "08:30",
      lastMorningBriefDate: null,
      eodWrapEnabled: false,
      eodWrapTime: "18:00",
      lastEodWrapDate: null,
      proactiveCheckInEnabled: true,
      proactiveCheckInIntervalMin: 30,
      sessionWatchIntervalSec: 4,
      notifyOnSessionComplete: true,
      notifyOnSessionError: true,
      notifyOnNeedsInput: true,
      notifyOnPrChecks: true,
      answerRoutine: false,
      notifyOnReply: true,
      browserNotifications: true,
      voiceId: DEFAULT_VOICE_ID,
      voiceRate: 1.04,
      voiceAutoListen: true,
      voicePauseMs: 1500,
      voiceGrouping: false,
      voiceCoordinatorThreadId: null,
      voiceCoordinatorProviderInstanceId: null,
      voiceCoordinatorModel: null,
    },
    groups: [
      { id: "grp_workflows", name: "Workflows", collapsed: false, order: 0 },
      { id: "grp_projects", name: "Projects", collapsed: false, order: 1 },
    ],
    channels: [
      {
        id: "everything",
        name: "Everything",
        icon: "sparkles",
        description: WORDS.everything,
        groupId: null,
        isSystem: true,
        unreadCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "ch_morning_brief",
        name: "morning-brief",
        icon: "sun",
        description: WORDS.brief,
        groupId: "grp_workflows",
        systemInstructions:
          "Focus on concise daily briefings, priorities, stalled threads, and decisions waiting on the user.",
        unreadCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "ch_session_triage",
        name: "session-triage",
        icon: "git-branch",
        description: WORDS.triage,
        groupId: "grp_workflows",
        systemInstructions:
          "Help launch, monitor, steer, and synthesize outputs across parallel T3 Code coding sessions.",
        unreadCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "ch_pr_watch",
        name: "pr-watch",
        icon: "git-pull-request",
        description: WORDS.prs,
        groupId: "grp_workflows",
        systemInstructions:
          "Monitor pull requests linked to T3 Code threads, highlight failing checks, and propose targeted fix sessions.",
        unreadCount: 0,
        createdAt: now,
        updatedAt: now,
      },
    ],
    messagesByChannel: {
      everything: [
        {
          id: uid("msg"),
          channelId: "everything",
          role: "assistant",
          source: "proactive",
          content:
            WORDS.welcome,
          createdAt: now,
        },
      ],
      ch_morning_brief: [],
      ch_session_triage: [],
      ch_pr_watch: [],
    },
    artifacts: [
      {
        id: "art_welcome_playbook",
        title: "Zeus for T3 — Orchestration Playbook",
        type: "doc",
        summary: "Quick reference for orchestrating T3 Code sessions, open loops, standing rules, and executive briefs.",
        pinnedToSidebar: true,
        createdAt: now,
        updatedAt: now,
        content: `# Zeus for T3 — Orchestration Playbook

Welcome to your **Make** workspace. Living artifacts created during conversations (Morning briefs, evening summaries, architecture docs, session digests, interactive HTML dashboards) live here and can be pinned to your sidebar.

## What Zeus Can Orchestrate in T3 Code

- **Launch Parallel Sessions:** Spin up new top-level T3 Code threads in any project or isolated git worktree, choosing the best provider & model per job.
- **Steer Active Sessions:** Send follow-up prompts, switch models mid-thread, or interrupt stalled runs.
- **Executive Session & PR Radar:** Zeus watches all T3 Code threads and PR checks in the background, posting outcome briefings in **Everything** when runs finish, fail, pause for input, or change CI status.
- **Open Loops & Commitments:** Track follow-ups across chat, voice, and delegated coding sessions so no ball is ever dropped.
- **Approval Cards & Standing Rules:** High-impact actions surface interactive cards (*Allow once*, *Always allow*, *Deny*) governed by **Settings → Rules**.
- **Morning brief, evening summary & routines:** Trigger briefs anytime or schedule recurring T3 Code tasks from the **Tasks** tab.
`,
      },
    ],
    rules: [
      {
        id: "rule_launch_ask",
        name: "Confirm before launching full-access sessions",
        description: "Ask with a Recommendation Card before Zeus launches a new T3 Code session unless explicitly requested.",
        actionType: "launch_session",
        mode: "always_ask",
        enabled: false,
        createdAt: now,
      },
      {
        id: "rule_interrupt_ask",
        name: "Ask before stopping running sessions",
        description: "Always confirm before Zeus interrupts an active coding agent turn.",
        actionType: "interrupt_session",
        mode: "always_ask",
        enabled: true,
        createdAt: now,
      },
    ],
    memories: [
      {
        id: "mem_default_1",
        category: "workflow",
        content: "Prefer concise, action-oriented updates with direct links to T3 Code threads whenever reporting session progress.",
        pinned: true,
        createdAt: now,
      },
    ],
    loops: [],
  };
}

/** An older Zeus kept whatever a model wrote, and the app can only show words. */
const inWords = (v: unknown): string => typeof v === "string" ? v : v === undefined || v === null ? "" : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join("\n") : JSON.stringify(v);
const readable = (a: MakeArtifact): MakeArtifact => ({
  ...a, title: inWords(a.title) || "Untitled Artifact", summary: inWords(a.summary), content: inWords(a.content),
  type: ARTIFACT_TYPES.includes(a.type) ? a.type : "doc",
  ...(Array.isArray(a.versions) ? { versions: a.versions.map((v) => ({ ...v, title: inWords(v.title), content: inWords(v.content) })) } : {}),
});

/** The rule Zeus itself put in every data folder up to 21.4. It allowed nothing any more. A rule the user made or changed is another one. */
const isDeadRule = (r: StandingRule | null) => r?.id === "rule_read_only" && r.name === "Auto-allow read-only inspections" && r.actionType === "any" && r.matchPattern === "read" && r.mode === "auto_allow";

/** Saved state with the parts it lacks filled in. */
function complete(parsed: Partial<PersistedDuetState>): PersistedDuetState {
  const defaults = createDefaultState();
  return renewWords({
    ...defaults,
    ...parsed,
    settings: {
      ...defaults.settings,
      ...(parsed.settings ?? {}),
      voiceId: resolveVoiceId(parsed.settings?.voiceId) ?? DEFAULT_VOICE_ID,
    },
    groups: Array.isArray(parsed.groups) ? parsed.groups : defaults.groups,
    channels: Array.isArray(parsed.channels) && parsed.channels.length > 0 ? parsed.channels : defaults.channels,
    messagesByChannel: loadMessages(parsed.messagesByChannel ?? defaults.messagesByChannel, parsed.replies),
    artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts.filter((a) => a && typeof a === "object").map(readable) : defaults.artifacts,
    rules: Array.isArray(parsed.rules) ? parsed.rules.filter((r) => !isDeadRule(r)) : defaults.rules,
    memories: Array.isArray(parsed.memories)
        ? parsed.memories.filter((m) => m && typeof m === "object").map((m) => ({ ...m, content: inWords(m.content) })) : defaults.memories,
    loops: Array.isArray(parsed.loops) ? parsed.loops : defaults.loops,
  });
}

export class DuetStore {
  readonly dataDir: string;
  readonly history: MessageHistory;
  private readonly statePath: string;
  /** The save before the newest one, for when state.json comes back damaged. */
  private readonly backupPath: string;
  /** Size of the state.json this store wrote or read. A file that differs is not ours and never becomes the backup. */
  private goodSize = -1;
  private state: PersistedDuetState;
  private saveTimer: NodeJS.Timeout | null = null;
  private unsavedSince: number | null = null;

  constructor(dataDir?: string) {
    this.dataDir = dataDir || path.resolve(process.cwd(), ".duet-data");
    this.statePath = path.join(this.dataDir, "state.json");
    this.backupPath = this.statePath + ".bak";
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this.history = new MessageHistory(this.dataDir);
    this.keepCopyBeforeHistory();
    this.state = this.load();
  }

  /** Once, before the first message ever moves out of state.json. */
  private keepCopyBeforeHistory(): void {
    const copy = path.join(this.dataDir, "state.before-history.json");
    if (fs.existsSync(this.statePath) && !fs.existsSync(copy)) fs.copyFileSync(this.statePath, copy);
  }

  /** Waits out a short lock, as from a file sync or a virus scan. */
  private readWhole(file: string): string {
    for (let tries = 5; ; tries--) {
      try {
        return fs.readFileSync(file, "utf8");
      } catch (err) {
        if (!tries) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    }
  }

  /** What a saved file holds, or null when there is none or it is damaged. A damaged one is kept under another name. */
  private open(file: string): Partial<PersistedDuetState> | null {
    if (!fs.existsSync(file)) return null;
    // Throws when the file is only out of reach: saving over it would lose every chat and setting in it.
    const raw = this.readWhole(file);
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedDuetState> | null;
      if (parsed?.settings || parsed?.messagesByChannel || parsed?.channels) return parsed;
      throw new Error("nothing saved in it");
    } catch (err) {
      const kept = `state.damaged-${Date.now()}${file === this.backupPath ? "-backup" : ""}.json`;
      fs.copyFileSync(file, path.join(this.dataDir, kept));
      console.warn(`[ZeusStore] ${path.basename(file)} is damaged. Kept it as ${kept}:`, err instanceof Error ? err.message : err);
      return null;
    }
  }

  private load(): PersistedDuetState {
    const had = fs.existsSync(this.statePath), newest = this.open(this.statePath);
    if (newest) {
      this.goodSize = fs.statSync(this.statePath).size;
      return complete(newest);
    }
    const copyFrom = fs.existsSync(this.backupPath) ? fs.statSync(this.backupPath).mtime : null;
    const copy = this.open(this.backupPath), state = copy ? complete(copy) : createDefaultState();
    // A first start has no file, no copy of one and no history.
    if (had || copyFrom || this.history.channels().length) {
      const when = copyFrom?.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: computerTimeZone() });
      const what = had ? "was damaged" : "was missing";
      const id = uid("msg"), createdAt = nowIso();
      (state.messagesByChannel.everything ??= []).push({ id, createdAt, channelId: "everything", role: "assistant", source: "proactive", content: copy
        ? `**My saved data ${what} when I started, so I went back to my last good copy, from ${when}.** Anything newer than that is gone, so please check your latest messages and tasks.`
        : `**My saved data ${what} when I started, and there was no good copy to go back to.** I had to start empty: chats, tasks, notes and settings are gone from here.${had || copyFrom ? " The damaged file is still in my data folder on the PC." : ""} Older messages may still show when you scroll up.` });
      const channel = state.channels.find((ch) => ch.id === "everything");
      if (channel) channel.unreadCount += 1;
      // The icon's number begins with this one when it begins anew.
      state.badge ??= { since: new Date(Date.parse(createdAt) - 1).toISOString(), count: 0, rev: Date.now() };
      console.warn(`[ZeusStore] state.json ${what}. Started ${copy ? `from the copy of ${when}` : "empty"}.`);
    }
    this.writeNow(state);
    return state;
  }

  private writeNow(state: PersistedDuetState): void {
    const tmp = `${this.statePath}.tmp`, text = Buffer.from(JSON.stringify(state, null, 2));
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeFileSync(fd, text);
      // On the disk before it takes the old file's place. After a power cut the new name could else lead to zeros.
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.keepBackup();
    fs.renameSync(tmp, this.statePath);
    this.goodSize = text.length;
    try {
      fs.chmodSync(this.statePath, 0o600);
    } catch {
      // no-op on Windows
    }
  }

  /** The file about to be replaced becomes the backup, if it is still as it was saved. state.json itself stays in place. */
  private keepBackup(): void {
    try {
      if (!this.stillGood()) return;
      const next = `${this.backupPath}.tmp`;
      fs.rmSync(next, { force: true });
      try { fs.linkSync(this.statePath, next); } catch { fs.copyFileSync(this.statePath, next); }
      fs.renameSync(next, this.backupPath);
    } catch (err) {
      // The older backup stays, and saving goes on.
      console.warn("[ZeusStore] No new backup this time:", err instanceof Error ? err.message : err);
    }
  }

  private stillGood(): boolean {
    let fd: number;
    try { fd = fs.openSync(this.statePath, "r"); } catch { return false; }
    try {
      const { size } = fs.fstatSync(fd), ends = Buffer.alloc(2);
      if (size !== this.goodSize || size < 2) return false;
      fs.readSync(fd, ends, 0, 1, 0);
      fs.readSync(fd, ends, 1, 1, size - 1);
      return ends.toString() === "{}";
    } finally {
      fs.closeSync(fd);
    }
  }

  scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    // Changes that keep coming, like a reply being written, must not push the save away for good.
    this.unsavedSince ??= Date.now();
    const wait = Math.max(0, Math.min(350, this.unsavedSince + 2000 - Date.now()));
    this.saveTimer = setTimeout(() => this.saveOrRetry(), wait);
  }

  private saveOrRetry(): void {
    this.saveTimer = null;
    try {
      this.writeNow(this.state);
      this.unsavedSince = null;
    } catch (err) {
      console.error("[DuetStore] Failed to persist state, trying again:", err instanceof Error ? err.message : err);
      this.saveTimer = setTimeout(() => this.saveOrRetry(), 2000);
      this.saveTimer.unref();
    }
  }

  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.writeNow(this.state);
    this.unsavedSince = null;
  }

  getState(): PersistedDuetState {
    return this.state;
  }

  setConnection(conn: T3ConnectionConfig | null): void {
    this.state.connection = conn;
    this.scheduleSave();
  }

  updateSettings(patch: Partial<DuetSettings>): DuetSettings {
    this.state.settings = { ...this.state.settings, ...patch };
    this.scheduleSave();
    return this.state.settings;
  }

  // Channels & Groups
  createGroup(name: string): DuetChannelGroup {
    const group: DuetChannelGroup = {
      id: uid("grp"),
      name: name.trim(),
      collapsed: false,
      order: this.state.groups.length,
    };
    this.state.groups.push(group);
    this.scheduleSave();
    return group;
  }

  toggleGroupCollapsed(groupId: string): void {
    const g = this.state.groups.find((x) => x.id === groupId);
    if (g) {
      g.collapsed = !g.collapsed;
      this.scheduleSave();
    }
  }

  createChannel(input: {
    name: string;
    icon?: string;
    description?: string;
    groupId?: string | null;
    linkedProjectId?: string | null;
    systemInstructions?: string;
  }): DuetChannel {
    const now = nowIso();
    const channel: DuetChannel = {
      id: uid("ch"),
      name: input.name.trim().toLowerCase().replace(/\s+/g, "-"),
      icon: input.icon || "hash",
      description: input.description?.trim() || "",
      groupId: input.groupId ?? this.state.groups[0]?.id ?? null,
      linkedProjectId: input.linkedProjectId ?? null,
      linkedThreadIds: [],
      systemInstructions: input.systemInstructions?.trim() || "",
      unreadCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.state.channels.push(channel);
    this.state.messagesByChannel[channel.id] = [];
    this.scheduleSave();
    return channel;
  }

  updateChannel(channelId: string, patch: Partial<DuetChannel>): DuetChannel | null {
    const ch = this.state.channels.find((c) => c.id === channelId);
    if (!ch) return null;
    Object.assign(ch, patch, { updatedAt: nowIso() });
    this.scheduleSave();
    return ch;
  }

  deleteChannel(channelId: string): boolean {
    const ch = this.state.channels.find((c) => c.id === channelId);
    if (!ch || ch.isSystem) return false;
    this.state.channels = this.state.channels.filter((c) => c.id !== channelId);
    delete this.state.messagesByChannel[channelId];
    this.history.remove(channelId);
    // Its tasks and notes stay, for everyone. A note whose subject is taken out there says which channel it was about.
    for (const note of this.state.memories) {
      if (note.channelId !== channelId || note.endedAt || !clashOf(this.state.memories, { subject: note.subject }, note.id)) continue;
      const plain = `${note.subject} (#${ch.name})`;
      note.subject = plain;
      for (let n = 2; clashOf(this.state.memories, { subject: note.subject }, note.id); n++) note.subject = `${plain} ${n}`;
    }
    for (const r of this.state.notesRefused ?? []) if (r.channelId === channelId) r.channelId = "everything";
    for (const item of [...this.state.loops, ...this.state.memories]) if (item.channelId === channelId) delete item.channelId;
    this.scheduleSave();
    return true;
  }

  markChannelRead(channelId: string): void {
    const ch = this.state.channels.find((c) => c.id === channelId);
    if (ch && ch.unreadCount > 0) {
      ch.unreadCount = 0;
      this.scheduleSave();
    }
  }

  /** Moves the saved read position forward to `messageId`. It never moves back. True when it changed. */
  setLastRead(channelId: string, messageId: string): boolean {
    const ch = this.state.channels.find((c) => c.id === channelId);
    const list = this.state.messagesByChannel[channelId];
    const to = list?.findIndex((m) => m.id === messageId) ?? -1;
    if (!ch || !list || to < 0) return false;
    // A saved one that has slid out of the live list is older than everything in it.
    if (ch.lastReadMessageId && to <= list.findIndex((m) => m.id === ch.lastReadMessageId)) return false;
    ch.lastReadMessageId = messageId;
    ch.lastReadAt = list[to].createdAt;
    this.scheduleSave();
    return true;
  }

  /** A reply is taking the place of a message the user had seen, so that one is no longer the last they saw. */
  unsee(channelId: string, messageId: string): void {
    const ch = this.state.channels.find((c) => c.id === channelId);
    if (!ch || ch.lastReadMessageId !== messageId) return;
    const list = this.state.messagesByChannel[channelId] ?? [], before = list[list.findIndex((m) => m.id === messageId) - 1];
    ch.lastReadMessageId = before?.id;
    ch.lastReadAt = before?.createdAt;
    this.scheduleSave();
  }

  /**
   * Every message from Zeus that has not been on screen, chat by chat. An event that was posted to several chats
   * is one event: once the user saw any copy, none of its copies is left.
   */
  private unseen(): Map<string, DuetMessage[]> {
    const since = (this.state.badge ?? this.badgeStart()).since;
    const all = new Map(this.state.channels.map((ch) => [ch.id, this.unseenIn(ch, since)]));
    const copies = new Set([...all.values()].flat().flatMap((m) => m.sameAs ?? []));
    if (!copies.size) return all;
    const seen = new Set<string>();
    for (const [id, left] of all) {
      for (const m of this.state.messagesByChannel[id] ?? []) {
        if (m.sameAs && copies.has(m.sameAs) && countsForBadge(m) && !left.includes(m)) seen.add(m.sameAs);
      }
    }
    for (const [id, left] of all) all.set(id, left.filter((m) => !m.sameAs || !seen.has(m.sameAs)));
    return all;
  }

  /** The messages from Zeus in one chat that came after the last one the user had on screen. */
  private unseenIn(ch: DuetChannel, since: string): DuetMessage[] {
    const list = this.state.messagesByChannel[ch.id] ?? [];
    const read = ch.lastReadMessageId ? list.findIndex((m) => m.id === ch.lastReadMessageId) : -1;
    // One that has slid out of the list, or was removed, is found by its time.
    const readAt = read < 0 && ch.lastReadMessageId ? ch.lastReadAt : undefined;
    return list.filter((m, i) => i > read && countsForBadge(m) && m.createdAt > since && (!readAt || m.createdAt > readAt));
  }

  /**
   * The number for the app's icon: every message from Zeus the user has not seen, in all chats. This is the only
   * place it is worked out. A message with a card is one message, and so is one event posted to several chats.
   * The user's own never count.
   */
  badge(): IconBadge {
    const kept = this.state.badge ?? this.badgeStart();
    const left = [...this.unseen().values()].flat();
    const count = left.filter((m) => !m.sameAs).length + new Set(left.flatMap((m) => m.sameAs ?? [])).size;
    if (count !== kept.count) {
      kept.count = count;
      // Also larger than any from before a restart, or from a clock that was set back.
      kept.rev = Math.max(kept.rev + 1, Date.now());
      this.scheduleSave();
    }
    return { count, rev: kept.rev };
  }

  /**
   * The same, chat by chat, for the dots in the menu. A chat has a dot exactly when something in it is part of the
   * icon's number. An event shown in two chats is in both of these and once in the number.
   */
  unseenByChat(): Record<string, number> {
    return Object.fromEntries([...this.unseen()].map(([id, left]) => [id, left.length]));
  }

  private badgeStart() {
    this.scheduleSave();
    return this.state.badge = { since: nowIso(), count: 0, rev: Date.now() };
  }

  /** Whether this message is one of those the icon's number counts. */
  isUnseen(channelId: string, messageId: string): boolean {
    return Boolean(this.unseen().get(channelId)?.some((m) => m.id === messageId));
  }

  // Messages & Cards
  /** Small local log for diagnosing playback. Holds events and measurements, never speech. */
  logVoiceEvent(event: string, detail: string): void {
    const file = path.join(this.dataDir, "voice-events.log");
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 256_000) fs.renameSync(file, file + ".old");
      fs.appendFileSync(file, `${nowIso()} ${event} ${detail}\n`, { mode: 0o600 });
    } catch (err) {
      // Diagnostics must never break a reply.
      console.warn("[Zeus] Could not write the voice log:", err);
    }
  }

  addMessage(msg: Omit<DuetMessage, "id" | "createdAt"> & { id?: string; createdAt?: string }, incrementUnread = false): DuetMessage {
    const full: DuetMessage = {
      ...msg,
      id: msg.id ?? uid("msg"),
      createdAt: msg.createdAt ?? nowIso(),
    };
    if (!this.state.messagesByChannel[full.channelId]) {
      this.state.messagesByChannel[full.channelId] = [];
    }
    this.state.messagesByChannel[full.channelId].push(full);
    this.moveToHistory(full.channelId);
    const ch = this.state.channels.find((c) => c.id === full.channelId);
    if (ch) {
      ch.updatedAt = full.createdAt;
      if (incrementUnread) ch.unreadCount += 1;
    }
    this.scheduleSave();
    return full;
  }

  /** Closed only because its computer is not linked, which may change. After a month it counts as closed. */
  private setAside(card: DuetCard): boolean {
    const at = (card.metadata?.unlinked as { at?: string } | undefined)?.at;
    return Boolean(at) && Date.now() - Date.parse(at!) < 30 * 86_400_000;
  }

  /** Only the newest messages stay in state.json. The rest go to the history file, never away. */
  private moveToHistory(channelId: string): void {
    const list = this.state.messagesByChannel[channelId], cut = list.length - LIVE_MESSAGES;
    if (cut <= 0) return;
    // Anything still changing or waiting for the user has to stay within reach.
    const stays = (m: DuetMessage, index: number) => index >= cut || m.streaming || m.late || m.deliveryStatus === "waiting" || m.cards?.some((c) => c.status === "pending" || this.setAside(c));
    const old = list.filter((m, i) => !stays(m, i));
    try {
      this.history.add(channelId, old);
    } catch (err) {
      console.error("[Zeus] Could not write the history, so nothing was moved:", err instanceof Error ? err.message : err);
      return;
    }
    for (const m of list.slice(0, cut)) m.apart = true;
    this.state.messagesByChannel[channelId] = list.filter(stays);
  }

  /** Puts a message where it belongs by the time its reply was finished. */
  placeMessage(channelId: string, messageId: string, createdAt: string): void {
    const list = this.state.messagesByChannel[channelId], from = list?.findIndex((m) => m.id === messageId) ?? -1;
    if (from < 0) return;
    const ch = this.state.channels.find((c) => c.id === channelId);
    const [msg] = list.splice(from, 1);
    msg.createdAt = createdAt;
    let to = list.length;
    while (to > 0 && list[to - 1].createdAt > createdAt) to--;
    // What the user has read stays where it was, or everything in between would count as read.
    if (ch?.lastReadMessageId === messageId && to > from && from > 0) ch.lastReadMessageId = list[from - 1].id;
    list.splice(to, 0, msg);
    this.scheduleSave();
  }

  updateMessage(
    channelId: string,
    messageId: string,
    patch: Partial<DuetMessage>,
    skipPersist = false,
  ): DuetMessage | null {
    const list = this.state.messagesByChannel[channelId];
    if (!list) return null;
    const msg = list.find((m) => m.id === messageId);
    if (!msg) return null;
    Object.assign(msg, patch, { updatedAt: nowIso() });
    if (!skipPersist) this.scheduleSave();
    return msg;
  }

  removeMessage(channelId: string, messageId: string): boolean {
    const list = this.state.messagesByChannel[channelId];
    if (!list) return false;
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx < 0) return false;
    list.splice(idx, 1);
    this.scheduleSave();
    return true;
  }

  findLatestUserMessage(channelId: string): DuetMessage | null {
    const list = this.state.messagesByChannel[channelId];
    if (!list) return null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].role === "user") return list[i];
    }
    return null;
  }

  findMessage(messageId: string): { channelId: string; message: DuetMessage } | null {
    for (const [channelId, messages] of Object.entries(this.state.messagesByChannel)) {
      const message = messages.find((m) => m.id === messageId);
      if (message) return { channelId, message };
    }
    for (const channelId of Object.keys(this.state.messagesByChannel)) {
      const message = this.history.all(channelId).find((m) => m.id === messageId);
      if (message) return { channelId, message };
    }
    return null;
  }

  setReaction(message: DuetMessage, by: DuetReaction["by"], emoji: string, on: boolean): void {
    const next = withReaction(message.reactions, by, emoji, on, nowIso());
    message.reactions = next.length ? next : undefined;
    message.updatedAt = nowIso();
    if (!this.state.messagesByChannel[message.channelId]?.includes(message)) this.history.add(message.channelId, [message]);
    this.scheduleSave();
  }

  findCard(cardId: string): { channelId: string; message: DuetMessage; card: DuetCard } | null {
    for (const [channelId, messages] of Object.entries(this.state.messagesByChannel)) {
      for (const message of messages) {
        const card = message.cards?.find((c) => c.id === cardId);
        if (card) return { channelId, message, card };
      }
    }
    return null;
  }

  findCardByRequestId(threadId: string, requestId: string): DuetCard | null {
    for (const messages of Object.values(this.state.messagesByChannel)) {
      for (const message of messages) {
        const card = message.cards?.find((c) => c.kind === "t3_question" && c.threadId === threadId && c.requestId === requestId);
        if (card) return card;
      }
    }
    return null;
  }

  updateCard(cardId: string, patch: Partial<DuetCard>): DuetCard | null {
    const found = this.findCard(cardId);
    if (!found) return null;
    Object.assign(found.card, patch);
    this.scheduleSave();
    return found.card;
  }

  /** Cards closed because their computer was unlinked. */
  cardsSetAside(): DuetCard[] {
    return Object.values(this.state.messagesByChannel).flatMap((list) => list.flatMap((m) => (m.cards ?? []).filter((c) => c.status === "resolved" && c.metadata?.unlinked)));
  }

  getAllPendingCards(): DuetCard[] {
    const out: DuetCard[] = [];
    for (const messages of Object.values(this.state.messagesByChannel)) {
      for (const message of messages) {
        for (const card of message.cards ?? []) {
          if (card.status === "pending") out.push(card);
        }
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // Make Artifacts
  createArtifact(input: Omit<MakeArtifact, "id" | "createdAt" | "updatedAt">): MakeArtifact {
    const now = nowIso();
    const artifact: MakeArtifact = {
      ...input,
      id: uid("art"),
      createdAt: now,
      updatedAt: now,
    };
    this.state.artifacts.unshift(artifact);
    this.scheduleSave();
    return artifact;
  }

  /** A change to the text, title or summary keeps the version it replaces. `by` says who made it. */
  updateArtifact(id: string, patch: Partial<MakeArtifact>, by: "zeus" | "user" = "user", overOther = false): MakeArtifact | null {
    const art = this.state.artifacts.find((a) => a.id === id);
    if (!art) return null;
    const now = nowIso();
    recordVersion(art, patch, by, now, uid("ver"), overOther);
    Object.assign(art, patch, { updatedAt: now });
    this.scheduleSave();
    return art;
  }

  /** Puts an earlier version of a document back. */
  restoreArtifact(id: string, versionId: string): MakeArtifact | null {
    const art = this.state.artifacts.find((a) => a.id === id);
    if (!art || !restoreVersion(art, versionId, nowIso(), uid("ver"))) return null;
    this.scheduleSave();
    return art;
  }

  deleteArtifact(id: string): boolean {
    const before = this.state.artifacts.length;
    this.state.artifacts = this.state.artifacts.filter((a) => a.id !== id);
    if (this.state.artifacts.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  // Standing Rules
  addRule(input: Omit<StandingRule, "id" | "createdAt">): StandingRule {
    const rule: StandingRule = {
      ...input,
      id: uid("rule"),
      createdAt: nowIso(),
    };
    this.state.rules.unshift(rule);
    this.scheduleSave();
    return rule;
  }

  updateRule(id: string, patch: Partial<StandingRule>): StandingRule | null {
    const rule = this.state.rules.find((r) => r.id === id);
    if (!rule) return null;
    Object.assign(rule, patch);
    this.scheduleSave();
    return rule;
  }

  deleteRule(id: string): boolean {
    const before = this.state.rules.length;
    this.state.rules = this.state.rules.filter((r) => r.id !== id);
    if (this.state.rules.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  // Unified Shared Memory
  /** Saves a note, in place of the one with the id `replaces` if given. Throws, with nothing changed, when its subject is taken. */
  addMemory(input: Omit<DuetMemoryItem, "id" | "createdAt" | "endedAt" | "replacedBy">, replaces?: string): DuetMemoryItem {
    const old = replaces ? this.state.memories.find((m) => m.id === replaces && !m.endedAt) : undefined;
    if (replaces && !old) throw new Error("The note to replace is not there or has already ended.");
    if (clashOf(this.state.memories, input, replaces)) throw new Error(`There is already an active note on “${input.subject}”.`);
    const item: DuetMemoryItem = {
      ...input,
      id: uid("mem"),
      createdAt: nowIso(),
    };
    if (old) Object.assign(old, { endedAt: item.createdAt, replacedBy: item.id });
    this.state.memories.unshift(item);
    this.scheduleSave();
    return item;
  }

  /** The note is no longer true. It stays, for when the user asks what was so before. */
  endMemory(id: string): void {
    const note = this.state.memories.find((m) => m.id === id && !m.endedAt);
    if (!note) return;
    note.endedAt = nowIso();
    this.scheduleSave();
  }

  useCommand(clientId?: string): void {
    if (!clientId) return;
    this.state.commandsUsed = [...(this.state.commandsUsed ?? []), clientId].slice(-2000);
    this.scheduleSave();
  }

  freeCommand(clientId?: string): void {
    this.state.commandsUsed = this.state.commandsUsed?.filter((id) => id !== clientId);
  }

  keepRefusals(refused: NoteRefusal[], voice: boolean, channelId: string): void {
    if (!refused.length) return;
    (this.state.notesRefused ??= []).push(...refused.map((r) => ({ ...r, voice, channelId })));
    this.scheduleSave();
  }

  /** Zeus has been told of these. */
  dropRefusals(told: NoteRefusal[]): void {
    if (!told.length) return;
    this.state.notesRefused = this.state.notesRefused?.filter((r) => !told.includes(r));
    this.scheduleSave();
  }

  deleteMemory(id: string): boolean {
    const before = this.state.memories.length;
    this.state.memories = this.state.memories.filter((m) => m.id !== id);
    if (this.state.memories.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  // Chief-of-Staff Open Loops & Commitments
  addLoop(
    input: Omit<DuetLoop, "id" | "createdAt" | "updatedAt" | "status" | "priority" | "owner"> & {
      status?: DuetLoop["status"];
      priority?: DuetLoop["priority"];
      owner?: DuetLoop["owner"];
    },
  ): DuetLoop {
    const cleanTitle = input.title.trim().slice(0, 200);
    if (input.dueAt) input = { ...input, dueAt: settleDueDate(input.dueAt, dayInZone(Date.now(), computerTimeZone())) };
    // Avoid duplicate open loops with identical normalized titles
    const existing = this.state.loops.find(
      (l) => l.status !== "done" && l.channelId === (input.channelId || undefined) && l.title.trim().toLowerCase() === cleanTitle.toLowerCase(),
    );
    if (existing) {
      // Only what was given changes: adding a task again must not reset the rest of it.
      const { title: _title, source: _source, channelId: _channel, ...rest } = input;
      const updated = this.updateLoop(existing.id, Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)));
      return updated ?? existing;
    }

    const now = nowIso();
    const loop: DuetLoop = {
      id: uid("loop"),
      title: cleanTitle,
      notes: input.notes?.trim() ? input.notes.trim().slice(0, 800) : undefined,
      status: input.status ?? "open",
      priority: input.priority ?? "normal",
      owner: input.owner ?? "user",
      dueAt: input.dueAt?.trim() || undefined,
      threadId: input.threadId || undefined,
      projectId: input.projectId || undefined,
      channelId: input.channelId || undefined,
      source: input.source ?? "manual",
      createdAt: now,
      updatedAt: now,
      completedAt: input.status === "done" ? now : undefined,
    };
    this.state.loops.unshift(loop);
    // Keep total stored loops bounded (keep all open/waiting + last 40 done)
    const active = this.state.loops.filter((l) => l.status !== "done");
    const done = this.state.loops.filter((l) => l.status === "done").slice(0, 40);
    this.state.loops = [...active, ...done];
    this.scheduleSave();
    return loop;
  }

  updateLoop(id: string, patch: Partial<Omit<DuetLoop, "id" | "createdAt">>): DuetLoop | null {
    const loop = this.state.loops.find((l) => l.id === id);
    if (!loop) return null;
    const prevStatus = loop.status;
    // A date that is only repeated keeps the year it was saved for.
    if (patch.dueAt && !(patch.dueAt.trim() === loop.dueAt && datesIn(loop.dueAt).length)) patch = { ...patch, dueAt: settleDueDate(patch.dueAt, dayInZone(Date.now(), computerTimeZone())) };
    Object.assign(loop, patch, { updatedAt: nowIso() });
    if (patch.status === "done" && prevStatus !== "done") {
      loop.completedAt = nowIso();
    } else if (patch.status && patch.status !== "done") {
      loop.completedAt = undefined;
    }
    this.scheduleSave();
    return loop;
  }

  /** The main chat sees a channel's task as "Title (#channel)". */
  splitChannelTitle(title: string): { title: string; channelId?: string } {
    const m = /^(.+?)\s*\(#([^()]+)\)$/.exec(title.trim());
    const channel = m && this.state.channels.find((c) => c.name.toLowerCase() === m[2].trim().toLowerCase());
    return m && channel ? { title: m[1].trim(), channelId: channel.id } : { title: title.trim() };
  }

  /**
   * Tasks of the channel being talked in come before the same title elsewhere, and open ones before finished ones.
   * A part of a title is enough only when it fits a single task: a guess could close the wrong one. A longer title is
   * another task.
   */
  findLoopByTitle(query: string, channelId?: string, includeDone = false): DuetLoop | null {
    const named = this.splitChannelTitle(query), home = named.channelId ?? channelId;
    const norm = (s: string) => s.toLowerCase().replace(/[\s"'“”‘’]+/g, " ").replace(/[.!]+$/, "").trim();
    const q = norm(named.title);
    if (!q) return null;
    const rank = (l: DuetLoop) => Number(l.status === "done") * 2 + Number(Boolean(home) && l.channelId !== home);
    const all = this.state.loops.filter((l) => includeDone || l.status !== "done").sort((a, b) => rank(a) - rank(b));
    const exact = all.find((l) => norm(l.title) === q);
    if (exact) return exact;
    const words = ` ${q} `;
    const near = all.filter((l) => l.status !== "done" && ` ${norm(l.title)} `.includes(words));
    const mine = near.filter((l) => home && l.channelId === home);
    return near.length === 1 ? near[0] : mine.length === 1 ? mine[0] : null;
  }

  /** Whether part of a title fits more than one open task, so that nobody can say which is meant. */
  fitsSeveralLoops(query: string): boolean {
    const norm = (s: string) => s.toLowerCase().replace(/[\s"'“”‘’]+/g, " ").trim(), q = ` ${norm(this.splitChannelTitle(query).title)} `;
    return this.state.loops.filter((l) => l.status !== "done" && ` ${norm(l.title)} `.includes(q)).length > 1;
  }

  deleteLoop(id: string): boolean {
    const before = this.state.loops.length;
    this.state.loops = this.state.loops.filter((l) => l.id !== id);
    if (this.state.loops.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  // Uploaded Photo & File Attachments (stored in .duet-data/uploads)
  getUploadsDir(): string {
    const dir = path.join(this.dataDir, "uploads");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  saveUpload(params: { name: string; mimeType: string; buffer: Buffer }): DuetAttachment {
    const MAX_BYTES = 20 * 1024 * 1024;
    if (params.buffer.byteLength === 0) {
      throw new Error("Cannot upload an empty file.");
    }
    if (params.buffer.byteLength > MAX_BYTES) {
      throw new Error(`File "${params.name}" exceeds the 20 MB upload limit.`);
    }
    const id = uid("att");
    const safeName = (params.name || "file")
      .replace(/[\\/:*?"<>|\r\n]+/g, "_")
      .trim()
      .slice(0, 120) || "file";
    const mimeType = (params.mimeType || "application/octet-stream").toLowerCase().split(";")[0].trim();
    const safeRasterImage =
      mimeType === "image/png" ||
      mimeType === "image/jpeg" ||
      mimeType === "image/webp" ||
      mimeType === "image/gif" ||
      mimeType === "image/avif";
    const type: "image" | "file" = safeRasterImage ? "image" : "file";
    const dir = this.getUploadsDir();
    fs.writeFileSync(path.join(dir, `${id}.bin`), params.buffer, { mode: 0o600 });
    fs.writeFileSync(
      path.join(dir, `${id}.meta.json`),
      JSON.stringify({ id, type, name: safeName, mimeType, sizeBytes: params.buffer.byteLength }),
      { encoding: "utf8", mode: 0o600 },
    );
    return {
      id,
      type,
      name: safeName,
      mimeType,
      sizeBytes: params.buffer.byteLength,
      url: `/api/uploads/${encodeURIComponent(id)}/${encodeURIComponent(safeName)}`,
    };
  }

  findUpload(id: string): { filePath: string; name: string; mimeType: string; type: "image" | "file"; sizeBytes: number } | null {
    if (!/^att_[a-f0-9]+$/i.test(id)) return null;
    const dir = this.getUploadsDir();
    const binPath = path.join(dir, `${id}.bin`);
    const metaPath = path.join(dir, `${id}.meta.json`);
    if (!fs.existsSync(binPath) || !fs.existsSync(metaPath)) return null;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
        name: string;
        mimeType: string;
        type: "image" | "file";
        sizeBytes: number;
      };
      return {
        filePath: binPath,
        name: meta.name || "file",
        mimeType: meta.mimeType || "application/octet-stream",
        type: meta.type === "image" ? "image" : "file",
        sizeBytes: meta.sizeBytes || fs.statSync(binPath).size,
      };
    } catch {
      return null;
    }
  }
}
