import React, { useLayoutEffect, useId, useRef } from "react";
import { blobPath, EmblemMoves, emblemShine, emblemTransform, EMBLEM_MOOD, poseTransform, REST, zigzagPath, type EmblemState } from "../emblemMotion";

/** The motion is slow, so 30 drawings a second look the same as 60 and cost half. */
const FRAME_MS = 1000 / 30;

/**
 * The Zeus mark: an uneven Plum Crazy blob (#A665E2 -> #6B2CA6) crossed by a resistor zigzag, always
 * gently moving, with a blink, tilt, tug or heartbeat now and then while idle. It holds still under Reduce Motion, in the background and off screen. Paths are
 * written directly, so a frame never re-renders React.
 */
export const DuetEmblem: React.FC<{
  size?: number;
  className?: string;
  state?: EmblemState;
  moves?: EmblemMoves | null;
}> = ({ size = 32, className = "", state = "idle", moves: headerMoves }) => {
  // An explicit null pauses the header. Other marks keep their own original rotation.
  const [localMoves] = React.useState(() => headerMoves === undefined ? new EmblemMoves(Math.random, "other") : null);
  const moves = headerMoves === undefined ? localMoves : headerMoves;
  const gradId = useId();
  const svg = useRef<SVGSVGElement>(null);
  const all = useRef<SVGGElement>(null);
  const blob = useRef<SVGPathElement>(null);
  const shine = useRef<SVGPathElement>(null);
  const line = useRef<SVGPathElement>(null);
  const motion = useRef({ time: 0, mood: { ...EMBLEM_MOOD[state] } });

  useLayoutEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let onScreen = true;
    let frame = 0;
    let last = 0;
    const { mood } = motion.current;
    let t = motion.current.time;
    let disposed = false;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - last < FRAME_MS - 2) return;
      // After a pause it carries on from where it stopped.
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      // A new state eases in over about a second.
      const target = EMBLEM_MOOD[state];
      const ease = 1 - Math.exp(-dt * 3);
      for (const k of ["pace", "peaks", "breath"] as const) mood[k] += (target[k] - mood[k]) * ease;
      t += dt * mood.pace;
      const pose = moves?.step(dt, state === "idle") ?? REST;
      paint(pose);
    };
    const paint = (pose = REST) => {
      const d = blobPath(t, mood.breath, pose.pull);
      all.current?.setAttribute("transform", pose === REST ? emblemTransform(t) : `${poseTransform(pose)} ${emblemTransform(t)}`);
      blob.current?.setAttribute("d", d);
      shine.current?.setAttribute("d", d);
      shine.current?.setAttribute("opacity", emblemShine(t));
      line.current?.setAttribute("d", zigzagPath(t, mood.peaks, pose));
    };
    const update = () => {
      if (disposed) return;
      cancelAnimationFrame(frame);
      // The first observation of a visible icon is not an interruption.
      // The sidebar and unlock marks simply pause and resume as before.
      if (localMoves) {
        if (onScreen && !document.hidden && !reduce.matches) frame = requestAnimationFrame(draw);
        return;
      }
      if (!onScreen || document.hidden || reduce.matches) moves?.step(0, false);
      if (reduce.matches) {
        all.current?.removeAttribute("transform");
        const d = blobPath(0, 0);
        blob.current?.setAttribute("d", d);
        shine.current?.setAttribute("d", d);
        shine.current?.setAttribute("opacity", emblemShine(0));
        line.current?.setAttribute("d", zigzagPath(0, 0));
        return;
      }
      paint();
      if (onScreen && !document.hidden) frame = requestAnimationFrame(draw);
    };
    const seen = new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; update(); });
    seen.observe(svg.current!);
    document.addEventListener("visibilitychange", update);
    reduce.addEventListener("change", update);
    update();
    return () => {
      disposed = true;
      motion.current.time = t;
      cancelAnimationFrame(frame);
      moves?.step(0, false);
      seen.disconnect();
      document.removeEventListener("visibilitychange", update);
      reduce.removeEventListener("change", update);
    };
  }, [localMoves, moves, state]);

  // React only ever sees the resting drawing, so its own updates leave the moving one alone.
  const rest = blobPath(0, 0);
  return (
    <svg
      ref={svg}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      xmlns="http://www.w3.org/2000/svg"
      className={`duet-emblem ${className}`.trim()}
      data-state={state}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={gradId} cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#A665E2" />
          <stop offset="100%" stopColor="#6B2CA6" />
        </radialGradient>
        <radialGradient id={`${gradId}-shine`} cx="62%" cy="68%" r="60%">
          <stop offset="0%" stopColor="#B67CEE" />
          <stop offset="100%" stopColor="#B67CEE" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g ref={all}>
        <path ref={blob} d={rest} fill={`url(#${gradId})`} />
        <path ref={shine} d={rest} fill={`url(#${gradId}-shine)`} opacity={emblemShine(0)} />
        <path ref={line} d={zigzagPath(0, 0)} fill="var(--text-primary, #1E1426)" />
      </g>
    </svg>
  );
};

/**
 * Staggered 3-line left-aligned menu icon (top long, middle medium, bottom short).
 */
export const DuetMenuIcon: React.FC<{ className?: string }> = ({ className = "h-5 w-5" }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M4 7.5H20" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M4 12.5H15.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M4 17.5H9.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
  </svg>
);

/**
 * 4-square Plugins grid icon with offset upper-right tile.
 */
export const DuetPluginsIcon: React.FC<{ className?: string }> = ({ className = "h-5 w-5" }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <rect x="4" y="5.5" width="6.2" height="6.2" rx="1.6" stroke="currentColor" strokeWidth="1.9" />
    <rect x="13.8" y="3.8" width="6.2" height="6.2" rx="1.6" stroke="currentColor" strokeWidth="1.9" />
    <rect x="4" y="14" width="6.2" height="6.2" rx="1.6" stroke="currentColor" strokeWidth="1.9" />
    <rect x="12.5" y="14" width="6.2" height="6.2" rx="1.6" stroke="currentColor" strokeWidth="1.9" />
  </svg>
);

/**
 * Audio waveform icon inside the circular composer orb when idle.
 */
export const WaveformIcon: React.FC<{ className?: string }> = ({ className = "h-5 w-5" }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M5 10.5V13.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M8.5 7.5V16.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M12 5V19" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M15.5 8V16" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <path d="M19 10.5V13.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
  </svg>
);

/**
 * Delicate curved L-shaped tree branch connector for sub-channels & projects.
 */
export const TreeBranch: React.FC<{ className?: string }> = ({ className = "h-6 w-4 shrink-0" }) => (
  <svg viewBox="0 0 18 28" fill="none" className={className} aria-hidden="true">
    <path
      d="M4 2V13C4 18.2 7.8 22 13 22H16.5"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      opacity="0.32"
    />
  </svg>
);
