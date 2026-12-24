/**
 * Fits the app to the screen. CSS (`--screen-height`) does that on its own; only the iOS keyboard needs
 * help, because it covers the page instead of resizing it. The measured height is used while the
 * keyboard is open and never kept afterwards: iOS can report a short one after closing it.
 */

const TYPING = "textarea, select, [contenteditable]:not([contenteditable='false']), input:not([type='checkbox']):not([type='radio']):not([type='range']):not([type='button']):not([type='file'])";

/** The height to use while the keyboard covers the page, or null to let CSS fill the screen. */
export function keyboardHeight(v: { layout: number; visual: number; scale: number; typing: boolean }): number | null {
  // Pinch zoom shrinks the visual viewport too.
  if (!v.typing || v.scale >= 1.05) return null;
  return v.layout - v.visual > 140 ? Math.round(v.visual) : null;
}

/** iOS only: opened from the Home Screen icon. (iOS does not always match `display-mode: standalone`.) */
const installed = () => (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Keeps the layout in step with the keyboard, rotation and returning to the app. */
export function watchViewport(): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const root = document.documentElement;
  root.toggleAttribute("data-installed", installed());
  const timers = new Set<number>();
  const sync = () => {
    // Which kind of install this is, upright: iOS keeps the page below the clock, or lets it run behind.
    root.toggleAttribute("data-below-clock", installed() && window.innerHeight > window.innerWidth &&
      parseFloat(getComputedStyle(root).getPropertyValue("--safe-top")) === 0);
    const height = keyboardHeight({
      layout: window.innerHeight,
      visual: vv.height,
      scale: vv.scale,
      typing: !!document.activeElement?.matches(TYPING),
    });
    if (height === null) root.style.removeProperty("--app-height");
    else root.style.setProperty("--app-height", `${height}px`);
    root.toggleAttribute("data-keyboard", height !== null);
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
  };
  // iOS settles its numbers a little after these events, sometimes without a resize.
  const settle = () => {
    for (const ms of [0, 350, 1000]) {
      const t = window.setTimeout(() => { timers.delete(t); sync(); }, ms);
      timers.add(t);
    }
  };
  sync();
  settle();
  const events: [EventTarget, string, () => void][] = [
    [vv, "resize", sync], [vv, "scroll", sync], [window, "resize", sync],
    [window, "pageshow", settle], [window, "orientationchange", settle],
    [document, "visibilitychange", settle], [document, "focusin", settle], [document, "focusout", settle],
  ];
  for (const [target, name, fn] of events) target.addEventListener(name, fn);
  return () => {
    for (const [target, name, fn] of events) target.removeEventListener(name, fn);
    timers.forEach((t) => window.clearTimeout(t));
    root.style.removeProperty("--app-height");
    root.removeAttribute("data-keyboard");
    root.removeAttribute("data-below-clock");
  };
}

/** Screen sizes only, on one line: which of the browser's heights reach the bottom of the screen. */
function measure(): string {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)";
  document.body.appendChild(probe);
  const inset = getComputedStyle(probe);
  const top = parseFloat(inset.paddingTop), bottom = parseFloat(inset.paddingBottom);
  probe.style.padding = "0";
  const unit = (h: string) => { probe.style.height = h; return Math.round(probe.getBoundingClientRect().height); };
  const [d, s, l] = [unit("100dvh"), unit("100svh"), unit("100lvh")];
  probe.style.height = "auto";
  probe.style.bottom = "0";
  const fixed = Math.round(probe.getBoundingClientRect().height);
  probe.remove();
  const vv = window.visualViewport;
  const box = (el: Element | null | undefined) => Math.round(el?.getBoundingClientRect().bottom ?? -1);
  const mode = ["standalone", "fullscreen", "browser"].find((m) => matchMedia(`(display-mode: ${m})`).matches) ?? "other";
  const bar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.getAttribute("content");
  return [
    `screen ${screen.width}x${screen.height}`, `inner ${window.innerHeight}`,
    `visual ${Math.round(vv?.height ?? 0)}+${Math.round(vv?.offsetTop ?? 0)}@${(vv?.scale ?? 1).toFixed(2)}`,
    `client ${document.documentElement.clientHeight}`, `dvh ${d}`, `svh ${s}`, `lvh ${l}`, `fixed ${fixed}`,
    `safe ${top}/${bottom}`, `app ${box(document.getElementById("root"))}`, `nav ${box(document.querySelector(".duet-nav"))}`,
    `mode ${mode}`, `installed ${installed()}`, `below clock ${document.documentElement.hasAttribute("data-below-clock")}`,
    `bar ${bar}`, `keyboard ${document.documentElement.hasAttribute("data-keyboard")}`,
  ].join(" / ");
}

/** Records those sizes on phones at launch, on return, after typing and after rotating. */
export function reportViewport(send: (event: string, detail: string) => void): () => void {
  if (!matchMedia("(pointer: coarse)").matches) return () => {};
  let timer = 0;
  let last = "";
  const later = (why: string) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      const detail = measure();
      if (detail !== last) send(`screen-${why}`, detail);
      last = detail;
    }, 1500);
  };
  const back = () => later("return");
  const typed = () => later("typing");
  const turned = () => later("rotate");
  later("launch");
  document.addEventListener("visibilitychange", back);
  document.addEventListener("focusin", typed);
  document.addEventListener("focusout", typed);
  window.addEventListener("orientationchange", turned);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", back);
    document.removeEventListener("focusin", typed);
    document.removeEventListener("focusout", typed);
    window.removeEventListener("orientationchange", turned);
  };
}
