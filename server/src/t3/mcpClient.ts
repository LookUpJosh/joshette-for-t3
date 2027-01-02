import type {
  T3Link,
  T3PendingQuestion,
  T3PendingRequest,
  T3Project,
  T3ProviderCapability,
  T3ScheduledTask,
  T3Thread,
  T3TimelineItem,
} from "../types.js";
import { isTaken, onComputer, plainName, whereIs } from "./computerIds.js";

/** What T3 says when a call never reached the other computer. Any other trouble on the way may have come after it was done. */
const NEVER_ARRIVED = /did not answer at|refused to start an MCP session|turned off|lost its credential|cannot reach linked environments/i;

/** Takes a computer out of the ids and puts it where T3 looks for it. */
function routed(args: Record<string, unknown>): Record<string, unknown> {
  const out = { ...args };
  for (const key of ["threadId", "projectId"]) {
    if (typeof out[key] !== "string") continue;
    const at = whereIs(out[key]);
    if (!at.environmentId && isTaken(at.id)) throw new Error("That id does not say clearly which computer it is on, so nothing was done.");
    if (!at.environmentId) continue;
    if (out.environmentId && out.environmentId !== at.environmentId) throw new Error("That names two different computers, so nothing was done.");
    out[key] = at.id;
    out.environmentId = at.environmentId;
  }
  return out;
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

interface JsonRpcEnvelope {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface CallToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}

export class T3McpError extends Error {
  /** T3 received the call and declined it, so nothing was done. */
  refused = false;
  constructor(
    message: string,
    public readonly status?: number,
    public readonly rpcCode?: number,
  ) {
    super(message);
    this.name = "T3McpError";
  }
}

export class T3McpClient {
  private readonly origin: string;
  private readonly endpoint: string;
  private readonly authorization: string;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  private initialized = false;
  private initializingPromise: Promise<void> | null = null;
  private nextId = 1;

  constructor(origin: string, accessToken: string) {
    const clean = origin.replace(/\/+$/, "").replace(/\/mcp$/i, "");
    this.origin = clean;
    this.endpoint = `${clean}/mcp`;
    this.authorization = `Bearer ${accessToken}`;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: this.authorization,
      ...extra,
    };
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    if (this.protocolVersion) headers["mcp-protocol-version"] = this.protocolVersion;
    return headers;
  }

  private async parseResponsePayloads(res: Response): Promise<JsonRpcEnvelope[]> {
    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();
    if (!text.trim()) return [];

    if (contentType.includes("text/event-stream")) {
      const envelopes: JsonRpcEnvelope[] = [];
      const events = text.split(/\r?\n\r?\n/);
      for (const block of events) {
        const dataLines = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        if (dataLines.length === 0) continue;
        const payload = dataLines.join("\n").trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          envelopes.push(JSON.parse(payload) as JsonRpcEnvelope);
        } catch {
          // ignore non-JSON SSE keepalives
        }
      }
      return envelopes;
    }

    try {
      const parsed = JSON.parse(text) as JsonRpcEnvelope | JsonRpcEnvelope[];
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  }

  private async postRaw(body: unknown, timeoutMs = 30_000, extraHeaders?: Record<string, string>): Promise<JsonRpcEnvelope[]> {
    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: this.buildHeaders(extraHeaders),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new T3McpError(
        `T3 MCP HTTP ${res.status}: ${errBody.slice(0, 300) || res.statusText}`,
        res.status,
      );
    }

    const envelopes = await this.parseResponsePayloads(res);
    for (const env of envelopes) {
      if (env.result && typeof env.result === "object" && "protocolVersion" in env.result) {
        const pv = (env.result as { protocolVersion?: unknown }).protocolVersion;
        if (typeof pv === "string" && pv.length > 0) this.protocolVersion = pv;
      }
      // Respond to server ping if received inline
      if (env.id !== undefined && typeof env.method === "string") {
        const reply =
          env.method === "ping"
            ? { jsonrpc: "2.0", id: env.id, result: {} }
            : { jsonrpc: "2.0", id: env.id, error: { code: -32601, message: "Method not found" } };
        void this.postRaw(reply, 5000).catch(() => {});
      }
    }
    return envelopes;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initializingPromise) return this.initializingPromise;

    this.initializingPromise = (async () => {
      this.sessionId = null;
      this.protocolVersion = null;
      const initId = `duet-init-${this.nextId++}`;
      const responses = await this.postRaw({
        jsonrpc: "2.0",
        id: initId,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "duet-for-t3", version: "0.1.0" },
        },
      });
      const env = responses.find((r) => r.id === initId) ?? responses[0];
      if (!env || env.error) {
        throw new T3McpError(
          `T3 MCP initialize failed: ${env?.error?.message ?? "No initialize response"}`,
          undefined,
          env?.error?.code,
        );
      }
      await this.postRaw({ jsonrpc: "2.0", method: "notifications/initialized" });
      this.initialized = true;
    })().finally(() => {
      this.initializingPromise = null;
    });

    return this.initializingPromise;
  }

  async callTool<T = unknown>(
    name: string,
    given: Record<string, unknown> = {},
    timeoutMs = 30_000,
    retryOnSessionError = true,
    /** Sent with this one call, for example T3's mode limit. */
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const args = routed(given);
    await this.ensureInitialized();
    const id = `duet-${this.nextId++}`;

    try {
      const responses = await this.postRaw(
        {
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        },
        timeoutMs,
        extraHeaders,
      );
      const env = responses.find((r) => r.id === id) ?? responses[responses.length - 1];
      if (!env) {
        throw new T3McpError(`T3 MCP tool ${name} returned empty response`);
      }
      if (env.error) {
        throw new T3McpError(
          `T3 MCP tool ${name} RPC error: ${env.error.message}`,
          undefined,
          env.error.code,
        );
      }

      const callResult = (env.result ?? {}) as CallToolResult;
      if (callResult.isError) {
        const text = callResult.content?.find((c) => typeof c.text === "string")?.text ?? "Unknown MCP tool error";
        let detail = text, code = "";
        try {
          const parsedErr = JSON.parse(text) as { message?: string; code?: string };
          if (parsedErr.message) detail = parsedErr.message;
          code = parsedErr.code ?? "";
        } catch {
          // keep raw text
        }
        const refused = new T3McpError(detail);
        // On its way to another computer a call can also get lost after it was carried out.
        refused.refused = !args.environmentId || code !== "orchestration_error" || NEVER_ARRIVED.test(detail);
        throw refused;
      }

      if (callResult.structuredContent !== undefined) {
        return callResult.structuredContent as T;
      }

      const textPart = callResult.content?.find((c) => typeof c.text === "string")?.text;
      if (textPart) {
        try {
          return JSON.parse(textPart) as T;
        } catch {
          return textPart as unknown as T;
        }
      }
      return callResult as unknown as T;
    } catch (err) {
      if (
        retryOnSessionError &&
        err instanceof T3McpError &&
        // The tool ran and said no. Its reason can mention a "session"; asking again would only hide it.
        !err.refused &&
        (err.status === 404 || err.status === 400 || (!args.environmentId && err.message.toLowerCase().includes("session")))
      ) {
        this.initialized = false;
        this.sessionId = null;
        return this.callTool<T>(name, args, timeoutMs, false, extraHeaders);
      }
      throw err;
    }
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await fetch(this.endpoint, {
        method: "DELETE",
        headers: this.buildHeaders(),
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      // ignore
    } finally {
      this.sessionId = null;
      this.initialized = false;
    }
  }

  // ============================================================
  // Typed High-Level T3 Code Orchestration Operations
  // ============================================================

  async readEnvironment(): Promise<Record<string, unknown>> {
    return this.callTool<Record<string, unknown>>("t3_environment_read", {});
  }

  /** The computers this T3 is linked to. T3 asks each one whether it answers, so this takes as long as the slowest. */
  async listEnvironmentLinks(): Promise<{ self: string | null; links: T3Link[] }> {
    const raw = await this.callTool<Record<string, unknown>>("t3_environment_links", {}, 60_000);
    if (!Array.isArray(raw?.links)) throw new Error("T3 did not list its linked computers.");
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    return {
      self: text(raw.environmentId) ?? null,
      links: (raw.links as Array<Record<string, unknown>>).flatMap((l) => typeof l.environmentId !== "string" || !/^[^\s\p{C}]{1,200}$/u.test(l.environmentId) ? [] : [{
        environmentId: l.environmentId,
        label: plainName(l.label),
        status: l.status === "reachable" || l.status === "expired" ? l.status : "unreachable" as const,
        access: text(l.access),
        expiresAt: text(l.expiresAt),
      }]),
    };
  }

  async listProjects(environmentId?: string): Promise<T3Project[]> {
    const projects: T3Project[] = [];
    let cursor: number | null = 0;
    let guard = 0;
    while (cursor !== null && guard < 10) {
      guard++;
      const res: {
        projects?: Array<Record<string, unknown>>;
        nextCursor?: number | null;
      } = await this.callTool("t3_project_list", {
        cursor,
        limit: 100,
        ...(environmentId ? { environmentId } : {}),
      });
      for (const p of res.projects ?? []) {
        if (isTaken(String(p.id ?? p.projectId ?? ""))) continue;
        projects.push({
          id: onComputer(environmentId, String(p.id ?? p.projectId ?? "")),
          title: String(p.title ?? p.name ?? "Untitled Project"),
          workspaceRoot: String(p.workspaceRoot ?? ""),
          defaultModelSelection: p.defaultModelSelection as T3Project["defaultModelSelection"],
        });
      }
      cursor = res.nextCursor ?? null;
    }
    return projects;
  }

  async listThreads(opts: {
    activeWithSubagents?: boolean;
    /** Helper sessions too, whatever their status, newest first, a few pages at most. */
    withSubagents?: boolean;
    projectId?: string;
    allProjects?: boolean;
    limit?: number;
    environmentId?: string;
  } = {}): Promise<T3Thread[]> {
    const args: Record<string, unknown> = {
      limit: opts.limit ?? 80,
    };
    if (opts.projectId) {
      args.projectId = opts.projectId;
    } else {
      args.allProjects = opts.allProjects ?? true;
    }
    if (opts.environmentId) args.environmentId = opts.environmentId;

    const threads = new Map<string, T3Thread>();
    if (opts.activeWithSubagents) {
      args.includeSubagents = true;
      args.statuses = ["preparing", "queued", "starting", "running", "waiting"];
    } else if (opts.withSubagents) {
      args.includeSubagents = true;
      args.limit = 100;
    }
    const maxPages = 4;
    const cursors = new Set<number>();
    for (;;) {
      const page = await this.callTool<{
        threads?: Array<Record<string, unknown>>;
        nextCursor?: number | null;
      }>("t3_thread_list", args);
      for (const raw of page.threads ?? []) {
        if (isTaken(String(raw.threadId ?? raw.id ?? ""))) continue;
        const t = normalizeThread(raw, opts.environmentId);
        threads.set(t.threadId, t);
      }
      // Newer T3 versions end a page early once it is large, so read on up to the number asked for. Helper sessions
      // of every status are read a few pages deep; active ones to the end.
      const enough = opts.activeWithSubagents ? false : opts.withSubagents ? cursors.size + 1 >= maxPages : threads.size >= Number(args.limit);
      if (enough || !page.nextCursor || cursors.has(page.nextCursor)) break;
      cursors.add(page.nextCursor);
      args.cursor = page.nextCursor;
    }
    return [...threads.values()];
  }

  async readThread(
    threadId: string,
    opts: {
      view?: "messages" | "activity";
      limit?: number;
      afterPosition?: number;
      maxCharsPerItem?: number;
      itemId?: string;
      textOffset?: number;
      runLimit?: number;
      environmentId?: string;
    } = {},
  ): Promise<{
    thread: T3Thread;
    items: T3TimelineItem[];
    nextPosition: number | null;
    hasMore: boolean;
    runs: Array<Record<string, unknown>>;
    raw: Record<string, unknown>;
    /** T3 would not give the very first item. */
    startMissing?: boolean;
  }> {
    const args: Record<string, unknown> = {
      threadId,
      view: opts.view ?? "messages",
      limit: opts.limit ?? 50,
      maxCharsPerItem: opts.maxCharsPerItem ?? 20_000,
    };
    if (opts.afterPosition !== undefined) args.afterPosition = opts.afterPosition;
    if (opts.itemId) args.itemId = opts.itemId;
    if (opts.textOffset !== undefined) args.textOffset = opts.textOffset;
    if (opts.runLimit !== undefined) args.runLimit = opts.runLimit;
    if (opts.environmentId) args.environmentId = opts.environmentId;

    let raw = await this.callTool<Record<string, unknown>>("t3_thread_read", args);
    if (!opts.itemId && Number(args.limit) > 1) raw = await this.wholePage(args, raw);
    const threadObj = (raw.thread ?? raw) as Record<string, unknown>;
    const rawItems = (raw.items ?? raw.timeline ?? []) as Array<Record<string, unknown>>;
    const items = rawItems.map((it) => normalizeTimelineItem(it));
    const runs = (raw.recentRuns ?? raw.runs ?? []) as Array<Record<string, unknown>>;
    const nextPosition = typeof raw.nextPosition === "number" ? raw.nextPosition : null;
    const hasMore =
      typeof raw.hasMore === "boolean"
        ? raw.hasMore
        : nextPosition !== null && items.length > 0 && nextPosition > (opts.afterPosition ?? -1);

    return {
      thread: normalizeThread({ ...threadObj, threadId: whereIs(threadId).id }, whereIs(threadId).environmentId ?? opts.environmentId),
      items,
      nextPosition,
      hasMore,
      runs,
      raw,
      ...(raw.startMissing ? { startMissing: true } : {}),
    };
  }

  /**
   * Newer T3 versions give the newest items when no start is named, where older ones give the first, and end a
   * page early once it is large. This makes the page what the caller asked for on both.
   */
  private async wholePage(args: Record<string, unknown>, first: Record<string, unknown>): Promise<Record<string, unknown>> {
    let page = first;
    // Only the newer versions send this, and only when something comes before the page.
    if (args.afterPosition === undefined && typeof page.earlierPosition === "number") {
      page = await this.callTool("t3_thread_read", { ...args, afterPosition: -1 });
    }
    // An older T3 here takes out that note when a newer one on another computer sends it, and refuses to pass on -1.
    // So look from 0 whether anything comes before this page. That leaves out item 0 itself.
    const start = (p: Record<string, unknown>) => Number((p.items as Array<{ position?: number }> | undefined)?.[0]?.position ?? 0);
    let startMissing = false;
    if (args.afterPosition === undefined && page === first && start(first) > 0 && (args.environmentId || whereIs(String(args.threadId)).environmentId)) {
      const early = await this.callTool<Record<string, unknown>>("t3_thread_read", { ...args, afterPosition: 0 });
      if (start(early) < start(first)) { page = early; startMissing = true; }
    }
    const items = [...((page.items ?? []) as unknown[])];
    let from = Number(args.afterPosition ?? -1);
    while (page.hasMore === true && items.length < Number(args.limit) && Number(page.nextPosition ?? -1) > from) {
      from = Number(page.nextPosition);
      page = await this.callTool("t3_thread_read", { ...args, afterPosition: from, limit: Number(args.limit) - items.length });
      items.push(...((page.items ?? []) as unknown[]));
    }
    return page === first ? first : { ...page, items, ...(startMissing ? { startMissing } : {}) };
  }

  /**
   * Page forward through a thread from `afterPosition` all the way to the tail
   * (`hasMore === false`), guaranteeing we never miss items on threads with 50+ items.
   */
  async readThreadFromPosition(
    threadId: string,
    opts: {
      view?: "messages" | "activity";
      afterPosition?: number;
      pageLimit?: number;
      maxPages?: number;
      maxCharsPerItem?: number;
      runLimit?: number;
      environmentId?: string;
    } = {},
  ): Promise<{
    thread: T3Thread;
    items: T3TimelineItem[];
    latestPosition: number;
    runs: Array<Record<string, unknown>>;
    startMissing: boolean;
  }> {
    const pageLimit = Math.min(100, Math.max(1, opts.pageLimit ?? 100));
    const maxPages = opts.maxPages ?? 40;
    let cursor = opts.afterPosition;
    let latestPosition = opts.afterPosition ?? 0;
    let lastThread: T3Thread | null = null, startMissing = false;
    let lastRuns: Array<Record<string, unknown>> = [];
    const allItems: T3TimelineItem[] = [];
    const seenKeys = new Set<string>();

    for (let page = 0; page < maxPages; page++) {
      const res = await this.readThread(threadId, {
        view: opts.view ?? "activity",
        limit: pageLimit,
        afterPosition: cursor,
        maxCharsPerItem: opts.maxCharsPerItem ?? 20_000,
        ...(opts.runLimit ? { runLimit: opts.runLimit } : {}),
        environmentId: opts.environmentId,
      });

      lastThread = res.thread;
      startMissing ||= Boolean(res.startMissing);
      if (res.runs.length > 0) lastRuns = res.runs;

      for (const it of res.items) {
        const key = it.itemId ?? `pos:${it.position ?? allItems.length}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          allItems.push(it);
        }
        if (typeof it.position === "number" && it.position > latestPosition) {
          latestPosition = it.position;
        }
      }

      if (typeof res.nextPosition === "number" && res.nextPosition > latestPosition) {
        latestPosition = res.nextPosition;
      }

      const nextCursor =
        typeof res.nextPosition === "number"
          ? res.nextPosition
          : res.items.length > 0
            ? res.items[res.items.length - 1]?.position
            : undefined;

      if (!res.hasMore || nextCursor === undefined || (cursor !== undefined && nextCursor <= cursor)) {
        break;
      }
      cursor = nextCursor;
    }

    return {
      thread:
        lastThread ?? {
          threadId,
          projectId: null,
          title: "Untitled Session",
          status: "idle",
        },
      items: allItems,
      latestPosition,
      runs: lastRuns,
      startMissing,
    };
  }

  /**
   * If a timeline item's text was truncated by T3 Code (`textTruncated: true`),
   * page the remaining text chunks via `itemId` + `textOffset`.
   */
  async readFullItemText(
    threadId: string,
    item: T3TimelineItem,
    opts: { environmentId?: string; maxChunks?: number; view?: "messages" | "activity" } = {},
  ): Promise<string> {
    let text = item.text ?? "";
    if (!item.textTruncated || !item.itemId || typeof item.nextTextOffset !== "number") {
      return text;
    }

    let offset: number | null = item.nextTextOffset;
    const maxChunks = opts.maxChunks ?? 10;

    for (let i = 0; i < maxChunks && offset !== null; i++) {
      const page = await this.readThread(threadId, {
        view: opts.view ?? "messages",
        itemId: item.itemId,
        textOffset: offset,
        maxCharsPerItem: 50_000,
        limit: 5,
        environmentId: opts.environmentId,
      });
      const chunkItem = page.items.find((it) => it.itemId === item.itemId) ?? page.items[0];
      if (!chunkItem?.text) break;
      text += chunkItem.text;
      if (!chunkItem.textTruncated || typeof chunkItem.nextTextOffset !== "number" || chunkItem.nextTextOffset <= offset) {
        break;
      }
      offset = chunkItem.nextTextOffset;
    }

    return text;
  }

  async launchThread(params: {
    title: string;
    projectId?: string;
    scratch?: boolean;
    message?: string;
    modelSelection?: {
      provider?: string;
      instanceId?: string;
      model: string;
      options?: Record<string, unknown>;
    };
    runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
    interactionMode?: "default" | "plan";
    workspaceStrategy?: {
      type: "root" | "existing_worktree" | "worktree";
      baseRef?: string;
      branch?: string;
      startFromOrigin?: boolean;
      worktreePath?: string;
    };
    clientRequestId?: string;
    environmentId?: string;
  }, opts: { /** T3 refuses the call if it would start anything broader than this, e.g. "approval-required/default". */ modeLimit?: string } = {}): Promise<{ threadId: string; projectId: string | null; runId: string | null; link?: string }> {
    const args: Record<string, unknown> = {
      title: params.title,
    };
    if (params.projectId) args.projectId = params.projectId;
    if (params.scratch) args.scratch = true;
    if (params.message) args.message = params.message;
    if (params.modelSelection) args.modelSelection = params.modelSelection;
    if (params.runtimeMode) args.runtimeMode = params.runtimeMode;
    if (params.interactionMode) args.interactionMode = params.interactionMode;
    if (params.workspaceStrategy) args.workspaceStrategy = params.workspaceStrategy;
    if (params.clientRequestId) args.clientRequestId = params.clientRequestId;
    if (params.environmentId) args.environmentId = params.environmentId;

    const res = await this.callTool<Record<string, unknown>>("t3_thread_launch", args, 45_000, true, modeLimitHeader(opts.modeLimit));
    const computer = params.environmentId ?? (params.projectId ? whereIs(params.projectId).environmentId : undefined);
    if (isTaken(String(res.threadId ?? ""))) throw new Error("The session was started, but its id can't be used here. Open it in T3.");
    return {
      threadId: onComputer(computer, String(res.threadId ?? "")),
      projectId: typeof res.projectId === "string" ? onComputer(computer, res.projectId) : null,
      runId: typeof res.runId === "string" ? res.runId : null,
      link: typeof res.link === "string" ? res.link : undefined,
    };
  }

  async sendMessage(
    threadId: string,
    message: string,
    opts: { freshContext?: boolean; freshSession?: boolean; environmentId?: string; clientRequestId?: string; /** Never tries again by itself. */ once?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const args: Record<string, unknown> = {
      threadId,
      message,
    };
    if (opts.freshContext || opts.freshSession) args.freshContext = true;
    if (opts.environmentId) args.environmentId = opts.environmentId;
    if (opts.clientRequestId) args.clientRequestId = opts.clientRequestId;
    return this.callTool<Record<string, unknown>>("t3_thread_send", args, 30_000, !opts.once);
  }

  /**
   * Whether T3 still has background work open for a session whose run has ended: commands it waits for, and sessions it
   * handed work to. Throws when it does not say. T3 answers at once, since the wait it is given is over before it begins.
   */
  async hasOpenWork(threadId: string, runId: string): Promise<boolean> {
    const res = await this.callTool<{ runId?: unknown; status?: unknown; timedOut?: unknown } | null>("t3_thread_wait",
      { threadId, timeoutMs: 1, untilDelegatedWorkSettled: true }, 5_000, false);
    if (res?.timedOut === false) return false;
    if (res?.timedOut === true && res.runId === runId && ["completed", "cancelled", "interrupted"].includes(String(res.status))) return true;
    // Another run has begun, or this one is not quite over: no answer about it.
    throw new T3McpError("T3 did not say whether work is still open");
  }

  async interruptThread(threadId: string, reason?: string, environmentId?: string, opts: { modeLimit?: string } = {}): Promise<unknown> {
    return this.callTool("t3_thread_interrupt", {
      threadId,
      stop: true,
      ...(reason ? { reason } : {}),
      ...(environmentId ? { environmentId } : {}),
    }, 30_000, true, modeLimitHeader(opts.modeLimit));
  }

  async configureThread(
    threadId: string,
    modelSelection?: {
      provider?: string;
      instanceId?: string;
      model: string;
      options?: Record<string, unknown>;
    },
    environmentId?: string,
  ): Promise<Record<string, unknown>> {
    return this.callTool<Record<string, unknown>>("t3_thread_configure", {
      threadId,
      ...(modelSelection ? { modelSelection } : {}),
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async renameThread(threadId: string, title: string, environmentId?: string): Promise<unknown> {
    return this.callTool("t3_thread_update", {
      threadId,
      action: "rename",
      title,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  private async pendingEntries(route: { threadId: string; environmentId?: string }) {
    const res = await this.callTool<Record<string, unknown>>("t3_pending_request", { action: "list", ...route });
    const list = res.requestIds ?? res.requests ?? res.pendingRequests ?? res.items;
    if (!Array.isArray(list)) throw Error("Unexpected T3 request list");
    return list;
  }

  // Sending would cancel secrets and approvals too. The question list below intentionally filters them out.
  async hasPendingRequest(threadId: string): Promise<boolean> {
    return (await this.pendingEntries({ threadId })).length > 0;
  }

  async listPendingRequests(threadId: string, environmentId?: string): Promise<T3PendingRequest[]> {
    const route = { threadId, ...(environmentId ? { environmentId } : {}) };
    const list = await this.pendingEntries(route);
    const requests: T3PendingRequest[] = [];
    const seen = new Set<string>();
    for (const entry of list) {
      if (entry?.kind && !["user_input", "question"].includes(entry.kind)) continue;
      const requestId = typeof entry === "string" ? entry : entry?.requestId ?? entry?.id;
      if (typeof requestId !== "string" || !requestId || seen.has(requestId)) continue;
      seen.add(requestId);
      const raw = await this.callTool<Record<string, unknown>>("t3_pending_request", {
        action: "read", ...route, requestId,
      });
      const req = normalizePendingRequest(threadId, requestId, raw);
      if (!["question", "user_input"].includes(req.kind ?? "")) continue;
      if (!req.questions?.length) throw Error("Incomplete T3 question");
      requests.push(req);
    }
    return requests;
  }

  async respondPendingRequest(
    threadId: string,
    requestId: string,
    answers: Record<string, unknown>,
    environmentId?: string,
  ): Promise<unknown> {
    const result = await this.callTool<{ sequence?: unknown }>("t3_pending_request", {
      action: "respond",
      threadId,
      requestId,
      answers,
      ...(environmentId ? { environmentId } : {}),
    }, 30_000, false);
    if (result?.sequence == null) throw Error("T3 did not confirm the request response.");
    return { sequence: result.sequence };
  }

  async getCapabilities(search?: string, environmentId?: string): Promise<T3ProviderCapability[]> {
    const res = await this.callTool<Record<string, unknown>>("orchestrator_capabilities", {
      ...(search ? { search } : {}),
      ...(environmentId ? { environmentId } : {}),
    });
    const rawProviders = (res.providers ?? res.instances ?? []) as Array<Record<string, unknown>>;
    return rawProviders.map((p) => {
      const rawModels = (p.models ?? []) as Array<Record<string, unknown> | string>;
      const constraints = Array.isArray(p.constraints) ? p.constraints.map((c) => String(c)) : [];
      const isDisabled =
        p.canRunChildTask === false ||
        constraints.some((c) => /disabled/i.test(c));
      return {
        provider: String(p.driverKind ?? p.provider ?? p.kind ?? "unknown"),
        instanceId: String(p.providerInstanceId ?? p.instanceId ?? p.id ?? p.driverKind ?? "unknown"),
        label:
          typeof p.displayName === "string"
            ? p.displayName
            : typeof p.label === "string"
              ? p.label
              : typeof p.name === "string"
                ? p.name
                : String(p.providerInstanceId ?? p.driverKind ?? "Provider"),
        status: typeof p.status === "string" ? p.status : undefined,
        enabled: !isDisabled,
        models: rawModels.map((m) =>
          typeof m === "string"
            ? { slug: m, name: m }
            : {
                slug: String(m.id ?? m.slug ?? m.model ?? ""),
                name: typeof m.label === "string" ? m.label : typeof m.name === "string" ? m.name : String(m.id ?? m.slug ?? ""),
                supportsThinking: Array.isArray(m.options) && m.options.some((o: any) => /effort|think|reason/i.test(String(o?.id ?? ""))),
                options: Array.isArray(m.options)
                  ? m.options
                      .filter((o: any) => o && typeof o.id === "string")
                      .map((o: any) => ({
                        id: String(o.id),
                        values: Array.isArray(o.values) ? o.values : undefined,
                        default: o.default,
                      }))
                  : undefined,
              },
        ),
      };
    });
  }

  async listScheduledTasks(projectId?: string, environmentId?: string): Promise<T3ScheduledTask[]> {
    try {
      const res = await this.callTool<Record<string, unknown>>("list_scheduled_tasks", {
        ...(projectId ? { projectId } : {}),
        ...(environmentId ? { environmentId } : {}),
      });
      const list = (res.tasks ?? res.scheduledTasks ?? []) as Array<Record<string, unknown>>;
      // Newer T3 versions give the prompt only when one task is asked for. The list of all tasks is the one shown.
      if (!projectId) await Promise.all(list.map(async (t) => {
        if (t.prompt !== undefined) return;
        const one = await this.callTool<{ tasks?: Array<Record<string, unknown>> }>("list_scheduled_tasks", {
          scheduledTaskId: t.id ?? t.scheduledTaskId, ...(environmentId ? { environmentId } : {}),
        }).catch(() => null);
        t.prompt = one?.tasks?.[0]?.prompt;
      }));
      return list.map((t) => ({
        id: String(t.id ?? t.scheduledTaskId ?? ""),
        title: typeof t.title === "string" ? t.title : undefined,
        prompt: String(t.prompt ?? ""),
        projectId: typeof t.projectId === "string" ? t.projectId : undefined,
        enabled: t.enabled !== false,
        schedule: t.schedule as T3ScheduledTask["schedule"],
        nextRunAt: typeof t.nextRunAt === "string" ? t.nextRunAt : null,
        lastRunAt: typeof t.lastRunAt === "string" ? t.lastRunAt : null,
        webhookUrl: typeof t.webhookUrl === "string" ? t.webhookUrl : null,
      }));
    } catch {
      return [];
    }
  }

  async scheduleTask(params: {
    title?: string;
    prompt: string;
    projectId?: string;
    schedule: Record<string, unknown>;
    enabled?: boolean;
    scheduledTaskId?: string;
    clientRequestId?: string;
    freshSession?: boolean;
    bindToCurrentThread?: boolean;
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool<Record<string, unknown>>("schedule_task", params);
  }

  async deleteScheduledTask(scheduledTaskId: string, environmentId?: string): Promise<unknown> {
    return this.callTool("delete_scheduled_task", {
      scheduledTaskId,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async runScheduledTaskNow(taskId: string, environmentId?: string): Promise<unknown> {
    return this.callTool("run_scheduled_task_now", {
      taskId,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async listWorktrees(threadId: string, environmentId?: string): Promise<Record<string, unknown>> {
    return this.callTool<Record<string, unknown>>("t3_worktree_list", {
      threadId,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async prepareAttachmentUpload(upload: {
    type: "image" | "file";
    name: string;
    mimeType: string;
    sizeBytes: number;
  }): Promise<{ attachmentId: string; relativeUrl: string }> {
    const res = await this.callTool<Record<string, unknown>>("t3_attachment_prepare_upload", {
      upload,
    });
    const attachmentId = String(res.attachmentId ?? res.id ?? "");
    const relativeUrl = String(res.relativeUrl ?? res.uploadUrl ?? res.url ?? "");
    if (!attachmentId || !relativeUrl) {
      throw new Error(`t3_attachment_prepare_upload returned unexpected payload: ${JSON.stringify(res)}`);
    }
    return { attachmentId, relativeUrl };
  }

  async uploadAttachmentToT3(
    fileBuffer: Buffer,
    meta: { type: "image" | "file"; name: string; mimeType: string },
  ): Promise<{ id: string; type: "image" | "file"; name: string; mimeType: string; sizeBytes: number }> {
    const T3_IMAGE_MIMES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
    const T3_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
    const effectiveType: "image" | "file" =
      meta.type === "image" &&
      T3_IMAGE_MIMES.has(meta.mimeType.toLowerCase()) &&
      fileBuffer.byteLength <= T3_MAX_IMAGE_BYTES
        ? "image"
        : "file";

    const prep = await this.prepareAttachmentUpload({
      type: effectiveType,
      name: meta.name,
      mimeType: meta.mimeType,
      sizeBytes: fileBuffer.byteLength,
    });

    const uploadUrl = /^https?:\/\//i.test(prep.relativeUrl)
      ? prep.relativeUrl
      : `${this.origin}${prep.relativeUrl.startsWith("/") ? "" : "/"}${prep.relativeUrl}`;

    const uploadRes = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        Authorization: this.authorization,
        "Content-Type": meta.mimeType || "application/octet-stream",
      },
      body: new Uint8Array(fileBuffer),
      signal: AbortSignal.timeout(30_000),
    });

    if (!uploadRes.ok) {
      const errBody = await uploadRes.text().catch(() => "");
      throw new Error(`T3 attachment upload failed (HTTP ${uploadRes.status}): ${errBody.slice(0, 240)}`);
    }

    return {
      id: prep.attachmentId,
      type: effectiveType,
      name: meta.name,
      mimeType: meta.mimeType,
      sizeBytes: fileBuffer.byteLength,
    };
  }

  async sendThreadAttachments(
    threadId: string,
    attachments: Array<{
      id: string;
      type: "image" | "file";
      name: string;
      mimeType: string;
      sizeBytes: number;
    }>,
    message?: string,
  ): Promise<Record<string, unknown>> {
    if (whereIs(threadId).environmentId) throw new Error("T3 can't pass files to another computer yet.");
    return this.callTool<Record<string, unknown>>("t3_thread_send_attachments", {
      threadId,
      attachments,
      ...(message ? { message } : {}),
    });
  }
}

// ============================================================
// Normalization Helpers (resilient across T3 Code versions)
// ============================================================

/** T3 reads `T3-Mode-Limit: <runtimeMode>/<interactionMode>` and only ever narrows what the call may do. */
const modeLimitHeader = (limit: string | undefined) => (limit ? { "t3-mode-limit": limit } : undefined);

function normalizeThread(t: Record<string, unknown>, environmentId?: string): T3Thread {
  const prs = Array.isArray(t.pullRequests)
    ? (t.pullRequests as Array<Record<string, unknown>>).map((pr) => ({
        host: typeof pr.host === "string" ? pr.host : undefined,
        repository: typeof pr.repository === "string" ? pr.repository : undefined,
        number: Number(pr.number ?? 0),
        title: typeof pr.title === "string" ? pr.title : undefined,
        url: typeof pr.url === "string" ? pr.url : undefined,
        state: typeof pr.state === "string" ? pr.state : undefined,
        checksState: typeof pr.checksState === "string" ? pr.checksState : undefined,
      }))
    : [];

  return {
    threadId: onComputer(environmentId, String(t.threadId ?? t.id ?? "")),
    projectId: typeof t.projectId === "string" && !isTaken(t.projectId) ? onComputer(environmentId, t.projectId) : null,
    title: String(t.title ?? "Untitled Session"),
    link: typeof t.link === "string" ? t.link : undefined,
    status: String(t.status ?? "idle"),
    latestRunId: typeof t.latestRunId === "string" ? t.latestRunId : null,
    providerInstanceId:
      typeof t.providerInstanceId === "string"
        ? t.providerInstanceId
        : typeof (t.modelSelection as Record<string, unknown> | undefined)?.instanceId === "string"
          ? String((t.modelSelection as Record<string, unknown>).instanceId)
          : null,
    model:
      typeof t.model === "string"
        ? t.model
        : typeof (t.modelSelection as Record<string, unknown> | undefined)?.model === "string"
          ? String((t.modelSelection as Record<string, unknown>).model)
          : null,
    runtimeMode: typeof t.runtimeMode === "string" ? t.runtimeMode : null,
    interactionMode: typeof t.interactionMode === "string" ? t.interactionMode : null,
    branch: typeof t.branch === "string" ? t.branch : null,
    worktreePath: typeof t.worktreePath === "string" ? t.worktreePath : null,
    settled: Boolean(t.settled),
    snoozed: Boolean(t.snoozed),
    parentThreadId: typeof t.parentThreadId === "string" && !isTaken(t.parentThreadId) ? onComputer(environmentId, t.parentThreadId) : null,
    relationshipToParent: t.relationshipToParent === "fork" || t.relationshipToParent === "subagent" ? t.relationshipToParent : null,
    itemCount: typeof t.itemCount === "number" ? t.itemCount : undefined,
    ...(typeof t.pendingRequestCount === "number" ? { openRequests: t.pendingRequestCount } : {}),
    pullRequests: prs,
    createdAt: typeof t.createdAt === "string" ? t.createdAt : undefined,
    updatedAt: typeof t.updatedAt === "string" ? t.updatedAt : undefined,
  };
}

function normalizeTimelineItem(it: Record<string, unknown>): T3TimelineItem {
  const kind = String(it.type ?? it.kind ?? "");
  let role = typeof it.role === "string" ? it.role : undefined;
  if (!role) {
    if (kind === "user_message" || kind.includes("user")) role = "user";
    else if (kind === "assistant_message" || kind.includes("assistant") || kind.includes("plan")) role = "assistant";
    else role = "activity";
  }

  let text = "";
  if (typeof it.text === "string") text = it.text;
  else if (typeof it.content === "string") text = it.content;
  else if (typeof it.markdown === "string") text = it.markdown;
  else if (typeof it.summary === "string") text = it.summary;
  else if (typeof it.detail === "string") text = it.detail;

  return {
    itemId: typeof it.itemId === "string" ? it.itemId : typeof it.id === "string" ? it.id : undefined,
    position: typeof it.position === "number" ? it.position : undefined,
    runId:
      typeof it.runId === "string"
        ? it.runId
        : typeof it.turnId === "string"
          ? it.turnId
          : undefined,
    kind,
    type: typeof it.type === "string" ? it.type : undefined,
    role,
    text,
    textTruncated: Boolean(it.textTruncated),
    nextTextOffset: typeof it.nextTextOffset === "number" ? it.nextTextOffset : null,
    title: typeof it.title === "string" ? it.title : undefined,
    toolName:
      typeof it.toolName === "string"
        ? it.toolName
        : typeof it.tool === "string"
          ? it.tool
          : undefined,
    status: typeof it.status === "string" ? it.status : undefined,
    createdAt:
      typeof it.createdAt === "string"
        ? it.createdAt
        : typeof it.updatedAt === "string"
          ? it.updatedAt
          : undefined,
    createdBy: typeof it.createdBy === "string" ? it.createdBy : null,
    creationSource: typeof it.creationSource === "string" ? it.creationSource : null,
    senderThreadId: typeof it.senderThreadId === "string" ? it.senderThreadId : null,
    raw: it,
  };
}

function normalizePendingRequest(
  threadId: string,
  requestId: string,
  raw: Record<string, unknown>,
): T3PendingRequest {
  const requestObj = (raw.request ?? raw) as Record<string, unknown>;
  if ((requestObj.requestId && requestObj.requestId !== requestId) ||
      (requestObj.threadId && requestObj.threadId !== whereIs(threadId).id)) throw Error("Mismatched T3 request");
  const rawQuestions = (requestObj.questions ?? raw.questions ?? []) as Array<Record<string, unknown>>;
  const questions: T3PendingQuestion[] = rawQuestions.map((q, idx) => ({
    id: String(q.id ?? q.header ?? `q-${idx}`),
    header: typeof q.header === "string" ? q.header : undefined,
    question: String(q.question ?? q.prompt ?? q.text ?? "Question"),
    multiSelect: Boolean(q.multiSelect ?? q.multi_select),
    allowCustomAnswer: q.allowCustomAnswer !== false,
    required: q.required !== false,
    options: Array.isArray(q.options)
      ? (q.options as Array<Record<string, unknown> | string>).map((opt) =>
          typeof opt === "string"
            ? { label: opt }
            : {
                label: String(opt.label ?? opt.value ?? ""),
                value: typeof opt.value === "string" ? opt.value : undefined,
                description: typeof opt.description === "string" ? opt.description : undefined,
              },
        )
      : undefined,
  }));

  if (rawQuestions.some(q => q.isSecret || q.secret || q.type === "password")) {
    // Credential entry belongs in T3's private prompt. Never forward its contents.
    return { requestId, threadId, kind: "secret" };
  }
  return {
    requestId,
    threadId,
    kind: typeof requestObj.kind === "string" ? requestObj.kind : "question",
    title:
      typeof requestObj.title === "string"
        ? requestObj.title
        : questions[0]?.header || "Session needs your input",
    message:
      typeof requestObj.message === "string"
        ? requestObj.message
        : questions[0]?.question || "A T3 Code session paused to ask you a question.",
    questions: questions.length > 0 ? questions : undefined,
    createdAt: typeof requestObj.createdAt === "string" ? requestObj.createdAt : undefined,
  };
}
