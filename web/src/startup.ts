/**
 * Where the time goes when Zeus opens on the phone, as one line in the local voice log. Times are in milliseconds from
 * the tap on the icon, as near as the browser knows it. Never any message text.
 */
const marks: Record<string, number> = {};
export const markStart = (name: "app" | "signed-in" | "snapshot" | "chat") => { marks[name] ??= Math.round(performance.now()); };

type Timed = Pick<PerformanceResourceTiming, "transferSize" | "decodedBodySize" | "responseEnd" | "startTime" | "name">;
/** A file kept on the phone moves no bytes. Older browsers do not say. */
export const cameFrom = (f?: Partial<Timed>) =>
  !f || f.transferSize === undefined || (!f.transferSize && !f.decodedBodySize) ? "unknown" : f.transferSize ? "network" : "cache";

export function startLine(nav: Partial<PerformanceNavigationTiming> | undefined, files: Array<Partial<Timed>>, paint: number | undefined, at = marks): string {
  const ms = (n?: number) => (n === undefined ? "?" : String(Math.round(n)));
  const bundle = files.find((f) => /\/assets\/[^/]+\.js$/.test(f.name ?? ""));
  return [
    // The wait before the page itself: finding and reaching the PC, then its answer.
    `connected ${ms(nav?.connectEnd)}`, `html ${ms(nav?.responseStart)}-${ms(nav?.responseEnd)}`, `first paint ${ms(paint)}`,
    `bundle ${ms(bundle?.responseEnd)} from ${cameFrom(bundle)}`, `app ${ms(at.app)}`, `signed in ${ms(at["signed-in"])}`, `snapshot ${ms(at.snapshot)}`, `chat ${ms(at.chat)}`,
    `by ${nav?.type ?? "?"}`,
  ].join(" / ");
}

let told = false;
/** Once for each time the page is loaded, when the chat is there. */
export function reportStart(send: (event: string, detail: string) => void): void {
  if (told) return;
  told = true;
  requestAnimationFrame(() => {
    markStart("chat");
    const list = (type: string) => performance.getEntriesByType?.(type) ?? [];
    const paint = list("paint").find((p) => p.name === "first-contentful-paint")?.startTime;
    const line = startLine(list("navigation")[0] as PerformanceNavigationTiming | undefined, list("resource") as PerformanceResourceTiming[], paint);
    send("app-open", `${line}${(navigator as Navigator & { standalone?: boolean }).standalone ? " / icon" : ""}`);
  });
}
