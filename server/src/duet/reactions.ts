import type { DuetCard, DuetMessage, DuetReaction, T3PendingQuestion } from "../types.js";

/** The web app imports this file too, so keep Node out of it. */

/** Markdown marks, but not the underscore inside a name. */
const MARKS = /[*`#>]+|\b_+|_+\b/g;
const MAX_PER_PERSON = 12;

/** One emoji in its colourful form, or null. */
export function normalizeEmoji(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const text = raw.trim();
  const emoji = new RegExp("^\\p{RGI_Emoji}$", "v");
  // A plain heart (U+2764) is only an emoji with the variation selector behind it.
  return [text, text.replace(/️/g, "") + "️"].find(t => emoji.test(t)) ?? null;
}

/** Earlier versions saved plain strings, and only Zeus could react then. */
export function loadReactions(raw: unknown, at: string): DuetReaction[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: DuetReaction[] = [];
  for (const r of raw) {
    const old = typeof r === "string";
    const emoji = old ? r.trim() : r && typeof r === "object" ? (r as DuetReaction).emoji : undefined;
    if (typeof emoji !== "string" || !emoji) continue;
    const by = !old && (r as DuetReaction).by === "user" ? "user" : "zeus";
    if (out.some(o => o.emoji === emoji && o.by === by)) continue;
    out.push(old ? { emoji, by, at } : { ...(r as DuetReaction), by });
  }
  return out.length ? out : undefined;
}

/** Yes, no or neither, whatever the skin tone. */
export function thumbAnswer(emoji: string): "Yes" | "No" | null {
  const plain = emoji.replace(/[\u{1F3FB}-\u{1F3FF}️]/gu, "");
  return plain === "\u{1F44D}" ? "Yes" : plain === "\u{1F44E}" ? "No" : null;
}

/** The list after one person adds or removes one emoji. Thumbs up and down replace each other. */
export function withReaction(
  list: DuetReaction[] | undefined, by: DuetReaction["by"], emoji: string, on: boolean, at: string,
): DuetReaction[] {
  const current = list ?? [];
  const same = (r: DuetReaction) => r.by === by && r.emoji === emoji;
  if (!on) return current.filter(r => !same(r));
  if (current.some(same)) return current;
  const thumb = thumbAnswer(emoji);
  const kept = thumb ? current.filter(r => r.by !== by || !thumbAnswer(r.emoji)) : current;
  const mine = kept.filter(r => r.by === by);
  const dropped = mine.length >= MAX_PER_PERSON ? mine[0] : null;
  return [...kept.filter(r => r !== dropped), { emoji, by, at }];
}

const YES_NO = /^(?:(?:so|and|also|ok|okay|then|now|quick question|question|one question)[,:]? )?(?:(?:if|once|when|before|for|since|after|with) [^,?]*, )?(?:(?:should|shall|do|does|did|can|could|may|is|are|was|were|will|would|has|have|am) (?:i|we|you|it|he|she|they|this|that|these|those|the|there|your|my|our|a|an|any|all|everything)\b|(?:want|need) me to\b|(?:ready|ok|okay|fine|happy|good) (?:to|if|with|for)\b|(?:sound|look)s? (?:good|right|ok|okay|fine)\b|(?:go|move) ahead\b)/i;
/** Two questions, a choice, or a wording where "yes" could mean either thing. */
const UNCLEAR = /\b(?:or|either|versus|vs|which|what|when|where|who|whom|whose|how|why|mind|anything|not|never)\b|n['’]t\b|\band (?:then )?(?:should|shall|do|does|can|could|will|would|is|are)\b/i;
/** Too much to hang on a thumb: these need a written yes or their own button. */
const WEIGHTY = /\b(?:delet|remov|eras|wip(?:e|ing)|drop|reset|overwrit|discard|destroy|uninstall|push|merg|deploy|publish|releas|go live|going live|pay|buy|purchas|approv|secret|password|passcode|token|credential|api key)/i;

export type Reading = { question: string; clear: true } | { question: string; clear: false; weighty: boolean };

/** The question a text puts to the user, and whether a bare yes or no would answer it. Null without one. */
export function readQuestion(text: string): Reading | null {
  const plain = text
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, " ")
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/https?:\/\/\S+/g, "link")
    .replace(/["“][^"”\n]*\?["”]/g, "that")
    .replace(MARKS, "");
  const asked = plain.split("\n").flatMap(line => line.match(/[^.!?]+(?:[.!](?=\S)[^.!?]*)*[.!?]*/g) ?? [])
    .map(s => s.trim()).filter(s => /\?[)"'”]*$/.test(s));
  if (!asked.length) return null;
  const question = asked[asked.length - 1].replace(/^(?:[-+•]|\d+[.)])\s+/, "").replace(/\s+/g, " ");
  // "Two things: should I start?" keeps the question. A lettered list means there is something to pick.
  const core = question.replace(/^[^:?]{1,40}:\s+/, "").replace(/^[("'“\s]+/, "");
  const list = /(?:^|\n)\s*(?:option\s+\w|[a-d1-4][).:])\s/i.test(plain);
  const weighty = WEIGHTY.test(question);
  return asked.length === 1 && !list && !weighty && YES_NO.test(core) && !UNCLEAR.test(core)
    ? { question, clear: true } : { question, clear: false, weighty };
}

/** The exact value a yes or no stands for in a session's form, or null if the form wants more than that. */
export function formAnswer(questions: T3PendingQuestion[] | undefined, answer: "Yes" | "No"): string | null {
  if (questions?.length !== 1 || questions[0].multiSelect) return null;
  const q = questions[0], options = q.options ?? [];
  const text = [q.header, q.question].filter(Boolean).join(" ");
  if (WEIGHTY.test([text, ...options.map(o => `${o.label} ${o.description ?? ""}`)].join(" "))) return null;
  if (!options.length) return q.allowCustomAnswer !== false && readQuestion(q.question ?? "")?.clear ? answer : null;
  const starting = (word: string) => options.filter(o => new RegExp(`^${word}\\b`, "i").test(o.label));
  if (options.length !== 2 || starting("yes").length !== 1 || starting("no").length !== 1) return null;
  if ((q.question?.match(/\?/g)?.length ?? 0) > 1 || UNCLEAR.test(q.question ?? "")) return null;
  const [pick] = starting(answer);
  return pick.value ?? pick.label;
}

export type AnswerTarget = { kind: "zeus"; question: string } | { kind: "session"; card: DuetCard; value: string };

/** What a yes or no on this message would answer, looking at the message alone. */
export function answerTarget(msg: DuetMessage, answer: "Yes" | "No"): AnswerTarget | null {
  if (msg.role !== "assistant" || msg.streaming || msg.failed) return null;
  const cards = msg.cards ?? [];
  if (cards.length) {
    const [card] = cards;
    if (cards.length > 1 || card.kind !== "t3_question" || card.status !== "pending") return null;
    if ((card.wait && card.wait !== "reply") || !card.threadId || !card.requestId) return null;
    const value = formAnswer(card.questions, answer);
    return value === null ? null : { kind: "session", card, value };
  }
  const read = readQuestion([msg.content, msg.detail].filter(Boolean).join("\n\n"));
  return read?.clear ? { kind: "zeus", question: read.question } : null;
}

/**
 * What a thumb on this message answers right now. Only the newest yes-or-no question that is still
 * open counts, and a question from Zeus closes as soon as the user says something after it.
 */
export function openAnswer(list: DuetMessage[], messageId: string, answer: "Yes" | "No"): AnswerTarget | null {
  let spoke = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const msg = list[i];
    if (msg.role === "user") spoke = true;
    const target = answerTarget(msg, answer);
    const open = target && !(target.kind === "zeus" && spoke);
    if (msg.id === messageId) return open ? target : null;
    if (open) return null;
  }
  return null;
}

/** Why a thumb on something that looks like an open question was kept as a plain reaction. */
export function notAnAnswer(list: DuetMessage[], messageId: string): string | null {
  const at = list.findIndex(m => m.id === messageId), msg = list[at];
  if (!msg || msg.role !== "assistant") return null;
  const pending = msg.cards?.filter(c => c.status === "pending") ?? [];
  if (pending.some(c => c.kind !== "t3_question")) return "Saved as a reaction only. Use the buttons on the card to decide.";
  if (pending.some(c => c.wait === "secret" || c.wait === "approval")) return "Saved as a reaction only. Answer this one in T3.";
  if (pending.length) return "Saved as a reaction, not an answer. Use the card to answer this one.";
  if (msg.cards?.length || list.slice(at + 1).some(m => m.role === "user")) return null;
  const read = readQuestion([msg.content, msg.detail].filter(Boolean).join("\n\n"));
  if (!read) return null;
  return !read.clear && read.weighty
    ? "Saved as a reaction, not an answer. This one needs a written yes or no."
    : "Saved as a reaction, not an answer. Send a message to answer.";
}

/** Enough of a message to tell which one it is. `mask` hides secrets, and has to see the text whole. */
export function excerpt(msg: DuetMessage, mask: (text: string) => string, max = 120): string {
  const card = msg.cards?.[0];
  const text = mask(msg.content || (card ? [card.title, card.body].filter(Boolean).join(": ") : "") ||
    (msg.attachments ?? []).map(a => a.name).join(", ") || (msg.quotes?.[0] ? `a reply to "${msg.quotes[0].text}"` : ""))
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").replace(MARKS, "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}
