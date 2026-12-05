import { createReadStream, existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = import.meta.dirname;
const font = process.env.GRIDFINITY_PROTOTYPE_FONT ?? (process.platform === "win32"
  ? resolve(process.env.SystemRoot ?? "C:/Windows", "Fonts/arialbd.ttf")
  : [
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf",
  ].find(existsSync));

export default defineConfig({
  root,
  publicDir: false,
  build: { outDir: resolve(root, "../../../../artifacts/gridfinity-replicad/site"), emptyOutDir: true },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  plugins: [
    react(),
    {
      name: "local-gridfinity-prototype",
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          // The stock Embind loader uses dynamic JS. Permit it only on the prototype worker.
          const isTrayWorker = /^\/assets\/tray\.worker-[\w-]+\.js$/.test(request.url ?? "");
          const workerPermission = process.env.GRIDFINITY_PROTOTYPE_STRICT_CSP === "1"
            ? " 'wasm-unsafe-eval'" : " 'unsafe-eval'";
          response.setHeader("Content-Security-Policy",
            `default-src 'self'; script-src 'self'${isTrayWorker ? workerPermission : ""}`);
          if (request.url !== "/fixture-font.ttf") {
            next();
          } else if (font && existsSync(font)) {
            response.setHeader("Content-Type", "font/ttf");
            createReadStream(font).pipe(response);
          } else {
            response.statusCode = 404;
            response.end("Set GRIDFINITY_PROTOTYPE_FONT to the bold TTF used by the reference CAD service.");
          }
        });
      },
    },
  ],
});
