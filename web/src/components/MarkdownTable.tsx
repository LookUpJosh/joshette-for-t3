import React, { useCallback, useEffect, useRef, useState } from "react";
import type { Components } from "react-markdown";
import { ComingPicture, Picture } from "./Picture";

/** Which edges of a sideways-scrolling box still have something hidden behind them. */
export function hiddenEdges(scrollLeft: number, width: number, scrollWidth: number): { left: boolean; right: boolean } {
  return { left: scrollLeft > 1, right: scrollLeft + width < scrollWidth - 1 };
}

/**
 * A table in a reply. Its columns take the room their words need and only the table slides sideways inside the
 * bubble. A soft fade marks each edge that has more behind it (iOS shows no scrollbar), and goes at that end.
 * The look is in mdTable.css.
 */
export const ScrollTable: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const box = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const next = hiddenEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
    setEdges((was) => (was.left === next.left && was.right === next.right ? was : next));
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => observer?.disconnect();
  }, [measure]);
  // Rows that arrive while a reply streams change the table without resizing the box around it.
  useEffect(measure);

  const scrolls = edges.left || edges.right;
  return (
    <div className="duet-table" data-more-left={edges.left || undefined} data-more-right={edges.right || undefined}>
      <div
        ref={box}
        className="duet-table-scroll"
        onScroll={measure}
        // Only a table that really slides is a stop for the keyboard.
        tabIndex={scrolls ? 0 : undefined}
        role={scrolls ? "region" : undefined}
        aria-label={scrolls ? "Table. Scrolls sideways." : undefined}
      >
        <table>{children}</table>
      </div>
    </div>
  );
};

type CellProps = React.ComponentPropsWithoutRef<"td"> & { node?: unknown };
const cell = (Tag: "th" | "td") => ({ node: _node, children, style, colSpan, rowSpan }: CellProps) => (
  <Tag style={style} colSpan={colSpan} rowSpan={rowSpan}><div className="duet-cell">{children}</div></Tag>
);

/** Pass to ReactMarkdown wherever replies and documents are shown. */
export const tableComponents: Components = { table: ScrollTable, th: cell("th"), td: cell("td"), img: Picture };
/** The same for a reply that is still being written. */
export const liveComponents: Components = { ...tableComponents, img: ComingPicture };
