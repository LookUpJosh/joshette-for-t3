/** A Zeus with its real routes, wired to the T3 stand-in in fake-t3-ws.mjs. Nothing real is reached. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { clearAway } from "./browser.mjs";
import { fakeT3 } from "./fake-t3-ws.mjs";
import { createApiRouter } from "../../server/src/routes/api.ts";
import { AuthManager, createHostAndOriginGuard } from "../../server/src/security.ts";
import { DuetService } from "../../server/src/duet/service.ts";
import { DuetStore } from "../../server/src/store/db.ts";

export const LINK = "https://app.t3.codes/threads/example/work";
export const SCOPES = ["orchestration:operate", "orchestration:read"];

/** `web` also builds and serves the page, for a browser: see `phone` in realZeus.mjs. */
export async function approvalsZeus(t, { on = true, web = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-answer-"));
  const t3 = await fakeT3(t);
  const store = new DuetStore(dir), duet = new DuetService(store), auth = new AuthManager(dir);
  const events = [], logs = [];
  const emit = duet.emit.bind(duet);
  duet.emit = (e) => { events.push(JSON.stringify(e)); return emit(e); };
  duet.setActiveSseClients(1);
  for (const name of ["log", "warn", "error", "info"]) t.mock.method(console, name, (...a) => { logs.push(a.map(String).join(" ")); });
  store.getState().connection = { mode: "local", origin: t3.origin, accessToken: "mcp-token", expiresAt: "2999-01-01T00:00:00Z", environmentId: "env-1", connectedAt: "2026-01-01T00:00:00Z" };
  const cli = { minted: 0, revoked: [] };
  duet.approvals.timeoutMs = 1000;
  duet.approvals.cli = {
    mint: async () => { cli.minted++; return t3.code(SCOPES); },
    sessions: async () => t3.state.sessions.map((s) => s.sessionId),
    revoke: async (id) => { cli.revoked.push(id); t3.revoke(id); },
  };

  // T3's MCP side, reading the same session that the WebSocket side keeps.
  const thread = { threadId: "work", projectId: "p", projectTitle: "Bench", title: "The build", link: LINK, status: "running", latestRunId: "r1", itemCount: 1, updatedAt: "0", createdAt: new Date(Date.now() + 1000).toISOString() };
  const sent = [];
  const items = () => t3.state.projection.turnItems.flatMap((i, position) => (i.type === "approval_request"
    ? [{ itemId: i.id, position, runId: "r1", status: i.status, kind: i.type, type: i.type, title: i.title, text: [i.prompt ?? i.requestKind, i.reason].filter((x) => x !== undefined).join("\n") }] : []));
  duet.client = {
    close() {},
    listProjects: async () => [{ id: "p", title: "Bench" }], listThreads: async () => [{ ...thread, updatedAt: String(Math.random()) }],
    getCapabilities: async () => [{ models: [] }], readEnvironment: async () => null, listEnvironmentLinks: async () => [], listScheduledTasks: async () => [], listPendingRequests: async () => [],
    readThread: async () => ({ thread: { ...thread }, items: [], runs: [{ runId: "r1", ordinal: 1, status: "running", startedAt: "x" }], raw: { thread: {} } }),
    readThreadFromPosition: async () => ({ thread: { ...thread }, runs: [], latestPosition: 9, items: items() }),
    sendMessage: async (id, message) => { sent.push({ id, message }); return { runId: "next" }; },
  };

  const app = express();
  app.use(createHostAndOriginGuard());
  app.use(express.json());
  app.use("/api", createApiRouter(duet, auth));
  const built = path.join(dir, "web");
  if (web) {
    const { build } = await import("vite");
    await build({ configFile: path.resolve("web/vite.config.ts"), logLevel: "silent", build: { outDir: built, emptyOutDir: true } });
    store.updateSettings({ onboarded: true });
    app.use(express.static(built));
  }
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const closing = [];
  t.after(async () => {
    for (const close of closing) await close();
    server.close();
    server.closeAllConnections();
    duet.stop();
    store.flush();
    await clearAway(dir);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  auth.issueSessionCookie({ headers: {} }, { setHeader: (_, v) => { cookie = v.split(";")[0]; } });
  /** What Zeus's own page sends. */
  const page = { cookie, origin: base, "x-zeus-tap": "1", "content-type": "application/json" };
  const post = async (where, body = {}, headers = page) => {
    const res = await fetch(`${base}/api${where}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  if (on) assert.equal((await duet.approvals.connect()).state, "ready");
  const card = (itemId) => { const c = store.findCardByRequestId("work", itemId); assert.ok(c, "Zeus made a card"); return c; };
  return {
    closing, site: base, cookie, dir, t3, store, duet, auth, events, logs, cli, sent, base, page, post, card,
    /** Has the session ask, and gives the card Zeus makes of it. */
    ask: async (what) => {
      const { itemId } = t3.ask(what);
      // A reading already under way began before the session asked, so it may take a second one.
      for (let i = 0; i < 100 && !store.findCardByRequestId("work", itemId); i++) {
        await duet.syncFromT3();
        await new Promise((r) => setImmediate(r));
      }
      return card(itemId);
    },
    review: (c) => post(`/approvals/cards/${c.id}/review`),
    answer: (c, decision, seen, headers) => post(`/approvals/cards/${c.id}/answer`, { decision, seen }, headers),
    tokenFile: path.join(dir, "approvals-token.json"),
  };
}
