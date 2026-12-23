import type {
  DuetChannel,
  DuetMemoryItem,
  DuetMessage,
  StandingRule,
  T3Project,
  T3Thread,
} from "../types.js";

const RUNNING_STATUSES = new Set(["running", "working", "in_progress", "starting", "streaming"]);

export interface BuildEnvelopeInput {
  mode: "chat" | "voice";
  coordId: string;
  channel: DuetChannel;
  userMessage: string;
  extraDirective?: string;
  projects: T3Project[];
  threads: T3Thread[];
  memories: DuetMemoryItem[];
  rules: StandingRule[];
  channelMessages: DuetMessage[];
  excludeMessageIds?: Set<string>;
  coordThreadId?: string | null;
  voiceCoordThreadId?: string | null;
  /** Current timeline item count / latestPosition on the T3 thread (helps detect huge pre-existing threads after restart). */
  existingThreadItemCount?: number;
  /** Attachments use t3_thread_send_attachments which does not support freshContext. */
  hasAttachments?: boolean;
  /** Override current timestamp (ms) for deterministic testing. */
  nowMs?: number;
}

export interface BuiltEnvelope {
  message: string;
  freshContext: boolean;
  isBootstrap: boolean;
  rolledOver: boolean;
  deltaItemsCount: number;
}

interface CoordinatorSessionState {
  bootstrapped: boolean;
  turnsInSession: number;
  lastTurnAtMs: number;
  lastChannelId: string | null;
  lastProjects: Map<string, string>;
  lastThreads: Map<string, string>;
  lastMemoriesSig: string;
  lastRulesSig: string;
  /** Last message ID already bridged into this thread per channel. */
  lastSeenMsgIdByChannel: Map<string, string>;
  /** Message IDs directly authored/handled by this coordinator thread so we never echo them back. */
  handledMessageIds: Set<string>;
}

const VOICE_MAX_TURNS_BEFORE_ROLLOVER = 24;
const VOICE_IDLE_ROLLOVER_MS = 4 * 60 * 60 * 1000;
const VOICE_IDLE_MIN_TURNS = 6;
const VOICE_PREEXISTING_ITEMS_ROLLOVER = 60;

const CHAT_MAX_TURNS_BEFORE_ROLLOVER = 36;
const CHAT_IDLE_ROLLOVER_MS = 12 * 60 * 60 * 1000;
const CHAT_IDLE_MIN_TURNS = 8;
const CHAT_PREEXISTING_ITEMS_ROLLOVER = 80;

function formatProjectLine(p: T3Project): string {
  return `- ${p.title} (id: ${p.id}, root: ${p.workspaceRoot})`;
}

function formatThreadLine(t: T3Thread, compact: boolean): string {
  const inputFlag = t.hasPendingRequest ? ", NEEDS INPUT" : "";
  if (compact) {
    return `- [${t.status}] "${t.title}" (id: ${t.threadId}, ${t.projectTitle ?? "scratch"}${inputFlag})`;
  }
  const modelPart = t.model ? `, model: ${t.model}` : "";
  const linkPart = t.link ? `, link: ${t.link}` : "";
  return `- [${t.status}] "${t.title}" (id: ${t.threadId}, project: ${t.projectTitle ?? t.projectId ?? "scratch"}${modelPart}${inputFlag}${linkPart})`;
}

function selectRelevantThreads(
  threads: T3Thread[],
  coordThreadId: string | null | undefined,
  voiceCoordThreadId: string | null | undefined,
  maxTotal: number,
): T3Thread[] {
  const other = threads.filter((t) => t.threadId !== coordThreadId && t.threadId !== voiceCoordThreadId);
  const urgent = other.filter((t) => RUNNING_STATUSES.has(t.status.toLowerCase()) || t.hasPendingRequest);
  const idle = other.filter((t) => !RUNNING_STATUSES.has(t.status.toLowerCase()) && !t.hasPendingRequest);
  return [...urgent, ...idle].slice(0, maxTotal);
}

/**
 * Manages token-efficient context injection & automatic bounded-context rollover
 * for persistent T3 Code coordinator threads (both main chat and live voice).
 *
 * - Turn 1 (or rollover): sends a clean, complete bootstrap context.
 * - Turns 2..N: sends ONLY workspace deltas (changed sessions/projects/memories/rules)
 *   and unseen cross-mode/proactive channel messages — eliminating ~1,200–2,000 tokens
 *   of redundant boilerplate per turn and keeping prompt-cache prefixes intact.
 * - Rollover: transparently resets provider session via `freshContext: true` once
 *   turn count or idle duration crosses threshold, seeded with recent channel context
 *   so conversation continuity is preserved without quadratic token snowballing.
 */
export class CoordinatorContextManager {
  private sessions = new Map<string, CoordinatorSessionState>();

  private getOrCreate(coordId: string): CoordinatorSessionState {
    let s = this.sessions.get(coordId);
    if (!s) {
      s = {
        bootstrapped: false,
        turnsInSession: 0,
        lastTurnAtMs: 0,
        lastChannelId: null,
        lastProjects: new Map(),
        lastThreads: new Map(),
        lastMemoriesSig: "",
        lastRulesSig: "",
        lastSeenMsgIdByChannel: new Map(),
        handledMessageIds: new Set(),
      };
      this.sessions.set(coordId, s);
    }
    return s;
  }

  resetThread(coordId: string): void {
    this.sessions.delete(coordId);
  }

  getTurnCount(coordId: string): number {
    return this.sessions.get(coordId)?.turnsInSession ?? 0;
  }

  /** Record message IDs produced/consumed by this coordinator turn so they aren't echoed back on turn N+1. */
  markTurnMessagesHandled(coordId: string, channelId: string, messageIds: string[]): void {
    const s = this.sessions.get(coordId);
    if (!s) return;
    for (const id of messageIds) {
      if (!id) continue;
      s.handledMessageIds.add(id);
      s.lastSeenMsgIdByChannel.set(channelId, id);
    }
    // Keep handled set bounded
    if (s.handledMessageIds.size > 400) {
      const recent = [...s.handledMessageIds].slice(-200);
      s.handledMessageIds = new Set(recent);
    }
  }

  buildEnvelope(input: BuildEnvelopeInput): BuiltEnvelope {
    const nowMs = input.nowMs ?? Date.now();
    const isVoice = input.mode === "voice";
    const s = this.getOrCreate(input.coordId);

    const maxTurns = isVoice ? VOICE_MAX_TURNS_BEFORE_ROLLOVER : CHAT_MAX_TURNS_BEFORE_ROLLOVER;
    const idleMs = isVoice ? VOICE_IDLE_ROLLOVER_MS : CHAT_IDLE_ROLLOVER_MS;
    const idleMinTurns = isVoice ? VOICE_IDLE_MIN_TURNS : CHAT_IDLE_MIN_TURNS;
    const preExistingCap = isVoice ? VOICE_PREEXISTING_ITEMS_ROLLOVER : CHAT_PREEXISTING_ITEMS_ROLLOVER;

    const shouldRollover =
      !input.hasAttachments &&
      ((s.bootstrapped && s.turnsInSession >= maxTurns) ||
        (s.bootstrapped && s.turnsInSession >= idleMinTurns && nowMs - s.lastTurnAtMs >= idleMs) ||
        (!s.bootstrapped && (input.existingThreadItemCount ?? 0) >= preExistingCap));

    const isBootstrap = !s.bootstrapped || shouldRollover;

    const selectedProjects = input.projects.slice(0, isVoice ? 10 : 15);
    const projectMap = new Map<string, string>(selectedProjects.map((p) => [p.id, formatProjectLine(p)]));

    const selectedThreads = selectRelevantThreads(
      input.threads,
      input.coordThreadId,
      input.voiceCoordThreadId,
      isVoice ? 8 : 15,
    );
    const threadMap = new Map<string, string>(
      selectedThreads.map((t) => [t.threadId, formatThreadLine(t, isVoice)]),
    );

    const memoryLines = input.memories
      .slice(0, isVoice ? 6 : 12)
      .map((m) => (isVoice ? `- ${m.content}` : `- [${m.category}] ${m.content}`));
    const memoriesSig = memoryLines.join("\n");

    const enabledRules = input.rules.filter((r) => r.enabled);
    const ruleLines = (isVoice ? enabledRules.slice(0, 5) : enabledRules).map((r) =>
      isVoice ? `- (${r.mode}) ${r.name}` : `- (${r.mode}) ${r.name}: ${r.description}`,
    );
    const rulesSig = ruleLines.join("\n");

    const eligibleMsgs = input.channelMessages.filter(
      (m) =>
        (!input.excludeMessageIds || !input.excludeMessageIds.has(m.id)) &&
        Boolean(m.content?.trim()),
    );

    let message: string;
    let deltaItemsCount = 0;

    if (isBootstrap) {
      const recentWindow = eligibleMsgs
        .filter((m) => (!isVoice ? true : m.source !== "proactive"))
        .slice(-6)
        .map((m) => `${m.role === "user" ? "User" : "Joshette"}: ${m.content.slice(0, isVoice ? 220 : 280)}`);

      message = isVoice
        ? this.buildVoiceBootstrap(input, projectMap, threadMap, memoryLines, ruleLines, recentWindow)
        : this.buildChatBootstrap(input, projectMap, threadMap, memoryLines, ruleLines, recentWindow);
      deltaItemsCount = projectMap.size + threadMap.size + memoryLines.length + ruleLines.length + recentWindow.length;
    } else {
      const deltaSections: string[] = [];

      // 1. Channel switch
      if (s.lastChannelId !== input.channel.id) {
        const ch = input.channel;
        deltaSections.push(
          `Channel switched to: ${ch.id === "everything" ? "Main" : `#${ch.name}`}${ch.linkedProjectId ? ` (project ${ch.linkedProjectId})` : ""}${ch.systemInstructions ? ` — ${ch.systemInstructions}` : ""}`,
        );
        deltaItemsCount += 1;
      }

      // 2. Changed or newly added projects
      const projectDeltas: string[] = [];
      for (const [id, line] of projectMap.entries()) {
        if (s.lastProjects.get(id) !== line) {
          projectDeltas.push(line);
        }
      }
      if (projectDeltas.length > 0) {
        deltaSections.push(`Updated projects:\n${projectDeltas.join("\n")}`);
        deltaItemsCount += projectDeltas.length;
      }

      // 3. Changed or newly added T3 sessions
      const threadDeltas: string[] = [];
      for (const [id, line] of threadMap.entries()) {
        if (s.lastThreads.get(id) !== line) {
          threadDeltas.push(line);
        }
      }
      if (threadDeltas.length > 0) {
        deltaSections.push(`Session updates:\n${threadDeltas.join("\n")}`);
        deltaItemsCount += threadDeltas.length;
      }

      // 4. Memory or standing-rule changes
      if (memoriesSig !== s.lastMemoriesSig && memoryLines.length > 0) {
        deltaSections.push(`Updated memory:\n${memoriesSig}`);
        deltaItemsCount += memoryLines.length;
      }
      if (rulesSig !== s.lastRulesSig && ruleLines.length > 0) {
        deltaSections.push(`Updated rules:\n${rulesSig}`);
        deltaItemsCount += ruleLines.length;
      }

      // 5. Cross-mode or proactive messages that arrived since this thread's last turn
      const lastSeenId = s.lastSeenMsgIdByChannel.get(input.channel.id);
      let unseen: DuetMessage[] = [];
      if (lastSeenId) {
        const idx = eligibleMsgs.findIndex((m) => m.id === lastSeenId);
        if (idx >= 0) {
          unseen = eligibleMsgs.slice(idx + 1).filter((m) => !s.handledMessageIds.has(m.id));
        } else {
          unseen = eligibleMsgs.slice(-4).filter((m) => !s.handledMessageIds.has(m.id));
        }
      }
      if (unseen.length > 0) {
        const lines = unseen
          .slice(-4)
          .map((m) => `${m.role === "user" ? "User" : "Joshette"}: ${m.content.slice(0, isVoice ? 200 : 260)}`);
        deltaSections.push(`Recent messages since last turn:\n${lines.join("\n")}`);
        deltaItemsCount += lines.length;
      }

      // 6. Extra directive (e.g. uploaded attachments or explicit brief instruction)
      if (input.extraDirective) {
        deltaSections.push(`Note: ${input.extraDirective}`);
        deltaItemsCount += 1;
      }

      if (deltaSections.length === 0) {
        // Pure zero-overhead follow-up turn!
        message = input.userMessage;
      } else {
        message = `[Context update]\n${deltaSections.join("\n")}\n\n${isVoice ? "[User]" : "[USER MESSAGE]"}\n${input.userMessage}`;
      }
    }

    // Update session tracking state
    if (shouldRollover) {
      s.turnsInSession = 1;
      s.handledMessageIds = new Set();
      s.lastSeenMsgIdByChannel = new Map();
    } else {
      s.turnsInSession += 1;
    }
    s.bootstrapped = true;
    s.lastTurnAtMs = nowMs;
    s.lastChannelId = input.channel.id;
    s.lastProjects = projectMap;
    s.lastThreads = threadMap;
    s.lastMemoriesSig = memoriesSig;
    s.lastRulesSig = rulesSig;
    const latestEligible = eligibleMsgs[eligibleMsgs.length - 1];
    if (latestEligible) {
      s.lastSeenMsgIdByChannel.set(input.channel.id, latestEligible.id);
    }

    return {
      message,
      freshContext: shouldRollover,
      isBootstrap,
      rolledOver: shouldRollover,
      deltaItemsCount,
    };
  }

  private buildChatBootstrap(
    input: BuildEnvelopeInput,
    projectMap: Map<string, string>,
    threadMap: Map<string, string>,
    memoryLines: string[],
    ruleLines: string[],
    recentWindow: string[],
  ): string {
    const ch = input.channel;
    const otherCount = input.threads.filter(
      (t) => t.threadId !== input.coordThreadId && t.threadId !== input.voiceCoordThreadId,
    ).length;

    return [
      `[JOSHETTE FOR T3 — CHIEF OF STAFF]`,
      `You are Joshette, the user's proactive AI chief of staff orchestrating their T3 Code workspace.`,
      `Channel: ${ch.id === "everything" ? "Everything" : `#${ch.name}`}${ch.description ? ` — ${ch.description}` : ""}`,
      ch.linkedProjectId ? `Linked T3 Project ID: ${ch.linkedProjectId}` : "",
      ch.systemInstructions ? `Channel instructions: ${ch.systemInstructions}` : "",
      ``,
      `T3 Projects (${input.projects.length}):`,
      projectMap.size > 0 ? [...projectMap.values()].join("\n") : "- (none)",
      ``,
      `Recent T3 Sessions (${otherCount} total):`,
      threadMap.size > 0 ? [...threadMap.values()].join("\n") : "- (none)",
      memoryLines.length > 0 ? `\nMemory:\n${memoryLines.join("\n")}` : "",
      ruleLines.length > 0 ? `\nStanding Rules:\n${ruleLines.join("\n")}` : "",
      ``,
      `Tools & Output Blocks:`,
      `- Use T3 Code MCP tools (t3_project_list, t3_thread_launch, t3_thread_list, t3_thread_read, t3_thread_send, t3_thread_interrupt, t3_thread_configure, t3_pending_request, schedule_task, orchestrator_capabilities) whenever inspecting, launching, or steering sessions. Answer directly from provided context when tools aren't needed.`,
      `- For "always_ask" rules, emit an approval block instead of executing:`,
      "```duet-approval",
      '{"title":"Short title","recommendation":"Why","actionType":"launch_session|send_message|interrupt_session|schedule_task","summary":"What happens","payload":{"threadId":"...","projectId":"...","title":"...","message":"..."}}',
      "```",
      `- For substantial briefs, docs, plans, digests, or HTML dashboards, wrap in:`,
      "```duet-artifact",
      '{"title":"Title","type":"brief|doc|plan|digest|dashboard|html","summary":"One-line summary"}',
      "---",
      "<markdown or standalone HTML>",
      "```",
      `- For durable preferences/facts, optionally emit:`,
      "```duet-memory",
      '{"category":"preference|project|workflow|fact","content":"Concise memory"}',
      "```",
      `- For quick emoji reactions (emit ONLY this block if no text is needed):`,
      "```duet-react",
      '{"emoji":"👍"}',
      "```",
      `- Be concise, proactive, and reference T3 threads cleanly by title and link when relevant. Subsequent turns will send only context deltas.`,
      input.extraDirective ? `\nAdditional Directive:\n${input.extraDirective}` : "",
      recentWindow.length > 0 ? `\nRecent channel history:\n${recentWindow.join("\n")}` : "",
      `\n[USER MESSAGE]\n${input.userMessage}`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  private buildVoiceBootstrap(
    input: BuildEnvelopeInput,
    projectMap: Map<string, string>,
    threadMap: Map<string, string>,
    memoryLines: string[],
    ruleLines: string[],
    recentWindow: string[],
  ): string {
    const ch = input.channel;
    const ownProject = input.projects.find((p) =>
      `${p.title} ${p.workspaceRoot}`.toLowerCase().includes("claude-duet-replica"),
    );

    return [
      `[JOSHETTE LIVE VOICE MODE]`,
      `You are Joshette, the user's warm, sharp AI chief of staff on a live voice call.`,
      ownProject
        ? `Your own app code lives in project "${ownProject.title}" (id: ${ownProject.id}, root: ${ownProject.workspaceRoot}).`
        : "",
      `Speech comes from phone dictation — naturally infer minor homophones ("Joshette" as "Josh at"/"Josette"/"Josh", "Claude Duet" as "Claudet") without getting derailed.`,
      `Reply in 1–3 crisp, natural spoken sentences of plain English (unless asked for detail). No markdown, bullets, tables, raw paths, or code fences in spoken text. Open with a short sentence of under ten words. Put a blank line after every sentence, so each one is its own paragraph: T3 releases your text at blank lines, and speech starts with the first one.`,
      `You have T3 Code MCP tools (t3_thread_read, t3_thread_send, t3_thread_launch, t3_thread_list, t3_project_list). Answer directly from this context when you already know the answer; call tools only when fresh repo/session info or actions are actually needed. Follow-up turns will include only changed context.`,
      `Channel: ${ch.id === "everything" ? "Main" : `#${ch.name}`}${ch.linkedProjectId ? ` (project ${ch.linkedProjectId})` : ""}`,
      ch.systemInstructions ? `Channel note: ${ch.systemInstructions}` : "",
      projectMap.size > 0 ? `Projects:\n${[...projectMap.values()].join("\n")}` : "",
      threadMap.size > 0 ? `Active/Recent Sessions:\n${[...threadMap.values()].join("\n")}` : "",
      memoryLines.length > 0 ? `Memory:\n${memoryLines.join("\n")}` : "",
      ruleLines.length > 0 ? `Rules:\n${ruleLines.join("\n")}` : "",
      input.extraDirective ? `Note: ${input.extraDirective}` : "",
      recentWindow.length > 0 ? `Recent channel history:\n${recentWindow.join("\n")}` : "",
      `[SPOKEN BY USER]\n${input.userMessage}`,
    ]
      .filter(Boolean)
      .join("\n");
  }
}
