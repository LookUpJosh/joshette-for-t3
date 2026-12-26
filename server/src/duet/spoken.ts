const TAG = "a|abbr|article|aside|audio|b|blockquote|body|br|button|center|code|dd|del|details|div|dl|dt|em|figure|font|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|li|main|mark|nav|ol|p|pre|q|s|script|section|small|span|strong|style|sub|summary|sup|svg|table|tbody|td|th|thead|title|tr|u|ul|video";
/** A real HTML tag, and not the middle of "a<b and c>d". */
const HTML = new RegExp(`<!--[\\s\\S]*?-->|<!doctype[^>]*>|</?(?:${TAG})(?:\\s+[\\w:-]+\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))*\\s*/?>`, "gi");

/** Code within a sentence is said, without its brackets. */
const code = (inner: string): string => {
  if (/^\s*(?:->|=>)\s*$/.test(inner)) return "arrow";
  return inner.replace(/<!--|-->|<\/?([\w-]+)[^<>]*>/g, " $1 ").replace(/^ (.*) $/, "$1");
};

/** What signs mean, before the rest of their kind is taken for markup. */
function signs(text: string): string {
  return text
    .replace(/(\S)[ \t]*(?:->|→|=>)[ \t]*(?=[^\s>])/g, "$1 to ")
    // A placeholder like <name>, and a type like Array<string>.
    .replace(/(^|[\s("'])<([a-z][\w-]*(?: [\w-]+){0,2})>(?=$|[\s.,;:!?)"'])/gim, "$1$2")
    .replace(/(\w)<([\w[\], ]+)>(?!\s*\w)/g, "$1 of $2")
    // The same with more of the sentence after it: "Array<string> is the type". Not "a<b and c> d", which compares.
    .replace(/\b([a-z_]\w+)<([a-z_][\w[\]]*(?:(?:, ?| of )[a-z_][\w[\]]*)*)>(?=\s)/gi, "$1 of $2")
    // A heart, and not "keep it <3".
    .replace(/\b(I|we|they) <3(?= \p{L})/giu, "$1 love")
    .replace(/((?:\b(?:[Tt]hanks|[Tt]hank you|[Cc]heers|[Ww]elcome|[Ll]ove(?: \w+)?|you|[Bb]ye|[Nn]ight)|[!.]))[ \t]*<3(?=$|[\s.,;:!?)])(?![ \t]+[\p{Ll}\p{N}])/gmu, "$1")
    // The way through a menu: Settings > Rules.
    .replace(/([\p{L}\p{N})*_"”])[ \t]+>[ \t]+(?=[*_"“]*\p{Lu})/gu, "$1, ")
    .replace(/([^\s<>])[ \t]*(<=|>=|≤|≥|<(?!-\D)|>)[ \t]*(?=[^\s<>=])/g, (_all, before: string, sign: string) =>
      `${before} ${{ "<=": "at most", "≤": "at most", ">=": "at least", "≥": "at least", "<": "less than", ">": "more than" }[sign]} `)
    .replace(/(\d)[ \t]+[*×][ \t]+(?=\d)/g, "$1 times ");
}

/** The words of a text, without Markdown, code blocks, addresses and long paths. Lines are kept. */
function wordsOf(raw: string): string {
  let text = raw;

  // Replace fenced code blocks with a brief natural cue
  text = text.replace(/(?<![`~])(`{3,}|~{3,})(?![`~])[\s\S]*?\1[`~]*/g, " I included the code in the chat. ");

  // Images and links: keep the label only. The url may hold balanced parentheses or a title.
  text = text.replace(/!\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "$1");
  text = text.replace(/\[([^\]]*)\]\(\s*(?:<[^>]*>|(?:[^()\s]|\([^()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, "$1");
  text = text.replace(/<((?:[a-z][a-z0-9+.-]*:\/\/|mailto:)[^>\s]*)>/gi, "");

  // Strip bare URLs of any scheme (https, t3://, file://, ...), and the tail of a link cut in half by a chunk split
  text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/(?:->|[^\s)\]>])*\)?/gi, "");
  text = text.replace(/\]\([^)\s]*\)?/g, "");
  text = text.replace(/\bwww\.(?:->|[^\s)\]>])+/gi, "");

  // An address for mail in angle brackets is said as it is.
  text = text.replace(/(\w?)<([^\s<>@]+@[^\s<>@]+\.[a-z]{2,})>/gi, (_all, before: string, address: string) => `${before && before + " "}${address}`);

  text = text.replace(/`([^`]+)`/g, (_all, inner: string) => code(inner));
  text = signs(text.replace(HTML, " "));

  // Shorten Windows / POSIX absolute file paths to just the filename
  text = text.replace(/[A-Za-z]:\\(?:[^\s\\]+\\)+([^\s\\]+)/g, "$1");
  text = text.replace(/(?:\/[A-Za-z0-9._-]+){3,}\/([A-Za-z0-9._-]+)/g, "$1");

  // Remove markdown headings, bold/italic markers, blockquotes, horizontal rules, tables
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^\s*[-*•]\s+\[x\]\s+/gim, "Done: ").replace(/^\s*[-*•]\s+\[ \]\s+/gm, "");
  text = text.replace(/^\s*[-*•]\s+/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, " ");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/(^|\s)_([^_]+)_(\s|$)/g, "$1$2$3");
  text = text.replace(/~~([^~]+)~~/g, "$1");
  text = text.replace(/[\[\]{}<>]/g, " ").replace(/\\([*_`#\[\]()])/g, "$1");

  // Remove most decorative emojis so TTS doesn't pause awkwardly
  return text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "");
}

/** One line of words, with smooth pauses where paragraphs ended. */
export function spokenWords(raw: string): string {
  return wordsOf(raw ?? "")
    .replace(/([.!?:;])[ \t]*(?:\r?\n[ \t]*){2,}/g, "$1 ")
    .replace(/(?:\r?\n[ \t]*){2,}/g, ". ")
    .replace(/\s+/g, " ").trim()
    .replace(/\.{2,}/g, ".")
    .replace(/\.\s*\./g, ".");
}

/**
 * Strip markdown formatting, code fences, URLs, and file paths so spoken
 * replies sound like natural human speech instead of punctuation soup.
 */
export function prepareTextForSpeech(raw: string): string {
  const text = spokenWords(raw).slice(0, 2400).trim();
  // Punctuation alone makes the voice return empty audio, which used to fail the whole reply.
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}
