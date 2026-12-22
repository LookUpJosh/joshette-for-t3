import React from "react";

/**
 * Signature Duet terracotta circle emblem with the dark ink looping squiggle
 * (matches the center glass emblem and drawer logo in Claude Duet).
 */
export const DuetEmblem: React.FC<{ size?: number; variant?: "single" | "double"; className?: string }> = ({
  size = 32,
  variant = "double",
  className = "",
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <circle cx="20" cy="20" r="16" fill="#DA6E4E" />
    {variant === "single" ? (
      <path
        d="M5 22.5C9.5 23.8 14.2 24.4 18.2 22.8C21.4 21.5 22.8 18.6 21.7 16.5C20.7 14.6 17.8 15 17.2 17.4C16.6 19.9 19.6 23.2 25.4 23.3C29.4 23.4 33 22.7 35.6 22.1"
        stroke="#1A1918"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ) : (
      <path
        d="M4.5 22.2C8 23.2 11.4 22.8 13.7 20.8C15.8 19 16.5 16.1 15.2 14.7C14 13.4 11.9 14.5 11.9 17C11.9 19.9 14.7 22.7 18.4 22.4C21.7 22.1 24.3 19.4 24.1 16.5C23.9 14.2 21.8 13.7 20.7 15.3C19.5 17 20.6 20.8 24.5 22.5C28.2 24.1 32.4 23.1 35.8 20.6"
        stroke="#1A1918"
        strokeWidth="2.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )}
  </svg>
);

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
 * 4-square Plugins grid icon with offset upper-right tile (matches Screenshot 1).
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
 * Audio waveform icon inside the black circular composer button when idle (Screenshot 1).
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
 * Delicate curved L-shaped tree branch connector for sub-channels & projects (Screenshot 3).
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
