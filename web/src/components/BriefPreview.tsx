import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { DocumentSummary } from "../../../server/src/types";
import { useDocument } from "../documentText";

/** A page in small: its title and first lines. For briefs, and in Make for the other documents. */
export function BriefPreview({ artifact, compact = false }: { artifact: DocumentSummary; compact?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = frame.current;
    if (visible || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  const { doc } = useDocument(visible ? artifact : null);
  const clean = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const title = clean(artifact.title);
  const lines = (doc?.content || artifact.summary || "")
    .slice(0, 1200)
    .split(/\r?\n/)
    .map((line) => line
      .replace(/^(?:#{1,6}\s+|>\s*|[-*]\s+)/, "")
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/[*_`]/g, "")
      .trim())
    .filter((line) => {
      const key = clean(line);
      return key && key !== "morning brief" && key !== "evening summary" &&
        key !== title && !(key.length > 16 && (title.startsWith(key) || key.startsWith(title + " ")));
    })
    .slice(0, 3);

  return (
    <div ref={frame} className={`make-brief-preview${compact ? " make-brief-preview-compact" : ""}`}>
      <FileText className="make-brief-icon" size={15} aria-hidden="true" />
      <div className="make-brief-title">{artifact.title}</div>
      {lines.length > 0 && (
        <div className="make-brief-excerpt">
          {lines.join(" ")}
        </div>
      )}
    </div>
  );
}
