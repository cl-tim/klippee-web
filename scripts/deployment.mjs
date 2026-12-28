import { localDatabaseId } from "../cloudflare.config.ts";
import { access, readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { buildOutput, clientAssets, workerBundle, workerOutput } from "./worker-output.mjs";

export function assertDeploymentTarget(worker) {
  const { APP_ORIGIN, DB, BLOBS } = worker.env;
  if (APP_ORIGIN.value === "https://klippee.example.com" || DB.id === localDatabaseId
      || BLOBS.name === "klippee-example-blobs") {
    throw new Error("Replace the example Cloudflare target or set KLIPPEE_WRANGLER_OVERRIDES before deploying.");
  }
}

export function assertBuildMatches(worker, root, output) {
  if (root.producer?.name !== "@cloudflare/vite-plugin" || root.buildContext?.mode !== "production"
      || root.buildContext.isPreview !== false) {
    throw new Error("Expected a production Vite build of the Klippee Worker.");
  }
  const { entrypoint, ...expected } = worker;
  const { manifest, ...actual } = output;
  if (manifest?.mainModule !== "index.js" || entrypoint !== "./worker/index.ts" || !isDeepStrictEqual(expected, actual)) {
    throw new Error("Cloudflare build does not match the deployment target. Rebuild before running migrations.");
  }
}

export async function checkBuild(worker) {
  const [root, output] = await Promise.all([
    readFile(`${buildOutput}/config.json`, "utf8"),
    readFile(`${workerOutput}/worker.config.json`, "utf8"),
    access(workerBundle),
    access(`${clientAssets}/index.html`),
  ]);
  assertBuildMatches(worker, JSON.parse(root), JSON.parse(output));
}
