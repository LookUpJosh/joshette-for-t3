import { useCallback, useEffect, useState } from "react";

/** Copies, and says for a moment whether that worked. */
export function useCopy(): [string, (text: string) => Promise<void>] {
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(""), 2500);
    return () => window.clearTimeout(timer);
  }, [said]);
  return [said, useCallback(async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid("Copied");
    } catch {
      setSaid("Not copied. Select the text and copy it by hand.");
    }
  }, [])];
}
