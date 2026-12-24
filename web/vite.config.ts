import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs";
import zlib from "node:zlib";
import { defineConfig, type Plugin } from "vite";

/** Packed copies next to the page files. The server sends them as they are, so nothing is packed while someone waits. */
const packed = (): Plugin => {
  let out = "";
  return {
    name: "packed-copies",
    apply: "build",
    configResolved: (c) => { out = path.resolve(c.root, c.build.outDir); },
    closeBundle: () => {
      for (const name of fs.readdirSync(out, { recursive: true, encoding: "utf8" })) {
        if (!/\.(js|css|svg|json)$/.test(name)) continue;
        const file = path.join(out, name), body = fs.readFileSync(file);
        if (body.length < 1400) continue;
        fs.writeFileSync(`${file}.gz`, zlib.gzipSync(body, { level: 9 }));
        fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(body));
      }
    },
  };
};

/** The starting screen in index.html must not wait for the app's styles. src/styles.ts puts them to use. */
const stylesLater = (): Plugin => ({
  name: "styles-later",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: (html) => html.replace(/<link rel="stylesheet"([^>]*href="\/assets\/)/, '<link id="styles" rel="preload" as="style"$1'),
  },
});

export default defineConfig({
  root: path.resolve(__dirname),
  plugins: [react(), tailwindcss(), stylesLater(), packed()],
  server: {
    port: 5173,
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4310",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: path.resolve(__dirname, "../dist/web"),
    emptyOutDir: true,
  },
});
