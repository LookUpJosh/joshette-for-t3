/**
 * Zeus runs this from its T3 threads to find older messages: node lookup.js "<data folder>" search "words"
 * or: node lookup.js "<data folder>" around <message id>. Also: doc <document id> prints a document's current text and docs
 * lists them, tasks lists every open task, and notes "words" finds notes, also ended ones. Reads only, and prints little, to keep the model's context small.
 */
import fs from "node:fs";
import path from "node:path";
import { followMove } from "./dataFolder.js";
import { byUrgency, dueText } from "./duet/contextBuilder.js";
import { isInternalSessionEvent } from "./duet/internalThreads.js";
import { findNotes } from "./duet/notes.js";
import { quoteHint } from "./duet/quotes.js";
import { MessageHistory, searchMessages } from "./store/history.js";
import type { DuetChannel, DuetLoop, DuetMemoryItem, DuetMessage, MakeArtifact } from "./types.js";

const [givenDir, command, ...rest] = process.argv.slice(2), asked = rest.join(" ").trim();
/** A document longer than this is cut. Zeus must not send a cut one back as the whole. */
const DOC_CHARS = 60_000;

function main(): string {
  if (!givenDir || !["search", "around", "doc", "docs", "tasks", "notes"].includes(command) || (command !== "docs" && command !== "tasks" && !asked)) {
    return 'Use: search "two or three key words", or: around <message id>, or: doc <document id>, or: docs, or: tasks, or: notes "two or three key words"';
  }
  // An older conversation may still name the folder the data was moved out of.
  const dataDir = followMove(givenDir);
  const state = JSON.parse(fs.readFileSync(path.join(dataDir, "state.json"), "utf8")) as { channels: DuetChannel[]; messagesByChannel: Record<string, DuetMessage[]>; artifacts?: MakeArtifact[]; loops?: DuetLoop[]; memories?: DuetMemoryItem[] };
  if (command === "tasks") {
    const open = byUrgency(state.loops ?? []);
    return open.length ? open.map((l) => `- [${[l.priority, l.status, `owner:${l.owner}`, l.dueAt && `due:${dueText(l.dueAt)}`, l.channelId && `#${state.channels.find((c) => c.id === l.channelId)?.name ?? l.channelId}`, `id:${l.id}`]
      .filter(Boolean).join(", ")}] ${l.title}${l.notes ? ` (${l.notes.replace(/\s+/g, " ").slice(0, 400)})` : ""}`).join("\n") : "No open tasks.";
  }
  if (command === "notes") return findNotes((state.memories ?? []).filter((m) => typeof m?.content === "string"), asked, (id) => state.channels.find((c) => c.id === id)?.name ?? id);
  if (command === "docs") {
    const all = [...(state.artifacts ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return all.length ? all.map((a) => `"${a.title}" (id: ${a.id}, ${a.type}, ${a.content.length} characters, updated ${a.updatedAt})`).join("\n") : "No documents yet.";
  }
  if (command === "doc") {
    const art = state.artifacts?.find((a) => a.id === asked);
    if (!art) return "No document with that id. Run docs for the list.";
    const cut = art.content.length > DOC_CHARS;
    return [`"${art.title}" (id: ${art.id}, ${art.type}, updated ${art.updatedAt})`, "---", art.content.slice(0, DOC_CHARS),
      ...(cut ? [`--- CUT: ${art.content.length - DOC_CHARS} more characters. Do not send this document back whole; ask the user which part to change.`] : [])].join("\n");
  }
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
    return same.slice(Math.max(0, at - 3), at + 4).map((m) => line(m, quoteHint(m) + m.content.replace(/\s+/g, " ").slice(0, 900))).join("\n");
  }
  const hits = searchMessages(all, asked);
  return hits.length ? hits.map((h) => line(h.message, h.excerpt)).join("\n")
    : `Nothing found for "${asked}". Kept messages go back to ${all[0] ? new Date(all[0].createdAt).toLocaleDateString("en-US", { dateStyle: "long" }) : "today"}.`;
}

try { console.log(main()); } catch (err) { console.log("Could not read the history:", err instanceof Error ? err.message : err); }
