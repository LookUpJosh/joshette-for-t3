/**
 * The page's styles are only fetched by index.html, so the starting screen shows without waiting for them. They are put
 * to use here, and the app is drawn when they are in. (In development Vite adds them itself.)
 */
const use = (id: string, media = "all"): Promise<void> => new Promise((done) => {
  const fetched = document.querySelector<HTMLLinkElement>(`link#${id}`);
  if (!fetched) return done();
  const link = document.createElement("link");
  link.rel = "stylesheet";
  if (fetched.crossOrigin !== null) link.crossOrigin = fetched.crossOrigin;
  link.media = media;
  link.onload = link.onerror = () => { link.media = "all"; done(); };
  link.href = fetched.href;
  document.head.append(link);
});

export const appStyles = () => use("styles");
/**
 * The real typefaces take over from the phone's own when they arrive. Nothing waits for them. Safari leaves out every
 * stylesheet that comes after one still on its way, so until then this one is marked as being for print only.
 */
export const fonts = () => void use("fonts", "print");
