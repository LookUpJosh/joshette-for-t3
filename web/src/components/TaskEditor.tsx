import React, { useMemo, useState } from "react";
import type { DuetLoop } from "../../../server/src/types";
import { useDraft } from "../drafts";

export type TaskFields = { title: string; notes: string; priority: DuetLoop["priority"]; owner: DuetLoop["owner"]; dueAt: string };
const fieldsOf = (t: DuetLoop): TaskFields => ({ title: t.title, notes: t.notes ?? "", priority: t.priority, owner: t.owner, dueAt: t.dueAt ?? "" });

/** Only what the user changed, so a change Zeus made to the rest meanwhile stays. */
export function changedFields(from: TaskFields, to: TaskFields): Partial<TaskFields> {
  const out: Partial<TaskFields> = {};
  if (to.title.trim() !== from.title.trim()) out.title = to.title.trim();
  if (to.notes.trim() !== from.notes.trim()) out.notes = to.notes.trim();
  if (to.dueAt.trim() !== from.dueAt.trim()) out.dueAt = to.dueAt.trim();
  if (to.priority !== from.priority) out.priority = to.priority;
  if (to.owner !== from.owner) out.owner = to.owner;
  return out;
}

const box = { background: "var(--bg-elevated)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" };
// Under 16 px iPhone zooms in on a field that is tapped.
const field = "w-full rounded-xl border px-3 py-2 text-[16px] outline-none";
const quiet = { color: "var(--text-secondary)" };

export interface TaskEdit { from: TaskFields; now: TaskFields }
/** An edit that is under way, also after a look at another screen or a reload. Null when there is none. */
export const useTaskEdit = (id: string): [TaskEdit | null, (edit: TaskEdit | null) => void] => {
  const [raw, setRaw] = useDraft(`task:${id}`);
  const edit = useMemo(() => { try { return raw ? (JSON.parse(raw) as TaskEdit) : null; } catch { return null; } }, [raw]);
  return [edit, (next) => setRaw(next ? JSON.stringify(next) : "")];
};
export const startTaskEdit = (task: DuetLoop): TaskEdit => ({ from: fieldsOf(task), now: fieldsOf(task) });

export const TaskEditor: React.FC<{
  edit: TaskEdit;
  /** The task as it is now. Zeus can have changed it since the edit began. */
  task: DuetLoop;
  onChange: (edit: TaskEdit | null) => void;
  onSave: (patch: Partial<TaskFields>, was: Partial<TaskFields>) => Promise<void>;
}> = ({ edit, task, onChange, onSave }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { now } = edit;
  const set = (patch: Partial<TaskFields>) => onChange({ ...edit, now: { ...now, ...patch } });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!now.title.trim() || busy) return;
    const patch = changedFields(edit.from, now), current = fieldsOf(task);
    const both = (["title", "notes", "dueAt"] as const).find((k) => k in patch && current[k].trim() !== edit.from[k].trim() && current[k].trim() !== patch[k]);
    if (both) {
      const what = { title: "title", notes: "notes", dueAt: "due date" }[both];
      setError(current[both] ? `Not saved. The ${what} changed meanwhile to “${current[both].slice(0, 200)}”. Save again to use yours.` : `Not saved. The ${what} was cleared meanwhile. Save again to use yours.`);
      onChange({ ...edit, from: { ...edit.from, [both]: current[both] } });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (Object.keys(patch).length) await onSave(patch, Object.fromEntries((Object.keys(patch) as Array<keyof TaskFields>).map((k) => [k, edit.from[k]])));
      onChange(null);
    } catch (err) {
      setError(`Not saved. ${err instanceof Error ? err.message : String(err)}`);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void save(e)} aria-label={`Edit ${edit.from.title}`} className="min-w-0 flex-1">
      {/* Nothing can be typed while it is being saved: it would be lost. */}
      <fieldset disabled={busy} className="m-0 min-w-0 space-y-2.5 border-0 p-0">
      <label className="block text-xs" style={quiet}>Title
        <input value={now.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} className={`${field} mt-1`} style={box} />
      </label>
      <label className="block text-xs" style={quiet}>Notes
        <textarea value={now.notes} maxLength={800} rows={3} onChange={(e) => set({ notes: e.target.value })} className={`${field} mt-1 resize-y`} style={box} />
      </label>
      <div>
        <label className="block text-xs" style={quiet}>Due
          <input value={now.dueAt} maxLength={80} placeholder="No due date. Try Friday, or 2027-01-15" onChange={(e) => set({ dueAt: e.target.value })} className={`${field} mt-1`} style={box} />
        </label>
        {now.dueAt && <button type="button" onClick={() => set({ dueAt: "" })} className="min-h-9 px-1 text-xs font-medium underline" style={quiet}>Clear due date</button>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs" style={quiet}>Priority
          <select value={now.priority} onChange={(e) => set({ priority: e.target.value as TaskFields["priority"] })} className={`${field} mt-1`} style={box}>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </select>
        </label>
        <label className="block text-xs" style={quiet}>Owner
          <select value={now.owner} onChange={(e) => set({ owner: e.target.value as TaskFields["owner"] })} className={`${field} mt-1`} style={box}>
            <option value="user">You</option>
            <option value="zeus">Zeus</option>
            <option value="t3_session">T3 session</option>
          </select>
        </label>
      </div>
      {error && <p role="alert" className="text-[13px]" style={{ color: "var(--err)" }}>{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !now.title.trim()} className="min-h-10 rounded-full px-4 text-[13.5px] font-semibold disabled:opacity-50" style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" disabled={busy} onClick={() => onChange(null)} className="min-h-10 rounded-full px-3 text-[13.5px] font-medium" style={quiet}>Cancel</button>
      </div>
      </fieldset>
    </form>
  );
};

/** An edit whose task was deleted meanwhile, by Zeus or on another device. What was typed is not thrown away unseen. */
export const EditWithoutTask: React.FC<{ id: string; onAdd: (task: TaskFields) => Promise<void> }> = ({ id, onAdd }) => {
  const [edit, setEdit] = useTaskEdit(id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!edit || !Object.keys(changedFields(edit.from, edit.now)).length) return null;
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAdd({ ...edit.now, title: edit.now.title.trim() || edit.from.title });
      setEdit(null);
    } catch (err) {
      setError(`Not saved. ${err instanceof Error ? err.message : String(err)}`);
      setBusy(false);
    }
  };
  return (
    <div role="alert" className="space-y-1.5 rounded-xl border px-3.5 py-2.5 text-[13px] [overflow-wrap:anywhere]" style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
      <p>“{edit.from.title}” was deleted while you were changing it. You had:</p>
      <p className="whitespace-pre-line" style={quiet}>{[edit.now.title, edit.now.notes, edit.now.dueAt && `Due ${edit.now.dueAt}`].filter(Boolean).join("\n")}</p>
      {error && <p style={{ color: "var(--err)" }}>{error}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void add()} className="min-h-10 rounded-full px-4 text-[13.5px] font-semibold disabled:opacity-50" style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}>Add it again</button>
        <button type="button" disabled={busy} onClick={() => setEdit(null)} className="min-h-10 rounded-full px-3 text-[13.5px] font-medium" style={quiet}>Drop it</button>
      </div>
    </div>
  );
};

/** Asks first: a deleted task cannot be brought back. */
export const TaskDeleteCheck: React.FC<{ title: string; onDelete: () => Promise<void>; onKeep: () => void }> = ({ title, onDelete, onKeep }) => {
  const [busy, setBusy] = useState(false);
  return (
    <div role="alertdialog" aria-label={`Delete ${title}?`} className="flex w-full flex-wrap items-center gap-2 pt-1">
      <span className="text-[13px]" style={{ color: "var(--text-primary)" }}>Delete this task?</span>
      <button type="button" disabled={busy} onClick={() => { setBusy(true); void onDelete().finally(() => { setBusy(false); onKeep(); }); }} className="min-h-10 rounded-full px-3.5 text-[13px] font-semibold text-white disabled:opacity-60" style={{ background: "var(--err)" }}>{busy ? "Deleting…" : "Delete"}</button>
      <button type="button" autoFocus disabled={busy} onClick={onKeep} className="min-h-10 rounded-full px-3 text-[13px] font-medium" style={quiet}>Keep it</button>
    </div>
  );
};
