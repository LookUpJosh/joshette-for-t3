import type { T3Thread, T3TimelineItem, T3Wait } from "../types.js";

/** A message sent to the session now would cancel these, and lose what the user is entering. */
const WAIT_TYPES: Record<string, T3Wait["kind"]> = { secret_request: "secret", approval_request: "approval" };

const TOKEN = /\b(?:gh[pousr]_|github_pat_|sk-|xox[abprs]-|glpat-|npm_|AKIA|AIza|eyJ)[\w.-]{8,}/g;
const ASSIGNED = /((?:authorization["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?|\bbearer\s+|--?[\w-]*(?:pass(?:word|wd)?|token|secret|key)[= ]\s*["']?|(?:pass(?:word|wd)?|token|secret|api[_-]?key)["']?\s*[:=]\s*["']?))[^\s"']{6,}/gi;
const URL_LOGIN = /(:\/\/[^\s/:@]+:)[^\s/@]+@/g;

/** An approval shows a command line, which can carry a credential. */
export function redactSecrets(text: string): string {
  return text.replace(TOKEN, "[hidden]").replace(ASSIGNED, "$1[hidden]").replace(URL_LOGIN, "$1[hidden]@");
}

export function looksLikeSecret(text: string): boolean {
  return text.search(TOKEN) >= 0;
}

export function openWaits(items: T3TimelineItem[]): T3Wait[] {
  const out: T3Wait[] = [];
  for (const it of items) {
    const kind = WAIT_TYPES[it.type ?? ""];
    if (!kind || it.status !== "waiting" || !it.itemId) continue;
    const label = kind === "secret"
      ? it.title || "a secret value"
      : redactSecrets((it.text ?? "").replace(/\n?This command requires approval\s*$/i, "").trim()) || it.title || "an action";
    out.push({ kind, id: it.itemId, position: it.position ?? 0, label: label.replace(/\s+/g, " ").slice(0, 300) });
  }
  return out;
}

type Run = Record<string, unknown>;

/**
 * The run whose result the user should hear about. A message sent while a session works is queued
 * as a new run, then cancelled and delivered into the current one. That run never started, so its
 * "cancelled" says nothing about the work. Null when no run ever started.
 */
export function runThatWorked(t: T3Thread, runs: Run[]): { runId: string; status: string } | null {
  const latest = runs.find(r => r.runId === t.latestRunId);
  if (!latest || latest.startedAt || latest.status !== "cancelled") {
    return { runId: t.latestRunId ?? "", status: t.status };
  }
  const worked = runs.filter(r => r.startedAt && Number(r.ordinal) < Number(latest.ordinal))
    .sort((a, b) => Number(b.ordinal) - Number(a.ordinal))[0];
  return worked ? { runId: String(worked.runId), status: String(worked.status) } : null;
}

// Closers such as "Want me to add tests too?" do not hold anything up.
const OFFER = /^(?:(?:if|once|when) [^,?]*, )?(?:(?:do|would) you (?:want|like|prefer) (?:me|us) to|(?:do you )?want me to|would you like (?:a|an|some|more|help|that|this|it)\b|shall i|should i (?:also|go on|continue|keep)|can i help|(?:is there )?anything else|need (?:anything|help)|any (?:other )?questions|sound good|make sense|does (?:that|this) (?:help|make sense|sound))/i;
const BLOCKED = /\b(?:i(?:'m| am) (?:waiting|blocked|holding)|waiting (?:for|on) you|before i (?:can|do|push|start|go|continue|proceed|deploy|commit|delete)|i need (?:your|you to|to know)|need(?:s)? your (?:approval|decision|answer|ok|go-ahead|input|call)|(?:won't|will not|can't|cannot|haven't|not going to) .{0,60}\b(?:until|without your)|questions? for you|(?:one|my|open) question\s*:|decision (?:needed|for you)|your (?:call|decision)\s*:|needs? your approval)/i;
// Asks about the user, their setup or their choice.
const DIRECT = /\b(?:you|your|yours)\b/i;
const CHOICE = /^(?:(?:and|or|so|also|first|second|finally|then|if [^,?]*|for [^,?]*),? )?(?:should (?:i|we|it|the|this|that|these)|which|what should|where should|when should|who should|how should|how (?:many|much|long|often)|may i|can i|could i|(?:is|are) (?:it|this|that|these|the .{1,60}) (?:ok|okay|fine|all right|acceptable|right|correct)|ok(?:ay)? (?:to|if)|(?:yes|go) or no|keep|approve|proceed|push|merge|deploy|commit|delete)\b/i;
const EXPLAINER = /^(?:(?:so|but|and),? )?(?:why|how (?:do|does|did|is|are|it|to|can you)|what (?:is|are|does|do|did|happens|happened|changed|if|about|this|that|it|you (?:get|need|can|will|see))|what's|when (?:do|does|will|would) you|so what)\b/i;
const INSTRUCTION = /^(?:please |then |just |so |and )*(?:(?:tell me|let me know|reply with|answer with|send me|show me)\b(?! (?:if|how|about|what you think|in case|whenever|anytime|any time))|confirm (?:you|your|whether|which|that you)\b|(?:pick|choose) (?:one|which)(?: of [^.]*)?[:.]?$|(?:i need|i just need) (?:you to (?:tell|confirm|decide|choose|pick|answer)|your (?:answer|decision|approval|ok|go-ahead|choice|call)))/i;
// "Send me the model and I'll check it": help on offer, unless it hangs on a choice or a step.
const TRADE = /,? and (?:i'll|i will|i can|we can)\b/i;
/** "Question: ..." is for the user, wherever it stands. The one exception is a report's own questions, see `reportQuestions`. */
const LABEL = /question|decision|need/i;
/** The only labels a report has for its own: not "Question 2", "Question for you" or "Question needed", and never a decision or a need. */
const OWN_LABEL = /^(?!.*(?:\d|\b(?:you|your|my|needed|needs?|decisions?)\b)).*\bquestion\b/i;
/** What a report writes under its question, and what somebody who wants an answer writes there. */
const OUTCOME = /\b(?:results?|findings?|methods?|hypothesis)\b/i;
const PICK = /option|recommend|default|suggest|choice|choose|pick|prefer|answer|lean|decision|need/i;
/** How a report asks. "Keep the old export?" is a choice for the user. */
const OPEN = /^(?:which|what|how|why|when|where|who|do|does|did|can|could|is|are|was|were|has|have|will|would)\b/i;
/** The reply says that work stands still. */
const HELD_UP = /\b(?:blocked|stuck|on hold|paused|waiting) (?:until|on you|for you|on (?:these|this|those)|for (?:these|this|those|(?:an |the )?answers?))|\b(?:i|we|work|this|it|everything)(?:'m|'re|'s| am| are| is) (?:\w+ )?(?:blocked|stuck|on hold|paused|waiting)\b|\b(?:until|once|before|when|after|without) (?:these|those|they|this|the questions?)\b.{0,20}\banswer|\bwithout (?:an |the |these |those )?answers?\b/i;
/** "Want me to push it?" holds the work up, unlike "Want me to add a test too?". */
const STEP = /^(?:(?:do|would) you (?:want|like) me to|want me to|shall i) (?:go ahead|proceed|start|begin|push|merge|send|deploy|publish|release|submit|delete|remove|implement|apply|run|book|order|buy|post|fix)\b(?!.*\b(?:too|also|as well|another|extra)\b)/i;
/** Asks without a question mark, or in a way none of the others know. */
const STATED = new RegExp([
  "\\b(?:i'm |am )?waiting for your\\b", "\\b(?:until|once) you (?:choose|decide|confirm|approve|answer|reply|tell me)\\b",
  "\\b(?:reply|say|answer)(?: with)? [\"'\u201c\u2018]?(?:go|yes|ok|okay|start|approved?|the word)\\b", "^(?:pick|choose) one(?=$|[.:,]| and i| or )",
  "^please (?:confirm|approve|choose|pick|decide|paste|provide|send me|reply|answer|tell me)\\b", "^please .*\\b(?:tell me|paste|let me know|reply)\\b",
  "\\byou(?:'ll)? (?:need|have) to (?:approve|sign in|log in|confirm|allow|choose|accept|enter|unlock)\\b.*\\b(?:before|so that|until|to continue)\\b",
].join("|"), "i");
const LOOKS = /^(?:(?:does|do) (?:this|that|these|it|they) (?:look|read) (?:right|ok|okay|good|well|correct|fine)|any preference|what \w+ (?:should|do you|would)|what do you think)\b/i;
/** The next words settle it: "Can I run two at once? Yes, ..." */
const SETTLED = /^(?:(?:yes|no|yep|nope|already done|not yet|done)(?=[,.!;:]|$)|i (?:went|chose|picked|used|decided|kept|took))\b/i;
/** "Here are the interview questions you asked for:" and a list. Not "Two questions before I go on:". */
const SOMEONE_ELSES = /^(?:here (?:are|is)|i(?:'ve)? (?:added|wrote|written|drafted|made|put)|the .{1,60} (?:has|have|asks?|shows?))\b.*:$/i;
const FOR_ANSWER = /\b(?:my|mine|i have|before|need|open|decid\w*|decisions?|answer|left|your)\b|\bfor you:$/i;
const LONG_REPLY = 1500, SECTIONS = 3;
/** Put to the user even in a report: about them, asking leave, or two things to pick from ("red or blue?"). */
const FOR_USER = /\b(?:you|your|yours)\b|\bi\b|\b(?:should|shall|may) we\b|\b(?:ok|okay|fine|all right) (?:to|if)\b|^(?!(?:do|does|did|can|could|will|would|is|are|was|were|has|have|how|what|why|which|when|where|who)\b).*\bor\b/i;
const labelOf = (line: string) => line.match(/^([^:?]{1,40}):\s+(.+)$/s);

/**
 * The lines of a long report that hold its own questions, not questions for the user. A repeated label proves nothing:
 * three questions in a row look the same. A report shows it by its build: in several sections the question comes first
 * and its result or method follows. When it is unclear, the user gets the card: one too many is better than one missed.
 */
function reportQuestions(all: string[], length: number): Set<number> {
  const own: { line: number; outcome: boolean }[] = [];
  const clean = all.map(l => l.replace(/^\s*(?:[-*+\u2022]\s+)?/, "").replace(/\*\*|__|`/g, "").replaceAll("\u2019", "'").trim());
  if (length < LONG_REPLY) return new Set();
  // Work that stands still makes every question one for the user.
  if (clean.some(l => !LABEL.test(labelOf(l)?.[1] ?? "") && (BLOCKED.test(l) || HELD_UP.test(l)))) return new Set();
  let block: { line: number; label: string; text: string }[] = [];
  const close = () => {
    const [first, ...rest] = block;
    block = [];
    if (!first || !rest.length || !OWN_LABEL.test(first.label) || !OPEN.test(first.text) || rest.some(r => PICK.test(r.label) || LABEL.test(r.label))) return;
    own.push({ line: first.line, outcome: rest.some(r => OUTCOME.test(r.label)) });
  };
  clean.forEach((text, line) => {
    if (/^(?:#.*)?$/.test(text)) return close();
    // A bold title can have a colon too.
    const label = /^\s*(?:\*\*|__)[^*_]+(?:\*\*|__)\s*$/.test(all[line]) ? null : labelOf(text);
    if (label) block.push({ line, label: label[1], text: label[2] });
  });
  close();
  return new Set(own.filter(o => o.outcome).length >= SECTIONS ? own.map(o => o.line) : []);
}
const SECRET_ASK = /\b(?:paste|enter|send|give|provide|share|type|reply with|tell me (?:the|your)|what(?:'s| is))\b[^.?!]{0,40}\b(?:token|password|passcode|passphrase|api[ -]?key|secret|private key|credentials?|(?:one-time|verification|2fa|login|pairing) code|pin)\b/i;

/**
 * What the session needs answered, taken from its final reply, or null. Only reports a question
 * put to the user: not one the reply answers itself, not an optional offer.
 */
export function askedInReply(reply: string): { text: string; secret: boolean } | null {
  const all = reply.replace(/(^|\n)\s*(```|~~~)[\s\S]*?(?:\n\s*\2|$)/g, "\n\n").split("\n");
  const reports = reportQuestions(all, reply.length);
  const kept = all.flatMap((line, i) => /^\s*(?:>|#|\|)/.test(line) ? [] : [i]);
  const raws = kept.map(i => all[i]);
  const headings = new Set(raws.flatMap((line, i) => /^\s*(?:\*\*|__)[^*_]+(?:\*\*|__)\s*$/.test(line) ? [i] : []));
  const lines = raws
    .map(line => line.replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/https?:\/\/\S+/g, "link")
      .replace(/^\s*(?:[-*+\u2022]|\d+[.)])\s+/, "")
      // Bold inside a paragraph is how a session points at its question.
      .replace(/(\*\*|__)([^*_]+\?)\1/g, "\u0001$2").replace(/\*\*|__|`/g, "").trim());
  const last = lines.findLastIndex(Boolean);
  // A question that stops the work opens the reply or closes it. Those in between are discussion.
  const blocks: number[] = [];
  let block = 0;
  lines.forEach((line, i) => { if (!line && lines[i - 1]) block++; blocks.push(block); });
  const closing = (blocks[last] ?? 0) - 1;
  const found: string[] = [];
  /** "I'm waiting for your answers" and "until you decide" say something only when no question is there to show. */
  const waitsFor: string[] = [];
  // Questions that belong to a letter, a form or a list Zeus was asked to write.
  const elsewhere = new Set<number>();
  lines.forEach((line, i) => {
    if (SOMEONE_ELSES.test(line) && !FOR_ANSWER.test(line)) {
      let n = i + 1;
      while (n < lines.length && !lines[n]) n++;
      for (; n < lines.length && /^\s*(?:[-*+\u2022]|\d+[.)])\s/.test(raws[n]); n++) elsewhere.add(n);
    }
    if (/^(?:hi|hello|dear)\b.{0,40},?$/i.test(line)) {
      const end = lines.findIndex((l, n) => n > i && /^(?:best|kind|warm|many thanks|regards|sincerely|yours|cheers|thanks|thank you)\b.{0,20},?$/i.test(l));
      for (let n = i; n < end; n++) elsewhere.add(n);
    }
  });
  lines.forEach((line, i) => {
    if (elsewhere.has(i)) return;
    // Quoted speech is somebody else's question.
    const parts = line.replace(/["\u201c][^"\u201d]*\?["\u201d]/g, "that")
      .match(/[^.!?]+(?:[.!?]+(?=\s|$|[)"'\u201d])|[.!?](?=\S)[^.!?]*)*[.!?]*/g)?.map(s => s.trim()).filter(Boolean) ?? [];
    const placed = blocks[i] === blocks[lines.findIndex(Boolean)] || blocks[i] >= closing;
    parts.forEach((part, j) => {
      const raw = part.replaceAll("\u0001", "");
      const lead = labelOf(raw);
      const s = (lead ? lead[2] : raw).replace(/^[("'\u201c*_\s]+/, "");
      if (lead !== null && reports.has(kept[i]) && !FOR_USER.test(s) && !BLOCKED.test(s)) return;
      const blocked = BLOCKED.test((parts[j - 1] ?? "") + " " + raw) || (lead !== null && LABEL.test(lead[1]));
      const next = parts[j + 1]?.replaceAll("\u0001", "");
      if (!blocked && next && SETTLED.test(next)) return;
      if (lead && /\b(?:asks?|says?|reads?)$/i.test(lead[1])) return;
      // On a line of its own, asking leave: for the user wherever it stands.
      const leave = parts.length === 1 && !lines[i - 1] && !/^\s*(?:[-*+\u2022]|\d+[.)])\s/.test(raws[i]) && /^(?:(?:should|shall|may) i|do you want|would you prefer)\b/i.test(raw)
        && !SETTLED.test(lines.slice(i + 1).find(Boolean) ?? "");
      if (!placed && !blocked && !leave && (raw === part || headings.has(i))) return;
      if (/\?[)"'*_\u201d]*$/.test(raw)) {
        if (blocked) return void found.push(s);
        const answered = next !== undefined && !next.endsWith("?") && !/^(?:if|or|and|otherwise|either|i |i'|my|it)\b/i.test(next);
        if (headings.has(i) && i < last && !leave) return;
        if (LOOKS.test(s)) return void found.push(s);
        if (OFFER.test(s) && !STEP.test(s) && !/\bgo ahead\b/i.test(s)) return;
        if (EXPLAINER.test(s) && (answered || i < last || !DIRECT.test(s))) return;
        if (CHOICE.test(s) || DIRECT.test(s) || OFFER.test(s) || INSTRUCTION.test(s)) found.push(s);
      } else if (/^decisions? (?:for you|needed)\b.*:$/i.test(raw)) {
        found.push([raw, ...lines.slice(i + 1).filter(Boolean).slice(0, 4)].join(" ").replaceAll("\u0001", ""));
      } else if (STATED.test(raw)) {
        (/waiting for your|\b(?:until|once) you\b/i.test(raw) ? waitsFor : found).push(raw);
      } else if (INSTRUCTION.test(s) && (!TRADE.test(s) || /\b(?:which|whether|once|when)\b/i.test(s))) {
        found.push(s.endsWith(":") ? [s, ...lines.slice(i + 1).filter(Boolean).slice(0, 4)].join(" ").replaceAll("\u0001", "") : s);
      }
    });
  });
  if (!found.length) found.push(...waitsFor);
  if (!found.length) return null;
  const text = [...new Set(found)].slice(-4).join(" ").replace(/\s+/g, " ").slice(0, 700);
  return { text: redactSecrets(text), secret: found.some(s => SECRET_ASK.test(s)) };
}
