const DETAIL_OPEN = "```duet-detail";
const REPLY_BLOCK = /```duet-reply\s*\r?\n([\s\S]*?)```/g;

/** Text before the written detail. Everything after it is for reading, not for speech. */
export function beforeDetail(text: string): string {
  const at = text.indexOf(DETAIL_OPEN);
  return at < 0 ? text : text.slice(0, at);
}

/**
 * Pull the written detail and suggested replies out of a finished reply. Run this after the other
 * blocks are removed: detail may contain its own code fences, so it runs to the end of the text.
 */
export function takeReplyBlocks(raw: string): { text: string; detail?: string; suggestions?: string[] } {
  const suggestions: string[] = [];
  const text = raw.replace(REPLY_BLOCK, (_full, inner: string) => {
    try {
      const { replies } = JSON.parse(inner.trim()) as { replies?: unknown };
      if (Array.isArray(replies)) {
        for (const r of replies) {
          if (typeof r === "string" && r.trim() && r.trim().length <= 60) suggestions.push(r.trim());
        }
      }
    } catch {
      // A malformed suggestion is dropped, not shown.
    }
    return "";
  });
  const spoken = beforeDetail(text).trim();
  const detail = text.length > beforeDetail(text).length
    ? text.slice(beforeDetail(text).length + DETAIL_OPEN.length).trim().replace(/\s*```$/, "").trim()
    : "";
  return {
    text: spoken || (detail ? "The details are in our chat." : ""),
    ...(detail ? { detail } : {}),
    ...(suggestions.length ? { suggestions: suggestions.slice(0, 2) } : {}),
  };
}
