import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DuetService } from "./duet/service.js";
import { createApiRouter } from "./routes/api.js";
import { CALENDAR_UPLOAD_PATH, calendarUploadHandlers } from "./duet/calendarRoute.js";
import {
  AuthManager,
  createHostAndOriginGuard,
  securityHeadersMiddleware,
} from "./security.js";
import { closeNow, guardProcess, logCrash } from "./crashGuard.js";
import { compressJson, packedFiles, startPage } from "./compress.js";
import { clearMark, dataFolder, refuseWhileMoving, RUNNING, setMark } from "./dataFolder.js";
import { DuetStore } from "./store/db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ZEUS_PORT || process.env.JOSHETTE_PORT || process.env.DUET_PORT || process.env.PORT || 4310);
const LAN_FLAG = process.argv.includes("--lan");
const HOST = process.env.ZEUS_HOST || process.env.JOSHETTE_HOST || process.env.DUET_HOST || (LAN_FLAG ? "0.0.0.0" : "127.0.0.1");

function getNetworkUrls(port: number): Array<{ label: string; url: string }> {
  const urls: Array<{ label: string; url: string }> = [
    { label: "Local", url: `http://127.0.0.1:${port}` },
  ];
  const nets = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (addr.address.startsWith("169.254.") || name.toLowerCase().includes("wsl")) continue;
      const label = name.toLowerCase().includes("tailscale")
        ? "Tailscale"
        : `LAN (${name})`;
      urls.push({ label, url: `http://${addr.address}:${port}` });
    }
  }
  return urls;
}

/** Known once `main` has found the data folder. Before that a fault goes to the console only. */
let logDir: string | null = null;

export function createGlobalJsonMiddleware(): express.RequestHandler {
  // Bark pairing routes enforce their own token check and tight 16kb body limit inside createApiRouter.
  const globalJson = express.json({ limit: "32mb" });
  return (req, res, next) => {
    if (req.path.startsWith("/api/bark/")) return next();
    globalJson(req, res, next);
  };
}

async function main() {
  // Throws rather than begin on an old or an empty folder after the data was moved.
  const dataDir = dataFolder({ root: path.resolve(__dirname, "../.."), base: process.cwd() });
  // Marked before anything is read, and only then asked whether a move has begun: of a move and a start at the same moment one always sees the other.
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setMark(dataDir, RUNNING);
  process.on("exit", () => clearMark(dataDir, RUNNING));
  refuseWhileMoving(dataDir);
  logDir = dataDir;
  const store = new DuetStore(dataDir);
  const auth = new AuthManager(dataDir);
  store.logVoiceEvent("server-start", "");
  const duet = new DuetService(store);
  guardProcess(dataDir, () => store.flush());
  duet.startCommandWriter();
  duet.startOutcomeReader();
  duet.startRoutineReader();
  duet.startPagePictures();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");

  // Strict security headers, DNS-rebinding Host validation, and zero-wildcard Origin guard
  app.use(securityHeadersMiddleware);
  app.use(createHostAndOriginGuard());
  // The phone's calendar comes in here with its own key and its own small size limit, before the JSON parser below.
  app.all(CALENDAR_UPLOAD_PATH, ...calendarUploadHandlers(duet.calendar));
  app.use(createGlobalJsonMiddleware());

  // Minimal unauthenticated health probe (never exposes internal T3 metadata)
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use("/api", compressJson, createApiRouter(duet, auth));

  // Serve built web bundle when available
  const webDistCandidates = [
    path.resolve(__dirname, "../web"),
    path.resolve(process.cwd(), "dist/web"),
  ];
  const webDist = webDistCandidates.find((dir) => fs.existsSync(path.join(dir, "index.html")));
  if (webDist) {
    app.use(packedFiles(webDist));
    app.use(
      express.static(webDist, {
        dotfiles: "ignore",
        index: false,
        setHeaders: (res, file) => {
          // The name of a file in /assets changes with its contents, so a phone never needs to ask for it again.
          if (path.dirname(file) === path.join(webDist, "assets")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        },
      }),
    );
    // A file of an earlier build: the page would be kept under its name, so say plainly that it is gone.
    app.use("/assets", (_req, res) => { res.status(404).setHeader("Cache-Control", "no-store").end(); });
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.type("html").send(startPage(fs.readFileSync(path.join(webDist, "index.html"), "utf8"), store.getState().settings.theme));
    });
  }

  const server = app.listen(PORT, HOST, (error?: Error) => {
    // Express hands a taken port to this callback. A second Zeus nobody can reach must not run beside the first.
    if (error) {
      logCrash(dataDir, "could-not-listen", error);
      process.exit(1);
    }
    if (HOST === "0.0.0.0") {
      console.log(`[Zeus for T3] Daemon listening on all interfaces (port ${PORT}):`);
      for (const entry of getNetworkUrls(PORT)) {
        console.log(`  - ${entry.label}: ${entry.url}`);
      }
      console.log(
        `[Zeus for T3] Tip: For maximum security with Tailscale Serve (tailscale serve --bg ${PORT}), run without --lan so port ${PORT} stays loopback-only.`,
      );
    } else {
      console.log(`[Zeus for T3] Daemon listening at http://${HOST}:${PORT} (loopback-only)`);
    }
    const tokenHint = `${auth.getActiveToken().slice(0, 6)}...`;
    console.log(
      `[Zeus for T3] Workspace authentication ENABLED (token prefix: ${tokenHint}, stored in ${path.join(dataDir, "auth.json")})`,
    );
  });

  const shutdown = () => {
    duet.stop();
    closeNow(server, () => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Only once the port is ours.
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  await duet.start();
  const snap = duet.getSnapshot();
  if (snap.connected) {
    console.log(
      `[Zeus for T3] Attached to T3 Code at ${snap.connection?.origin} (${snap.t3.projects.length} projects, ${snap.t3.threads.length} sessions)`,
    );
  } else {
    console.log(`[Zeus for T3] Waiting for T3 Code connection (${snap.connectionError ?? "not connected"})`);
  }
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const normalize = (p: string) => {
    let resolved: string;
    try {
      resolved = fs.realpathSync(p);
    } catch {
      resolved = path.resolve(p);
    }
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return normalize(fileURLToPath(import.meta.url)) === normalize(path.resolve(entry));
}

if (isDirectEntry()) {
  main().catch((err) => {
    if (logDir) logCrash(logDir, "fatal", err);
    else console.error("[Zeus] fatal:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
