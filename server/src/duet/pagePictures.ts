import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type { MakeArtifact } from "../types.js";

/**
 * A small picture of each web page made in Zeus, for its card in Make. A picture and not the page itself: a phone would
 * have to run every page in the list. It is taken on this computer with the Edge or Chrome that is there, once for each
 * text of the page, one at a time.
 *
 * The page's own scripts run there, which they do not in the app. What keeps them in is the browser, not anything inside
 * the page: a process of its own with an empty profile, so no login and nothing of Zeus to read; no way to the network,
 * this computer included; no open port, no downloads, and an end after some seconds. See docs/page-pictures.md.
 */
const WIDTH = 390, HEIGHT = 844;
/** The part of the screen that is kept, about the shape of a card. */
const SHOWN = 230;
const TIME = 25_000;
/** How far this computer's free memory may drop meanwhile. Half of it, when little is free. */
const MEMORY = 2 * 1024 ** 3;
/** How much the browser may say about one page, in letters. A page could make it tell of endless or huge requests, and
 * reading those is Zeus's own work. */
const SAID = 48 * 1024 ** 2;
/** After a picture was given up for want of memory, which another program may have taken. */
const REST = 10 * 60_000;
/** Change this when pictures are to be taken anew. */
const KIND = "1";
const PROFILE = "zeus-page-";
const NAME = /^[\w-]{1,80}$/;

const BROWSERS = () => [
  process.env.CHROME_PATH,
  ...[process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].flatMap((at) => (at ? [path.join(at, "Google/Chrome/Application/chrome.exe"), path.join(at, "Microsoft/Edge/Application/msedge.exe")] : [])),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge",
];
export const findBrowser = (): string | undefined => BROWSERS().find((p): p is string => Boolean(p) && fs.existsSync(p!));

const FLAGS = [
  "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-extensions",
  "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-breakpad", "--no-pings", "--mute-audio",
  "--hide-scrollbars", "--disable-gpu",
  // Chrome looks for televisions and speakers in the house by itself.
  "--disable-features=MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider",
  // Nothing reaches the network: no name or address is looked up, everything goes to a proxy that is not there, WebRTC
  // too (the second name of that flag is the newer one).
  "--host-resolver-rules=MAP * ~NOTFOUND", "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--js-flags=--max-old-space-size=256",
];
/** The browser's own list of addresses a page may go to: none but the page itself. Without it a page can start the mail
 * program of this computer by going to a `mailto:` address. */
const PREFERENCES = JSON.stringify({ policy: { url_blocklist: ["*"], url_allowlist: ["https://page.invalid"] } });
/** On top of that, and not needed for it: the page is told to ask for nothing. */
export const PAGE_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'",
  "Permissions-Policy": ["camera", "microphone", "geolocation", "payment", "usb", "display-capture", "midi", "serial", "hid", "bluetooth", "clipboard-read", "clipboard-write"].map((what) => `${what}=()`).join(", "),
  "Connection-Allowlist": "()",
};
/** Only what a browser needs to start. The rest of Zeus's environment is not its business. */
const ENV = ["SystemRoot", "SystemDrive", "windir", "TEMP", "TMP", "TMPDIR", "PATH", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOME", "LANG", "DISPLAY"];

/** Runs apart from the page's own scripts, which cannot change what it uses. Gives the top edge of the part to keep. */
const AIM = `(() => {
  const at = [...document.querySelectorAll("canvas,svg,img,video")].find((e) => { const r = e.getBoundingClientRect(); return r.width >= ${WIDTH * 0.4} && r.height >= 90 && getComputedStyle(e).visibility !== "hidden"; });
  if (!at) return 0;
  let r = at.getBoundingClientRect();
  if (Math.min(r.bottom, ${SHOWN}) - Math.max(r.top, 0) >= Math.min(r.height, ${SHOWN}) * 0.6) return 0;
  at.scrollIntoView({ block: "center", behavior: "instant" });
  r = at.getBoundingClientRect();
  // Inside the screen, then counted from the top of the page, as the camera does.
  const top = r.height > ${SHOWN} ? r.top : r.top + r.height / 2 - ${SHOWN / 2};
  return Math.max(0, Math.min(innerHeight - ${SHOWN}, top)) + scrollY;
})()`;

type Answer = { id?: number; method?: string; params?: Record<string, any>; result?: Record<string, any>; error?: { message: string }; sessionId?: string };

/** One page, one browser. Gives the picture, and one in dark colours if the page has its own for that. `stop` ends it early.
 * `headers` and `refuse` are for tests: without them only the browser's own settings hold the page. */
export async function takePicture(content: string, exe: string, time = TIME, headers = PAGE_HEADERS, refuse = true, stop?: AbortSignal): Promise<{ light: Buffer; dark?: Buffer }> {
  stop?.throwIfAborted();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE));
  const env = Object.fromEntries(ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
  fs.mkdirSync(path.join(profile, "Default"));
  fs.writeFileSync(path.join(profile, "Default", "Preferences"), PREFERENCES);
  let proc: ChildProcess | undefined, timer: NodeJS.Timeout | undefined, memory: NodeJS.Timeout | undefined;
  try {
    proc = spawn(exe, [...FLAGS, `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true, env });
    const browser = proc, free = os.freemem(), most = Math.min(MEMORY, free / 2);
    const over = new Promise<never>((_r, no) => {
      timer = setTimeout(() => no(new Error("took too long")), time);
      // No flag limits all of what a page can take. An ordinary one needs a few hundred MB.
      memory = setInterval(() => { if (free - os.freemem() > most) no(new Error("took too much memory")); }, 200);
      browser.once("error", no);
      stop?.addEventListener("abort", () => no(new Error("stopped")), { once: true });
      browser.once("exit", () => no(new Error("the browser stopped")));
    });
    over.catch(() => undefined);
    let enough = () => {};
    const flood = new Promise<never>((_r, no) => { enough = () => no(new Error("the page made the browser say too much")); });
    flood.catch(() => undefined);
    return await Promise.race([over, flood, look(browser.stdio[3] as Writable, browser.stdio[4] as Readable, content, headers, refuse, enough)]);
  } finally {
    clearTimeout(timer);
    clearInterval(memory);
    await end(proc);
    await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }
}

async function end(proc: ChildProcess | undefined): Promise<void> {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode) return;
  const gone = new Promise((r) => proc.once("exit", r));
  // On Windows the parts of a browser can outlive the first one.
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).once("error", () => proc.kill("SIGKILL"));
  else proc.kill("SIGKILL");
  await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
}

async function look(to: Writable, from: Readable, content: string, headers: Record<string, string>, refuse: boolean, enough: () => void): Promise<{ light: Buffer; dark?: Buffer }> {
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let next = 0, said = 0, rest: string[] = [], loaded = () => {}, sessionId: string | undefined;
  const open = new Map<number, (m: Answer) => void>();
  const ask = (method: string, params: object = {}) => new Promise<Record<string, any>>((yes, no) => {
    const id = ++next;
    open.set(id, (m) => { open.delete(id); if (m.error) no(new Error(m.error.message)); else yes(m.result ?? {}); });
    to.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
  });
  to.on("error", () => undefined);
  from.on("error", () => undefined);
  let given = false;
  from.setEncoding("utf8").on("data", (chunk: string) => {
    if ((said += chunk.length) > SAID) { from.destroy(); enough(); return; }
    // Put together only when a message is whole: adding to one long text again and again takes ever longer.
    const parts = chunk.split("\0");
    if (parts.length > 1) { parts[0] = rest.join("") + parts[0]; rest = []; }
    rest.push(parts.pop()!);
    for (const part of parts) {
      const m = JSON.parse(part) as Answer;
      if (m.id) open.get(m.id)?.(m);
      else if (m.method === "Page.loadEventFired") loaded();
      else if (m.method === "Fetch.requestPaused") {
        const { requestId } = m.params!;
        // The first request is the page itself. Every other one is refused.
        const answer = given
          ? !refuse ? ask("Fetch.continueRequest", { requestId }) : ask("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
          : ask("Fetch.fulfillRequest", {
              requestId, responseCode: 200, body: Buffer.from(content).toString("base64"),
              responseHeaders: Object.entries({ ...headers, "Content-Type": "text/html; charset=utf-8" }).map(([name, value]) => ({ name, value })),
            });
        given = true;
        answer.catch(() => undefined);
      }
    }
  });
  await ask("Browser.setDownloadBehavior", { behavior: "deny" });
  const { targetInfos } = await ask("Target.getTargets");
  const targetId = targetInfos.find((x: { type: string }) => x.type === "page")?.targetId ?? (await ask("Target.createTarget", { url: "about:blank" })).targetId;
  sessionId = (await ask("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await ask("Page.enable");
  await ask("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await ask("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: true });
  const colours = (value: string) => ask("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  await colours("light");
  const done = new Promise<void>((r) => { loaded = r; });
  const { frameId, errorText } = await ask("Page.navigate", { url: "https://page.invalid/" });
  if (errorText) throw new Error(errorText);
  await Promise.race([done, pause(4000)]);
  // Pages draw and fade in after they have loaded.
  await pause(1500);
  const { executionContextId } = await ask("Page.createIsolatedWorld", { frameId });
  const { result } = await ask("Runtime.evaluate", { expression: AIM, contextId: executionContextId, returnByValue: true });
  const y = Math.max(0, Number(result?.value) || 0);
  await pause(400);
  const shoot = async () => Buffer.from((await ask("Page.captureScreenshot", { format: "webp", quality: 82, clip: { x: 0, y, width: WIDTH, height: SHOWN, scale: 1.25 }, captureBeyondViewport: false })).data, "base64");
  const light = await shoot();
  let dark: Buffer | undefined;
  if (/prefers-color-scheme/i.test(content)) {
    await colours("dark");
    await pause(500);
    dark = await shoot();
  }
  // A page that moved away or started itself again was refused, and what stands there now is the browser's own error.
  const { frameTree } = await ask("Page.getFrameTree");
  if (frameTree.frame.unreachableUrl || !String(frameTree.frame.url).startsWith("https://page.invalid/")) throw new Error("the page went away");
  return { light, dark };
}

interface Parts {
  dir: string;
  pages: () => MakeArtifact[];
  /** A picture has come or gone: the devices are to hear of it. */
  changed: () => void;
  /** True while this computer has something better to do. */
  wait?: () => boolean;
  take?: (content: string, stop: AbortSignal) => Promise<{ light: Buffer; dark?: Buffer }>;
  /** Before the first look at the queue, and between two looks while `wait` says so. */
  pauseMs?: number;
}

export class PagePictures {
  /** The picture each page has now, by the page's id. While a new one is on its way that is the one before. */
  private readonly have = new Map<string, string>();
  private readonly names = new Map<string, { content: string; name: string }>();
  private readonly failed = new Set<string>();
  private readonly tries = new Map<string, number>();
  private readonly resting = new Map<string, number>();
  private readonly queue = new Set<string>();
  private running = false;

  constructor(private readonly parts: Parts) {
    try {
      for (const file of fs.readdirSync(parts.dir)) {
        const m = /^([\w-]+)\.([0-9a-f]{16})\.webp$/.exec(file);
        if (m && fs.statSync(path.join(parts.dir, file)).size) this.have.set(m[1], m[2]);
      }
    } catch { /* none yet */ }
    // Left behind when Zeus was stopped while a picture was being taken.
    try {
      for (const name of fs.readdirSync(os.tmpdir())) {
        const at = path.join(os.tmpdir(), name);
        if (name.startsWith(PROFILE) && Date.now() - fs.statSync(at).mtimeMs > 600_000) void fs.promises.rm(at, { recursive: true, force: true }).catch(() => undefined);
      }
    } catch { /* another time */ }
  }

  private nameOf(art: MakeArtifact): string {
    const known = this.names.get(art.id);
    if (known?.content === art.content) return known.name;
    const name = crypto.createHash("sha256").update(KIND).update(art.content).digest("hex").slice(0, 16);
    this.names.set(art.id, { content: art.content, name });
    return name;
  }

  /** The picture to show for this document, if it has one. Asks for one when it is missing or out of date. */
  of(art: MakeArtifact): string | undefined {
    if (art.type !== "html" || !art.content.trim() || !NAME.test(art.id)) return undefined;
    const name = this.nameOf(art), have = this.have.get(art.id);
    if (have === name) return have;
    // A picture of an older text is better than none while the new one is made, but not for good.
    if (this.failed.has(name)) return undefined;
    if ((this.resting.get(name) ?? 0) > Date.now()) return have;
    this.queue.add(art.id);
    if (!this.running) { this.running = true; setTimeout(() => void this.work(), this.parts.pauseMs ?? 1500).unref(); }
    return have;
  }

  /** The picture's file, for a name that `of` gave out. */
  file(id: string, name: string, dark: boolean): string | undefined {
    if (!NAME.test(id) || !/^[0-9a-f]{16}$/.test(name) || !this.parts.pages().some((a) => a.id === id)) return undefined;
    return [...(dark ? [`${id}.${name}.dark.webp`] : []), `${id}.${name}.webp`].map((f) => path.resolve(this.parts.dir, f)).find((f) => fs.existsSync(f));
  }

  private async work(): Promise<void> {
    try {
      this.tidy();
      while (this.queue.size) {
        while (this.parts.wait?.()) await new Promise((r) => { setTimeout(r, this.parts.pauseMs ?? 15_000).unref(); });
        // The page changed last goes first: that is the one the user is looking at.
        const when = new Map(this.parts.pages().map((a) => [a.id, a.updatedAt ?? ""]));
        const id = [...this.queue].reduce((a, b) => ((when.get(b) ?? "") > (when.get(a) ?? "") ? b : a));
        this.queue.delete(id);
        const art = this.parts.pages().find((a) => a.id === id);
        if (!art || art.type !== "html") continue;
        const name = this.nameOf(art);
        if (this.have.get(id) === name || this.failed.has(name)) continue;
        // A call that begins meanwhile comes first: this one is ended and taken again later.
        const stop = new AbortController(), watch = setInterval(() => { if (this.parts.wait?.()) stop.abort(); }, 250);
        try {
          const { light, dark } = await (this.parts.take ?? taken)(art.content, stop.signal);
          fs.mkdirSync(this.parts.dir, { recursive: true, mode: 0o700 });
          // The plain one last: it is the one that says the picture is there.
          if (dark) this.write(`${id}.${name}.dark.webp`, dark);
          this.write(`${id}.${name}.webp`, light);
          this.have.set(id, name);
          this.tidy();
        } catch (err) {
          if (stop.signal.aborted) { this.queue.add(id); continue; }
          // Tried again when the page changes or Zeus restarts. The card shows its plain look.
          // Memory may have gone to some other program, so that one gets another try or two, later.
          const tries = (this.tries.get(name) ?? 0) + 1;
          this.tries.set(name, tries);
          if (tries >= 3 || !/memory/.test(String(err))) this.failed.add(name);
          else {
            this.resting.set(name, Date.now() + REST);
            setTimeout(() => this.parts.changed(), REST + 1000).unref();
          }
          console.warn("[Zeus] No picture of a page:", err instanceof Error ? err.message : err);
        } finally { clearInterval(watch); }
        this.parts.changed();
      }
    } finally { this.running = false; }
  }

  /** Whole or not at all, also when Zeus stops in the middle. */
  private write(file: string, data: Buffer): void {
    const at = path.join(this.parts.dir, file);
    fs.writeFileSync(`${at}.new`, data, { mode: 0o600 });
    fs.renameSync(`${at}.new`, at);
  }

  /** Pictures of deleted pages and of older texts go. */
  tidy(): void {
    const ids = new Set(this.parts.pages().map((a) => a.id));
    for (const map of [this.have, this.names]) for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
    let files: string[] = [];
    try { files = fs.readdirSync(this.parts.dir); } catch { return; }
    for (const file of files) {
      const [id, name] = file.split(".");
      if (this.have.get(id) !== name) fs.rmSync(path.join(this.parts.dir, file), { force: true });
    }
  }
}

async function taken(content: string, stop: AbortSignal): Promise<{ light: Buffer; dark?: Buffer }> {
  const exe = findBrowser();
  if (!exe) throw new Error("there is no Edge or Chrome on this computer");
  return takePicture(content, exe, TIME, PAGE_HEADERS, true, stop);
}
