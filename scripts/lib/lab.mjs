// The real service, its API and the built page in this process, with no T3 and a pretend push provider. A test can
// then make a reply arrive at a moment of its choosing and see what a real browser page and a pretend phone do.
import express from "express";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { build as buildPage } from "vite";
import { DuetStore } from "../../server/src/store/db.ts";
import { DuetService } from "../../server/src/duet/service.ts";
import { createApiRouter } from "../../server/src/routes/api.ts";
import { AuthManager, createHostAndOriginGuard, securityHeadersMiddleware } from "../../server/src/security.ts";
import { compressJson, packedFiles, startPage } from "../../server/src/compress.ts";

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

/** `z.sent` is what the pretend phone was sent. `z.reply(text)` is a finished reply from Zeus, as the chat gets one. */
export async function lab(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-lab-")), data = path.join(dir, "data"), web = path.join(dir, "dist", "web");
  await buildPage({ configFile: path.join(process.cwd(), "web/vite.config.ts"), logLevel: "silent", build: { outDir: web, emptyOutDir: true } });
  const store = new DuetStore(data), service = new DuetService(store), sent = [];
  store.updateSettings({ onboarded: true, browserNotifications: true });
  service.push.send = async (_sub, payload) => { sent.push(JSON.parse(payload)); };
  service.push.subscribe({ endpoint: "https://web.push.apple.com/made-up", keys: { p256dh: randomBytes(65).toString("base64url"), auth: randomBytes(16).toString("base64url") } });
  store.badge();
  const port = await freePort(), site = `http://127.0.0.1:${port}`;
  process.env.ZEUS_PORT = String(port);
  const auth = new AuthManager(data), app = express(), hits = [];
  app.set("trust proxy", "loopback");
  app.use(securityHeadersMiddleware);
  app.use(createHostAndOriginGuard());
  app.use(express.json({ limit: "32mb" }));
  app.use("/api", (req, _res, next) => { hits.push({ url: req.path, body: req.body }); next(); });
  app.get("/api/health", (_q, res) => res.json({ ok: true }));
  app.use("/api", compressJson, createApiRouter(service, auth));
  app.use(packedFiles(web));
  app.use(express.static(web, { index: false }));
  app.get(/^(?!\/api\/).*/, (_q, res) => res.type("html").send(startPage(fs.readFileSync(path.join(web, "index.html"), "utf8"), "dark")));
  const server = await new Promise((r) => { const s = app.listen(port, "127.0.0.1", () => r(s)); });
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(data, "auth.json"), "utf8"));
  const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
  const closing = [];
  t.after(async () => {
    for (const close of closing) await close();
    service.stop();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    store.flush();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const reply = (content, channelId = "everything") => {
    const msg = store.addMessage({ channelId, role: "assistant", source: "chat", content });
    service.alertReply(channelId, msg);
    service.emitSnapshot(true);
    return msg;
  };
  return { dir, data, site, port, cookie: login.headers.getSetCookie()[0].split(";")[0], closing, store, service, sent, hits, reply };
}
