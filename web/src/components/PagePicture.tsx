import { Globe2 } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { DocumentSummary } from "../../../server/src/types";

/** Zeus's colours now, light or dark. Read from the page, where theme.ts keeps it. */
const useDark = () => useSyncExternalStore((told) => {
  const watch = new MutationObserver(told);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => watch.disconnect();
}, () => document.documentElement.dataset.theme === "dark");

/** The picture of a web page on its card. Without one, or until it is there, a plain sign of the same size. */
export function PagePicture({ artifact }: { artifact: DocumentSummary }) {
  const dark = useDark();
  const src = artifact.picture && `/api/artifacts/${encodeURIComponent(artifact.id)}/picture/${artifact.picture}${dark ? "?dark" : ""}`;
  const [bad, setBad] = useState<string>();
  return (
    <div className="page-picture" aria-hidden="true">
      <Globe2 size={22} />
      {src && bad !== src && <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBad(src)} />}
    </div>
  );
}
