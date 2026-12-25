/** The words of `query` picked out of `text`, where a word starts with one of them. */
export function markWords(text: string, query: string): Array<{ text: string; hit: boolean }> {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [], parts: Array<{ text: string; hit: boolean }> = [];
  const add = (piece: string, hit: boolean) => {
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += piece; else parts.push({ text: piece, hit });
  };
  for (const piece of text.match(/[\p{L}\p{N}]+|[^\p{L}\p{N}]+/gu) ?? []) {
    const low = piece.toLowerCase(), term = terms.filter((t) => low.startsWith(t)).sort((a, b) => b.length - a.length)[0];
    if (!term) { add(piece, false); continue; }
    add(piece.slice(0, term.length), true);
    if (piece.length > term.length) add(piece.slice(term.length), false);
  }
  return parts;
}

/** "3:42 PM" today, "Yesterday", "Monday" within a week, then the date. */
export function whenSaid(iso: string, now = new Date()): string {
  const at = new Date(iso), day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  if (days < 7) return at.toLocaleDateString(undefined, { weekday: "long" });
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
