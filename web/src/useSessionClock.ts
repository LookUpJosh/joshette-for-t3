import { useEffect, useState } from "react";

/** Let a quiet session change label even without another snapshot. */
export function useSessionClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
