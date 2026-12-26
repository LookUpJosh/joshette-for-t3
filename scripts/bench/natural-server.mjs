// What the server sends to be spoken, for replies that grow, tools in between, blocks and shorthand. Fake T3, no voice service. Same file before and after.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { DuetStore } from "../../server/src/store/db.ts"; import { DuetService } from "../../server/src/duet/service.ts"; import { T3McpClient } from "../../server/src/t3/mcpClient.ts";
const msg = (text, done = true) => ({ type: "assistant_message", role: "assistant", status: done ? "completed" : "running", text });
const tool = { type: "dynamic_tool", status: "completed", text: "{}" };
/** Each case: [ms from start, items, run finished] */
const CASES = {
  "one sentence with commas": [[0, [msg("The garden plan is ready, the invoices are paid, and nobody is waiting for you.")], true]],
  "whole message, run ends 1 s later": [[0, [msg("The garden plan is ready, the invoices are paid, and nobody is waiting for you. Shall I read it?")], false], [1000, null, true]],
  "grows word by word": [[0, [msg("The garden plan is ready, the inv", false)], false], [300, [msg("The garden plan is ready, the invoices are paid. And nob", false)], false], [600, [msg("The garden plan is ready, the invoices are paid. And nobody is waiting, as far as I can see")], false], [900, null, true]],
  "a line, a tool, an answer": [[0, [msg("Let me check, one moment please, this may take a little")], false], [400, [msg("Let me check, one moment please, this may take a little"), tool, msg("It went through, and all of it is saved")], false], [700, null, true]],
  "same line twice around a tool": [[0, [msg("Let me look")], false], [300, [msg("Let me look"), tool, msg("Let me look. Done, all fine.")], true]],
  "with a block": [[0, [msg('Sure, I will watch the garden session for you, no problem.\n\n```duet-loop\n{"action":"add","title":"Watch it"}\n```')], true]],
  "bold, abbreviation, decimals, link": [[0, [msg("**Yes, it is version 3.5, e.g. the new one.** See [the plan, part two](https://example.com/a,b) for more. Dr. Lane agrees")], true]],
  "no full stop at the end": [[0, [msg("All good, nothing to do, and the weather is nice")], true]],
};
const out = {};
for (const [name, steps] of Object.entries(CASES)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-nsrv-")), store = new DuetStore(dir), service = new DuetService(store); store.updateSettings({ voiceCoordinatorThreadId: "voice-1" });
  const client = new T3McpClient("http://127.0.0.1:1", "test"); let at = 0, items = [], done = false;
  client.callTool = async (tool, args) => {
    if (tool === "t3_thread_send") { at = Date.now(); return { runId: "run-1" }; } if (tool !== "t3_thread_read") return {};
    if (at) for (const [ms, i, d] of steps) if (Date.now() - at >= ms) { items = i ?? items; done = d; }
    const list = items.map((i, n) => ({ position: 100 + n, itemId: "i" + n, runId: "run-1", ...i })).filter((i) => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: "voice-1", status: at ? (done ? "completed" : "running") : "idle" }, recentRuns: at ? [{ runId: "run-1", status: done ? "completed" : "running" }] : [], items: list, nextPosition: list.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: false };
  };
  Object.assign(service, { client, ensureVoiceCoordinatorThread: async () => "voice-1", syncFromT3: async () => {}, speak: async () => {} }); service.setActiveSseClients(1);
  const said = []; let lastText = 0, finalAt = 0; service.events.on("event", (e) => { if (e.type !== "voice_sentence") return; if (e.payload.text) { said.push(e.payload.text); lastText = Date.now(); } if (e.payload.final) finalAt = Date.now(); });
  const m = await service.sendChatMessage({ channelId: "everything", content: "How is it?", source: "voice" });
  out[name] = { said, chat: m.content, finalAfterLastWords: finalAt - lastText }; service.stop(); store.flush(); fs.rmSync(dir, { recursive: true, force: true });
}
console.log(JSON.stringify(out, null, 1)); process.exit(0);
