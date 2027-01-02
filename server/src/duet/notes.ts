/** What Zeus keeps in mind: which notes count, which two clash, and how Zeus is shown them. See docs/notes.md. */
import type { DuetMemoryItem } from "../types.js";
import { searchMessages } from "../store/history.js";
import { computerTimeZone, dayInZone } from "./dates.js";

/** More preferences than this are named as left out, and Zeus asks the user which to drop. The same in a call. */
export const PREFERENCES_SHOWN = 20;
/** One line each. A longer one is cut where Zeus can see it. In a call every character read delays the first word. */
export const PREFERENCE_CHARS = { chat: 300, voice: 160 };
/** All preferences together in a call, with their ids, subjects and sources. Twenty full ones without a source fit. */
export const PREFERENCES_IN_CALL = 6000;
/** All other notes, pinned ones first. */
export const OTHERS_SHOWN = { chat: 12, voice: 6 };
/** So many of the left-out notes are named. */
const NAMED = 20;

export const isActive = (m: DuetMemoryItem) => !m.endedAt;
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** A cut can land in the middle of an emoji. */
export const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max).replace(/\p{Surrogate}/gu, "")}…` : s);

/** "Voice Plan", "voice-plan" and "voice_plan" are one subject, and so are "Straße" and "STRASSE". Empty for none. */
export const subjectKey = (subject: unknown): string =>
  typeof subject === "string" ? subject.normalize("NFKC").replace(/[\s_\p{Pd}\p{Cf}]+/gu, "").toLowerCase().toUpperCase().toLowerCase() : "";

/**
 * The active note that stands in the way of this one. A note for everyone is seen in every channel, so it clashes
 * with a channel's own. Two channels can each have one.
 */
export function clashOf(notes: DuetMemoryItem[], note: { subject?: string; channelId?: string }, exceptId?: string): DuetMemoryItem | undefined {
  const key = subjectKey(note.subject);
  return key ? notes.find((m) => m.id !== exceptId && isActive(m) && subjectKey(m.subject) === key && (!m.channelId || !note.channelId || m.channelId === note.channelId)) : undefined;
}

/** What took a note's place in the end, if that is still there. */
export function successorOf(notes: DuetMemoryItem[], note: DuetMemoryItem): DuetMemoryItem | undefined {
  const seen = new Set<string>();
  let now: DuetMemoryItem | undefined = note;
  while (now?.endedAt && now.replacedBy && !seen.has(now.id)) {
    seen.add(now.id);
    const next: string = now.replacedBy;
    now = notes.find((m) => m.id === next);
  }
  return now && !now.endedAt ? now : undefined;
}

/** The day it was saved, where the user is. */
export function dayOf(iso: string | undefined): string {
  const ms = Date.parse(iso ?? "");
  return Number.isFinite(ms) ? dayInZone(ms, computerTimeZone()) : "date unknown";
}

const readFirst = (m: DuetMemoryItem) => (m.sourceRef ? `READ ${m.sourceRef} FIRST` : "");

/** The notes as Zeus is shown them. What does not fit is counted and named in the last line, never dropped in silence. */
export function noteLines(notes: DuetMemoryItem[], voice: boolean, lookup?: string): string[] {
  const mode = voice ? "voice" : "chat", first = (m: DuetMemoryItem) => (m.pinned ? 0 : m.category === "preference" ? 1 : 2);
  const shown: string[] = [], out: DuetMemoryItem[] = [];
  let preferences = 0, others = 0, used = 0;
  for (const m of notes.filter(isActive).sort((a, b) => first(a) - first(b))) {
    const liked = m.category === "preference";
    const text = oneLine(m.content), max = PREFERENCE_CHARS[mode], cut = liked && text.length > max;
    const about = [m.category, m.id, dayOf(m.createdAt), m.subject && `subject: ${oneLine(String(m.subject))}`, readFirst(m)].filter(Boolean).join(", ");
    const line = `- [${about}] ${cut ? `${clip(text, max)} [CUT, ${text.length - max} more characters${lookup ? `, look up: notes ${m.id}` : " you can't read from here"}]` : text}`;
    if (liked ? preferences >= PREFERENCES_SHOWN || (voice && used + line.length > PREFERENCES_IN_CALL) : others >= OTHERS_SHOWN[mode]) {
      out.push(m);
      continue;
    }
    if (liked) { preferences++; used += line.length + 1; } else others++;
    shown.push(line);
  }
  if (!out.length) return shown;
  const liked = out.filter((m) => m.category === "preference");
  const names = [...liked, ...out.filter((m) => !liked.includes(m))].slice(0, NAMED).map((m) => `"${clip(oneLine(String(m.subject || m.content)), 40)}"`);
  return [...shown, `- NOT SHOWN: ${out.length} more active ${out.length === 1 ? "note" : "notes"}, about ${names.join("; ")}${out.length > NAMED ? `; and ${out.length - NAMED} more` : ""}. ${liked.length
    ? `${liked.length} of them ${liked.length === 1 ? "is a preference" : "are preferences"}, because only ${preferences} fit: tell the user once and ask which can go. ` : ""}${lookup
    ? `Search them before you say you have no note: run ${lookup} notes "two or three key words".` : "You can't search them from here, so say that one may be missing."}`];
}

/** How many notes one search prints, and how much of each. One asked for by its id comes whole. */
const FOUND = 20, FOUND_CHARS = 2000;

/**
 * Notes that fit the words, or the one with that id: those on exactly that subject, then the others, each time the
 * active ones before the ended ones. Those that do not fit are listed by id, so none is out of reach.
 */
export function findNotes(notes: DuetMemoryItem[], asked: string, channelName: (id: string) => string): string {
  const exact = notes.filter((m) => m.id === asked), byId = new Map(notes.map((m) => [m.id, m])), key = subjectKey(asked);
  const fits = exact.length ? exact : [...new Set([...notes.filter((m) => key && subjectKey(m.subject) === key), ...searchMessages(notes.map((m) => ({
    id: m.id, channelId: "", role: "assistant" as const, source: "chat" as const, createdAt: m.createdAt ?? "", content: `${m.subject ?? ""}\n${m.content}\n${m.sourceRef ?? ""}`,
  })), asked, notes.length).map((h) => byId.get(h.message.id)!)])];
  if (!fits.length) return `No note found for "${asked}", active or ended. Older messages may still have it: use search.`;
  const rank = (m: DuetMemoryItem) => (key && subjectKey(m.subject) === key ? 0 : 2) + (isActive(m) ? 0 : 1);
  const ordered = [...fits].sort((a, b) => rank(a) - rank(b)), most = exact.length ? Infinity : FOUND_CHARS;
  const lines = ordered.slice(0, FOUND).map((m) => {
    const next = m.replacedBy && byId.get(m.replacedBy);
    const state = isActive(m) ? "ACTIVE" : `ENDED ${dayOf(m.endedAt)}, no longer true${m.replacedBy ? `, replaced by ${m.replacedBy}${next ? "" : " (deleted since)"}` : ""}`;
    const text = oneLine(m.content);
    return `- [${[state, m.category, m.id, `saved ${dayOf(m.createdAt)}`, m.channelId && `#${channelName(m.channelId)}`, m.subject && `subject: ${oneLine(String(m.subject))}`, isActive(m) && readFirst(m)].filter(Boolean).join(", ")}] ${clip(text, most)}${text.length > most ? ` [CUT, ${text.length - most} more characters: search for ${m.id}]` : ""}`;
  });
  return [...lines, ...(ordered.length > FOUND ? [`${ordered.length - FOUND} more fit. Use more exact words, or search for one by its id: ${ordered.slice(FOUND).map((m) => `${m.id}${m.endedAt ? ` (ended ${dayOf(m.endedAt)})` : ""}`).join(", ")}`] : [])].join("\n");
}
