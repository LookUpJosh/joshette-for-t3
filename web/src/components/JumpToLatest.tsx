import type { CSSProperties, RefObject } from "react";
import { ArrowDown } from "lucide-react";

const fadeMs = 200;
/** Arrow (40px) plus the gap below it (8px): how far the cloud rises above the composer. */
const rise = 48;

/**
 * Arrow and the cloud behind it. Render as the first child of the positioned composer
 * container. Both stay mounted and overlay the timeline, so they fade the same way in
 * each direction, reverse mid-fade, and never resize the composer or its gradient.
 */
export function JumpToLatest({ visible, scrollRef, padTop, solid, maxWidth, cloud = true }: {
  visible: boolean;
  scrollRef: RefObject<HTMLElement | null>;
  /** The container's top padding in px. */
  padTop: number;
  /** Where the container's own gradient stops being opaque. */
  solid: string;
  maxWidth: string;
  /** Off where the container already fades the text itself. */
  cloud?: boolean;
}) {
  // Visibility only flips once a fade-out ends, and immediately on fade-in.
  const fade: CSSProperties = {
    opacity: visible ? 1 : 0,
    visibility: visible ? "visible" : "hidden",
    transition: `opacity ${fadeMs}ms ease-out, visibility 0s linear ${visible ? 0 : fadeMs}ms, scale 150ms ease-out`,
  };
  return (
    <>
      {cloud && <div
        data-jump-cloud
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0"
        style={{ ...fade, top: -rise, background: `linear-gradient(to top, var(--bg-canvas) ${solid}, transparent 100%)` }}
      />}
      <div className="pointer-events-none absolute inset-x-0 px-4 sm:px-6" style={{ top: padTop - rise }} aria-hidden={!visible}>
        <div className={`mx-auto flex justify-end ${maxWidth}`}>
          {/* The fade is on the glass itself: a translucent parent would switch its blur off until opacity reached 1. */}
          <button
            type="button"
            disabled={!visible}
            onClick={() => {
              const el = scrollRef.current;
              if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            }}
            className="duet-glass flex h-10 w-10 items-center justify-center rounded-full active:scale-95"
            style={{ ...fade, color: "var(--text-primary)", pointerEvents: visible ? "auto" : "none" }}
            title="Jump to latest"
            aria-label="Scroll to latest"
          >
            <ArrowDown className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>
      </div>
    </>
  );
}
