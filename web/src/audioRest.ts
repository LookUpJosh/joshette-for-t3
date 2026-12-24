/** Long enough for iOS to wake whatever it is going to wake after the app opens. */
export const SETTLED_MS = 1500;

type Player = { leaveApp(): void; audioHeld(): string };

/**
 * On the iPhone, a page that still holds audio when the app returns stops other apps, such as a game on AirPlay.
 * So let go on the way out (a live call keeps its own), and log what was held at launch and on return.
 * States only, never content.
 */
export function restAudioInBackground(player: Player, send: (event: string, detail: string) => void): () => void {
  let away = false;
  let timer = 0;
  const note = (why: string) => {
    const first = player.audioHeld();
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!document.hidden) send(`audio-${why}`, `at once ${first} / settled ${player.audioHeld()}`);
    }, SETTLED_MS);
  };
  const left = () => {
    away = true;
    player.leaveApp();
  };
  const back = () => {
    if (!away || document.hidden) return;
    away = false;
    note("return");
  };
  const changed = () => document.hidden ? left() : back();
  note("launch");
  document.addEventListener("visibilitychange", changed);
  // iOS does not always send the one above.
  window.addEventListener("pagehide", left);
  window.addEventListener("pageshow", back);
  window.addEventListener("focus", back);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", changed);
    window.removeEventListener("pagehide", left);
    window.removeEventListener("pageshow", back);
    window.removeEventListener("focus", back);
  };
}
