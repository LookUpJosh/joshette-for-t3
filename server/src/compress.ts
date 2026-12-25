import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { NextFunction, Request, Response } from "express";

export type Encoding = "br" | "gzip";

/** The best way to pack an answer that this browser reads. Browsers offer brotli over HTTPS only. */
export function pickEncoding(header: string | string[] | undefined, known: readonly Encoding[] = ["br", "gzip"]): Encoding | null {
  const offered = new Map(String(header ?? "").split(",").map((part) => {
    const [name, ...rest] = part.trim().toLowerCase().split(";");
    const q = rest.map((r) => /^\s*q=([\d.]+)/.exec(r)?.[1]).find(Boolean);
    return [name.trim(), q === undefined ? 1 : Number(q)] as const;
  }));
  return known.find((e) => (offered.get(e) ?? offered.get("*") ?? 0) > 0) ?? null;
}

const { constants: Z } = zlib;
const MIN_BYTES = 1400;

/** Packs the JSON answers. Sign-in answers carry secrets and stay as they are; sound and pictures are packed already. */
export function compressJson(req: Request, res: Response, next: NextFunction): void {
  const encoding = pickEncoding(req.headers["accept-encoding"]);
  if (!encoding || req.path.startsWith("/auth")) return next();
  const plain = res.json.bind(res);
  res.json = (body: unknown) => {
    const text = JSON.stringify(body);
    if (!text || Buffer.byteLength(text) < MIN_BYTES || res.headersSent) return plain(body);
    const done = (err: Error | null, packed: Buffer) => {
      if (res.destroyed || res.headersSent) return;
      if (err) return void plain(body);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Encoding", encoding);
      res.vary("Accept-Encoding");
      res.setHeader("Content-Length", packed.length);
      res.end(packed);
    };
    if (encoding === "br") zlib.brotliCompress(text, { params: { [Z.BROTLI_PARAM_QUALITY]: 5, [Z.BROTLI_PARAM_SIZE_HINT]: text.length } }, done);
    else zlib.gzip(text, done);
    return res;
  };
  next();
}

/**
 * How the live stream is packed: gzip, never brotli. A WebKit browser held a brotli stream back for seconds, and an app on
 * the Home Screen does not always say which browser it is, so every browser gets the same.
 */
export const streamEncoding = (header: string | string[] | undefined): "gzip" | null =>
  pickEncoding(header, ["gzip"]) as "gzip" | null;

/**
 * Writes an event stream, packed when the browser can read that. Every event leaves at once: the packer is flushed after
 * each. A sync flush does that and keeps what gzip remembers; the usual full flush would forget it each time.
 */
export function eventWriter(req: Request, res: Response): { write: (text: string) => void; end: () => void } {
  const encoding = req.query.plain ? null : streamEncoding(req.headers["accept-encoding"]);
  if (!encoding) return { write: (text) => void res.write(text), end: () => {} };
  res.setHeader("Content-Encoding", encoding);
  res.vary("Accept-Encoding");
  const packer = zlib.createGzip();
  let over = false;
  packer.on("data", (part: Buffer) => { if (!over) res.write(part); });
  packer.on("error", () => { over = true; res.destroy(); });
  return {
    write: (text) => {
      if (over) return;
      packer.write(text);
      packer.flush(Z.Z_SYNC_FLUSH);
    },
    end: () => { over = true; packer.destroy(); },
  };
}

/** The page with the user's chosen theme on it, so its starting screen has the right colours before any script runs. */
export const startPage = (html: string, theme?: string): string =>
  theme === "dark" || theme === "light" ? html.replace("<html ", `<html data-theme="${theme}" `) : html;

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8",
};

/** Sends the packed copy of a page file that the build made next to it (see web/vite.config.ts), when there is one. */
export function packedFiles(webDist: string) {
  const packed = new Set<string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(br|gz)$/.test(e.name)) packed.add("/" + path.relative(webDist, full).split(path.sep).join("/"));
    }
  };
  walk(webDist);
  return (req: Request, res: Response, next: NextFunction): void => {
    const type = TYPES[path.extname(req.path)];
    if (!type || (req.method !== "GET" && req.method !== "HEAD")) return next();
    const encoding = pickEncoding(req.headers["accept-encoding"]);
    const copy = `${req.path}.${encoding === "br" ? "br" : "gz"}`;
    if (!packed.has(req.path + ".gz")) return next();
    res.vary("Accept-Encoding");
    if (!encoding || !packed.has(copy)) return next();
    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Content-Type", type);
    req.url = copy + req.url.slice(req.path.length);
    next();
  };
}
