/**
 * Whether somebody is at this screen. A page can be open and visible with nobody there, as on a computer left on
 * the chat. Only a touch, a key, a real movement of the pointer, a turn of the wheel, or coming to the app says
 * that someone is. A scroll event does not: the chat scrolls by itself when a reply arrives.
 */

/** Without any of those for this long, nobody is taken to be there. */
export const IDLE_MS = 5 * 60_000;

// Opening the app is something a person did.
let last = Date.now();
let held = 0;
let spot = "";
const back = new Set<() => void>();

export const present = (): boolean => held > 0 || Date.now() - last < IDLE_MS;

/** Someone did something. If they had been away, everything that waits for them hears of it at once. */
export function noteActivity(): void {
  const away = !present();
  last = Date.now();
  if (away) for (const tell of [...back]) tell();
}

/** Calls `tell` whenever somebody comes back after having been away. */
export function onComeBack(tell: () => void): () => void {
  back.add(tell);
  return () => { back.delete(tell); };
}

/** During a call nobody touches the screen, and the person is there all the same. */
export function holdPresent(): () => void {
  held++;
  return () => { held--; last = Date.now(); };
}

/** Listens for the signs of a person. Returns how to stop. */
export function watchPresence(): () => void {
  const moved = (e: Event) => {
    // A browser also reports a "movement" when the page moves under a pointer that lies still.
    const at = `${(e as PointerEvent).screenX},${(e as PointerEvent).screenY}`;
    if (at === spot) return;
    spot = at;
    noteActivity();
  };
  const did = ["pointerdown", "keydown", "touchstart", "touchmove", "wheel"] as const;
  // Coming to the app, or back to its tab, is something a person did too.
  const shown = () => { if (!document.hidden) noteActivity(); };
  for (const name of did) window.addEventListener(name, noteActivity, { capture: true, passive: true });
  window.addEventListener("pointermove", moved, { capture: true, passive: true });
  document.addEventListener("visibilitychange", shown);
  return () => {
    for (const name of did) window.removeEventListener(name, noteActivity, { capture: true });
    window.removeEventListener("pointermove", moved, { capture: true });
    document.removeEventListener("visibilitychange", shown);
  };
}
