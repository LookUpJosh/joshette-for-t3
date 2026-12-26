import fs from "node:fs";
import path from "node:path";
import type { DuetMessage } from "../types.js";

/** Messages kept in state.json and sent to the phone. Older ones move to the history. */
export const LIVE_MESSAGES = 250;
export const PAGE = 40;

/**
 * Every message that has left the live list, one JSON line each in `history/<channel>.jsonl`. Lines are only ever
 * added. A message can be here twice after a crash between the two writes; the later line counts.
 */
export class MessageHistory {
  private readonly dir: string;
  private cache = new Map<string, { size: number; list: DuetMessage[] }>();

  constructor(dataDir: string) { this.dir = path.join(dataDir, "history"); }

  private file(channelId: string): string {
    return path.join(this.dir, channelId.replace(/[^\w-]/g, "_").slice(0, 100) + ".jsonl");
  }

  /** On disk before it returns, so the caller may let go of its copy. */
  add(channelId: string, messages: DuetMessage[]): void {
    if (!messages.length) return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const fd = fs.openSync(this.file(channelId), "a+", 0o600);
    try {
      // A line cut off by a crash must not swallow the next one.
      const { size } = fs.fstatSync(fd), last = Buffer.alloc(1);
      const torn = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
      fs.writeSync(fd, (torn ? "\n" : "") + messages.map((m) => JSON.stringify(m) + "\n").join(""));
      fs.fsyncSync(fd);
      this.keepUp(channelId, size, torn ? null : messages, fs.fstatSync(fd).size);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Newer messages go at the end of what was read before, so a long file is not read again for each of them. */
  private keepUp(channelId: string, before: number, added: DuetMessage[] | null, size: number): void {
    const known = this.cache.get(channelId);
    if (!known) return;
    const ids = new Set(added?.map((m) => m.id)), last = known.list.at(-1)?.createdAt ?? "";
    const inOrder = added?.every((m, i) => m.id && m.createdAt >= (added[i - 1]?.createdAt ?? last));
    if (known.size !== before || !added || !inOrder || ids.size !== added.length || known.list.some((m) => ids.has(m.id))) this.cache.delete(channelId);
    else this.cache.set(channelId, { size, list: [...known.list, ...added.map((m) => JSON.parse(JSON.stringify(m)) as DuetMessage)] });
  }

  /** Oldest first. */
  all(channelId: string): DuetMessage[] {
    const file = this.file(channelId);
    let size = 0;
    try { size = fs.statSync(file).size; } catch { return []; }
    const known = this.cache.get(channelId);
    if (known?.size === size) return known.list;
    const byId = new Map<string, DuetMessage>();
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const m = JSON.parse(line) as DuetMessage;
        if (m?.id && m.createdAt) byId.set(m.id, m);
      } catch { /* one torn line loses only itself */ }
    }
    const list = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    this.cache.set(channelId, { size, list });
    return list;
  }

  /** The page of messages just before `before`, or the newest page of the history without it. */
  page(channelId: string, before: string | undefined, keep: (m: DuetMessage) => boolean): { messages: DuetMessage[]; more: boolean } {
    const list = this.all(channelId).filter(keep);
    const at = before ? list.findIndex((m) => m.id === before) : list.length;
    const end = at < 0 ? 0 : at, start = Math.max(0, end - PAGE);
    return { messages: list.slice(start, end), more: start > 0 };
  }

  /** A page on each side of `id` and the message itself, or only the page after it. Nothing when it is not kept. */
  near(channelId: string, id: string, keep: (m: DuetMessage) => boolean, onlyAfter = false, live?: DuetMessage): { messages: DuetMessage[]; more: boolean; newer: boolean } {
    const list = this.all(channelId).filter(keep);
    // A card that still waits is not in the history yet, but it has its place there.
    if (live && !list.some((m) => m.id === id)) list.splice(list.filter((m) => m.createdAt <= live.createdAt).length, 0, live);
    const at = list.findIndex((m) => m.id === id);
    if (at < 0) return { messages: [], more: false, newer: false };
    const start = onlyAfter ? at + 1 : Math.max(0, at - PAGE), end = at + 1 + PAGE;
    return { messages: list.slice(start, end), more: start > 0, newer: end < list.length };
  }

  remove(channelId: string): void {
    this.cache.delete(channelId);
    fs.rmSync(this.file(channelId), { force: true });
  }

  channels(): string[] {
    try { return fs.readdirSync(this.dir).filter((f) => f.endsWith(".jsonl")).map((f) => f.slice(0, -6)); } catch { return []; }
  }
}

const COMMON = new Set("a an and are as at be but by did do for from had has have how i in is it me my of on or our said say so talk talked that the their them then there they this to was we were what when where which who why will with you your about".split(" "));
const wordsOf = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const textOf = (m: DuetMessage) => [m.content, m.detail, ...(m.cards ?? []).map((c) => `${c.title} ${c.body ?? ""}`)].filter(Boolean).join("\n");

export interface Hit { message: DuetMessage; excerpt: string }

/** Messages holding most of the words, best first and then newest. A word also matches longer forms of itself. */
export function searchMessages(messages: DuetMessage[], query: string, limit = 8): Hit[] {
  const all = [...new Set(wordsOf(query))], useful = all.filter((w) => !COMMON.has(w)), terms = useful.length ? useful : all;
  if (!terms.length) return [];
  const scored: Array<Hit & { score: number }> = [];
  for (const message of messages) {
    const text = textOf(message), low = text.toLowerCase(), words = wordsOf(low);
    const found = terms.filter((t) => words.some((w) => w === t || (t.length > 3 && w.startsWith(t.replace(/(ing|ed|es|s)$/, "")))));
    if (found.length < Math.ceil(terms.length / 2)) continue;
    const at = Math.max(0, Math.min(...found.map((t) => { const i = low.indexOf(t.length > 3 ? t.replace(/(ing|ed|es|s)$/, "") : t); return i < 0 ? Infinity : i; })) - 80);
    const from = Number.isFinite(at) ? at : 0;
    scored.push({ message, score: found.length, excerpt: (from ? "…" : "") + text.slice(from, from + 320).replace(/\s+/g, " ").trim() + (text.length > from + 320 ? "…" : "") });
  }
  return scored.sort((a, b) => b.score - a.score || b.message.createdAt.localeCompare(a.message.createdAt)).slice(0, limit)
    .map(({ message, excerpt }) => ({ message, excerpt }));
}

/** A result as the phone gets it. */
export interface ChatHit { id: string; channelId: string; role: DuetMessage["role"]; source: DuetMessage["source"]; createdAt: string; excerpt: string }

/**
 * What the user's own search box shows. Unlike `searchMessages` it matches while a word is still being typed and
 * wants every word, because a person adds words to narrow things down. The exact words come first, then the newest.
 */
export function searchChat(messages: DuetMessage[], query: string, limit = 40): ChatHit[] {
  const search = searchSteps(messages, query, limit);
  for (;;) { const step = search.next(); if (step.done) return step.value; }
}

/** A search holds everything else up for no longer than this at a time. */
const STEP_MS = 8;

/** `searchChat` in short steps, so a long history leaves room for calls and other requests in between. */
export function* searchSteps(messages: DuetMessage[], query: string, limit = 40): Generator<void, ChatHit[]> {
  const all = [...new Set(wordsOf(query))], useful = all.filter((w) => !COMMON.has(w)), terms = useful.length ? useful : all;
  if (!terms.length) return [];
  const phrase = query.toLowerCase().replace(/\s+/g, " ").trim();
  const hits: Array<ChatHit & { exact: boolean }> = [];
  let exacts = 0, since = performance.now();
  // The newest first: once there are enough with the exact words, nothing older can come before them.
  const newest = [...messages].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  for (const message of newest) {
    if (exacts >= limit) break;
    if (performance.now() - since > STEP_MS) { yield; since = performance.now(); }
    const raw = textOf(message);
    // Most messages lack a word. Taking a link's address out can join the letters around it, so those are looked at in full.
    if (!raw.includes("](")) { const all = raw.toLowerCase(); if (!terms.every((t) => all.includes(t))) continue; }
    // As it reads in the chat, without Markdown's own signs.
    const text = raw.replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1").replace(/[*`#|]+/g, " ").replace(/\s+/g, " ").trim(), low = text.toLowerCase();
    if (!terms.every((t) => low.includes(t))) continue;
    const exact = low.includes(phrase);
    // Only the exact words can still bring an older one onto the list.
    if (!exact && hits.length - exacts >= limit) continue;
    const words = wordsOf(low);
    if (!terms.every((t) => words.some((w) => w.startsWith(t)))) continue;
    if (exact) exacts++;
    const first = terms.map((t) => low.search(new RegExp(`(?<![\\p{L}\\p{N}])${t}`, "u"))).filter((i) => i >= 0);
    let from = Math.max(0, (exact ? low.indexOf(phrase) : Math.min(...first)) - 40);
    // Start at a word, not in the middle of one.
    if (from) from = low.indexOf(" ", from) + 1;
    hits.push({ id: message.id, channelId: message.channelId, role: message.role, source: message.source, createdAt: message.createdAt, exact,
      excerpt: (from ? "…" : "") + text.slice(from, from + 180).trim() + (text.length > from + 180 ? "…" : "") });
  }
  return hits.sort((a, b) => Number(b.exact) - Number(a.exact) || b.createdAt.localeCompare(a.createdAt)).slice(0, limit)
    .map(({ exact: _, ...hit }) => hit);
}
