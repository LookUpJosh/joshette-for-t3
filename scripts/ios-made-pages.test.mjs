// These exercise the real web client and the viewer's HTML policy in Chromium.
// WKWebView, process isolation, calls and real keyboards still require an iPhone.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { browser, phone, wait, zeus } from "./lib/realZeus.mjs";

const swift = fs.readFileSync("ios/Zeus/MadePageViewer.swift", "utf8");
const content = '<h1 style="background:#17a16b">Garden</h1><button onclick="this.textContent=42">Count</button>';
const skip = !browser && "no browser";

test("phone width: Make opens with the available native capabilities", { skip }, async t => {
  const z = await zeus(t, store => store.createArtifact({
    title: "Garden", type: "html", content, summary: "", pinnedToSidebar: false,
  }));
  const { cdp, js, go, until } = await phone(z);
  for (const build of ["web", "8", "9", "viewer"]) await t.test(build, async () => {
    const { identifier } = await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.pages = [];
      const handlers = { zeusBadge: { postMessage() {} } };
      if (${["9","viewer"].includes(build)}) handlers.zeusCall = { postMessage() {} };
      if (${build === "viewer"}) handlers.zeusPage = { postMessage(html) { pages.push(html); } };
      if (${build !== "web"}) window.webkit = { messageHandlers: handlers };
    ` });
    try {
      await go();
      const make = '[...document.querySelectorAll("button")].find(b => /^Make/.test(b.ariaLabel ?? b.innerText.trim()) && b.getClientRects().length)';
      assert.ok(await until(make + " != null"));
      await js(make + ".click()");
      const card = 'document.querySelector(".make-library-item button")';
      assert.ok(await until(card + '?.innerText.includes("Garden")'));
      assert.equal(await js("innerWidth"), 375);
      await js(card + ".click()");
      if (build !== "viewer") {
        const frame = 'document.querySelector(\'iframe[title="Garden"]\')';
        assert.ok(await until(frame + "?.offsetHeight > 100"));
        assert.deepEqual(await js(`(() => {const f=${frame}, r=f.getBoundingClientRect();
          return [f.srcdoc, f.sandbox.value, r.width > 200 && r.left >= 0 && r.right <= innerWidth && r.top < innerHeight, pages.length]})()`),
          [content, "allow-scripts", true, 0]);
        // A frame can have the right dimensions while completely blank. Its
        // renderer may be a separate process, so inspect the actual pixels.
        const clip = await js(`(() => {const r=${frame}.getBoundingClientRect();
          return {x:r.left+10, y:r.top, width:r.width-20, height:100, scale:1}})()`);
        let painted = false;
        for (let n = 0; n < 8 && !painted; n++) {
          await wait(150);
          const { data } = await cdp("Page.captureScreenshot", { clip });
          painted = await js(`(async () => {
            const img = new Image(); img.src="data:image/png;base64,${data}"; await img.decode();
            const ctx = document.createElement("canvas").getContext("2d");
            ctx.drawImage(img,0,0,100,100);
            const rgb = ctx.getImageData(0,0,100,100).data;
            let green = 0;
            for(let i=0; i<rgb.length; i+=4) if(rgb[i]===23 && rgb[i+1]===161 && rgb[i+2]===107) green++;
            return green > 500;
          })()`);
        }
        assert.ok(painted, "the preview painted the garden heading");
      } else {
        assert.ok(await until("pages.length === 1"));
        assert.deepEqual(await js("pages"), [content]);
        assert.equal(await js('document.querySelectorAll("iframe").length'), 0);
        const press = label => js(`[...document.querySelectorAll("button")].find(b => b.innerText.trim() === "${label}" && b.offsetWidth).click()`);
        await press("Edit");
        assert.ok(await until('!!document.querySelector("textarea[aria-label=\'Document text\']")'));
        await js(`const field = document.querySelector("textarea[aria-label='Document text']");
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "<p>New seeds</p>");
          field.dispatchEvent(new Event("input", { bubbles: true }))`);
        await press("Preview");
        assert.ok(await until("pages.length === 2"));
        assert.deepEqual(await js("pages"), [content, "<p>New seeds</p>"]);
      }
    } finally {
      await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    }
  });
});

test("viewer configuration keeps the shell out and gates loading", () => {
  const viewer = swift.slice(swift.indexOf("private struct PageContent"));
  assert.doesNotMatch(viewer, /messageHandlers|ScriptMessageHandler|loadFileURL|UIApplication|URLSession/);
  for (const guard of ["websiteDataStore = .nonPersistent()", "isLockdownModeEnabled = true",
    "delegate.hasRequiredGuards", "userContentController.add(list)", "setAllMediaPlaybackSuspended(true"]) {
    assert.ok(viewer.includes(guard) && viewer.indexOf(guard) < viewer.indexOf("view.loadHTMLString"), guard);
  }
  assert.match(viewer, /loadHTMLString\(Self.prefix \+ html, baseURL: nil\)/);
  assert.match(swift, /shell.isSameOriginMainFrame\(message.frameInfo\)/);
  const rules = JSON.parse(viewer.split('rules = #"""')[1].split('"""#')[0]);
  const action = url => rules.filter(rule => new RegExp(rule.trigger["url-filter"]).test(url)).at(-1)?.action.type;
  for (const scheme of ["http", "https", "file", "ws", "wss", "zeus", "tel", "blob"]) {
    assert.equal(action(scheme + "://example.invalid"), "block", scheme);
  }
  assert.equal(action("about:blank"), "ignore-previous-rules");
  assert.equal(action("data:image/png;base64,AA=="), "ignore-previous-rules");
});

test("the viewer's actual CSP and offline notice on invented pages", { skip }, async t => {
  const z = await zeus(t, () => {});
  const { cdp, js, until, setHold } = await phone(z);
  const source = swift.split('missingResourceNotice = """')[1].split('"""')[0];
  const prefix = swift.split('prefix = """')[1].split('"""')[0];
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source, worldName: "notice" });
  const probe = z.site + "/invented-probe";
  // Network.requestWillBeSent includes attempts cancelled by CSP. Fetch
  // interception occurs after policy checks and before any bytes are sent.
  let attempts = 0;
  setHold(path => {
    if (path === "/invented-probe") { attempts++; return "fail"; }
  });
  const load = async html => {
    attempts = 0;
    await cdp("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(html) });
    assert.ok(await until('document.readyState === "complete" && !!document.querySelector("#ready")'));
    await wait(150);
  };
  const notice = async () => JSON.stringify(await cdp("DOM.getDocument", { depth: -1, pierce: true })).includes("Some parts of this page");
  const ready = '<div id="ready"></div>';
  await load(prefix + ready + content);
  assert.equal(await notice(), false);
  assert.equal(await js('document.querySelector("button").click(); document.querySelector("button").textContent'), "42");
  await t.test("phone exercise with a simulated smaller viewport", async () => {
    // Standalone fixture. Keep the editor below the fold and exercise both ways back.
    const sample = `<h1 id="top">Orchard notebook</h1>
      <label>Trees <input type="range" oninput="document.querySelector('output').value=this.value"></label>
      <output>50</output>
      <div style="height:150vh"></div>
      <label>Field notes <textarea rows="5" style="font-size:18px"></textarea></label>
      <a href="https://example.invalid/">Off-site reference</a>
      <a href="#top">First entry</a>
      <button onclick="window.scrollTo(0,0)">Return to start</button>`;
    // Match loadHTMLString's about:blank document. Chromium can refuse
    // top-level data: navigations even when the target is a fragment.
    const { frameId } = await cdp("Page.navigate", { url: "about:blank" });
    await cdp("Page.setDocumentContent", { frameId, html: prefix + sample });
    await js('document.querySelector("textarea").focus()');
    await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 480, deviceScaleFactor: 2, mobile: true });
    const lines = "Plant another row\n".repeat(30);
    await cdp("Input.insertText", { text: lines });
    assert.equal(await js('document.activeElement.value'), lines);
    assert.ok(await until('document.activeElement.scrollTop > 0 && document.activeElement.getBoundingClientRect().bottom <= innerHeight'));
    await js('document.activeElement.blur()');
    await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    for (const selector of ["a[href='#top']", "button"]) {
      await js("scrollTo(0,document.documentElement.scrollHeight)");
      assert.ok(await until("scrollY > 300"));
      await js(`document.querySelector("${selector}").click()`);
      assert.ok(await until('document.querySelector("h1").getBoundingClientRect().top < 40 && scrollY < 40'),
        selector + " " + await js("JSON.stringify([location.hash, scrollY, innerHeight])"));
    }
  });
  for (const [name, html] of Object.entries({
    image: '<img src="' + probe + '">',
    script: '<script src="' + probe + '"></script>',
    styles: '<style>@import "' + probe + '";</style>',
    frame: '<iframe src="' + probe + '"></iframe>',
    request: '<script>fetch("' + probe + '").catch(()=>{})</script>',
    malformed: '<!-- fake head --><meta http-equiv="Content-Security-Policy" content="default-src *"><img src="' + probe + '">',
  })) await t.test(name, async () => {
    await load(ready + html);
    assert.ok(attempts > 0, "positive control must reach the network layer");
    await load(prefix + ready + html);
    assert.equal(attempts, 0);
    assert.equal(await notice(), true);
  });
});
