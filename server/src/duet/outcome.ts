// What a finished session's card says in one line. Used by the server when it writes the card and by the page for cards
// written before this existed, so nothing here may use Node.
//
// The rule: the card only ever repeats the session's own sentences. The first one is the outcome. If any later sentence
// speaks of something that failed, was skipped or is still open, the first such sentence is shown with it, so a reply that
// opens with "Done." and ends with "but the deploy failed" can't read as good news.

export interface Outcome {
  /** The session's first sentence, word for word. */
  outcome: string;
  /** The first later sentence that takes something back, word for word. */
  caveat?: string;
}

const LIMIT = 220;

/** Words that take something back. */
const CAVEAT = /\b(?:fail(?:s|ed|ing|ure|ures)?|errors?|broken?|breaks?|crash(?:es|ed)?|not|n[o']t|never|cannot|unable|skipp?(?:ed|ing)?|blocked|however|but|except|although|though|caveats?|warnings?|still (?:fail\w*|broken|missing|needs?|open|wrong|red|pending|to do)|remain(?:s|ing)?|todo|to do|unverified|untested|unfinished|incomplete|partial(?:ly)?|timed out|timeouts?|workaround|missing|wrong|stuck|gave up|reverted|rolled back|(?:is|was|are|were|went) down|unavailable)\b/i;
/** The same words where they say all is well: "0 failed", "no errors", "no longer drifts", "not only". */
const FINE = /\b(?:(?:0|no|zero|without(?: any)?|free of) (?:\w+ )?(?:fail\w*|errors?|warnings?|crash\w*|problems?|issues?|regressions?|caveats?|timeouts?)|no longer \w+|not only|nothing (?:fail\w*|broke\w*|is missing|was skipped|remains)|none (?:fail\w*|skipped|missing)|if not|whether or not|rule(?:s|d)? out \w+ \w+ \w+)\b/gi;

export const takesBack = (sentence: string): boolean => CAVEAT.test(sentence.replace(FINE, " "));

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
export function outcomeOf(reply: string | null | undefined): Outcome | null {
  const all = sentences(reply ?? "");
  if (!all.length) return null;
  // "Done." alone says little: the sentence after it is part of the outcome.
  let used = 1, first = all[0];
  if (first.length < 28 && all[1] && (first + " " + all[1]).length <= LIMIT) { first += " " + all[1]; used = 2; }
  const [outcome, rest] = cut(first);
  // A long first sentence that is cut must not lose the half that takes it back.
  const late = rest && takesBack(rest) ? "…" + rest : all.slice(used).find(takesBack);
  return { outcome, ...(late ? { caveat: cut(late)[0] } : {}) };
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
  const title = was ? `Stopped: ${was[1]}` : card.title.replace(/^Finished:\s*/, "");
  const [summary, ...after] = (card.body ?? "").replace(/\*\*/g, "").split(/\nNext:\s*/);
  const said = text(after.join(" "));
  const next = text(meta.next) ?? (said && !STOCK_NEXT.test(said) ? said : undefined);
  const found = text(meta.outcome) ? { outcome: text(meta.outcome)!, caveat: text(meta.caveat) }
    : summary.trim() === "No final reply was available." ? null : outcomeOf(summary);
  // The model's name is left out: a card written before carries it between the project and the pull request.
  const standing = text(meta.standing) ?? [card.projectTitle ?? card.subtitle?.split(" · ")[0], card.prNumber ? `PR #${card.prNumber}` : ""].filter(Boolean).join(" · ");
  const outcome = found?.outcome ?? (stopped ? "It stopped without a final reply." : "It finished without a final reply.");
  const whole = summary.replace(/\s+/g, " ").trim();
  return { title, stopped, outcome, ...(found?.caveat ? { caveat: found.caveat } : {}), ...(next ? { next } : {}), standing,
    ...(!meta.reply && found && whole.length > outcome.length + (found.caveat?.length ?? 0) + 12 ? { rest: summary.trim() } : {}) };
}
