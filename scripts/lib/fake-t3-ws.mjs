/**
 * A stand-in for the part of T3 that answers approvals, on a real port with a real WebSocket. It follows what T3's own
 * server does: one-time pairing codes, scopes, one-use tickets, the protocol number, and @effect/rpc's JSON messages.
 */
import http from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";

const KNOWN = ["orchestration:read", "orchestration:operate", "terminal:operate", "access:write"];
const GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const BOOTSTRAP = "urn:t3:params:oauth:token-type:environment-bootstrap";
const ACCESS = "urn:ietf:params:oauth:token-type:access_token";

export async function fakeT3(t, { threadId = "work" } = {}) {
  const state = {
    codes: new Map(), tokens: new Map(), tickets: new Map(), sessions: [],
    /** Everything T3 was asked, in order. */
    calls: [], dispatched: [], exchanges: [], requests: [],
    projection: { thread: { id: threadId }, turnItems: [], runtimeRequests: [] },
    /** Items as orchestration.getTurnItem gives them, where that is more than the session's state. */
    full: new Map(),
    protocol: 2, grant: (scopes) => scopes, expiresIn: 30 * 86400,
    /** Set by a test to misbehave. Each returns true when it has dealt with the request. */
    on: null, http: null,
  };
  const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

  function exchange(res, raw) {
    const form = new URLSearchParams(raw), code = form.get("subject_token"), scopes = state.codes.get(code);
    state.exchanges.push(Object.fromEntries(form));
    if (form.get("grant_type") !== GRANT || form.get("subject_token_type") !== BOOTSTRAP || form.get("requested_token_type") !== ACCESS) return json(res, 400, { _tag: "EnvironmentAuthInvalidError" });
    if (!scopes) return json(res, 401, { _tag: "EnvironmentAuthInvalidError", message: `unknown ${code}` });
    state.codes.delete(code);
    const granted = state.grant(form.get("scope").split(" ").filter((s) => scopes.includes(s)));
    const token = `tok-${randomUUID()}`, sessionId = `session-${state.exchanges.length}`;
    state.tokens.set(token, { scopes: granted, sessionId });
    state.sessions.push({ sessionId, scopes: granted });
    json(res, 200, { access_token: token, issued_token_type: ACCESS, token_type: "Bearer", expires_in: state.expiresIn, scope: granted.join(" ") });
  }

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    state.requests.push({ url: req.url, headers: req.headers, body: raw });
    if (state.http?.(req, res)) return;
    if (req.method === "POST" && req.url === "/oauth/token") return exchange(res, raw);
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket/rpc") {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1], who = state.tokens.get(token);
      if (!who) return json(res, 401, { _tag: "EnvironmentAuthInvalidError", message: `bad token ${token}` });
      const ticket = `ticket-${randomUUID()}`;
      state.tickets.set(ticket, who);
      return json(res, 200, { ticket, expiresAt: new Date(Date.now() + 300_000).toISOString() });
    }
    json(res, 404, { error: "not found" });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://x");
    const refuse = (line, body) => socket.end(`HTTP/1.1 ${line}\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${JSON.stringify(body)}`);
    if (url.pathname !== "/ws") return refuse("404 Not Found", {});
    if (url.searchParams.get("orchestrationProtocol") !== String(state.protocol)) return refuse("426 Upgrade Required", { code: "orchestration_protocol_incompatible" });
    const ticket = url.searchParams.get("wsTicket"), who = state.tickets.get(ticket);
    state.tickets.delete(ticket);
    if (!who) return refuse("401 Unauthorized", { _tag: "EnvironmentAuthInvalidError" });
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data) => {
        for (const m of [JSON.parse(String(data))].flat()) if (m._tag === "Request") handle(ws, who, m);
      });
    });
  });

  function handle(ws, who, { id, tag, payload }) {
    state.calls.push({ tag, payload });
    const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
    const exit = (value) => ({ _tag: "Exit", requestId: id, exit: value });
    const answer = {
      ok: (value) => send(exit({ _tag: "Success", value })),
      // Messages may come as a list.
      fail: (error) => send([exit({ _tag: "Failure", cause: [{ _tag: "Fail", error }] })]),
      die: (defect) => send(exit({ _tag: "Failure", cause: [{ _tag: "Die", defect }] })),
      defect: (defect) => send({ _tag: "Defect", defect }),
    };
    if (state.on?.(tag, payload, ws, answer)) return;
    const needs = tag === "orchestration.dispatchCommand" ? "orchestration:operate" : "orchestration:read";
    if (!who.scopes.includes(needs)) return answer.fail({ _tag: "EnvironmentAuthorizationError", message: "no", requiredScope: needs });
    if (tag === "orchestration.getThreadProjection") {
      return payload.threadId === state.projection.thread.id ? answer.ok(structuredClone(state.projection))
        : answer.fail({ _tag: "OrchestrationV2GetThreadProjectionError", message: "not found" });
    }
    if (tag === "orchestration.getTurnItem") {
      return answer.ok({ item: state.full.get(payload.itemId) ?? state.projection.turnItems.find((i) => i.id === payload.itemId) ?? null });
    }
    if (tag === "orchestration.dispatchCommand") return dispatch(payload, answer);
    answer.defect(`Unknown request tag: ${tag}`);
  }

  function dispatch(command, answer) {
    state.dispatched.push(command);
    const r = state.projection.runtimeRequests.find((x) => x.id === command.requestId);
    if (command.type !== "runtime-request.respond" || command.threadId !== state.projection.thread.id || r?.status !== "pending" || r.responseCapability.type === "not_resumable") {
      return answer.fail({ _tag: "OrchestrationV2DispatchCommandError", commandId: command.commandId, commandType: command.type, message: "refused" });
    }
    resolve(command.requestId, command.decision);
    answer.ok({ sequence: state.dispatched.length });
  }

  /** What T3 records when a request is answered, wherever that was. */
  function resolve(requestId, decision, status = "resolved") {
    Object.assign(state.projection.runtimeRequests.find((x) => x.id === requestId), { status, decision, resolvedAt: new Date().toISOString() });
    const item = state.projection.turnItems.find((i) => i.requestId === requestId);
    if (item) item.status = decision === "cancel" ? "cancelled" : "completed";
  }

  /** An approval as T3 keeps it: the request, its card in the session, and the tool's own entry before it. */
  function ask({ n = 1, driver = "claudeAgent", kind = "command", command = "npm test", prompt = command, reason, tool, request, item } = {}) {
    const ref = { driver, nativeId: `toolu_${n}`, strength: "strong" }, requestId = `request-${n}`;
    const base = { threadId, providerTurnId: "turn-1", nativeItemRef: ref };
    const approval = { ...base, id: `approval-${n}`, type: "approval_request", status: "waiting", title: "Approval requested", requestId, requestKind: kind,
      prompt, ...(reason ? { reason } : {}), ...item };
    if (tool !== null) state.projection.turnItems.push({ ...base, id: `tool-${n}`, type: "command_execution", status: "running", title: null, input: command, ...tool });
    state.projection.turnItems.push(approval);
    state.projection.runtimeRequests.push({ id: requestId, nodeId: "node", providerTurnId: "turn-1", nativeRequestRef: { ...ref }, kind, status: "pending",
      responseCapability: { type: "live", providerSessionId: "ps" }, createdAt: "2026-01-01T00:00:00.000Z", resolvedAt: null, ...request });
    return { itemId: approval.id, text: [approval.prompt ?? approval.requestKind, approval.reason].filter((x) => x !== undefined).join("\n") };
  }

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { for (const c of wss.clients) c.terminate(); server.close(r); server.closeAllConnections(); }));
  return {
    state, ask, resolve, origin: `http://127.0.0.1:${server.address().port}`,
    code: (scopes = KNOWN) => { const c = `CODE${randomUUID().slice(0, 8)}`; state.codes.set(c, scopes); return c; },
    revoke: (sessionId) => {
      for (const [k, v] of state.tokens) if (v.sessionId === sessionId) state.tokens.delete(k);
      state.sessions = state.sessions.filter((s) => s.sessionId !== sessionId);
    },
  };
}
