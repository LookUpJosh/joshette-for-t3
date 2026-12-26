// Words that are pasted together with a picture. The browser itself puts pasted words in a box, unless the page stops
// it, and it does so for real pastes only. So the test looks at whether the page stopped it, in both message boxes.
import test from "node:test";
import assert from "node:assert/strict";
import * as files from "../web/src/files.ts";
import { zeus, phone, browser } from "./lib/realZeus.mjs";

const clip = (text, ...names) => ({ getData: (kind) => (kind === "text/plain" ? text : ""),
  items: [...(text ? [{ kind: "string" }] : []), ...names.map((name) => ({ kind: "file", getAsFile: () => new File(["x"], name) }))] });

test("words count when they were written, not when they are only the name of the copied file", () => {
  for (const [data, words, count] of [
    [clip("Look at the beds", "image.png"), true, 1], [clip("", "image.png"), false, 1], [clip("Only words"), true, 0], [null, false, 0],
    [clip("beds.png", "beds.png"), false, 1], [clip("C:\\garden\\beds.png\r\n/home/me/paths.png", "beds.png", "paths.png"), false, 2], [clip(" \n", "image.png"), false, 1],
  ]) {
    const got = files.pasted(data);
    assert.deepEqual([got.words, got.files.length], [words, count]);
  }
});

for (const [box, at] of [["the chat", "/"], ["a session", "/?session=t1"]]) test(`the real app, ${box}: a paste of words and a picture keeps both, and a picture alone still goes in as a file`, { skip: !browser && "no browser" }, async (t) => {
  const z = await zeus(t, () => {}), p = await phone(z);
  await p.go(null, at);
  const area = at === "/" ? `document.querySelector("textarea")` : `document.querySelector('textarea[placeholder="Reply"]')`;
  assert.ok(await p.until(`Boolean(${area})`), "the message box is there");
  const paste = (text) => p.js(`(() => { const d = new DataTransfer(); ${text ? `d.setData("text/plain", ${JSON.stringify(text)});` : ""}
    d.items.add(new File([Uint8Array.from(atob("R0lGODlhAQABAAAAACw="), c => c.charCodeAt(0))], "image.gif", { type: "image/gif" }));
    const e = new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }); ${area}.dispatchEvent(e); return e.defaultPrevented; })()`);
  const pictures = (n) => p.until(`document.querySelectorAll('img[src^="blob:"]').length === ${n}`);
  assert.equal(await paste("Look at the beds"), false, "the browser may put the words in");
  assert.ok(await pictures(1), "and the picture is there");
  assert.equal(await paste(""), true);
  assert.ok(await pictures(2));
});
