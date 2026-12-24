import React, { useId } from "react";

/** One side of the line: a thin, pale wave that repeats to fill the room. Decoration only. */
const Wave: React.FC = () => {
  const id = useId();
  return (
    <svg className="h-2 min-w-0 flex-1" width="100%" height="8" aria-hidden="true" focusable="false" style={{ color: "var(--accent)", opacity: 0.38 }}>
      <defs>
        <pattern id={id} width="14" height="8" patternUnits="userSpaceOnUse">
          <path d="M0 4 Q3.5 0.4 7 4 T14 4" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
        </pattern>
      </defs>
      <rect width="100%" height="8" fill={`url(#${id})`} />
    </svg>
  );
};

/**
 * Where the reader left off. Screen readers get "New messages" and skip the waves.
 */
export const NewLine: React.FC = () => (
  <div data-new-line className="flex select-none items-center gap-4 py-6">
    <Wave />
    <span className="sr-only">New messages</span>
    <span aria-hidden="true" className="shrink-0 text-[11.5px] font-bold tracking-wide" style={{ color: "var(--accent)" }}>New</span>
    <Wave />
  </div>
);
