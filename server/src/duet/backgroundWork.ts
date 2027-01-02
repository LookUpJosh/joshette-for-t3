import type { T3McpClient } from "../t3/mcpClient.js";
import { isHelperThread } from "../t3/computerIds.js";
import type { T3Thread } from "../types.js";
import { isInternalThreadTitle } from "./internalThreads.js";

/**
 * Which sessions have ended their reply while work they started goes on. T3 lists them as completed, and says it only when
 * asked about one session. See docs/background-dot.md.
 */

/** Nothing is asked or shown for a session that has not changed for longer: green can't stay for good. */
const LONGEST_MS = 12 * 3_600_000;
/** How long T3's last yes counts when it stops answering about a session. */
const YES_MS = 2 * 60_000;
const RETRY_MS = 30_000;
/** A no can change without a new reply: someone writes to a session this one had handed work to. */
const NO_MS = 60_000;
const AT_ONCE = 12;

interface Known {
  run: string;
  open: boolean;
  /** When T3 said so. 0 when it has not answered yet. */
  at: number;
  askedAt: number;
  /** Not asked again before this. */
  nextAt: number;
}

export class BackgroundWork {
  private readonly known = new Map<string, Known>();

  clear(): void { this.known.clear(); }

  has(t: T3Thread): boolean {
    const k = this.known.get(t.threadId);
    return Boolean(k?.open && this.mayHave(t) && k.run === t.latestRunId && Date.now() - k.at < YES_MS);
  }

  /** Asks about the sessions whose answer may have changed. Never throws, and takes no longer than one question. */
  async check(client: Pick<T3McpClient, "hasOpenWork">, threads: T3Thread[]): Promise<void> {
    const now = Date.now();
    const due = threads.filter((t) => {
      if (!this.mayHave(t)) { this.known.delete(t.threadId); return false; }
      const k = this.known.get(t.threadId);
      return !k || k.run !== t.latestRunId || now >= k.nextAt;
    });
    // The longest not asked about first, so each gets its turn.
    const asked = (t: T3Thread) => this.known.get(t.threadId)?.askedAt ?? 0;
    due.sort((a, b) => asked(a) - asked(b));
    await Promise.all(due.slice(0, AT_ONCE).map(async (t) => {
      const run = t.latestRunId!, before = this.known.get(t.threadId);
      try {
        const open = await client.hasOpenWork(t.threadId, run), at = Date.now();
        this.known.set(t.threadId, { run, open, at, askedAt: now, nextAt: open ? 0 : at + NO_MS });
      } catch {
        this.known.set(t.threadId, { ...(before?.run === run ? before : { run, open: false, at: 0 }), askedAt: now, nextAt: Date.now() + RETRY_MS });
      }
    }));
  }

  private mayHave(t: T3Thread): boolean {
    // After a queued message was withdrawn T3 lists the session as cancelled, whatever the reply before it left running.
    return ["completed", "cancelled"].includes(t.status.toLowerCase()) && Boolean(t.latestRunId) && Date.now() - (Date.parse(t.updatedAt ?? "") || 0) < LONGEST_MS &&
      t.relationshipToParent !== "subagent" && !isHelperThread(t.threadId) && !isInternalThreadTitle(t.title);
  }
}
