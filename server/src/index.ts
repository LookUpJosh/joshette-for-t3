import cors from "cors";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DuetService } from "./duet/service.js";
import { createApiRouter } from "./routes/api.js";
import { DuetStore } from "./store/db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DUET_PORT || process.env.PORT || 4310);
const LAN_FLAG = process.argv.includes("--lan");
const HOST = process.env.DUET_HOST || (LAN_FLAG ? "0.0.0.0" : "127.0.0.1");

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

async function main() {
  const store = new DuetStore(process.env.DUET_DATA_DIR);
  const duet = new DuetService(store);

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "32mb" }));

  app.get("/api/health", (_req, res) => {
    const snap = duet.getSnapshot();
    res.json({
      ok: true,
      connected: snap.connected,
      origin: snap.connection?.origin ?? null,
      threads: snap.t3.threads.length,
      projects: snap.t3.projects.length,
    });
  });

  app.use("/api", createApiRouter(duet));

  // Serve built web bundle when available
  const webDistCandidates = [
    path.resolve(__dirname, "../web"),
    path.resolve(process.cwd(), "dist/web"),
  ];
  const webDist = webDistCandidates.find((dir) => fs.existsSync(path.join(dir, "index.html")));
  if (webDist) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(webDist, "index.html"));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    if (HOST === "0.0.0.0") {
      console.log(`[Duet for T3] Daemon listening on all interfaces (port ${PORT}):`);
      for (const entry of getNetworkUrls(PORT)) {
        console.log(`  - ${entry.label}: ${entry.url}`);
      }
    } else {
      console.log(`[Duet for T3] Daemon listening at http://${HOST}:${PORT}`);
    }
  });

  await duet.start();
  const snap = duet.getSnapshot();
  if (snap.connected) {
    console.log(
      `[Duet for T3] Attached to T3 Code at ${snap.connection?.origin} (${snap.t3.projects.length} projects, ${snap.t3.threads.length} sessions)`,
    );
  } else {
    console.log(`[Duet for T3] Waiting for T3 Code connection (${snap.connectionError ?? "not connected"})`);
  }

  const shutdown = () => {
    duet.stop();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Duet for T3] Fatal error:", err);
  process.exit(1);
});
