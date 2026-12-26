/**
 * Pictures from this PC in a reply. A reply names a file by its path; Zeus saves its own copy and the phone only ever
 * gets that copy's address. Reply text can come from a web page or a file, so every path in it is untrusted: only
 * files inside the folders of `pictures.json` (in the data folder, never changed over the network) are read.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DuetStore } from "../store/db.js";
import { imagesIn, inspectPicture, rewriteImages } from "./pictureText.js";

export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
const MAX_PER_REPLY = 20;
/** Beyond this a phone's browser may give up on the page. */
const MAX_PIXELS = 100_000_000, MAX_SIDE = 16_384;
const READ_LIMIT_MS = 15_000;
/** A copy this new may belong to a message that is about to be saved, or to a page that is open. */
const FRESH_MS = 60 * 60_000;
const RETRY_MS = 60_000;

const REASONS = {
  outside: "it isn't in a folder Zeus may read",
  network: "it's on a network or a device, and Zeus only reads folders on this PC",
  web: "Zeus doesn't load pictures from the web",
  relative: "Zeus needs its full path",
  missing: "the file isn't there",
  type: "it isn't a PNG, JPEG, GIF, WebP or AVIF picture",
  large: "it's over 20 MB",
  pixels: "it has too many pixels for a phone",
  many: "there are too many pictures in this reply",
  full: "Zeus's space for pictures is full",
  gone: "Zeus's copy was removed",
  unreadable: "the file couldn't be read",
} as const;
export type Refusal = keyof typeof REASONS;
export class PictureRefused extends Error {
  constructor(readonly code: Refusal) { super(REASONS[code]); }
}
const refuse = (code: Refusal): never => { throw new PictureRefused(code); };

function notShown(alt: string, why: string): string {
  const label = alt.replace(/[^\p{L}\p{N}\p{M} .,:'-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `*Picture${label ? ` “${label}”` : ""} not shown: ${why}.*`;
}
/** A message from another computer. Its paths mean files there, and the same path here may be a different picture. */
export const picturesElsewhere = (md: string, computer: string) =>
  rewriteImages(md, ({ alt }) => notShown(alt, `it's on ${computer.replace(/[*_`[\]<>\\]/g, " ")}, and Zeus only reads pictures on this PC`));

const WINDOWS = process.platform === "win32";
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(?:\.|$)/i;

/** `target` as a path below `root`, or null when it is not inside it. */
function below(root: string, target: string): string | null {
  const rel = path.relative(root, target);
  return rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel) ? rel : null;
}
const same = (a: string, b: string) => path.relative(a, b) === "";

/** A path on a disk of this PC, in full. Decided from the text alone: even asking about a network path sends a sign-in. */
export function localPath(src: string): string {
  let p = src.trim();
  const file = /^file:/i.test(p);
  if (file) {
    const m = /^file:\/\/(?:localhost)?(\/[^/].*)$/i.exec(p) ?? refuse("network");
    p = WINDOWS ? m[1].slice(1) : m[1];
  }
  if (/[\u0000-\u001f]/.test(p)) refuse("unreadable");
  if (/^[\\/]{2}/.test(p)) refuse("network");
  if (/^(?:https?|ftp|blob|data):/i.test(p)) refuse("web");
  if (WINDOWS) {
    if (!/^[a-z]:[\\/]/i.test(p)) refuse(/^[\\/]/.test(p) ? "outside" : "relative");
    // A second colon names a hidden stream of a file.
    if (p.indexOf(":", 2) >= 0) refuse("unreadable");
    if (p.split(/[\\/]/).some((part) => RESERVED.test(part.trim()))) refuse("network");
  } else if (!p.startsWith("/")) refuse("relative");
  return path.resolve(p);
}

export interface AllowedFolders { roots: string[]; dataDir: string }

const isHidden = (rel: string) => rel.split(/[\\/]/).some((part) => part.startsWith("."));

/**
 * The real place of a file, or a refusal. Follows links one step at a time, so that a link out of the allowed folders
 * is refused before anything behind it is touched.
 */
export async function resolvePicture(src: string, { roots, dataDir }: AllowedFolders): Promise<string> {
  const known = (await Promise.all(roots.map(async (given) => {
    const real = await fs.promises.realpath(given).catch(() => null);
    return real ? { given: path.resolve(given), real } : null;
  }))).filter((r) => r !== null);
  const data = await fs.promises.realpath(dataDir).catch(() => path.resolve(dataDir));

  const place = (target: string): { root: string; rel: string } => {
    for (const { given, real } of known) {
      const rel = below(real, target) ?? below(given, target);
      if (!rel || isHidden(rel)) continue;
      const full = path.join(real, rel);
      if (same(data, full) || below(data, full)) continue;
      return { root: real, rel };
    }
    return refuse("outside");
  };

  let target = localPath(src);
  walk: for (let hops = 0; ; hops++) {
    if (hops > 20) refuse("outside");
    const { root, rel } = place(target);
    const parts = rel.split(path.sep);
    let at = root;
    for (let i = 0; i < parts.length; i++) {
      at = path.join(at, parts[i]);
      const stat = await fs.promises.lstat(at).catch(() => refuse("missing"));
      if (!stat.isSymbolicLink()) continue;
      const link = (await fs.promises.readlink(at)).replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
      target = path.join(localPath(path.isAbsolute(link) || /^[\\/]{2}/.test(link) ? link : path.resolve(path.dirname(at), link)), ...parts.slice(i + 1));
      continue walk;
    }
    // Short names (PROGRA~1) and other spellings end here. Judge the name the disk itself uses.
    const real = await fs.promises.realpath(at).catch(() => refuse("missing"));
    place(real);
    return real;
  }
}

/** Reads the file once it is known to be allowed, and checks that it is still the same file. */
export async function readPicture(src: string, folders: AllowedFolders): Promise<Buffer> {
  const real = await resolvePicture(src, folders);
  // Without O_NONBLOCK a pipe would hold this up for ever.
  const handle = await fs.promises.open(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)).catch(() => refuse("unreadable"));
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) refuse("type");
    if (stat.size > BigInt(MAX_PICTURE_BYTES)) refuse("large");
    const now = await fs.promises.stat(await resolvePicture(real, folders), { bigint: true });
    if (now.ino !== stat.ino || now.dev !== stat.dev) refuse("unreadable");
    const bytes = Buffer.alloc(Number(stat.size));
    let got = 0;
    while (got < bytes.length) {
      const { bytesRead } = await handle.read(bytes, got, bytes.length - got, got);
      if (!bytesRead) refuse("unreadable");
      got += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

interface Copy { hash: string; size: number; w?: number; h?: number; at: number; gone?: boolean }
interface Index { copies: Record<string, Copy>; refs: Record<string, string> }

const T3_FOLDERS = () => {
  const home = process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");
  return [path.join(home, "projects"), path.join(home, "scratch"), path.join(home, "worktrees"), path.join(home, "userdata", "attachments")];
};

export class Pictures {
  private index: Index | null = null;
  /** Saves happen one at a time, so two replies cannot both use the last free space or copy one file twice. */
  private queue: Promise<unknown> = Promise.resolve();
  private shown = new Map<string, { text: string; copies: string[]; retryAt: number }>();
  private working = new Map<string, Promise<string>>();

  constructor(private readonly store: DuetStore) {}

  private get settingsFile() { return path.join(this.store.dataDir, "pictures.json"); }
  private get indexFile() { return path.join(this.store.getUploadsDir(), "pictures.json"); }

  /** The local settings, written with T3's own folders the first time. */
  settings(): { folders: string[]; maxTotalMB: number } {
    const fresh = { folders: T3_FOLDERS(), maxTotalMB: 1000 };
    let text: string;
    try {
      text = fs.readFileSync(this.settingsFile, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return { ...fresh, folders: [] };
      try { fs.writeFileSync(this.settingsFile, JSON.stringify(fresh, null, 2), { mode: 0o600, flag: "wx" }); } catch { /* next time */ }
      return fresh;
    }
    try {
      const raw = JSON.parse(text.replace(/^﻿/, "")) as { folders?: unknown; maxTotalMB?: unknown };
      const home = os.homedir();
      const folders = (Array.isArray(raw.folders) ? raw.folders : []).filter((f): f is string => {
        if (typeof f !== "string" || !path.isAbsolute(f) || /^[\\/]{2}/.test(f)) return false;
        // The whole user folder, or anything above it, is never meant.
        return !same(f, home) && !below(f, home);
      });
      return { folders, maxTotalMB: typeof raw.maxTotalMB === "number" && raw.maxTotalMB > 0 ? raw.maxTotalMB : fresh.maxTotalMB };
    } catch {
      console.warn("[Zeus] pictures.json can't be read, so no pictures are taken from this PC.");
      return { ...fresh, folders: [] };
    }
  }

  private load(): Index {
    if (this.index) return this.index;
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexFile, "utf8")) as Index;
      this.index = { copies: raw.copies ?? {}, refs: raw.refs ?? {} };
    } catch {
      this.index = { copies: {}, refs: {} };
    }
    return this.index;
  }

  private save(): void {
    const tmp = this.indexFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.load()), { mode: 0o600 });
    fs.renameSync(tmp, this.indexFile);
  }

  private url(id: string): string | null {
    const found = this.store.findUpload(id);
    if (!found) return null;
    const { w, h } = this.load().copies[id] ?? {};
    // The size lets the page keep the picture's place free until it has loaded.
    const name = encodeURIComponent(found.name).replace(/[()'*!~]/g, (c) => "%" + c.charCodeAt(0).toString(16));
    return `/api/uploads/${id}/${name}${w && h ? `#w=${w}&h=${h}` : ""}`;
  }

  /** Everything that still shows pictures in the chat or in documents. */
  private inChat(): string {
    const { messagesByChannel, artifacts } = this.store.getState();
    return JSON.stringify([messagesByChannel, artifacts]) + this.store.history.channels().map((c) => JSON.stringify(this.store.history.all(c))).join("");
  }

  /** Makes room by dropping copies that only an old session page used. Never one the chat still shows. */
  private makeRoom(size: number): void {
    const { copies } = this.load(), max = this.settings().maxTotalMB * 1024 * 1024;
    let over = Object.values(copies).reduce((sum, c) => sum + (c.gone ? 0 : c.size), 0) + size - max;
    if (over <= 0) return;
    const text = this.inChat(), drop: string[] = [];
    for (const [id, c] of Object.entries(copies).sort((a, b) => a[1].at - b[1].at)) {
      if (over <= 0) break;
      if (c.gone || Date.now() - c.at < FRESH_MS || text.includes(id)) continue;
      drop.push(id);
      over -= c.size;
    }
    if (over > 0) refuse("full");
    for (const id of drop) {
      for (const end of [".bin", ".meta.json"]) fs.rmSync(path.join(this.store.getUploadsDir(), id + end), { force: true });
      copies[id].gone = true;
    }
    this.shown.clear();
  }

  /** Zeus's copy of these bytes: the one it has, or a new one. Where they came from does not matter here. */
  private keep(bytes: Buffer, name: string): Promise<string> {
    const next = this.queue.then(() => {
      const info = inspectPicture(bytes) ?? refuse("type");
      if (info.w && info.h && (info.w * info.h > MAX_PIXELS || Math.max(info.w, info.h) > MAX_SIDE)) refuse("pixels");
      const { copies } = this.load(), hash = createHash("sha256").update(bytes).digest("hex");
      for (const [id, c] of Object.entries(copies)) {
        if (c.hash !== hash || c.gone || !this.store.findUpload(id)) continue;
        c.at = Date.now();
        return id;
      }
      this.makeRoom(bytes.length);
      const { id } = this.store.saveUpload({ name, mimeType: info.mime, buffer: bytes });
      copies[id] = { hash, size: bytes.length, w: info.w, h: info.h, at: Date.now() };
      this.save();
      return id;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  private async copyFrom(src: string): Promise<string> {
    const folders = { roots: this.settings().folders, dataDir: this.store.dataDir };
    let tries = [src];
    // Paths are written both ways: "my%20file.png", and "100%25.png" for a file really named so.
    if (/%[0-9a-f]{2}/i.test(src)) try { tries = [decodeURIComponent(src), src]; } catch { /* not encoded */ }
    let last: unknown;
    for (const one of tries) {
      let timer: NodeJS.Timeout | undefined;
      try {
        const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PictureRefused("unreadable")), READ_LIMIT_MS); });
        const bytes = await Promise.race([readPicture(one, folders), late]);
        return await this.keep(bytes, path.basename(one.replace(/\\/g, "/")));
      } catch (err) {
        last = err;
        if (!(err instanceof PictureRefused) || err.code !== "missing") break;
      } finally {
        clearTimeout(timer);
      }
    }
    throw last;
  }

  /** What to put in a picture's place: its address, or why there is none. */
  private async settle(src: string, ref?: string): Promise<{ id?: string; url?: string; why?: Refusal }> {
    try {
      const own = /^\/api\/uploads\/(att_[a-f0-9]+)\//i.exec(src)?.[1];
      const { refs, copies } = this.load();
      const id = own ?? (ref && refs[ref]) ?? "";
      if (id) {
        const url = this.url(id);
        if (url && copies[id]) copies[id].at = Date.now();
        return url ? { id, url } : { why: "gone" };
      }
      const made = await this.copyFrom(src);
      if (ref) {
        refs[ref] = made;
        this.save();
      }
      return { id: made, url: this.url(made)! };
    } catch (err) {
      if (!(err instanceof PictureRefused)) console.warn("[Zeus] A picture could not be copied:", (err as NodeJS.ErrnoException)?.code ?? "unknown error");
      return { why: err instanceof PictureRefused ? err.code : "unreadable" };
    }
  }

  private async settleAll(md: string, refFor?: (src: string) => string, keepOthers = false) {
    const done = new Map<string, Awaited<ReturnType<Pictures["settle"]>>>();
    for (const { src } of imagesIn(md)) {
      if (!done.has(src)) done.set(src, done.size >= MAX_PER_REPLY ? { why: "many" } : await this.settle(src, refFor?.(src)));
    }
    const rewrite = (text: string) => rewriteImages(text, ({ src, alt }) => {
      const got = done.get(src);
      if (!got) return null;
      if (got.url) return `![${alt}](${got.url})`;
      if (keepOthers) return null;
      return notShown(alt, REASONS[got.why!]);
    });
    return { done, rewrite };
  }

  /** Copies the pictures of a finished chat reply. The answer puts them into the reply's parts, without waiting. */
  async forReply(...parts: Array<string | undefined>): Promise<(text: string) => string> {
    return (await this.settleAll(parts.filter(Boolean).join("\n\n"))).rewrite;
  }

  /** The same for a document. What cannot be copied stays as it is written: it is the user's text, and is edited again. */
  async forDocument(...parts: string[]): Promise<(text: string) => string> {
    return (await this.settleAll(parts.join("\n\n"), undefined, true)).rewrite;
  }

  /** A finished message of a session, as its page shows it. Remembered by message, so the original may go. */
  async forItem(threadId: string, itemId: string, text: string): Promise<string> {
    if (!text.includes("![")) return text;
    const key = createHash("sha256").update(JSON.stringify([threadId, itemId, text])).digest("hex");
    const known = this.shown.get(key);
    if (known && Date.now() < known.retryAt) {
      const { copies } = this.load();
      for (const id of known.copies) if (copies[id]) copies[id].at = Date.now();
      return known.text;
    }
    const busy = this.working.get(key);
    if (busy) return busy;
    const work = (async () => {
      const { done, rewrite } = await this.settleAll(text, (src) => createHash("sha256").update(JSON.stringify([threadId, itemId, src])).digest("hex"));
      const all = [...done.values()];
      if (this.shown.size > 500) this.shown.clear();
      this.shown.set(key, { text: rewrite(text), copies: all.flatMap((d) => d.id ?? []), retryAt: all.some((d) => d.why) ? Date.now() + RETRY_MS : Infinity });
      return this.shown.get(key)!.text;
    })().finally(() => this.working.delete(key));
    this.working.set(key, work);
    return work;
  }
}
