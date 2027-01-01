/** Names for what is made in Make when the user typed none. Used by the server and the page. */

const MAX = 60;
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();
/** Words a name should not stop at. */
const DANGLING = /\s+(?:a|an|the|and|or|but|of|for|to|in|on|at|by|with|from|that|which|is|are|my|our|your|i|it|as|so)$/i;

/** The start of `text`, cut between words. Empty when there is no such place, as in a long link. */
function shortened(text: string): string {
  const all = squeeze(text);
  if (all.length <= MAX) return all.replace(/[\s,;:.]+$/, "");
  // A space right after the limit means the last word is whole.
  const at = all.lastIndexOf(" ", MAX);
  let cut = at > 0 ? all.slice(0, at) : "";
  for (let before = ""; before !== cut;) { before = cut; cut = cut.replace(/[\s,;:.!?\-–—("'“‘]+$/, "").replace(DANGLING, ""); }
  // One word of a long request says nothing.
  return cut.includes(" ") ? cut : "";
}

/** A clean name out of the request itself, for when Zeus gave none. */
export function nameFromRequest(request: string): string {
  const name = shortened(request);
  return name ? name[0].toUpperCase() + name.slice(1) : "Untitled";
}

const PLACEHOLDER = /^(?:untitled(?: [a-z]+)?|(?:short |descriptive )*(?:title|name)|artifact|document|doc|brief|plan|digest|dashboard|html|web ?page|page|[^\p{L}\p{N}]*)$/iu;

/** Writing without spaces between words, where every end can be a word's end. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/** The name Zeus gave, tidied, or null when it is no name: missing, a placeholder, or the request over again. */
export function usableName(given: string | undefined, request: string): string | null {
  let name = squeeze(given ?? "").replace(/^#+\s+/, "");
  // Quotes or stars around the whole name, never those inside it.
  for (const wrap of [/^\*\*([^*]+)\*\*$/, /^\*([^*]+)\*$/, /^`([^`]+)`$/, /^"([^"]+)"$/, /^'([^']+)'$/, /^“([^“”]+)”$/, /^‘([^‘’]+)’$/]) name = name.replace(wrap, "$1").trim();
  if (PLACEHOLDER.test(name)) return null;
  const asked = squeeze(request).toLowerCase(), start = name.toLowerCase().replace(/(?:…|\.{3})$/, "");
  // Its own start is a name only when it is short and ends with a whole word.
  if (asked.startsWith(start) && (name.split(" ").length > 7 || (/^[\p{L}\p{N}]/u.test(asked.slice(start.length)) && !UNSPACED.test(start.slice(-1))))) return null;
  return shortened(name) || null;
}
