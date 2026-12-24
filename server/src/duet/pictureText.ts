/** The parts of `pictures.ts` that touch no files: finding pictures in Markdown, and telling what a file really is. */

export interface FoundImage { alt: string; src: string }

/** One `![alt](address)` starting at `i`. More forgiving than Markdown: a path may hold spaces. */
function imageAt(md: string, i: number): (FoundImage & { end: number }) | null {
  let depth = 1, at = i + 2;
  for (const stop = Math.min(md.length, i + 2000); at < stop && depth; at++) {
    if (md[at] === "\\") at++;
    else if (md[at] === "[") depth++;
    else if (md[at] === "]") depth--;
    else if (md[at] === "\n" && /^\n[ \t]*\n/.test(md.slice(at, at + 40))) return null;
  }
  if (depth || md[at] !== "(") return null;
  const alt = md.slice(i + 2, at - 1);
  const line = md.slice(at + 1, at + 3000).split(/\r?\n/, 1)[0];
  const angled = /^[ \t]*<([^<>]*)>[ \t]*(?:"[^"]*"|'[^']*')?[ \t]*\)/.exec(line);
  if (angled) return { alt, src: angled[1].trim(), end: at + 1 + angled[0].length };
  let open = 1, to = 0;
  for (; to < line.length; to++) {
    if (line[to] === "(") open++;
    else if (line[to] === ")" && --open === 0) break;
  }
  if (open) return null;
  const src = line.slice(0, to).replace(/[ \t]+(?:"[^"]*"|'[^']*')[ \t]*$/, "").trim();
  return src ? { alt, src, end: at + 1 + to + 1 } : null;
}

/** Replaces each picture outside code. `null` leaves one as it is. */
export function rewriteImages(md: string, fn: (image: FoundImage) => string | null): string {
  if (!md.includes("![")) return md;
  let out = "", i = 0, paragraph = 0;
  const copyTo = (end: number) => { out += md.slice(i, end); i = end; };
  while (i < md.length) {
    if (i === 0 || md[i - 1] === "\n") {
      const eol = md.indexOf("\n", i), line = md.slice(i, eol < 0 ? md.length : eol);
      const fence = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
      if (fence) {
        const close = new RegExp(`^ {0,3}\\${fence[0]}{${fence.length},}[ \\t]*\\r?$`);
        let from = eol < 0 ? md.length : eol + 1;
        for (;;) {
          if (from >= md.length) { from = md.length; break; }
          const next = md.indexOf("\n", from), end = next < 0 ? md.length : next;
          const closes = close.test(md.slice(from, end));
          from = next < 0 ? md.length : next + 1;
          if (closes) break;
        }
        copyTo(from);
        continue;
      }
    }
    const c = md[i];
    if (c === "\\") { copyTo(Math.min(md.length, i + 2)); continue; }
    if (c === "`") {
      let n = 1;
      while (md[i + n] === "`") n++;
      if (i >= paragraph) {
        const blank = md.slice(i).search(/\n[ \t]*\r?\n/);
        paragraph = blank < 0 ? md.length : i + Math.max(1, blank);
      }
      let end = i + n;
      for (let at = i + n; at < paragraph;) {
        if (md[at] !== "`") { at++; continue; }
        let m = 1;
        while (md[at + m] === "`") m++;
        at += m;
        if (m === n) { end = at; break; }
      }
      copyTo(end);
      continue;
    }
    const image = c === "!" && md[i + 1] === "[" ? imageAt(md, i) : null;
    if (image) {
      out += fn(image) ?? md.slice(i, image.end);
      i = image.end;
      continue;
    }
    copyTo(i + 1);
  }
  return out;
}

export function imagesIn(md: string): FoundImage[] {
  const found: FoundImage[] = [];
  rewriteImages(md, ({ alt, src }) => { found.push({ alt, src }); return null; });
  return found;
}

export interface PictureInfo { mime: string; w?: number; h?: number }

/** What the bytes really are, whatever the file is called. Null for anything but the five kinds Zeus shows. */
export function inspectPicture(b: Buffer): PictureInfo | null {
  const word = (at: number, n = 4) => b.toString("latin1", at, at + n);
  const sized = (mime: string, w: number, h: number): PictureInfo | null => w > 0 && h > 0 ? { mime, w, h } : null;
  if (b.length < 16) return null;

  if (word(0, 8) === "\x89PNG\r\n\x1a\n") return b.length >= 24 && word(12) === "IHDR" ? sized("image/png", b.readUInt32BE(16), b.readUInt32BE(20)) : null;

  if (/^GIF8[79]a$/.test(word(0, 6))) return sized("image/gif", b.readUInt16LE(6), b.readUInt16LE(8));

  if (word(0) === "RIFF" && word(8) === "WEBP") {
    if (b.length < 30) return null;
    if (word(12) === "VP8X") return sized("image/webp", b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
    if (word(12) === "VP8L" && b[20] === 0x2f) { const v = b.readUInt32LE(21); return sized("image/webp", (v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1); }
    if (word(12) === "VP8 " && b[23] === 0x9d && b[24] === 1 && b[25] === 0x2a) return sized("image/webp", b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    return null;
  }

  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let turned = false;
    for (let at = 2; at + 9 < b.length;) {
      if (b[at] !== 0xff) return null;
      const kind = b[at + 1];
      if (kind === 0xff) { at++; continue; }
      const size = b.readUInt16BE(at + 2);
      if (size < 2) return null;
      if (kind === 0xe1 && word(at + 4, 6) === "Exif\0\0") turned ||= isTurned(b.subarray(at + 10, at + 2 + size));
      if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) {
        const h = b.readUInt16BE(at + 5), w = b.readUInt16BE(at + 7);
        return turned ? sized("image/jpeg", h, w) : sized("image/jpeg", w, h);
      }
      if (kind === 0xda || kind === 0xd9) return null;
      at += 2 + size;
    }
    return null;
  }

  if (word(4) === "ftyp") {
    const end = Math.min(b.readUInt32BE(0), b.length, 256), brands = [word(8)];
    for (let at = 16; at + 4 <= end; at += 4) brands.push(word(at));
    if (!brands.some((x) => x === "avif" || x === "avis")) return null;
    // The largest size listed is the whole picture; the others are its tiles or its small preview.
    let w = 0, h = 0;
    const head = b.subarray(0, 65_536);
    for (let at = head.indexOf("ispe"); at >= 0 && at + 16 <= head.length; at = head.indexOf("ispe", at + 4)) {
      const x = head.readUInt32BE(at + 8), y = head.readUInt32BE(at + 12);
      if (x * y > w * h) { w = x; h = y; }
    }
    return sized("image/avif", w, h);
  }
  return null;
}

/** The camera was held sideways: browsers turn the picture, so its sides change places. */
function isTurned(tiff: Buffer): boolean {
  if (tiff.length < 14) return false;
  const little = tiff.toString("latin1", 0, 2) === "II";
  const u16 = (at: number) => at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const start = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let n = 0, count = u16(start); n < count && n < 200; n++) {
    const at = start + 2 + n * 12;
    if (u16(at) === 0x0112) return u16(at + 8) >= 5 && u16(at + 8) <= 8;
  }
  return false;
}
