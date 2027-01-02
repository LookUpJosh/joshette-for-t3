import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { build as buildPage } from "vite";
import { DuetStore } from "../../server/src/store/db.ts";
import { clearAway, TEST_BROWSER_FLAGS } from "./browser.mjs";

const root = process.cwd();
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

/** The real server and the real page files, with nothing of T3 to find. */
export async function zeus(t, seed, { hideBrowsers = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-load-")), data = path.join(dir, "data"), web = path.join(dir, "dist", "web");
  await buildPage({ configFile: path.join(root, "web/vite.config.ts"), logLevel: "silent", build: { outDir: web, emptyOutDir: true } });
  const store = new DuetStore(data);
  store.updateSettings({ onboarded: true });
  seed(store);
  store.flush();
  const port = await freePort(), site = `http://127.0.0.1:${port}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ZEUS|DUET|JOSHETTE|T3|NODE_TEST)/i.test(k)));
  // Set these inside the child. Windows may restore ProgramFiles at spawn.
  const preload = hideBrowsers ? ["--import", "data:text/javascript," + encodeURIComponent(
    'for (const key of ["ProgramFiles","ProgramW6432","ProgramFiles(x86)","LOCALAPPDATA","CHROME_PATH"]) delete process.env[key];'
  )] : [];
  const proc = spawn(process.execPath, [...preload, "--import", import.meta.resolve("tsx"), path.join(root, "server/src/index.ts")],
    { cwd: dir, stdio: "ignore", env: { ...env, ZEUS_PORT: String(port), ZEUS_DATA_DIR: data, T3CODE_HOME: path.join(dir, "no-t3"), ZEUS_PUSH_FAKE: "1" } });
  // The browser goes first: deleting a folder it still uses blocks this process for as long as it retries.
  const closing = [];
  t.after(async () => {
    for (const close of closing) await close();
    const gone = new Promise((r) => proc.once("exit", r)); proc.kill("SIGKILL"); await gone;
    await clearAway(dir);
  });
  for (let i = 0; ; i++) { try { if ((await fetch(`${site}/api/health`)).ok) break; } catch { if (i > 150) throw new Error("no server"); } await wait(100); }
  const { accessToken } = JSON.parse(fs.readFileSync(path.join(data, "auth.json"), "utf8"));
  const login = await fetch(`${site}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: accessToken, accessToken }) });
  return { closing, dir, data, web, site, port, cookie: login.headers.getSetCookie()[0].split(";")[0] };
}

export const browser = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && fs.existsSync(p));

/**
 * A phone-sized browser on that Zeus. `phone.hold(url)` decides about each request: "fail", { status, body } to answer
 * it here, anything else true to keep it waiting. `phone.asked` lists the addresses it asked for.
 */
export async function phone(z) {
  const profile = path.join(z.dir, "browser");
  const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", ...TEST_BROWSER_FLAGS, `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "about:blank"], { stdio: "ignore" });
  let port;
  for (let i = 0; i < 100 && !port; i++) { await wait(150); try { port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* starting */ } }
  let page;
  for (let i = 0; i < 50 && !page; i++) { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page" && x.url === "about:blank"); if (!page) await wait(100); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let n = 0, asked = [], held = [], hold = null; const open = new Map();
  const cdp = (method, params = {}) => new Promise((r) => { const id = ++n; open.set(id, (m) => r(m.result)); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Network.requestWillBeSent") asked.push(m.params.request.url.replace(z.site, "").split("?")[0]);
    if (m.method === "Fetch.requestPaused") {
      const { requestId, request } = m.params;
      // The internet is not part of this test; fonts never answer in any of it.
      if (!request.url.startsWith(z.site)) return;
      const what = hold?.(request.url.slice(z.site.length), request);
      if (what === "fail") void cdp("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" });
      else if (what?.status) void cdp("Fetch.fulfillRequest", { requestId, responseCode: what.status, responseHeaders: [{ name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify(what.body)).toString("base64") });
      else if (what) held.push(requestId);
      else void cdp("Fetch.continueRequest", { requestId });
    }
    open.get(m.id)?.(m);
  };
  z.closing.push(async () => { const gone = new Promise((r) => proc.once("exit", r)); void cdp("Browser.close"); await Promise.race([gone, wait(3000)]); proc.kill(); await Promise.race([gone, wait(2000)]); });
  const js = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))?.result?.value;
  const until = async (expression, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expression)) return true; await wait(40); } return false; };
  const go = async (h, at = "/") => { hold = h; held = []; await cdp("Page.navigate", { url: "about:blank" }); await wait(100); asked = []; await cdp("Page.navigate", { url: z.site + at }); };
  for (const d of ["Page", "Network", "Runtime"]) await cdp(`${d}.enable`);
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp("Network.setCookie", { name: z.cookie.split("=")[0], value: z.cookie.slice(z.cookie.indexOf("=") + 1), url: z.site, httpOnly: true });
  return { cdp, js, until, go, release: () => { for (const requestId of held.splice(0)) void cdp("Fetch.continueRequest", { requestId }); }, setHold: (h) => { hold = h; }, asked: () => asked, forget: () => { asked = []; } };
}
