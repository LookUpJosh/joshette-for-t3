// Playwright and its WebKit live in .webkit/ in this folder, out of git and out of package.json. ZEUS_WEBKIT_HOME points to one that is elsewhere.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = "1.66.1";
export const home = path.resolve(process.env.ZEUS_WEBKIT_HOME ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.webkit"));
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(home, "browsers");
const here = fs.existsSync(path.join(home, "browsers")) && fs.existsSync(path.join(home, "node_modules/playwright-core"));
export const { webkit, devices } = here ? createRequire(path.join(home, "package.json"))("playwright-core") : {};
