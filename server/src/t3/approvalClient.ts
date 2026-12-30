/**
 * The one thing T3's MCP connection can't do: read an approval as it stands and answer it. T3's own app does that over
 * its WebSocket, which takes a different, narrower credential. See docs/in-zeus-approvals.md.
 *
 * A token is only ever sent to T3 on this computer. No error made here carries a token, a ticket, an address or words
 * T3 sent: each has a fixed sentence.
 */
export const APPROVAL_SCOPES = ["orchestration:operate", "orchestration:read"] as const;
export const T3_PROTOCOL = 2;

export type ApprovalTrouble =
  /** The credential is no longer good: expired, revoked, or wider or narrower than asked. */
  | "expired" | "unauthorized"
  /** T3 answered, but not in the way this was written for. */
  | "protocol"
  | "unreachable"
  /** T3 understood and said no. */
  | "refused";

export class ApprovalClientError extends Error {
  constructor(readonly code: ApprovalTrouble, message: string, readonly tag = "") {
    super(message);
    this.name = "ApprovalClientError";
  }
}

export const TROUBLE_WORDS: Record<ApprovalTrouble, string> = {
  expired: "Zeus's permission to answer approvals has run out. Turn it on again in Settings.",
  unauthorized: "T3 no longer accepts Zeus's permission to answer approvals. Turn it on again in Settings.",
  protocol: "T3 has changed, probably in an update, and Zeus can't answer approvals until Zeus is updated too.",
  unreachable: "Zeus can't reach T3 to answer approvals right now.",
  refused: "T3 refused the request.",
};
const fail = (code: ApprovalTrouble, tag = "") => new ApprovalClientError(code, TROUBLE_WORDS[code], tag);

/** Only this computer. The credential must never leave it. */
export function isLoopback(origin: string): boolean {
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password
      && /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(u.hostname);
  } catch {
    return false;
  }
}

async function post(origin: string, path: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!isLoopback(origin)) throw fail("unreachable");
  let res: Response;
  try {
    res = await fetch(new URL(path, origin), { ...init, method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw fail("unreachable");
  }
  const body = await res.json().catch(() => null) as unknown;
  return { status: res.status, body: body && typeof body === "object" ? body as Record<string, unknown> : {} };
}

const sameScopes = (scope: unknown) => typeof scope === "string"
  && [...new Set(scope.split(/\s+/).filter(Boolean))].sort().join(" ") === [...APPROVAL_SCOPES].sort().join(" ");

export interface ApprovalToken { accessToken: string; expiresAt: string }

/** `onIssued` is called once T3 has made a token, also one that is then refused here. Exchanges a one-time pairing code for a token with exactly the two scopes, however wide the code was. */
export async function exchangeForApprovals(origin: string, code: string, timeoutMs = 10_000, onIssued: () => void = () => {}): Promise<ApprovalToken> {
  const { status, body } = await post(origin, "/oauth/token", {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: code,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      scope: APPROVAL_SCOPES.join(" "),
      client_label: "Zeus approvals",
      client_device_type: "bot",
    }).toString(),
  }, timeoutMs);
  if (status === 404 || status === 405) throw fail("protocol");
  if (status >= 500) throw fail("unreachable");
  if (status !== 200) throw new ApprovalClientError("refused", "T3 did not accept the pairing code. It works once and for a few minutes, so make a new one and try again.");
  if (typeof body.access_token !== "string" || !body.access_token) throw fail("protocol");
  onIssued();
  if (!sameScopes(body.scope)) {
    throw new ApprovalClientError("refused", "That pairing code doesn't carry the two permissions approvals need, so Zeus did not keep it.");
  }
  const seconds = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  return { accessToken: body.access_token, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() };
}

type Waiting = { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout };

/** One short WebSocket connection to T3: opened for a tap and closed after it. */
export class ApprovalConnection {
  private nextId = 1;
  private readonly waiting = new Map<string, Waiting>();
  private closed = false;

  private constructor(private readonly socket: WebSocket, private readonly timeoutMs: number) {
    socket.addEventListener("message", (event) => this.receive(event.data));
    socket.addEventListener("close", () => this.end(fail("unreachable")));
    socket.addEventListener("error", () => this.end(fail("unreachable")));
  }

  static async open(origin: string, token: string, timeoutMs = 15_000): Promise<ApprovalConnection> {
    if (typeof WebSocket !== "function") throw fail("protocol");
    const { status, body } = await post(origin, "/api/auth/websocket-ticket/rpc", { headers: { authorization: `Bearer ${token}` } }, timeoutMs);
    if (status === 401 || status === 403) throw fail("unauthorized");
    if (status >= 500) throw fail("unreachable");
    if (status !== 200 || typeof body.ticket !== "string" || !body.ticket) throw fail("protocol");
    const url = new URL("/ws", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("orchestrationProtocol", String(T3_PROTOCOL));
    url.searchParams.set("wsTicket", body.ticket);
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      // T3 gave a ticket a moment ago, so a door that then stays shut is a different door, not a missing T3.
      const no = () => { clearTimeout(timer); reject(fail("protocol")); };
      const timer = setTimeout(() => { try { socket.close(); } catch { /* not open yet */ } reject(fail("unreachable")); }, timeoutMs);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", no, { once: true });
      socket.addEventListener("close", no, { once: true });
    });
    return new ApprovalConnection(socket, timeoutMs);
  }

  call(tag: string, payload: Record<string, unknown>): Promise<unknown> {
    if (this.closed) return Promise.reject(fail("unreachable"));
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(fail("unreachable")); }, this.timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
      } catch {
        this.end(fail("unreachable"));
      }
    });
  }

  close(): void {
    this.end(fail("unreachable"));
    try { this.socket.close(); } catch { /* already gone */ }
  }

  private end(err: Error): void {
    this.closed = true;
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(err); }
    this.waiting.clear();
  }

  private receive(data: unknown): void {
    let parsed: unknown;
    try { parsed = JSON.parse(String(data)); } catch { return this.end(fail("protocol")); }
    for (const m of Array.isArray(parsed) ? parsed : [parsed]) {
      const message = m as { _tag?: unknown; requestId?: unknown; exit?: { _tag?: unknown; value?: unknown; cause?: unknown } } | null;
      if (message?._tag === "Defect" || message?._tag === "ClientProtocolError") { this.end(fail("protocol")); continue; }
      if (message?._tag !== "Exit") continue;
      const w = this.waiting.get(String(message.requestId));
      if (!w) continue;
      this.waiting.delete(String(message.requestId));
      clearTimeout(w.timer);
      if (message.exit?._tag === "Success") w.resolve(message.exit.value);
      else w.reject(whyFailed(message.exit?.cause));
    }
  }
}

/** A typed failure is T3 saying no. Anything else means it did not understand the question. */
function whyFailed(cause: unknown): ApprovalClientError {
  const typed = (Array.isArray(cause) ? cause : []).find((c) => (c as { _tag?: unknown } | null)?._tag === "Fail") as { error?: { _tag?: unknown } } | undefined;
  const tag = typeof typed?.error?._tag === "string" ? typed.error._tag : "";
  if (!tag) return fail("protocol");
  return /Authoriz|Authenticat|AuthInvalid/i.test(tag) ? fail("unauthorized", tag) : fail("refused", tag);
}

export const readProjection = (c: ApprovalConnection, threadId: string) => c.call("orchestration.getThreadProjection", { threadId });
export const readTurnItem = (c: ApprovalConnection, threadId: string, itemId: string) => c.call("orchestration.getTurnItem", { threadId, itemId });

/** The only command this client can send. */
export async function respond(c: ApprovalConnection, to: { commandId: string; threadId: string; requestId: string; decision: "accept" | "decline" }): Promise<void> {
  if (to.decision !== "accept" && to.decision !== "decline") throw fail("refused");
  const taken = await c.call("orchestration.dispatchCommand", {
    type: "runtime-request.respond", commandId: to.commandId, threadId: to.threadId, requestId: to.requestId, decision: to.decision,
  });
  // Only T3's own receipt counts as taken.
  if (typeof (taken as { sequence?: unknown } | null)?.sequence !== "number") throw fail("protocol");
}
