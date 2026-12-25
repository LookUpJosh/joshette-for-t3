import { onlyShortAnswers, type Phrase } from "./turnPause";

const CONTINUATION_WORDS = new Set([
  "and",
  "but",
  "so",
  "or",
  "nor",
  "yet",
  "like",
  "because",
  "cause",
  "since",
  "unless",
  "although",
  "though",
  "to",
  "with",
  "for",
  "of",
  "in",
  "on",
  "at",
  "by",
  "the",
  "a",
  "an",
  "that",
  "which",
  "who",
  "whom",
  "whose",
  "what",
  "why",
  "how",
  "when",
  "where",
  "while",
  "if",
  "then",
  "than",
  "as",
  "into",
  "onto",
  "from",
  "about",
  "over",
  "under",
  "through",
  "between",
  "after",
  "before",
  "without",
  "still",
  "just",
  "also",
  "even",
  "only",
  "already",
  "really",
  "very",
  "maybe",
  "probably",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "can",
  "may",
  "might",
  "must",
  "not",
  "it's",
  "there's",
  "that's",
  "what's",
  "who's",
  "here's",
  "i'm",
  "you're",
  "we're",
  "they're",
  "don't",
  "doesn't",
  "didn't",
  "won't",
  "can't",
  "my",
  "your",
  "our",
  "their",
  "his",
  "her",
  "its",
  "this",
  "these",
  "those",
  "some",
  "any",
  "every",
  "each",
  "more",
  "most",
  "um",
  "uh",
  "umm",
  "uhh",
  "hmm",
  "er",
  "well",
  "actually",
  "basically",
  "sort",
  "kind",
]);

const STANDALONE_SHORT_UTTERANCES = new Set([
  "hi",
  "hey",
  "hello",
  "yo",
  "yes",
  "yeah",
  "yep",
  "yup",
  "no",
  "nope",
  "nah",
  "stop",
  "cancel",
  "wait",
  "hold on",
  "thanks",
  "thank you",
  "thx",
  "okay",
  "ok",
  "got it",
  "sounds good",
  "cool",
  "great",
  "awesome",
  "perfect",
  "nice",
  "bye",
  "goodbye",
  "see ya",
  "never mind",
  "nevermind",
  "continue",
  "go ahead",
  "keep going",
  "repeat that",
  "say again",
  "hey zeus",
  "hi zeus",
  "hello zeus",
  "zeus",
  "morning",
  "good morning",
]);

/** Words that end a sentence as easily as they carry it on. A full stop or a question mark after them settles it. */
const EITHER = new Set(["on", "in", "about", "over", "under", "through", "before", "after", "without", "for", "with", "to", "of", "from", "at", "like", "have", "do", "does", "did", "is", "are",
  "was", "were", "can", "will", "would", "could", "should", "that", "this", "these", "those", "who", "what", "why", "how", "when", "where", "while", "then", "so", "though", "still", "already",
  "just", "also", "really", "maybe", "probably", "not", "be", "it", "more"]);
/** "turn the alerts back on" is complete; "turn on" is not yet. */
const PHRASAL = /\b(?:turn|switch|put|log|sign|keep|leave|carry|move|plug|check)\w*\s+(?:\S+\s+)+(?:on|in|over|about)$/;
/** Three words that begin like this are usually the start of something longer. */
const OPENERS = new Set(["i", "i'm", "i'd", "i'll", "i've", "we", "you", "he", "she", "they", "it", "it's", "can", "could", "would", "will", "should", "do", "does", "did", "is", "are", "was", "what",
  "what's", "who", "where", "when", "why", "how", "which", "if", "so", "and", "but", "or", "because", "let's", "maybe", "well", "um", "uh", "okay", "ok", "also", "the", "a", "my", "there", "there's"]);

/** Whether the user seems to be in the middle of a sentence. Waiting too long is a delay; sending too early cuts them off. */
function isLikelyIncompleteUtterance(transcript: string): boolean {
  const trimmed = transcript.trim().toLowerCase();
  if (!trimmed) return false;
  if (/(?:[,;:…]|\.\.\.)$/.test(trimmed)) return true;

  const ended = /[.?!]$/.test(trimmed);
  const words = trimmed.replace(/[.?!,;:]+(?=\s|$)/g, "").split(/\s+/).filter(Boolean);
  const last = words.at(-1) ?? "";
  if (CONTINUATION_WORDS.has(last)) {
    if (!EITHER.has(last)) return true;
    if (words.length >= 3 && (ended || PHRASAL.test(words.join(" ")))) return false;
    return true;
  }
  if (words.length > 3) return false;
  if (onlyShortAnswers(words.join(" "), STANDALONE_SHORT_UTTERANCES)) return false;
  if (words.length === 3) return !ended && OPENERS.has(words[0]);
  // One or two words: only a clear question is complete.
  return !(words.length === 2 && /\?$/.test(trimmed));
}

export function phraseKind(transcript: string): Phrase {
  const trimmed = transcript.trim();
  if (!trimmed) return "empty";
  if (STANDALONE_SHORT_UTTERANCES.has(trimmed.replace(/[.?!,;:]+$/g, "").trim().toLowerCase())) return "standalone";
  return isLikelyIncompleteUtterance(trimmed) ? "unfinished" : "finished";
}
