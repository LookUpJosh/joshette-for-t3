import type { DuetMessage, T3Thread } from "../../server/src/types";

const LONG = 280;

/** Split a spoken reply into the line to show and what goes behind the chevron. */
export function splitSpoken(msg: Pick<DuetMessage, "content" | "detail">): { lead: string; detail: string } {
  const raw = msg.content.trim();
  // Voice replies put each sentence in its own paragraph so speech can start early. Read as one.
  const structured = /^\s*(?:[-*+#>|]|\d+[.)]\s|```)/m.test(raw);
  const text = structured ? raw : raw.replace(/\s*\n+\s*/g, " ");
  if (msg.detail?.trim()) return { lead: text, detail: msg.detail.trim() };
  if (structured || text.length <= LONG) return { lead: text, detail: "" };
  let end = 0;
  for (const m of text.matchAll(/[.!?]["')\]]*\s+(?=["'(]?[A-Z0-9])/g)) {
    const at = m.index + m[0].length;
    if (end && at > 160) break;
    end = at;
    if (end > 60) break;
  }
  if (!end || text.length - end < 80) return { lead: text, detail: "" };
  return { lead: text.slice(0, end).trim(), detail: text.slice(end).trim() };
}

const WORKING = new Set(["running", "working", "in_progress", "streaming", "starting", "queued"]);

export function threadStatusLabel(t: Pick<T3Thread, "status" | "hasPendingRequest">): string {
  const s = t.status.toLowerCase();
  if (t.hasPendingRequest || s === "waiting" || s === "needs_input") return "Needs input";
  if (WORKING.has(s)) return "Working";
  return ["failed", "error", "interrupted", "cancelled"].includes(s) ? "Stopped" : "Finished";
}

/** The session a reply is about: linked, given by id, or named by its full title. */
export function mentionedThread(text: string, threads: T3Thread[], skip: (string | null | undefined)[] = []): T3Thread | null {
  let best: T3Thread | null = null;
  let at = Infinity;
  for (const t of threads) {
    if (skip.includes(t.threadId)) continue;
    const spots = [t.link ? text.indexOf(t.link) : -1, text.indexOf(t.threadId), t.title.length >= 10 ? text.indexOf(t.title) : -1]
      .filter((i) => i >= 0);
    const first = Math.min(...spots, Infinity);
    if (first < at) { at = first; best = t; }
  }
  return best;
}
