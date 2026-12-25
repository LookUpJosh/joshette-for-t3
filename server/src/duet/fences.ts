/**
 * Zeus's own blocks in a reply (```duet-loop and the like). The model does not always close or open them neatly, and a
 * document can hold code blocks of its own, so the end of a block is found by counting fences, not by the next ```.
 */
const OPEN = /^[ \t]*(`{3,}|~{3,})[ \t]*(?:json[ \t]+)?duet-([a-z]+)\b[ \t]*(.*)$/i;
const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/;

/** The line that closes a block opened with `mark` just before `from`, or -1. Only a document (`nests`) can hold fences. */
function closingLine(lines: string[], from: number, mark: string, nests: boolean): number {
  const bare: number[] = [];
  let inner: string | null = null;
  for (let i = from; i < lines.length; i++) {
    if (OPEN.test(lines[i]) && (!nests || inner === null)) break;
    const m = FENCE.exec(lines[i]);
    if (!m) continue;
    const [, fence, info] = m;
    if (inner !== null) {
      if (!info && fence[0] === inner[0] && fence.length >= inner.length) inner = null;
    } else if (info) {
      // After the block's own end, code in the chat text is not part of it.
      if (nests) inner = fence;
    } else if (fence[0] === mark[0] && fence.length >= mark.length) {
      if (!nests) return i;
      bare.push(i);
    }
  }
  // Code in the chat text after the block looks like an opening: words or a blank line before it, code right after.
  const opens = (i: number) => /^\s*$|:\s*$/.test(lines[i - 1]) && Boolean(lines[i + 1]?.trim());
  for (let k = 0; k + 1 < bare.length; k += 2) if (bare[k] > from && !opens(bare[k]) && opens(bare[k + 1])) return bare[k];
  // Fences without a language come in pairs inside a document, so an odd number of them ends with the block's own.
  return bare.length === 0 ? -1 : bare.length % 2 ? bare.at(-1)! : bare[0];
}

/** Replaces every `kind` block by what `use` returns for its text. */
export function replaceBlocks(text: string, kind: string, use: (inner: string) => string): string {
  if (!text.toLowerCase().includes(`duet-${kind}`)) return text;
  const lines = text.split(/\r?\n/), out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = OPEN.exec(lines[i]);
    if (!m || m[2].toLowerCase() !== kind) {
      out.push(lines[i]);
      continue;
    }
    const [, mark, , rest] = m, oneLine = rest.endsWith(mark) && rest.length > mark.length;
    if (oneLine) {
      out.push(use(rest.slice(0, -mark.length).trim()));
      continue;
    }
    let end = closingLine(lines, i + 1, mark, kind === "artifact"), next = end + 1;
    if (end < 0) {
      // Never closed: it runs to the next block. One of JSON ends where its brackets do, and the words after it are kept.
      end = lines.findIndex((l, n) => n > i && OPEN.test(l));
      if (end < 0) end = lines.length;
      if (kind !== "artifact") {
        for (let n = i + 1; n <= end; n++) {
          try { JSON.parse([rest, ...lines.slice(i + 1, n)].join("\n")); end = n; break; } catch { /* not all of it yet */ }
        }
      }
      next = end;
    }
    out.push(use([...(rest ? [rest] : []), ...lines.slice(i + 1, end)].join("\n")));
    i = next - 1;
  }
  return out.join("\n");
}
