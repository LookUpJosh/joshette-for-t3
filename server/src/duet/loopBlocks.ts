import { onComputer } from "../t3/computerIds.js";
import { replaceBlocks } from "./fences.js";
import type { DuetStore } from "../store/db.js";
import type { DuetLoop } from "../types.js";

/**
 * Task changes in a reply, as ```duet-loop blocks. The model does not always use the exact field names ("due" for
 * "dueAt" was seen in a real reply), so near misses are understood, and a change that can't be saved is said out loud.
 */

const NAMES: Record<string, string> = {
  due: "dueAt", dueat: "dueAt", duedate: "dueAt", deadline: "dueAt", dueby: "dueAt", dueon: "dueAt",
  note: "notes", notes: "notes", detail: "notes", details: "notes", description: "notes",
  loopid: "id", taskid: "id", name: "title", task: "title", state: "status",
  threadid: "threadId", projectid: "projectId", environmentid: "environmentId", newtitle: "newTitle", renameto: "newTitle",
};
const DONE = ["done", "close", "closed", "complete", "completed", "finish", "finished"];
const CREATE = ["add", "create", "new", "open"];
const CHANGE = ["update", "edit", "change", "set", "rename", "reopen"];
const STATUS: Record<string, DuetLoop["status"]> = {
  open: "open", reopened: "open", todo: "open", active: "open", inprogress: "open", doing: "open", started: "open",
  waiting: "waiting", blocked: "waiting", onhold: "waiting", paused: "waiting", pending: "waiting",
  ...Object.fromEntries(DONE.map((d) => [d, "done" as const])),
};
const EMPTY = /^(none|null|n\/a|-)?$/i;

/** A session or project id as Zeus keeps it, from T3's id and the computer named next to it. */
type Place = (id: string, environmentId?: string) => string;
type Patch = Partial<Pick<DuetLoop, "title" | "notes" | "status" | "priority" | "owner" | "dueAt" | "threadId" | "projectId">>;

/** Only the fields the block really has. A field that is there but empty is cleared. */
function readFields(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, given] of Object.entries(raw)) {
    const value = Array.isArray(given) ? given.filter((v) => typeof v === "string").join("\n") : given;
    if (!["string", "number"].includes(typeof value) && value !== null) continue;
    const short = key.toLowerCase().replace(/[\s_-]/g, "");
    const name = NAMES[short] ?? short;
    // The exact name wins over a near miss in the same block.
    if (name in out && name !== key) continue;
    out[name] = value === null ? "" : String(value).trim();
  }
  return out;
}

function toPatch(f: Record<string, string>, place: Place): Patch {
  const patch: Patch = {};
  if ("notes" in f) patch.notes = f.notes.slice(0, 800) || undefined;
  if ("dueAt" in f) patch.dueAt = EMPTY.test(f.dueAt) ? undefined : f.dueAt.slice(0, 80);
  if ("threadId" in f) patch.threadId = EMPTY.test(f.threadId) ? undefined : place(f.threadId.slice(0, 240), f.environmentId);
  if ("projectId" in f) patch.projectId = EMPTY.test(f.projectId) ? undefined : place(f.projectId.slice(0, 240), f.environmentId);
  const priority = f.priority?.toLowerCase(), owner = f.owner?.toLowerCase(), status = STATUS[f.status?.toLowerCase().replace(/[\s_-]/g, "")];
  if (priority === "high" || priority === "normal" || priority === "low") patch.priority = priority;
  else if (priority === "medium") patch.priority = "normal";
  else if (priority === "urgent") patch.priority = "high";
  if (owner === "user" || owner === "zeus" || owner === "t3_session") patch.owner = owner;
  else if (owner === "joshette") patch.owner = "zeus";
  if (status) patch.status = status;
  return patch;
}

/** The text without its task blocks, whether anything was saved, and what could not be. */
export function applyLoopBlocks(store: DuetStore, text: string, channelId: string, place: Place = (id, computer) => onComputer(computer, id)): { text: string; saved: boolean; problems: string[] } {
  const own = channelId === "everything" ? {} : { channelId };
  const problems: string[] = [];
  let saved = false;

  const applyOne = (raw: Record<string, unknown>) => {
    const f = readFields(raw), patch = toPatch(f, place), title = f.title ?? "";
    const action = (f.action || "add").toLowerCase();
    const closing = DONE.includes(action), changing = closing || CHANGE.includes(action);
    if (!changing && !CREATE.includes(action)) {
      problems.push(`I can't “${action.slice(0, 20)}” a task${title ? ` (${title.slice(0, 80)})` : ""}; only you can delete one, in Tasks`);
      return;
    }
    if (f.status && !patch.status) problems.push(`“${f.status.slice(0, 40)}” is not a state a task can have`);
    if (closing) patch.status = "done";
    if (action === "reopen") patch.status = "open";
    const lookDone = closing || action === "reopen" || patch.status !== undefined;
    const target = (f.id && store.getState().loops.find((l) => l.id === f.id)) || (changing && title ? store.findLoopByTitle(title, channelId, lookDone) : null);

    if (target) {
      // Without an id the title only says which task is meant. It may be shortened, so it is no new name.
      const named = f.newTitle || (f.id === target.id ? store.splitChannelTitle(title).title : "");
      if (named) patch.title = named.slice(0, 200);
      store.updateLoop(target.id, patch);
      saved = true;
    } else if (!title) {
      problems.push("a task change without a title");
    } else if (closing) {
      problems.push(`no open task called “${title.slice(0, 80)}”`);
    } else {
      const named = store.splitChannelTitle(title);
      store.addLoop({
        ...patch, title: named.title, ...own, ...(named.channelId ? { channelId: named.channelId } : {}), source: "chat",
        ...(patch.threadId && !patch.owner ? { owner: "t3_session" as const } : {}),
        ...(patch.threadId && !patch.status && !changing ? { status: "waiting" as const } : {}),
      });
      saved = true;
    }
  };

  const clean = replaceBlocks(text, "loop", (inner) => {
    try {
      const parsed = JSON.parse(inner.trim()) as unknown;
      for (const one of Array.isArray(parsed) ? parsed : [parsed]) {
        if (one && typeof one === "object") applyOne(one as Record<string, unknown>);
        else problems.push("a task change I wrote wrongly");
      }
    } catch {
      problems.push("a task change I wrote wrongly");
    }
    return "";
  });
  return { text: clean, saved, problems };
}
