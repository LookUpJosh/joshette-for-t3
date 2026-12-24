/**
 * The page's styles are only fetched by index.html, so the starting screen shows without waiting for them. They are put
 * to use here, and the app is drawn when they are in. (In development Vite adds them itself.)
 */
const use = (id: string): Promise<void> => new Promise((done) => {
  const fetched = document.querySelector<HTMLLinkElement>(`link#${id}`);
  if (!fetched) return done();
  const link = document.createElement("link");
  link.rel = "stylesheet";
  if (fetched.crossOrigin !== null) link.crossOrigin = fetched.crossOrigin;
  link.onload = link.onerror = () => done();
  link.href = fetched.href;
  document.head.append(link);
});

export const appStyles = () => use("styles");
/** The real typefaces take over from the phone's own when they arrive. Nothing waits for them. */
export const fonts = () => void use("fonts");
