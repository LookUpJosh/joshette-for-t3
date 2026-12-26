// What a finished session's card says in one line. Used by the server when it writes the card and by the page for cards
// written before this existed, so nothing here may use Node.
//
// The rule: the card only ever repeats the session's own sentences. The first one is the outcome. If any later sentence
// speaks of something that failed, was skipped or is still open, the first such sentence is shown with it, so a reply that
// opens with "Done." and ends with "but the deploy failed" can't read as good news.

import { sortReply, type Sort } from "./sortReply.js";

export { sortReply, type Sort } from "./sortReply.js";

export interface Outcome {
  /** The session's first sentence, word for word. */
  outcome: string;
  /** The later sentence that decided how the reply is sorted, word for word: the problem, or what gives pause. */
  caveat?: string;
  /** Clean, unclear or a problem. See sortReply. */
  sort: Sort;
}

const LIMIT = 220;

/** A reply's sentences in order. List items and lines are sentences of their own; headings are left out. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/```[\s\S]*?```/g, "\n").split(/\n+/)) {
    const heading = /^\s*#{1,6}\s/.test(raw);
    const line = raw.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+|>\s*)/, "")
      .replace(/!(?=\[[^\]]*\]\()/g, "").replace(/\[([^\]]*)\]\([^)]+\)/g, "$1").replace(/[*`]|^_+|_+$/g, "").replace(/\s+/g, " ").trim();
    if (!line || heading) continue;
    // A short line with no full stop is a label ("What changed"), unless it is all the reply says.
    for (const s of line.split(/(?<=[.!?])\s+(?=["'(\[]?[A-Z0-9])/)) if (s.trim()) out.push(s.trim());
  }
  const said = out.filter((s) => /[.!?:)]$/.test(s) || s.length > 40);
  return said.length ? said : out;
}

const cut = (s: string): [string, string] => {
  if (s.length <= LIMIT) return [s, ""];
  const at = s.lastIndexOf(" ", LIMIT - 1);
  return [s.slice(0, at > 80 ? at : LIMIT - 1).replace(/[,;:\s]+$/, "") + "…", s.slice(at > 80 ? at : LIMIT - 1).trim()];
};

/** The one-line outcome of a reply, or null when it says nothing. */
export function outcomeOf(reply: string | null | undefined, whole?: string | null): Outcome | null {
  const all = sentences(reply ?? "");
  if (!all.length) return null;
  // "Done." alone says little: the sentence after it is part of the outcome.
  let used = 1, first = all[0];
  if (first.length < 28 && all[1] && (first + " " + all[1]).length <= LIMIT) { first += " " + all[1]; used = 2; }
  const [outcome, rest] = cut(first);
  // A long first sentence that is cut must not lose the half that takes it back.
  // `whole` is the full reply when `reply` is only its start: a bad sentence anywhere in it is found.
  // `whole` is the full reply when `reply` is only its start: what decides the sorting can stand anywhere in it.
  const sorted = sortReply(whole ?? reply);
  const why = sorted.because?.replace(/\s+/g, " ").trim();
  const late = why && !outcome.includes(why) && !first.includes(why) ? (rest && rest.includes(why) ? "…" + rest : why) : rest && sorted.sort !== "clean" && sortReply(rest).sort !== "clean" ? "…" + rest : undefined;
  return { outcome, sort: sorted.sort, ...(late ? { caveat: cut(late)[0] } : {}) };
}

/** The sentence every card used to end with. It says nothing about this session. */
const STOCK_NEXT = /^(?:Review the result in T3 Code\.|Inspect the stopped run before retrying\.)$/;

export interface SessionCardWords {
  /** "Stopped: Flaky upload test", or the session's name under a tick. */
  title: string;
  stopped: boolean;
  outcome: string;
  caveat?: string;
  /** A next step the session itself named. */
  next?: string;
  /** It finished, and its own words say something is not right. Such a card is amber. */
  doubt: boolean;
  /** How its reply was sorted. Only a clean one sits under the green tick and folds; an unclear one is a plain card. */
  sort: Sort;
  /** Where it stands, from what is known: project, computer, pull request. */
  standing: string;
  /** Text to show when opened, if the whole reply was not kept. */
  rest?: string;
}

interface CardLike {
  title: string; subtitle?: string; body?: string; status?: string; projectTitle?: string; prNumber?: number;
  metadata?: Record<string, unknown>;
}

/** What a session card shows, for cards written now and for those saved by older versions. */
export function sessionCardWords(card: CardLike): SessionCardWords {
  const meta = card.metadata ?? {}, text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const stopped = card.status === "failed";
  const was = /^Attention:\s*(.+?) stopped \([^)]*\)$/.exec(card.title);
  const title = was ? `Stopped: ${was[1]}` : card.title.replace(/^Finished(?:, with a question)?:\s*/, "");
  const [summary, ...after] = (card.body ?? "").replace(/\*\*/g, "").split(/\nNext:\s*/);
  const said = text(after.join(" "));
  const next = text(meta.next) ?? (said && !STOCK_NEXT.test(said) ? said : undefined);
  const read = summary.trim() === "No final reply was available." ? null : outcomeOf(summary);
  // The server sorts the whole reply when it writes the card. A card from before that is sorted here, from the part it kept:
  // that part may be cut, so it can show a problem but cannot vouch for a long reply.
  const kept = meta.sort === "clean" || meta.sort === "unclear" || meta.sort === "problem" ? (meta.sort as Sort) : undefined;
  const old: Sort = !read ? "unclear" : read.sort === "clean" && (summary.trim().length >= 400 || /…$/.test(summary.trim())) ? "unclear" : read.sort;
  // A second reading that is still out, or never came back, vouches for nothing.
  const waits = typeof meta.check === "string" && meta.check !== "done";
  const sort: Sort = stopped || card.status !== "completed" ? "unclear" : kept === "clean" && waits ? "unclear" : kept ?? old;
  const found = text(meta.outcome)
    ? { outcome: text(meta.outcome)!, caveat: kept ? text(meta.caveat) : read?.caveat && !text(meta.outcome)!.includes(read.caveat) ? read.caveat : sort === "clean" ? undefined : text(meta.caveat) }
    : read;
  // The model's name is left out: a card written before carries it between the project and the pull request.
  const standing = text(meta.standing) ?? [card.projectTitle ?? card.subtitle?.split(" · ")[0], cardComputer(card), card.prNumber ? `PR #${card.prNumber}` : ""].filter(Boolean).join(" · ");
  const outcome = found?.outcome ?? (stopped ? "It stopped without a final reply." : "It finished without a final reply.");
  const whole = summary.replace(/\s+/g, " ").trim();
  const doubt = !stopped && card.status === "completed" && sort === "problem";
  return { title, stopped, doubt, sort, outcome, ...(found?.caveat ? { caveat: found.caveat } : {}), ...(next ? { next } : {}), standing,
    ...(!meta.reply && found && whole.length > outcome.length + (found.caveat?.length ?? 0) + 12 ? { rest: summary.trim() } : {}) };
}

/** Bare words, so that a sentence without its Markdown is found in the reply it was taken from. */
const bare = (text: string) => " " + text.replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "").replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
/** How far into the text, in characters, the reader still has a sentence before their eyes: about five lines on a phone. */
const IN_SIGHT = 200;

/**
 * Which of a card's own lines still say something once the text below them is open. The card's lines are sentences of that
 * text, so above it they would only be read twice. One stays: a problem from further down, which is why the card is amber.
 * Without a text to show (`body` null: closed, still loading, or gone) every line stays.
 */
export function linesAbove(w: Pick<SessionCardWords, "outcome" | "caveat" | "next">, body: string | null, plain: boolean): { outcome: boolean; caveat: boolean; next: boolean } {
  if (body === null) return { outcome: true, caveat: Boolean(w.caveat), next: Boolean(w.next) };
  // An outcome of two sentences may have had a list's number or a heading between them.
  const all = bare(body), said = bare(sentences(body).join(" "));
  const at = (line: string) => {
    const words = bare(line);
    if (words === " ") return body.indexOf(line.trim());
    const i = all.indexOf(words);
    return i >= 0 ? i : said.indexOf(words);
  };
  const problem = w.caveat ? at(w.caveat) : -1;
  return { outcome: at(w.outcome) < 0, caveat: Boolean(w.caveat) && (problem < 0 || (!plain && problem > IN_SIGHT)), next: Boolean(w.next) && at(w.next!) < 0 };
}

/**
 * The other computer a card's session is on, in the words the card was written with. Undefined when T3 is linked to no
 * other computer, or the session is on the PC Zeus runs on.
 */
export function cardComputer(card: { subtitle?: string; projectTitle?: string; metadata?: Record<string, unknown> }): string | undefined {
  const said = card.metadata?.computer;
  if (typeof said === "string" && said.trim()) return said.trim();
  // Cards from before this was kept: the computer leads the line, "Laptop · Recipe site · Session".
  const parts = (card.subtitle ?? "").split(" · ");
  return card.projectTitle && parts.length > 2 && parts[1] === card.projectTitle && parts[0] !== card.projectTitle ? parts[0] : undefined;
}
