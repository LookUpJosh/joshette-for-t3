import { Router } from "express";
import type { DuetService, SseEvent } from "../duet/service.js";
import type { T3McpAccessLevel } from "../t3/oauth.js";
import type { DuetSettings, MakeArtifactType, StandingRule } from "../types.js";

export function createApiRouter(duet: DuetService): Router {
  const router = Router();

  const wrap =
    (fn: (req: any, res: any) => Promise<void>) =>
    (req: any, res: any): void => {
      fn(req, res).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        res.status(400).json({ error: message });
      });
    };

  // Live SSE stream for real-time updates
  router.get("/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const writeEvent = (event: SseEvent) => {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`);
    };

    writeEvent({ type: "snapshot", payload: duet.getSnapshot() });

    const onEvent = (event: SseEvent) => writeEvent(event);
    duet.events.on("event", onEvent);

    const heartbeat = setInterval(() => {
      res.write(`event: heartbeat\ndata: ${JSON.stringify({ t: Date.now() })}\n\n`);
    }, 20_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      duet.events.off("event", onEvent);
    });
  });

  // Full snapshot
  router.get("/snapshot", (_req, res) => {
    res.json(duet.getSnapshot());
  });

  // Connection management
  router.post(
    "/connection/local",
    wrap(async (_req, res) => {
      const ok = await duet.tryAutoConnectLocal();
      if (!ok) {
        res.status(400).json({ error: duet.getSnapshot().connectionError || "Could not connect to local T3 Code" });
        return;
      }
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/connection/remote",
    wrap(async (req, res) => {
      const { origin, pairingCode, access } = req.body as {
        origin: string;
        pairingCode: string;
        access?: T3McpAccessLevel;
      };
      if (!origin || !pairingCode) throw new Error("origin and pairingCode are required");
      await duet.connectRemote(origin, pairingCode, access);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/connection/disconnect",
    wrap(async (_req, res) => {
      await duet.disconnect();
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/sync",
    wrap(async (_req, res) => {
      await duet.syncFromT3(true);
      res.json(duet.getSnapshot());
    }),
  );

  // Settings & Coordinator brain
  router.patch(
    "/settings",
    wrap(async (req, res) => {
      const patch = req.body as Partial<DuetSettings>;
      duet.store.updateSettings(patch);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/coordinator/model",
    wrap(async (req, res) => {
      const { providerInstanceId, model } = req.body as { providerInstanceId: string; model: string };
      if (!providerInstanceId || !model) throw new Error("providerInstanceId and model are required");
      await duet.configureCoordinatorModel(providerInstanceId, model);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/coordinator/bind",
    wrap(async (req, res) => {
      const { threadId } = req.body as { threadId: string | null };
      await duet.bindCoordinatorThread(threadId ?? null);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/coordinator/interrupt",
    wrap(async (_req, res) => {
      await duet.interruptCoordinator();
      res.json({ ok: true });
    }),
  );

  // Photo & File Uploads
  router.post(
    "/uploads",
    wrap(async (req, res) => {
      const { name, mimeType, dataBase64 } = req.body as {
        name?: string;
        mimeType?: string;
        dataBase64?: string;
      };
      if (!dataBase64 || typeof dataBase64 !== "string") {
        throw new Error("dataBase64 is required");
      }
      // Strip optional data URL prefix (e.g. data:image/png;base64,...)
      const commaIdx = dataBase64.indexOf(",");
      const rawB64 = dataBase64.startsWith("data:") && commaIdx >= 0 ? dataBase64.slice(commaIdx + 1) : dataBase64;
      const buffer = Buffer.from(rawB64, "base64");
      const attachment = duet.saveUpload({
        name: name || "attachment",
        mimeType: mimeType || "application/octet-stream",
        buffer,
      });
      res.json(attachment);
    }),
  );

  router.get("/uploads/:id/:filename", (req, res) => {
    const found = duet.findUpload(req.params.id);
    if (!found) {
      res.status(404).json({ error: "Attachment not found" });
      return;
    }
    res.setHeader("Content-Type", found.mimeType);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader(
      "Content-Disposition",
      `${found.type === "image" ? "inline" : "attachment"}; filename="${found.name.replace(/"/g, "")}"`,
    );
    res.sendFile(found.filePath, { dotfiles: "allow" });
  });

  // Chat & Proactive triggers
  router.post(
    "/chat",
    wrap(async (req, res) => {
      const { channelId, content, source, attachments } = req.body as {
        channelId: string;
        content?: string;
        source?: "chat" | "voice";
        attachments?: Array<{
          id: string;
          type: "image" | "file";
          name: string;
          mimeType: string;
          sizeBytes: number;
          url: string;
        }>;
      };
      const cleanContent = (content ?? "").trim();
      const validAttachments = Array.isArray(attachments) ? attachments.slice(0, 8) : [];
      if (!cleanContent && validAttachments.length === 0) {
        throw new Error("Message content or at least one attachment is required");
      }
      // Run asynchronously so the UI immediately receives streaming SSE updates
      void duet.sendChatMessage({
        channelId: channelId || "everything",
        content: cleanContent,
        source,
        attachments: validAttachments.length > 0 ? validAttachments : undefined,
      });
      res.json({ accepted: true });
    }),
  );

  router.post(
    "/proactive/morning-brief",
    wrap(async (_req, res) => {
      void duet.runMorningBrief();
      res.json({ accepted: true });
    }),
  );

  router.post(
    "/proactive/checkin",
    wrap(async (_req, res) => {
      void duet.runProactiveCheckIn();
      res.json({ accepted: true });
    }),
  );

  // Approval / Question cards
  router.post(
    "/cards/:cardId/resolve",
    wrap(async (req, res) => {
      const { decision, answers, ruleName } = req.body as {
        decision: "allow_once" | "always_allow" | "deny" | "respond";
        answers?: Record<string, unknown>;
        ruleName?: string;
      };
      const card = await duet.resolveCard({
        cardId: req.params.cardId,
        decision,
        answers,
        ruleName,
      });
      res.json({ card });
    }),
  );

  // Channels & Groups
  router.post(
    "/groups",
    wrap(async (req, res) => {
      const { name } = req.body as { name: string };
      if (!name?.trim()) throw new Error("Group name is required");
      const group = duet.store.createGroup(name);
      res.json({ group, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/groups/:groupId/toggle",
    wrap(async (req, res) => {
      duet.store.toggleGroupCollapsed(req.params.groupId);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/channels",
    wrap(async (req, res) => {
      const { name, icon, description, groupId, linkedProjectId, systemInstructions } = req.body;
      if (!name?.trim()) throw new Error("Channel name is required");
      const channel = duet.store.createChannel({
        name,
        icon,
        description,
        groupId,
        linkedProjectId,
        systemInstructions,
      });
      res.json({ channel, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/channels/:channelId/read",
    wrap(async (req, res) => {
      duet.store.markChannelRead(req.params.channelId);
      res.json(duet.getSnapshot());
    }),
  );

  router.delete(
    "/channels/:channelId",
    wrap(async (req, res) => {
      duet.store.deleteChannel(req.params.channelId);
      res.json(duet.getSnapshot());
    }),
  );

  // Make Artifacts
  router.post(
    "/artifacts",
    wrap(async (req, res) => {
      const { title, type, content, summary, pinnedToSidebar, generatePrompt } = req.body as {
        title: string;
        type: MakeArtifactType;
        content?: string;
        summary?: string;
        pinnedToSidebar?: boolean;
        generatePrompt?: string;
      };
      if (!title?.trim()) throw new Error("Artifact title is required");
      if (generatePrompt?.trim()) {
        const artifact = await duet.generateMakeArtifact({
          title: title.trim(),
          type: type || "doc",
          prompt: generatePrompt.trim(),
        });
        res.json({ artifact, snapshot: duet.getSnapshot() });
        return;
      }
      const artifact = duet.store.createArtifact({
        title: title.trim(),
        type: type || "doc",
        content: content ?? `# ${title.trim()}\n\n`,
        summary: summary ?? "",
        pinnedToSidebar: Boolean(pinnedToSidebar),
      });
      res.json({ artifact, snapshot: duet.getSnapshot() });
    }),
  );

  router.patch(
    "/artifacts/:id",
    wrap(async (req, res) => {
      const artifact = duet.store.updateArtifact(req.params.id, req.body);
      if (!artifact) throw new Error("Artifact not found");
      res.json({ artifact, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/artifacts/:id",
    wrap(async (req, res) => {
      duet.store.deleteArtifact(req.params.id);
      res.json(duet.getSnapshot());
    }),
  );

  // Standing Rules
  router.post(
    "/rules",
    wrap(async (req, res) => {
      const body = req.body as Omit<StandingRule, "id" | "createdAt">;
      if (!body.name?.trim()) throw new Error("Rule name is required");
      const rule = duet.store.addRule({
        name: body.name.trim(),
        description: body.description?.trim() || "",
        actionType: body.actionType || "any",
        matchPattern: body.matchPattern?.trim() || undefined,
        mode: body.mode || "auto_allow",
        enabled: body.enabled !== false,
      });
      res.json({ rule, snapshot: duet.getSnapshot() });
    }),
  );

  router.patch(
    "/rules/:id",
    wrap(async (req, res) => {
      const rule = duet.store.updateRule(req.params.id, req.body);
      if (!rule) throw new Error("Rule not found");
      res.json({ rule, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/rules/:id",
    wrap(async (req, res) => {
      duet.store.deleteRule(req.params.id);
      res.json(duet.getSnapshot());
    }),
  );

  // Shared Memory
  router.post(
    "/memories",
    wrap(async (req, res) => {
      const { category, content, pinned } = req.body;
      if (!content?.trim()) throw new Error("Memory content is required");
      const memory = duet.store.addMemory({
        category: category || "fact",
        content: content.trim(),
        pinned: Boolean(pinned),
      });
      res.json({ memory, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/memories/:id",
    wrap(async (req, res) => {
      duet.store.deleteMemory(req.params.id);
      res.json(duet.getSnapshot());
    }),
  );

  // Direct T3 Code Sessions API
  router.get(
    "/t3/threads/:threadId",
    wrap(async (req, res) => {
      const view = req.query.view === "activity" ? "activity" : "messages";
      const detail = await duet.getThreadDetail(req.params.threadId, view);
      res.json(detail);
    }),
  );

  router.post(
    "/t3/threads/launch",
    wrap(async (req, res) => {
      const launched = await duet.launchSession(req.body);
      res.json({ launched, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/t3/threads/:threadId/send",
    wrap(async (req, res) => {
      const { message, freshSession } = req.body as { message: string; freshSession?: boolean };
      if (!message?.trim()) throw new Error("Message is required");
      const result = await duet.sendToSession(req.params.threadId, message.trim(), Boolean(freshSession));
      res.json({ result });
    }),
  );

  router.post(
    "/t3/threads/:threadId/interrupt",
    wrap(async (req, res) => {
      const result = await duet.interruptSession(req.params.threadId, req.body?.reason);
      res.json({ result });
    }),
  );

  router.post(
    "/t3/threads/:threadId/configure",
    wrap(async (req, res) => {
      const result = await duet.configureSession(req.params.threadId, req.body);
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  router.post(
    "/t3/threads/:threadId/requests/:requestId/respond",
    wrap(async (req, res) => {
      const result = await duet.respondToPendingRequest(
        req.params.threadId,
        req.params.requestId,
        req.body.answers ?? {},
      );
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  // T3 Scheduled Tasks API
  router.post(
    "/t3/scheduled-tasks",
    wrap(async (req, res) => {
      const result = await duet.createScheduledTask(req.body);
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  router.delete(
    "/t3/scheduled-tasks/:id",
    wrap(async (req, res) => {
      await duet.deleteScheduledTask(req.params.id);
      res.json(duet.getSnapshot());
    }),
  );

  router.post(
    "/t3/scheduled-tasks/:id/run",
    wrap(async (req, res) => {
      const result = await duet.runScheduledTaskNow(req.params.id);
      res.json({ result, snapshot: duet.getSnapshot() });
    }),
  );

  return router;
}
