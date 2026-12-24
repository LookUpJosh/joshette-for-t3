import { useEffect, useRef } from "react";
import { Volume2 } from "lucide-react";

export type CallStage = "listening" | "speaking" | "thinking" | "muted" | "tap";

const W = 84;
const H = 60;
const BARS = 21;
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A slightly uneven circle. `t` drifts the bumps, `r` is its size. */
function blobPath(t: number, r: number): string {
  let d = "";
  for (let i = 0; i <= 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    const k = r * (1 + 0.022 * Math.sin(2 * a + t * 0.7) + 0.016 * Math.sin(3 * a - t * 0.5));
    d += `${i ? "L" : "M"}${(W / 2 + Math.cos(a) * k).toFixed(2)} ${(H / 2 + Math.sin(a) * k).toFixed(2)}`;
  }
  return d + "Z";
}

function linePath(t: number, amp: number): string {
  let d = "";
  for (let i = 0; i <= 28; i++) {
    const x = 3 + (i / 28) * (W - 6);
    const y = H / 2 + amp * (Math.sin(i * 0.42 + t * 1.9) * 0.7 + Math.sin(i * 0.19 - t * 1.2) * 0.6);
    d += `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return d;
}

function barsPath(t: number, energy: number, ripple: boolean): string {
  let d = "";
  for (let i = 0; i < BARS; i++) {
    const x = 3 + (i / (BARS - 1)) * (W - 6);
    const mid = 1 - Math.abs(i / (BARS - 1) - 0.5) * 2;
    const wave = ripple
      ? 1.7 * Math.max(0, Math.sin(t * 4.2 - i * 0.55))
      : energy * (2 + 19 * mid ** 1.8) * (0.45 + 0.55 * Math.abs(Math.sin(i * 1.9 + t * 7.3) * Math.cos(i * 0.8 - t * 4.1)));
    const h = 0.05 + wave;
    d += `M${x.toFixed(2)} ${(H / 2 - h).toFixed(2)}V${(H / 2 + h).toFixed(2)}`;
  }
  return d;
}

/**
 * The call mark above the composer. The line is calm while nobody speaks and breaks into dots and
 * bars while the user is heard. While Zeus speaks its bars follow the voice being played. Paths are written directly, so a
 * frame never re-renders React during audio.
 */
export function CallIndicator({ stage, level }: { stage: CallStage; level: number }) {
  const blob = useRef<SVGPathElement>(null);
  const line = useRef<SVGPathElement>(null);
  const bars = useRef<SVGPathElement>(null);
  const live = useRef({ stage, level });
  live.current = { stage, level };

  useEffect(() => {
    const still = reduced();
    let energy = 0;
    let mix = 0;
    let t = 0.6;
    let before = 0;
    let last = 0;
    let raf = 0;
    const draw = (now: number) => {
      const { stage: s, level: l } = live.current;
      // The drawing's own clock stops while Zeus speaks, so it goes on from the same shape afterwards.
      if (!still) t += Math.min(0.1, (now - before) / 1000);
      before = now;
      // Zeus's bars follow the real playback level, with a floor so the gaps between words do not flicker.
      // The level is 0 when playback stops or the user interrupts, so the mark settles back to the line.
      const target = still ? 0
        : s === "listening" ? Math.min(1, l * 1.25)
        : s === "speaking" ? (l > 0.015 ? Math.min(1, Math.max(0.3, l * 1.15)) : 0)
        : 0;
      energy += (target - energy) * (still ? 1 : target > energy ? 0.5 : 0.16);
      const wantBars = s === "thinking" || ((s === "listening" || s === "speaking") && energy > 0.17) ? 1 : 0;
      mix += (wantBars - mix) * (still ? 1 : 0.3);
      blob.current?.setAttribute("d", blobPath(t, 20.5 + energy * 2.2));
      line.current?.setAttribute("d", linePath(t, s === "muted" || s === "tap" ? 0 : 1.1));
      bars.current?.setAttribute("d", barsPath(t, energy, s === "thinking"));
      line.current?.setAttribute("opacity", (1 - mix).toFixed(2));
      bars.current?.setAttribute("opacity", mix.toFixed(2));
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      // 30 frames a second is enough for this and leaves the main thread to the audio queue.
      if (now - last < 31) return;
      last = now;
      draw(now);
    };
    if (still) draw(0);
    else raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [stage]);

  return (
    <span className="relative block" style={{ width: W, height: H }} data-call-stage={stage}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} fill="none" aria-hidden="true" style={{ opacity: stage === "muted" ? 0.5 : 1 }}>
        <path ref={blob} fill="var(--call-blob)" />
        {stage !== "tap" && <>
          <path ref={line} stroke="var(--call-ink)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          <path ref={bars} stroke="var(--call-ink)" strokeWidth="2.6" strokeLinecap="round" opacity="0" />
        </>}
      </svg>
      {stage === "tap" && <Volume2 className="absolute inset-0 m-auto h-5 w-5" style={{ color: "var(--call-ink)" }} />}
    </span>
  );
}
