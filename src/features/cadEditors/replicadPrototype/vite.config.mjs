import { createReadStream, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = import.meta.dirname;
const artifacts = resolve(root, "../../../../artifacts/gridfinity-replicad");
const headers = readFileSync(resolve(root, "../../../../public/_headers"), "utf8");
const policy = headers.match(/^ {2}Content-Security-Policy: (.+)$/m)?.[1];
if (!policy) throw new Error("Could not read Klippee's Content Security Policy.");
const font = process.env.GRIDFINITY_PROTOTYPE_FONT ?? (process.platform === "win32"
  ? resolve(process.env.SystemRoot ?? "C:/Windows", "Fonts/arialbd.ttf")
  : [
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf",
  ].find(existsSync));

export default defineConfig({
  root,
  publicDir: resolve(artifacts, "runtime"),
  build: { outDir: resolve(artifacts, "site"), emptyOutDir: true },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  plugins: [
    react(),
    {
      name: "local-gridfinity-prototype",
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          response.setHeader("Content-Security-Policy", policy);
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
