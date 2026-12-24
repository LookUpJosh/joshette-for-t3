// Pictures from the PC in replies: only allowed folders, only real pictures, one copy each. Made-up files, no live T3.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DuetStore } from "../server/src/store/db.ts";
import { DuetService } from "../server/src/duet/service.ts";
import { Pictures, localPath, resolvePicture } from "../server/src/duet/pictures.ts";
import { imagesIn, inspectPicture, rewriteImages } from "../server/src/duet/pictureText.ts";
import { CoordinatorContextManager } from "../server/src/duet/contextBuilder.ts";
import { T3McpClient } from "../server/src/t3/mcpClient.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComingPicture, Picture } from "../web/src/components/Picture.tsx";

const win = process.platform === "win32";
const GIF = (w = 40, h = 30, extra = 0) => { const b = Buffer.alloc(32 + extra); b.write("GIF89a", "latin1"); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8); return b; };
const PNG = (w = 40, h = 30) => { const b = Buffer.alloc(40); b.write("\x89PNG\r\n\x1a\n", "latin1"); b.write("IHDR", 12, "latin1"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };

function place(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zeus-pics-")));
  const ends = [];
  t.after(async () => { for (const end of ends) end(); await new Promise(r => setTimeout(r, 500)); fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const allowed = path.join(base, "allowed"), dataDir = path.join(allowed, "zeusdata"), secret = path.join(base, "secret");
  for (const d of [allowed, dataDir, secret]) fs.mkdirSync(d);
  const store = new DuetStore(dataDir);
  const settings = (more = {}) => fs.writeFileSync(path.join(dataDir, "pictures.json"), JSON.stringify({ folders: [allowed], ...more }));
  settings();
  const put = (rel, bytes = GIF(), root = allowed) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, bytes); return f; };
  const pictures = new Pictures(store);
  const reply = async md => (await pictures.forReply(md))(md);
  const copies = () => fs.readdirSync(store.getUploadsDir()).filter(f => f.endsWith(".bin"));
  return { base, allowed, dataDir, secret, store, settings, put, pictures, reply, copies, ends, folders: { roots: [allowed], dataDir } };
}
const OWN = /^!\[[^\]]*\]\(\/api\/uploads\/att_[a-f0-9]+\/[^)#]+#w=40&h=30\)$/;

test("a picture is copied, sized, and outlives its original", async t => {
  const p = place(t), f = p.put("a folder/pic (1).gif");
  for (const src of [f, f.replace(/\\/g, "/"), `<${f}>`, `${f} "A title"`, f.replace(/\\/g, "/").replace(/ /g, "%20"), "file:///" + f.replace(/\\/g, "/").replace(/^\//, "").replace(/ /g, "%20")]) {
    assert.match(await p.reply(`![A dance](${src})`), OWN, src);
  }
  assert.equal(p.copies().length, 1, "one copy, however it is written");
  fs.rmSync(f);
  const { id } = /uploads\/(?<id>att_\w+)/.exec(await p.reply(`![x](/api/uploads/${p.copies()[0].slice(0, -4)}/pic.gif)`)).groups;
  const kept = p.store.findUpload(id);
  assert.equal(kept.mimeType, "image/gif");
  assert.deepEqual(fs.readFileSync(kept.filePath), GIF());
});

test("the same bytes under another name use the same copy", async t => {
  const p = place(t);
  await p.reply(`![1](${p.put("one.gif")}) ![2](${p.put("two.gif")})`);
  assert.equal(p.copies().length, 1);
});

test("nothing outside the allowed folders is read, however the path is written", async t => {
  const p = place(t);
  const out = p.put("private.gif", GIF(), p.secret), beside = p.put("x.gif", GIF(), p.allowed + "-other");
  const tries = [out, beside, path.join(p.allowed, "..", "secret", "private.gif"), `${p.allowed}/../secret/private.gif`,
    `${p.allowed}/%2e%2e/secret/private.gif`, `${p.allowed}/..%2Fsecret%2Fprivate.gif`, "file:///" + out.replace(/\\/g, "/"), p.allowed, "/etc/passwd"];
  for (const src of tries) {
    const got = await p.reply(`![Mine](${src})`);
    assert.match(got, /^\*Picture “Mine” not shown: it isn't in a folder Zeus may read\.\*$/, src);
  }
  assert.equal(p.copies().length, 0);
});

test("network, device and odd paths are refused from their text alone", t => {
  const code = src => { try { localPath(src); return "ok"; } catch (e) { return e.code; } };
  for (const src of ["\\\\host\\share\\a.gif", "//host/share/a.gif", "file://host/share/a.gif", "file:////host/share/a.gif", "\\\\?\\C:\\a.gif", "\\\\.\\pipe\\x", "\\/host/a.gif"]) assert.equal(code(src), "network", src);
  for (const src of ["https://example.com/a.gif", "data:image/gif;base64,AAAA"]) assert.equal(code(src), "web");
  assert.equal(code("pics/a.gif"), "relative");
  assert.notEqual(code("/a\u0000.gif"), "ok");
  if (win) {
    assert.equal(code("C:\\a\\NUL"), "network");
    assert.equal(code("C:\\a\\com1.gif"), "network");
    assert.equal(code("C:\\a\\b.gif:hidden"), "unreadable");
    assert.equal(code("C:a.gif"), "relative");
  }
});

test("links cannot lead out, but may lead to another allowed place", async t => {
  const p = place(t);
  p.put("private.gif", GIF(), p.secret);
  p.put("real/ok.gif");
  const link = (to, name) => fs.symlinkSync(to, path.join(p.allowed, name), win ? "junction" : "dir");
  link(p.secret, "way-out");
  link(path.join(p.allowed, "real"), "way-round");
  link(path.join(p.allowed, "way-out"), "twice");
  link(path.join(p.allowed, "loop-b"), "loop-a");
  link(path.join(p.allowed, "loop-a"), "loop-b");
  for (const dir of ["way-out", "twice"]) await assert.rejects(resolvePicture(path.join(p.allowed, dir, "private.gif"), p.folders), { code: "outside" }, dir);
  await assert.rejects(resolvePicture(path.join(p.allowed, "loop-a", "x.gif"), p.folders), { code: "outside" });
  assert.equal(await resolvePicture(path.join(p.allowed, "way-round", "ok.gif"), p.folders), path.join(p.allowed, "real", "ok.gif"));
});

test("a file link out is refused too", async t => {
  const p = place(t), out = p.put("private.gif", GIF(), p.secret);
  try { fs.symlinkSync(out, path.join(p.allowed, "l.gif"), "file"); } catch { return t.skip("this account may not make file links"); }
  await assert.rejects(resolvePicture(path.join(p.allowed, "l.gif"), p.folders), { code: "outside" });
});

test("hidden folders and Zeus's own data stay closed, short names included", async t => {
  const p = place(t);
  for (const f of [p.put(".hidden/a.gif"), p.put("b/.git/a.gif"), p.put("zeusdata/a.gif"), p.put(".a.gif")]) {
    await assert.rejects(resolvePicture(f, p.folders), { code: "outside" }, f);
  }
  if (win) for (const short of ["HIDDEN~1/a.gif", "ZEUSDA~1/a.gif"]) await assert.rejects(resolvePicture(path.join(p.allowed, short), p.folders), short);
});

test("the contents decide, not the name", async t => {
  const p = place(t);
  for (const [name, bytes] of [["a.png", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>")], ["b.gif", Buffer.from("SECRET=1234567890abcdef")],
    ["c.jpg", Buffer.from("%PDF-1.7 and some more words")], ["d.gif", Buffer.alloc(0)], ["e.png", Buffer.from("\x89PNG\r\n\x1a\n and nothing", "latin1")]]) {
    assert.match(await p.reply(`![x](${p.put(name, bytes)})`), /not shown: it isn't a PNG, JPEG, GIF, WebP or AVIF picture/, name);
  }
  assert.match(await p.reply(`![x](${p.put("really-a-gif.txt")})`), OWN);
  assert.equal(p.store.findUpload(p.copies()[0].slice(0, -4)).mimeType, "image/gif");
});

test("sizes are read from every kind, turned photos included", () => {
  assert.deepEqual(inspectPicture(PNG(7, 9)), { mime: "image/png", w: 7, h: 9 });
  const riff = kind => { const b = Buffer.alloc(40); b.write("RIFF", 0, "latin1"); b.write("WEBP" + kind, 8, "latin1"); return b; };
  const x = riff("VP8X"); x.writeUIntLE(99, 24, 3); x.writeUIntLE(49, 27, 3);
  assert.deepEqual(inspectPicture(x), { mime: "image/webp", w: 100, h: 50 });
  const l = riff("VP8L"); l[20] = 0x2f; l.writeUInt32LE((49 << 14) | 99, 21);
  assert.deepEqual(inspectPicture(l), { mime: "image/webp", w: 100, h: 50 });
  const sof = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 50, 0, 100, 1, 1, 0x11, 0]);
  assert.deepEqual(inspectPicture(Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.alloc(8)])), { mime: "image/jpeg", w: 100, h: 50 });
  const tiff = Buffer.alloc(26); tiff.write("II*\0", "latin1"); tiff.writeUInt32LE(8, 4); tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x112, 10); tiff.writeUInt16LE(3, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(6, 18);
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from("Exif\0\0", "latin1"), tiff]);
  assert.deepEqual(inspectPicture(Buffer.concat([Buffer.from([0xff, 0xd8]), exif, sof, Buffer.alloc(8)])), { mime: "image/jpeg", w: 50, h: 100 });
  const ftyp = Buffer.alloc(24); ftyp.writeUInt32BE(24, 0); ftyp.write("ftypavif", 4, "latin1");
  const ispe = Buffer.alloc(20); ispe.writeUInt32BE(20, 0); ispe.write("ispe", 4, "latin1"); ispe.writeUInt32BE(100, 12); ispe.writeUInt32BE(50, 16);
  assert.deepEqual(inspectPicture(Buffer.concat([ftyp, ispe])), { mime: "image/avif", w: 100, h: 50 });
  ftyp.write("isom", 8, "latin1");
  assert.equal(inspectPicture(Buffer.concat([ftyp, ispe])), null, "a video");
});

test("too large, too many pixels, missing and too many pictures each say so", async t => {
  const p = place(t);
  assert.match(await p.reply(`![x](${p.put("big.gif", GIF(40, 30, 20 * 1024 * 1024))})`), /over 20 MB/);
  assert.match(await p.reply(`![x](${p.put("bomb.png", PNG(60000, 60000))})`), /too many pixels/);
  assert.match(await p.reply(`![](${path.join(p.allowed, "no.gif")})`), /^\*Picture not shown: the file isn't there\.\*$/);
  assert.match(await p.reply("![x](https://example.com/a.png)"), /doesn't load pictures from the web/);
  assert.match(await p.reply("![x](/api/uploads/att_000000000000/a.png)"), /copy was removed/);
  const many = Array.from({ length: 22 }, (_, i) => `![${i}](${p.put(`m${i}.gif`, GIF(40, 30, i))})`).join("\n");
  assert.equal((await p.reply(many)).match(/too many pictures/g).length, 2);
});

test("a full store refuses rather than drops what the chat shows, and lets old session copies go", async t => {
  const p = place(t);
  p.settings({ maxTotalMB: 0.001 });
  const chat = await p.reply(`![chat](${p.put("1.gif", GIF(40, 30, 400))})`);
  p.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: chat });
  const page = `![page](${p.put("2.gif", GIF(40, 30, 401))})`;
  assert.match(await p.pictures.forItem("t", "i", page), OWN);
  const third = `![new](${p.put("3.gif", GIF(40, 30, 402))})`;
  assert.match(await p.reply(third), /space for pictures is full/, "both are recent");
  assert.equal(p.copies().length, 2);
  for (const c of Object.values(p.pictures.load().copies)) c.at -= 2 * 3_600_000;
  assert.match(await p.reply(third), OWN);
  assert.ok(p.store.findUpload(/att_\w+/.exec(chat)[0]), "the chat keeps its picture");
  assert.match(await p.pictures.forItem("t", "i", page), /copy was removed/);
  for (const c of Object.values(p.pictures.load().copies)) c.at -= 2 * 3_600_000;
  p.store.addMessage({ channelId: "everything", role: "assistant", source: "chat", content: await p.reply(third) });
  assert.match(await p.reply(`![4](${p.put("4.gif", GIF(40, 30, 403))})`), /is full/);
});

test("a session's picture stays after its original and after a restart", async t => {
  const p = place(t), f = p.put("s.gif"), text = `Here: ![s](${f})`;
  const first = await p.pictures.forItem("t", "i", text);
  assert.match(first, /api\/uploads/);
  fs.rmSync(f);
  assert.equal(await new Pictures(p.store).forItem("t", "i", text), first);
  assert.match(await new Pictures(p.store).forItem("t", "other", text), /isn't there/);
});

test("code is left alone, and unclosed or hostile Markdown does not hang", () => {
  for (const md of ["`![a](C:/x.png)`", "```\n![a](C:/x.png)\n```", "~~~md\n![a](C:/x.png)", "\\![a](C:/x.png)", "``![a](C:/x.png) ` ``", "![a] (C:/x.png)", "![a](C:/x"]) assert.deepEqual(imagesIn(md), [], md);
  assert.deepEqual(imagesIn("[![a](C:/x y (1).png)](https://e.com) ` ![b](<D:/z.gif>)"), [{ alt: "a", src: "C:/x y (1).png" }, { alt: "b", src: "D:/z.gif" }]);
  assert.equal(rewriteImages("a ![x](1.png)\nb", () => "Y"), "a Y\nb");
  const at = Date.now();
  for (const bad of ["![", "`", "![a](", "[`![", "``` \n"]) rewriteImages(bad.repeat(15_000), () => "");
  assert.ok(Date.now() - at < 3000, `${Date.now() - at} ms`);
});

test("settings: T3's folders at first, never the whole user folder, none when damaged", t => {
  const p = place(t), file = path.join(p.dataDir, "pictures.json");
  fs.rmSync(file);
  assert.equal(p.pictures.settings().folders.length, 4);
  assert.ok(fs.existsSync(file));
  p.settings({ folders: [os.homedir(), path.dirname(os.homedir()), path.parse(os.homedir()).root, "\\\\host\\share", "relative", p.allowed] });
  assert.deepEqual(p.pictures.settings().folders, [p.allowed]);
  fs.writeFileSync(file, "{");
  assert.deepEqual(p.pictures.settings().folders, []);
});

/** Zeus with a fake T3 that answers every message with `reply`. */
function zeus(t, p, reply) {
  const service = new DuetService(p.store), client = new T3McpClient("http://127.0.0.1:1", "test"), sent = [];
  p.store.updateSettings({ coordinatorThreadId: "chief" });
  const items = [];
  client.callTool = async (name, args) => {
    if (name === "t3_thread_send") { sent.push(args.message); items.push({ position: items.length + 1, itemId: "i" + items.length, runId: "r1", type: "assistant_message", role: "assistant", status: "completed", text: reply }); return { threadId: "chief", runId: "r1" }; }
    if (name === "t3_pending_request") return { requests: [] };
    if (name !== "t3_thread_read") return {};
    const list = items.filter(i => i.position > (args.afterPosition ?? -1));
    return { thread: { threadId: args.threadId, status: "completed" }, recentRuns: sent.length ? [{ runId: "r1", status: "completed" }] : [], items: list, nextPosition: list.at(-1)?.position ?? args.afterPosition ?? 0, hasMore: false };
  };
  Object.assign(service, { client, ensureCoordinatorThread: async () => "chief", syncFromT3: async () => {} });
  p.ends.push(() => service.stop());
  return { service, sent, items };
}

test("chat, a channel and a session page show the copy, never the path", async t => {
  const p = place(t), f = p.put("dance.gif"), z = zeus(t, p, `Look:\n\n![Dance](${f})\n\n\`\`\`duet-detail\nMore ![Dance](${f})\n\`\`\``);
  const channel = p.store.createChannel({ name: "garden", description: "" });
  const msg = await z.service.sendChatMessage({ channelId: channel.id, content: "Show me", source: "chat" });
  assert.match(msg.content, /^Look:\n\n!\[Dance\]\(\/api\/uploads\/att_\w+\/dance\.gif#w=40&h=30\)$/);
  assert.match(msg.detail, /^More !\[Dance\]\(\/api\/uploads/);
  const page = await z.service.getThreadDetail("chief");
  assert.match(page.items[0].text, /api\/uploads/);
  assert.equal(p.copies().length, 1);
  assert.match(z.sent[0], /by its full path/);
  assert.ok(z.sent[0].includes(p.allowed));
});

test("a reply that is still being written is not touched", async t => {
  const p = place(t), z = zeus(t, p, "");
  z.items.push({ position: 1, itemId: "a", role: "assistant", type: "assistant_message", status: "streaming", text: `![x](${p.put("x.gif")})` });
  const page = await z.service.getThreadDetail("chief");
  assert.doesNotMatch(page.items[0].text, /api\/uploads/);
  assert.equal(p.copies().length, 0);
});

test("without folders the instructions say nothing about pictures", () => {
  const base = { mode: "chat", coordId: "c", channel: { id: "everything", name: "everything" }, userMessage: "Hi", projects: [], threads: [], memories: [], loops: [], rules: [], channelMessages: [] };
  assert.doesNotMatch(new CoordinatorContextManager().buildEnvelope(base).message, /picture/i);
});

test("the page loads only Zeus's copies, with their place kept free", () => {
  const html = (C, props) => renderToStaticMarkup(createElement(C, props));
  assert.match(html(Picture, { src: "/api/uploads/att_0a1b2c/x.gif#w=40&h=30", alt: "A" }), /^<img src="[^"]*" alt="A" width="40" height="30" loading="lazy"/);
  assert.match(html(Picture, { src: "/api/uploads/att_0a1b2c/x.gif" }), /^<img/);
  for (const src of ["", undefined, "https://example.com/a.png", "/api/state", "/api/uploads/../state", "//host/a.png"]) {
    assert.match(html(Picture, { src, alt: "A" }), /^<em[^>]*>Picture “A” not shown/, String(src));
  }
  assert.match(html(ComingPicture, { alt: "A" }), /on its way/);
});
