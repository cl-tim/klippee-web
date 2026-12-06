import { setOC } from "replicad";
import { zipSync } from "fflate";
import { buildFixture } from "./tray";

type Mode = "preview" | "inlay";

let model: ReturnType<typeof buildFixture> | undefined;
let bodyStl: Promise<ArrayBuffer> | undefined;
const stlOptions = { binary: true, tolerance: 0.01, angularTolerance: 0.2 };
const loader = "/opencascade-csp.mjs";

self.addEventListener("message", async (event: MessageEvent<Mode>) => {
  try {
    const started = performance.now();
    model ??= (async () => {
      const { default: initOpenCascade } = await import(/* @vite-ignore */ loader) as
        typeof import("replicad-opencascadejs");
      setOC(await initOpenCascade());
      return buildFixture();
    })();
    const { bin, labels } = await model;
    bodyStl ??= bin.blobSTL(stlOptions).arrayBuffer();
    const body = await bodyStl;
    const buffer = event.data === "preview" ? body.slice(0) : zipSync({
      "bin.stl": new Uint8Array(body),
      "labels.stl": new Uint8Array(await labels.blobSTL(stlOptions).arrayBuffer()),
    }).slice().buffer;
    self.postMessage({ buffer, elapsedMs: performance.now() - started }, { transfer: [buffer] });
  } catch (error) {
    console.error(error);
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
