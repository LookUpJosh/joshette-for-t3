import React, { useId } from "react";

/**
 * Vanilla Bean Scoop + Plum Crazy Purple resistor emblem:
 * radial Plum Crazy medallion (#A665E2 -> #6B2CA6) crossed by a crisp
 * horizontal schematic resistor zigzag line.
 */
export const DuetEmblem: React.FC<{
  size?: number;
  variant?: "single" | "double";
  className?: string;
  strokeColor?: string;
  state?: "idle" | "thinking" | "active";
}> = ({ size = 32, className = "", strokeColor, state = "idle" }) => {
  const gradId = useId();
  const stateClass =
    state === "thinking"
      ? "duet-emblem-thinking"
      : state === "active"
        ? "duet-emblem-active"
        : "";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`${stateClass} ${className}`.trim()}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={gradId} cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#A665E2" />
          <stop offset="100%" stopColor="#6B2CA6" />
        </radialGradient>
      </defs>
      <circle cx="24" cy="24" r="11.5" fill={`url(#${gradId})`} className="duet-emblem-core" />
      <path
        d="M5 24 H13.5 L16 17.5 L20 30.5 L24 17.5 L28 30.5 L32 17.5 L34.5 24 H43"
        stroke={strokeColor ?? "var(--text-primary, #1E1426)"}
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        className="duet-emblem-wave"
      />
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
