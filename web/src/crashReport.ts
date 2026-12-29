/** Where a fault of the page is written down, for the daily look: the voice log on the PC. */
type Send = (event: string, detail: string) => unknown;

const BUGS = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError"]);
let left = 5;

/**
 * The kind of fault and where in the app it was. A message is sent only for faults of the program itself, and
 * without anything it quotes, which could be the user's words.
 */
export function describeFault(error: unknown): string {
  if (!(error instanceof Error)) return "not an error object";
  const at = /\/assets\/[\w.-]+:\d+:\d+/.exec(error.stack ?? "")?.[0] ?? "";
  const said = BUGS.has(error.name) ? error.message.replace(/(["'`])(?:(?!\1)[\s\S]){13,}\1/g, "…").slice(0, 160) : "";
  return [error.name, said, at].filter(Boolean).join(" ");
}

export function reportFault(send: Send, event: "web-crash" | "web-error", error: unknown): void {
  if (left <= 0) return;
  left--;
  void Promise.resolve(send(event, describeFault(error))).catch(() => {});
}

export function watchForFaults(send: Send, target: Pick<Window, "addEventListener"> = window): void {
  target.addEventListener("error", (e) => {
    const { error } = e as ErrorEvent;
    if (error) reportFault(send, "web-error", error);
  });
  target.addEventListener("unhandledrejection", (e) => {
    const { reason } = e as PromiseRejectionEvent;
    // A lost connection and a refused sound are ordinary here. Only a fault of the program is written down.
    const offline = reason instanceof Error && reason.message.startsWith("Zeus isn't reachable");
    if (reason instanceof Error && BUGS.has(reason.name) && !offline) reportFault(send, "web-error", reason);
  });
}
