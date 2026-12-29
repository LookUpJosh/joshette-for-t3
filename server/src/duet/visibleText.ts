/**
 * Characters that a screen leaves out, that look like a plain space, or that change the order of the ones around them.
 * In a command to approve they could make it read as something else, so each is written out.
 */
const HIDDEN = /[^\P{C}\n\t]|[\u2028\u2029\u034F\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]|[\uFE00-\uFE0E]|[\u{E0100}-\u{E01EF}]|[^\P{Zs} ]|(?<!\p{Extended_Pictographic})\uFE0F/gu;

export function showHidden(text: string): { text: string; hidden: number } {
  let hidden = 0;
  const shown = text.replace(/\r\n/g, "\n").replace(HIDDEN, (c) => {
    hidden++;
    return `⟦U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`;
  });
  return { text: shown, hidden };
}
