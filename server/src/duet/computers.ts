/**
 * The other computers T3 is linked to. T3 forwards a tool call to one of them when it names it, so Zeus needs no sign-in
 * of its own there. Each computer is read by itself and never waited for: one that is off or slow holds up neither this
 * PC nor the others. What was last seen is kept in computers.json, so it can still be shown while a computer is off.
 */
import fs from "node:fs";
import path from "node:path";
import { T3McpClient, T3McpError } from "../t3/mcpClient.js";
import { plainName, whereIs } from "../t3/computerIds.js";
import type { T3Link, T3LinkedEnvironment, T3PendingRequest, T3Project, T3ProviderCapability, T3Thread } from "../types.js";

/** Kept short, so a session's state here is at most this old. */
const READ_MS = 8_000;
/** How often T3 is asked for its links. That also finds out whether a computer that was off is back. */
const LINKS_MS = 30_000;
const PROJECTS_MS = 30_000;
const SAVE_MS = 60_000;

const RUNNING = /^(?:running|working|in_progress|starting|streaming|preparing|queued|waiting|needs_input|waiting_for_user_input)$/i;
/** Zeus on another computer has threads of its own there, which are no sessions of the user's. */
const ZEUS_THREADS = /^(?:zeus|joshette|duet) (?:chief of staff|live voice)$/i;

export interface Computer {
  environmentId: string;
  label: string;
  access?: string;
  /** Why it can't be read now. Null while it answers, undefined until it was tried. */
  problem?: string | null;
  seenAt: string | null;
  projects: T3Project[];
  threads: T3Thread[];
  pending: T3PendingRequest[];
  capabilities: T3ProviderCapability[];
}

interface Kept {
  version: 1;
  /** The T3 whose links these are. */
  via: string | null;
  computers: Array<Omit<Computer, "problem" | "pending">>;
}

/** What went wrong, for the user, or null when the trouble is on this PC and says nothing about the other computer. */
export function computerProblem(err: unknown): string | null {
  if (err instanceof DOMException && err.name === "TimeoutError") return "It is not answering";
  if (!(err instanceof T3McpError) || err.status) return null;
  const m = err.message;
  if (/expired/i.test(m)) return "Its link has expired. Link it again in T3";
  if (/no longer accepts|lost its credential|not linked to/i.test(m)) return "Its link no longer works. Link it again in T3";
  if (/is off on this machine/i.test(m)) return "Linked environments is turned off on this PC (T3 Settings, Labs)";
  if (/turned off/i.test(m)) return "Linked environments is turned off there (T3 Settings, Labs)";
  if (/did not match this version|cannot keep a linked agent's limits/i.test(m)) return "T3 needs an update there or here";
  return "It is off or can't be reached";
}

export class Computers {
  private readonly all = new Map<string, Computer>();
  private readonly file: string;
  private via: string | null = null;
  private listing = false;
  private listedAt = 0;
  private reading = new Set<string>();
  private readAt = new Map<string, number>();
  private projectsAt = new Map<string, number>();
  private savedAt = 0;
  private dirty = false;

  constructor(
    dataDir: string,
    private readonly hooks: {
      client(): T3McpClient | null;
      /** The name of the PC Zeus runs on. */
      own(): string;
      /** Looks through what was read. `commit` puts it in place; `active` also holds older sessions that are still going. */
      read(client: T3McpClient, c: Computer, found: { threads: T3Thread[]; active: T3Thread[] }, commit: () => void): Promise<void>;
      /** The user has unlinked it. */
      removed(environmentId: string): void;
      changed(): void;
    },
  ) {
    this.file = path.join(dataDir, "computers.json");
    try {
      const kept = JSON.parse(fs.readFileSync(this.file, "utf8")) as Kept;
      if (kept.version !== 1 || !Array.isArray(kept.computers)) return;
      this.via = kept.via;
      for (const c of kept.computers) {
        if (!c?.environmentId || !Array.isArray(c.projects) || !Array.isArray(c.threads)) continue;
        this.all.set(c.environmentId, { ...c, label: plainName(c.label), capabilities: c.capabilities ?? [], pending: [] });
      }
    } catch { /* None kept yet, or unreadable: it is only a copy. */ }
  }

  list(): Computer[] { return [...this.all.values()]; }
  get(environmentId: string | undefined): Computer | undefined { return environmentId ? this.all.get(environmentId) : undefined; }
  /** The computer a session or project is on. Undefined for this PC. */
  of(id: string | null | undefined): Computer | undefined { return id ? this.get(whereIs(id).environmentId) : undefined; }

  /** Two computers can have one name. Then the start of the id tells them apart. */
  name(c: Computer): string {
    const same = c.label === this.hooks.own() || this.list().some((o) => o !== c && o.label === c.label);
    return same ? `${c.label} (${c.environmentId.slice(0, 8)})` : c.label;
  }

  clear(): void {
    this.all.clear();
    this.via = null;
    this.listedAt = 0;
    this.dirty = true;
    this.save(true);
  }

  /** Starts whatever is due and returns at once. */
  tick(now = false): void {
    if (!this.hooks.client()) return;
    if (now || Date.now() - this.listedAt > LINKS_MS) void this.readLinks();
    // One that failed is tried again when T3 says it answers.
    for (const c of this.all.values()) if (!c.problem) this.refresh(c.environmentId, now);
    this.save();
  }

  /** Reads one computer again, for example after something was sent to it. */
  refresh(environmentId: string, now = true): void {
    const c = this.all.get(environmentId);
    if (!c || this.reading.has(environmentId) || (!now && Date.now() - (this.readAt.get(environmentId) ?? 0) < READ_MS)) return;
    void this.readComputer(c);
  }

  /** Something the user did there failed. Says whether the computer is the reason. */
  failed(environmentId: string, err: unknown): string | null {
    const c = this.all.get(environmentId), why = computerProblem(err);
    // A refusal from a computer that answers is about that one request.
    if (!c || !why || (err instanceof T3McpError && !/did not answer at|stopped answering|expired|no longer accepts|turned off|is off on this|lost its credential/i.test(err.message))) return null;
    this.setProblem(c, why);
    return why;
  }

  private setProblem(c: Computer, why: string | null): void {
    if (c.problem === why) return;
    c.problem = why;
    this.hooks.changed();
  }

  private async readLinks(): Promise<void> {
    const client = this.hooks.client();
    if (!client || this.listing) return;
    this.listing = true;
    this.listedAt = Date.now();
    try {
      const { self, links } = await client.listEnvironmentLinks();
      if (client !== this.hooks.client()) return;
      // Another T3 has other links, and may know the same computers under other terms.
      if (self && this.via && self !== this.via) this.all.clear();
      if (self && self !== this.via) { this.via = self; this.dirty = true; }
      this.apply(links.filter((l) => l.environmentId !== self));
    } catch (err) {
      // A T3 without this feature, or with it turned off. With nothing known there is nothing to say.
      if (client !== this.hooks.client() || !(err instanceof T3McpError)) return;
      const why = computerProblem(err);
      if (why) for (const c of this.all.values()) this.setProblem(c, why);
    } finally {
      this.listing = false;
    }
  }

  private apply(links: T3Link[]): void {
    let changed = false;
    for (const id of [...this.all.keys()]) {
      if (links.some((l) => l.environmentId === id)) continue;
      this.all.delete(id);
      this.hooks.removed(id);
      changed = true;
    }
    for (const l of links) {
      let c = this.all.get(l.environmentId);
      if (!c) {
        c = { environmentId: l.environmentId, label: l.label, seenAt: null, projects: [], threads: [], pending: [], capabilities: [] };
        this.all.set(l.environmentId, c);
        changed = true;
      }
      if (c.label !== l.label || c.access !== l.access) {
        Object.assign(c, { label: l.label, access: l.access });
        changed = true;
      }
      if (l.status === "reachable") {
        // Its projects stay marked until it has really been read.
        this.refresh(l.environmentId, Boolean(c.problem) || !c.seenAt);
      } else {
        this.setProblem(c, l.status === "expired" ? "Its link has expired. Link it again in T3" : "It is off or can't be reached");
      }
    }
    if (!changed) return;
    this.dirty = true;
    this.save(true);
    this.hooks.changed();
  }

  private async readComputer(c: Computer): Promise<void> {
    const client = this.hooks.client(), environmentId = c.environmentId;
    if (!client) return;
    this.reading.add(environmentId);
    this.readAt.set(environmentId, Date.now());
    const gone = () => client !== this.hooks.client() || this.all.get(environmentId) !== c;
    try {
      const again = Boolean(c.problem) || Date.now() - (this.projectsAt.get(environmentId) ?? 0) > PROJECTS_MS;
      const [threads, projects, active] = await Promise.all([
        client.listThreads({ allProjects: true, limit: 80, environmentId }),
        again ? client.listProjects(environmentId) : c.projects,
        client.listThreads({ allProjects: true, limit: 100, activeWithSubagents: true, environmentId }).catch(() => [] as T3Thread[]),
      ]);
      if (gone()) return;
      if (again) this.projectsAt.set(environmentId, Date.now());
      if (again || !c.capabilities.length) {
        const found = await client.getCapabilities(undefined, environmentId).catch(() => c.capabilities);
        if (gone()) return;
        c.capabilities = found;
      }
      const titles = new Map(projects.map((p) => [p.id, p.title]));
      const own = (list: T3Thread[]) => list.filter((t) => !ZEUS_THREADS.test(t.title.trim()))
        .map((t) => ({ ...t, projectTitle: titles.get(t.projectId ?? ""), computer: this.name(c) }));
      const found = { threads: own(threads), active: own(active) };
      await this.hooks.read(client, c, found, () => {
        if (gone()) return;
        Object.assign(c, { projects, threads: found.threads, seenAt: new Date().toISOString(), problem: null });
        this.dirty = true;
      });
      this.save();
    } catch (err) {
      const why = gone() ? null : computerProblem(err);
      if (why) this.setProblem(c, why);
    } finally {
      this.reading.delete(environmentId);
      this.readAt.set(environmentId, Date.now());
    }
  }

  /** What the page and the model see. `offline` is set when T3 on this PC is away, and with it every other computer. */
  view(offline: boolean): { environments: T3LinkedEnvironment[]; projects: T3Project[]; threads: T3Thread[]; pending: T3PendingRequest[] } {
    const out = { environments: [] as T3LinkedEnvironment[], projects: [] as T3Project[], threads: [] as T3Thread[], pending: [] as T3PendingRequest[] };
    for (const c of this.all.values()) {
      const computer = this.name(c);
      // Until it has answered once since Zeus started, what is shown is from before.
      const problem = offline ? "Zeus can't reach T3 on this PC" : c.problem === undefined ? "Checking" : c.problem ?? undefined;
      out.environments.push({ environmentId: c.environmentId, label: computer, access: c.access, capabilities: c.capabilities,
        ...(problem ? { problem, lastSeenAt: c.seenAt ?? undefined } : {}) });
      out.projects.push(...c.projects.map((p) => ({ ...p, computer, ...(problem ? { outOfDate: true } : {}) })));
      // Nobody knows whether a session there is still running.
      out.threads.push(...c.threads.map((t) => ({ ...t, computer,
        ...(problem ? { outOfDate: true, status: RUNNING.test(t.status) ? "unknown" : t.status, hasPendingRequest: false, pendingRequestCount: 0, waitingFor: undefined, asksZeus: undefined } : {}) })));
      if (!problem) out.pending.push(...c.pending);
    }
    return out;
  }

  save(now = false): void {
    if (!this.dirty || (!now && Date.now() - this.savedAt < SAVE_MS)) return;
    this.savedAt = Date.now();
    try {
      if (!this.all.size) fs.rmSync(this.file, { force: true });
      else {
        const kept: Kept = { version: 1, via: this.via, computers: this.list().map(({ problem: _p, pending: _q, ...c }) => c) };
        fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(kept), { mode: 0o600 });
        fs.renameSync(`${this.file}.tmp`, this.file);
      }
      this.dirty = false;
    } catch (err) {
      console.warn("[Zeus] Could not keep the list of other computers:", (err as NodeJS.ErrnoException).code ?? "unknown error");
    }
  }
}
