// An iPhone-sized browser for the bench, kept open between commands.
//   node scripts/bench/phone.mjs <folder> open [url]   start it (375x812, touch, 3x), signed in to the bench Zeus
//   ... eval "<js>"          run JavaScript in the page (await works) and print the result
//   ... tap "<css or text=Words or label=Aria label>"    a real touch, refused if something else covers it
//   ... type "<words>"       types into the focused field     ... key Enter|Backspace|Escape
//   ... text                 what the page says               ... buttons   every visible button with its name
//   ... shot <file.png>      a picture                        ... offline / online     cut the phone's connection
//   ... drag x1 y1 x2 y2     a finger slide                   ... dark / light         ... reload   ... close
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { TEST_BROWSER_FLAGS } from "../lib/browser.mjs";
const [folder, cmd, ...rest] = process.argv.slice(2);
const dir = path.resolve(folder), profile = path.join(dir, "browser"), portFile = path.join(profile, "DevToolsActivePort");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));
// One process keeps the connection: size, touch and theme end with it, and the page would jump between commands.
const doorFile = path.join(dir, "phone-port"), script = process.argv[1];
if (cmd !== "keep") {
  if (cmd === "open") {
    fs.rmSync(doorFile, { force: true });
    spawn(process.execPath, [script, folder, "keep"], { stdio: "ignore", detached: true, windowsHide: true }).unref();
    for (let i = 0; i < 200 && !fs.existsSync(doorFile); i++) await sleep(150);
  }
  const r = await fetch(`http://127.0.0.1:${fs.readFileSync(doorFile, "utf8")}`, { method: "POST", body: JSON.stringify([cmd, ...rest.map((x, i) => (cmd === "shot" && !i ? path.resolve(x) : x))]) });
  const text = await r.text();
  if (text) console.log(text);
  process.exit(r.ok ? 0 : 1);
}
fs.rmSync(portFile, { force: true });
spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "--hide-scrollbars", "--autoplay-policy=no-user-gesture-required",
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "about:blank"], { stdio: "ignore", detached: true }).unref();
for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(150);
await sleep(300);
const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page" && !x.url.startsWith("chrome-extension:"));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let n = 0, said = []; const open = new Map(), say = (...x) => said.push(x.join(" "));
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === "Page.javascriptDialogOpening") { said.push("dialog: " + m.params.message); cdp("Page.handleJavaScriptDialog", { accept: true }); } open.get(m.id)?.(m); };
const cdp = (method, params = {}) => new Promise((r, j) => { const id = ++n; open.set(id, (m) => m.error ? j(new Error(m.error.message)) : r(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const run = async (expression) => {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, replMode: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const touch = (type, x, y) => cdp("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
await cdp("Page.enable");
// BENCH_WIDTH=320 tries a narrower phone.
await cdp("Emulation.setDeviceMetricsOverride", { width: Number(process.env.BENCH_WIDTH ?? 375), height: 812, deviceScaleFactor: 3, mobile: true });
await cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1", platform: "iPhone" });
await cdp("Page.bringToFront");
const themeFile = path.join(dir, "theme"), offlineFile = path.join(dir, "offline");
const theme = () => cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: fs.existsSync(themeFile) ? fs.readFileSync(themeFile, "utf8") : "dark" }] });
await theme();
await cdp("Network.enable");
const net = () => cdp("Network.emulateNetworkConditions", { offline: fs.existsSync(offlineFile), latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await net();
const act = async ([cmd, ...rest]) => {
if (cmd === "open") {
  const url = rest[0] ?? "http://127.0.0.1:4410";
  await cdp("Page.navigate", { url }); await sleep(1500);
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(dir, "data", "auth.json"), "utf8"));
  say("signed in:", await run(`(await fetch("/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:${JSON.stringify(accessToken)},accessToken:${JSON.stringify(accessToken)}})})).status`));
  await cdp("Page.navigate", { url }); await sleep(2500);
  say((await run("document.body.innerText")).slice(0, 600));
} else if (cmd === "eval") say(JSON.stringify(await run(rest[0]), null, 1));
else if (cmd === "text") say(await run("document.body.innerText"));
else if (cmd === "buttons") say((await run(`[...document.querySelectorAll('button,a,input,textarea,select,[role=button]')].filter(b=>b.checkVisibility()).map(b=>{const r=b.getBoundingClientRect();return b.tagName.toLowerCase()+(b.disabled?" (off)":"")+" ["+[r.x,r.y,r.width,r.height].map(Math.round)+"] "+(b.ariaLabel||b.innerText||b.placeholder||b.title||"NO NAME").replace(/\\s+/g," ").slice(0,90)})`)).join("\n"));
else if (cmd === "tap") {
  const at = await run(`(()=>{const q=${JSON.stringify(rest[0])},all=[...document.querySelectorAll("button,a,[role=button],label,summary,input,textarea,select,li,div,span,p")].filter(e=>e.checkVisibility());
    const el=q.startsWith("text=")?all.filter(e=>e.innerText?.trim()===q.slice(5)).at(-1)??all.filter(e=>e.innerText?.includes(q.slice(5))).at(-1):q.startsWith("label=")?all.find(e=>e.ariaLabel===q.slice(6)):[...document.querySelectorAll(q)].find(e=>e.checkVisibility());
    if(!el)return null;let r=el.getBoundingClientRect();if(r.top<0||r.bottom>innerHeight){el.scrollIntoView({block:"center"});r=el.getBoundingClientRect()}
    const x=r.x+r.width/2,y=r.y+r.height/2,top=document.elementFromPoint(x,y);return{x,y,hit:Boolean(top&&(el.contains(top)||top.contains(el))),top:top?.outerHTML.slice(0,160)}})()`);
  if (!at) throw new Error("Nothing like that on the page");
  if (!at.hit) throw new Error(`Covered or off the screen at ${at.x},${at.y}, by ${at.top}`);
  await touch("touchStart", at.x, at.y); await touch("touchEnd"); await sleep(400);
} else if (cmd === "drag") {
  const [a, b, c, d] = rest.map(Number); await touch("touchStart", a, b);
  for (let i = 1; i <= 12; i++) { await touch("touchMove", a + ((c - a) * i) / 12, b + ((d - b) * i) / 12); await sleep(16); }
  await touch("touchEnd"); await sleep(500);
} else if (cmd === "type") await cdp("Input.insertText", { text: rest[0] });
else if (cmd === "key") for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: rest[0], code: rest[0], windowsVirtualKeyCode: { Enter: 13, Backspace: 8, Escape: 27, Tab: 9 }[rest[0]], ...(rest[0] === "Enter" && type === "keyDown" ? { text: "\r" } : {}) });
else if (cmd === "shot") { await sleep(450); /* the theme is set again on connecting; let colour fades end before the picture */ fs.writeFileSync(path.resolve(rest[0]), Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64")); }
else if (cmd === "offline" || cmd === "online") { cmd === "offline" ? fs.writeFileSync(offlineFile, "") : fs.rmSync(offlineFile, { force: true }); await net(); }
else if (cmd === "dark" || cmd === "light") { fs.writeFileSync(themeFile, cmd); await theme(); }
else if (cmd === "reload") { await cdp("Page.reload"); await sleep(2000); }
else if (cmd === "close") await cdp("Browser.close").catch(() => {});
else say("Unknown command", cmd);
};
let last = Promise.resolve();
const door = http.createServer(async (req, res) => {
  let body = ""; for await (const part of req) body += part;
  last = last.then(async () => {
    said = []; let ok = true;
    try { await act(JSON.parse(body)); } catch (err) { ok = false; say(String(err?.message ?? err)); }
    res.writeHead(ok ? 200 : 500); res.end(said.join("\n"));
    if (JSON.parse(body)[0] === "close") setTimeout(() => process.exit(0), 200);
  });
}).listen(0, "127.0.0.1", () => fs.writeFileSync(doorFile, String(door.address().port)));
ws.onclose = () => process.exit(0);
