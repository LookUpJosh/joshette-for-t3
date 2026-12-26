import React, { useState } from "react";
import { Circle, X } from "lucide-react";
import type { DuetChannel, DuetWorkspaceSnapshot } from "../../../server/src/types";
import { api } from "../api";
import { tryDone } from "../drafts";
import { AskFirst } from "./AskFirst";

/** The tasks and notes that belong to one channel. */
export const ChannelItems: React.FC<{ channel: DuetChannel; snapshot: DuetWorkspaceSnapshot; onSnapshot: (s: DuetWorkspaceSnapshot) => void }> = ({ channel, snapshot, onSnapshot }) => {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"task" | "note">("task");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [dropping, setDropping] = useState<string | null>(null);
  const tasks = (snapshot.loops ?? []).filter((l) => l.channelId === channel.id && l.status !== "done");
  const notes = snapshot.memories.filter((m) => m.channelId === channel.id);

  const run = async (work: () => Promise<DuetWorkspaceSnapshot>) => {
    setError("");
    try { onSnapshot(await work()); return true; } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (value && await run(async () => (kind === "task" ? await api.addLoop({ title: value, channelId: channel.id }) : await api.addMemory("project", value, channel.id)).snapshot)) setText("");
  };
  const muted = { color: "var(--text-muted)" };
  return (
    <div className="mx-auto mt-2 max-w-md text-left text-[13.5px]">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="duet-hover-subtle mx-auto block min-h-11 rounded-full px-4 text-[13px] font-medium" style={{ color: "var(--accent)" }}>
        {tasks.length} {tasks.length === 1 ? "task" : "tasks"}, {notes.length} {notes.length === 1 ? "note" : "notes"}
      </button>
      {open && (
        <div className="space-y-1 rounded-2xl border p-3" style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}>
          {tasks.map((l) => (
            <div key={l.id} className="flex items-start gap-1">
              <button type="button" aria-label={`Mark done: ${l.title}`} className="flex h-9 w-9 shrink-0 items-center justify-center" style={{ color: "var(--accent)" }}
                onClick={() => void run(async () => (await api.updateLoop(l.id, { status: "done" })).snapshot)}><Circle className="h-4 w-4" /></button>
              <span className="min-w-0 flex-1 py-2 break-words">{l.title}</span>
            </div>
          ))}
          {notes.map((m) => (
            <div key={m.id} className="flex flex-wrap items-start gap-1 pl-3">
              <span className="min-w-0 flex-1 py-2 break-words" style={{ color: "var(--text-secondary)" }}>{m.content}</span>
              <button type="button" aria-label={`Delete note: ${m.content.slice(0, 60)}`} className="flex h-9 w-9 shrink-0 items-center justify-center" style={muted}
                onClick={() => setDropping(m.id)}><X className="h-4 w-4" /></button>
              {dropping === m.id && <AskFirst label={`Delete note: ${m.content.slice(0, 60)}?`} ask="Delete this note?"
                onYes={async () => onSnapshot(await api.deleteMemory(m.id))} onKeep={() => setDropping(null)} />}
            </div>
          ))}
          {!tasks.length && !notes.length && <p className="px-1 py-2 text-xs" style={muted}>Tasks and notes made in this channel appear here. Ask Zeus to add one, or type it below.</p>}
          <form onSubmit={(e) => void add(e)} className="flex items-center gap-2 pt-1">
            <select value={kind} onChange={(e) => setKind(e.target.value as "task" | "note")} aria-label="What to add" className="h-11 rounded-xl border bg-transparent px-2 text-[16px]" style={{ borderColor: "var(--border-subtle)" }}>
              <option value="task">Task</option>
              <option value="note">Note</option>
            </select>
            <input value={text} onChange={(e) => { tryDone(kind === "task" ? "form:/api/loops" : "form:/api/memories"); setText(e.target.value); }} placeholder={`Add a ${kind}`} aria-label={`New ${kind}`} className="h-11 min-w-0 flex-1 rounded-xl border bg-transparent px-3 text-[16px]" style={{ borderColor: "var(--border-subtle)" }} />
            <button type="submit" disabled={!text.trim()} className="h-11 rounded-xl px-3 text-[13px] font-medium disabled:opacity-50" style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}>Add</button>
          </form>
          {error && <p role="alert" className="text-xs" style={{ color: "var(--err)" }}>{error}</p>}
        </div>
      )}
    </div>
  );
};
