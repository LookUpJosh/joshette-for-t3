/**
 * Zeus runs this from its T3 threads to find older messages: node lookup.js "<data folder>" search "words"
 * or: node lookup.js "<data folder>" around <message id>. Reads only, and prints little, to keep the model's context small.
 */
import fs from "node:fs";
import path from "node:path";
import { isInternalSessionEvent } from "./duet/internalThreads.js";
import { MessageHistory, searchMessages } from "./store/history.js";
import type { DuetChannel, DuetMessage } from "./types.js";

const [dataDir, command, ...rest] = process.argv.slice(2), asked = rest.join(" ").trim();

function main(): string {
  if (!dataDir || !asked || !["search", "around"].includes(command)) return 'Use: search "two or three key words", or: around <message id>';
  const state = JSON.parse(fs.readFileSync(path.join(dataDir, "state.json"), "utf8")) as { channels: DuetChannel[]; messagesByChannel: Record<string, DuetMessage[]> };
  const history = new MessageHistory(dataDir), byId = new Map<string, DuetMessage>();
  for (const id of new Set([...history.channels(), ...Object.keys(state.messagesByChannel)])) {
    for (const m of [...history.all(id), ...(state.messagesByChannel[id] ?? [])]) if (!m.streaming && !isInternalSessionEvent(m)) byId.set(m.id, m);
  }
  const all = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const line = (m: DuetMessage, text: string) => {
    const where = m.channelId === "everything" ? "" : `, #${state.channels.find((c) => c.id === m.channelId)?.name ?? m.channelId}`;
    return `[${new Date(m.createdAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}${where}] ${m.role === "user" ? "User" : "Zeus"} (${m.id}): ${text}`;
  };
  if (command === "around") {
    const target = byId.get(asked);
    if (!target) return "No message with that id.";
    const same = all.filter((m) => m.channelId === target.channelId), at = same.indexOf(target);
    return same.slice(Math.max(0, at - 3), at + 4).map((m) => line(m, m.content.replace(/\s+/g, " ").slice(0, 900))).join("\n");
  }
  const hits = searchMessages(all, asked);
  return hits.length ? hits.map((h) => line(h.message, h.excerpt)).join("\n")
    : `Nothing found for "${asked}". Kept messages go back to ${all[0] ? new Date(all[0].createdAt).toLocaleDateString("en-US", { dateStyle: "long" }) : "today"}.`;
}

try { console.log(main()); } catch (err) { console.log("Could not read the history:", err instanceof Error ? err.message : err); }
