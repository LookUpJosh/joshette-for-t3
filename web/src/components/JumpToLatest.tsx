import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowDown } from "lucide-react";
import { KEEP_CLEAR, coversAny } from "../keepClear";

const fadeMs = 200;
/** Arrow (40px) plus the gap below it (8px): how far the cloud rises above the composer. */
const rise = 48;

/**
 * Arrow and the cloud behind it. Render as the first child of the positioned composer
 * container. Both stay mounted and overlay the timeline, so they fade the same way in
 * each direction, reverse mid-fade, and never resize the composer or its gradient.
 */
export function JumpToLatest({ visible, onJump, padTop, solid, maxWidth, cloud = true }: {
  visible: boolean;
  onJump: () => void;
  /** The container's top padding in px. */
  padTop: number;
  /** Where the container's own gradient stops being opaque. */
  solid: string;
  maxWidth: string;
  /** Off where the container already fades the text itself. */
  cloud?: boolean;
}) {
  // The arrow steps aside while it would lie over an answer to a question: a tap meant for the answer must not scroll instead.
  const arrow = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!visible) { setOver(false); return; }
    let frame = 0;
    const look = () => {
      frame = 0;
      const el = arrow.current;
      if (!el) return;
      setOver(coversAny(el.getBoundingClientRect(), [...document.querySelectorAll(KEEP_CLEAR)].map((o) => o.getBoundingClientRect())));
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(look); };
    look();
    window.addEventListener("scroll", soon, true);
    window.addEventListener("resize", soon);
    return () => { if (frame) cancelAnimationFrame(frame); window.removeEventListener("scroll", soon, true); window.removeEventListener("resize", soon); };
  }, [visible]);
  const shown = visible;
  visible = visible && !over;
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
            ref={arrow}
            type="button"
            data-jump-aside={shown && over ? "" : undefined}
            disabled={!visible}
            onClick={onJump}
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
