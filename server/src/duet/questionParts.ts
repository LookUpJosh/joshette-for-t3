/**
 * A session's closing questions, one at a time. `askedInReply` decides whether a reply asks the user anything; this
 * only decides how to show it. Also bundled for the web: no Node APIs, no newer regex syntax.
 *
 * Missing a question is worse than showing one too many, so every question-mark sentence from the first found
 * question to the end of the reply is a step. Nothing the session wrote there is left out: a list right under a
 * question is its options, other words go with the question they stand next to. If any of that cannot be told apart
 * cleanly, there are no steps: the card shows the session's own words and one box.
 */

export interface QuestionPart {
  question: string;
  /** What the session said right before it, in the same paragraph or list item. */
  context?: string;
  /** The choices the session listed under it, in its words. Each is an answer by itself. */
  options?: string[];
  /** What the session said after it, before the next question or the end. */
  after?: string;
}

export interface QuestionSplit {
  /** Null when the reply could not be split with confidence. */
  parts: QuestionPart[] | null;
  /** The session's own words from its first question on, line breaks kept. */
  words: string;
  /** `words` is the start of something longer. */
  cut?: boolean;
}

const MAX_PARTS = 6, MAX_QUESTION = 320, MAX_CONTEXT = 400, MAX_WORDS = 1800, MAX_OPTIONS = 8, MAX_OPTION = 160;
const LIST = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const plain = (line: string) => line.replace(LIST, "").replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*|__|`/g, "").trim();
const sentences = (text: string) =>
  (text.match(/[^.!?]+(?:[.!?]+(?=\s|$|[)"'”])|[.!?](?=\S)[^.!?]*)*[.!?]*[)"'”]*/g) ?? []).map((s) => s.trim()).filter(Boolean);
const asks = (s: string) => /\?[)"'*_”]*$/.test(s);

/** `rich` is the text with its bold, italic and code marks kept, for a choice that is drawn. */
interface Unit { from: number; text: string; rich: string; item: boolean; indent: number }
const marked = (line: string) => line.replace(LIST, "").replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").trim();
/** A choice without its Markdown marks: what is said back to the session. */
export const bareOption = (text: string) => text.replace(/\*\*|__|`/g, "").replace(/(^|[\s(])[*_](?=\S)([^*_]+?)[*_](?=$|[\s).,;:!?])/g, "$1$2").trim();

export function splitQuestions(reply: string, found: string[]): QuestionSplit {
  // Code is never a question, and its lines must not be taken for paragraphs.
  const lines = reply.replace(/(^|\n)[ \t]*(```|~~~)[\s\S]*?(?:\n[ \t]*\2[^\n]*|$)/g, "$1").split("\n");
  const wanted = found.map(key).filter(Boolean);
  const has = (text: string) => { const k = key(text); return wanted.some((w) => k.includes(w) || (k.length > 12 && w.includes(k))); };

  // A unit is a list item or a paragraph: the lines up to the next blank line or list marker.
  const units: Unit[] = [];
  let open = false;
  lines.forEach((line, i) => {
    // Headings, quotes and tables are not questions, and they end a paragraph.
    if (!line.trim() || /^\s*(?:>|#|\|)/.test(line)) { open = false; return; }
    if (!open || LIST.test(line)) units.push({ from: i, text: plain(line), rich: marked(line), item: LIST.test(line), indent: line.match(/^\s*/)![0].replace(/\t/g, "    ").length });
    else { units[units.length - 1].text += " " + plain(line); units[units.length - 1].rich += " " + marked(line); }
    open = true;
  });
  const real = units.filter((u) => u.text);
  // "…rounded prices. Pick one:" over a list: what was found starts at "Pick one", the last sentence of this paragraph.
  const leads = (u: Unit) => { const last = sentences(u.text).at(-1) ?? ""; return !u.item && /:$/.test(last) && key(last).length > 3 && wanted.some((w) => w.startsWith(key(last))); };
  const first = real.findIndex((u) => has(u.text) || leads(u));
  let start = first < 0 ? Math.max(0, real.length - 1) : first;
  // A question right before the first one found belongs with it, whether or not it was found: the rest of a list, or
  // the paragraphs that ask something, back to the first that does not.
  const asking = (u: { text: string }) => sentences(u.text).some(asks);
  while (first >= 0 && start > 0 && (asking(real[start - 1]) || (real[start].item && real[start - 1].item))) start--;
  const fromLine = real[start]?.from ?? 0;
  const raw = lines.slice(fromLine).join("\n").trim() || reply.trim();
  const words = raw.length > MAX_WORDS ? raw.slice(0, MAX_WORDS).replace(/\s+\S*$/, "") + "…" : raw;
  const whole: QuestionSplit = { parts: null, words, ...(raw.length > MAX_WORDS ? { cut: true } : {}) };
  if (first < 0) return whole;

  const parts: QuestionPart[] = [];
  const matched = new Set<string>();
  const rest = real.slice(start);
  /** Words that came before any question: they lead into the next one. */
  let lead: string[] = [];
  for (let n = 0; n < rest.length; n++) {
    const unit = rest[n], all = sentences(unit.text);
    for (const w of wanted) if (key(unit.text).includes(w)) matched.add(w);
    // The list right under this unit: under a paragraph any list, under a list item only items set further in.
    const under: Unit[] = [];
    for (let m = n + 1; m < rest.length && rest[m].item && (!unit.item || rest[m].indent > unit.indent); m++) under.push(rest[m]);
    // "Pick one:" over a list asks with the list, not with a question mark.
    const colon = !unit.item && /:$/.test(unit.text) && under.length > 1 && !all.some(asks) && has(unit.text + " " + under.map((u) => u.text).join(" "));
    const asked = colon ? [all.length - 1] : all.flatMap((s, i) => (asks(s) || has(s) ? [i] : []));
    if (!asked.length) {
      // Not a question: it is said with the question before it, or leads into the first one. Never left out.
      const last = parts[parts.length - 1];
      if (!last) lead.push(unit.text);
      else last.after = last.after ? last.after + "\n" + unit.text : unit.text;
      if ((last?.after ?? lead.join(" ")).length > MAX_CONTEXT) return whole;
      continue;
    }
    // Two questions in one breath, or words after the question that may belong to it: not ours to pull apart.
    if (asked.length > 1 || asked[0] !== all.length - 1) return whole;
    const question = all[asked[0]], context = [...lead, ...all.slice(0, asked[0])].join(" ");
    lead = [];
    if (question.length > MAX_QUESTION || context.length > MAX_CONTEXT) return whole;
    const part: QuestionPart = { question, ...(context ? { context } : {}) };
    if (under.length) {
      // Under "Pick one:" the list is part of what was found, so its lines match it. They are still the choices.
      const none = under.every((u) => !asking(u) && (colon || !has(u.text)));
      // A list that asks things itself, wholly or in part ("3. Something else?"): whether its lines are choices or
      // questions of their own is not clear, so the session's words are shown as they are.
      if (!none) return whole;
      if (under.length > 1) {
        const options = under.map((u) => u.rich);
        // Choices are short and different from each other. Anything else is shown as the session wrote it.
        if (options.length > MAX_OPTIONS || options.some((o) => o.length > MAX_OPTION) || new Set(options.map(key)).size < options.length) return whole;
        // What was found is the asking sentence with its list, in one line. A sentence before it in the same paragraph is context.
        if (colon) { const k = key(unit.text + " " + options.join(" ")); for (const w of wanted) if (w.startsWith(key(unit.text)) || k.includes(w)) matched.add(w); }
        part.options = options;
        n += under.length;
      }
    }
    parts.push(part);
  }
  if (lead.length || !parts.length || parts.length > MAX_PARTS || matched.size < wanted.length) return whole;
  return { ...whole, parts };
}

/** The one message a session gets for the answers to its questions. A single answer goes as it is. */
export function composeAnswers(parts: QuestionPart[], answers: string[]): string {
  if (parts.length <= 1) return (answers[0] ?? "").trim();
  return parts.map((p, i) => `${i + 1}. ${p.question}\nAnswer: ${(answers[i] ?? "").trim() || "(no answer)"}`).join("\n\n");
}
