import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createWorkerMiniflare } from "./helpers.mjs";

test("built Worker keeps production HTML policy even on localhost with local auth enabled", async () => {
  const html = '<!doctype html><script nonce="__KLIPPEE_VITE_NONCE__">marked()</script><script>unmarked()</script><div id="root"></div>';
  const worker = createWorkerMiniflare({
    serviceBindings: {
      ASSETS: () => new Response(html, { headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=3600",
        etag: "cached-html",
      } }),
    },
  });
  try {
    const nonces = [];
    for (const origin of ["https://klippee.test", "http://localhost:5173"]) {
      const response = await worker.dispatchFetch(`${origin}/`);
      assert.equal(response.status, 200);
      const policy = response.headers.get("content-security-policy");
      const scriptPolicy = policy.split("; ").find((part) => part.startsWith("script-src "));
      assert.ok(!scriptPolicy.includes("unsafe-inline"));
      assert.ok(!scriptPolicy.includes("unsafe-eval"));
      const nonce = scriptPolicy.match(/'nonce-([^']+)'/)?.[1];
      assert.match(nonce, /^[a-f0-9]{32}$/);
      nonces.push(nonce);
      assert.equal(await response.text(), html, "Production must not authorize development placeholders or unmarked scripts");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("etag"), null);
    }
    assert.notEqual(nonces[0], nonces[1]);
  } finally {
    await worker.dispose();
  }
});

test("caches versioned assets and keeps app navigation and missing assets fresh", async () => {
  const client = new URL("../../dist/client/", import.meta.url);
  const { assets } = JSON.parse(await readFile(new URL("../../dist/klippee/wrangler.json", import.meta.url), "utf8"));
  const runtimeVersion = (await readFile(new URL("../../artifacts/browser-cad/runtime-version.txt", import.meta.url), "utf8")).trim();
  const [entry] = (await readdir(new URL("assets/", client))).filter((file) => /^index-[\w-]+\.js$/.test(file));
  const scadWorker = (await readdir(new URL("workers/", client))).find((file) => file.startsWith("openScad.worker-"));
  assert.ok(entry && scadWorker);

  const worker = createWorkerMiniflare({
    assets: {
      directory: fileURLToPath(client),
      binding: "ASSETS",
      run_worker_first: assets.run_worker_first,
      routerConfig: { has_user_worker: true },
      assetConfig: { not_found_handling: assets.not_found_handling },
    },
  });
  const head = (path) => worker.dispatchFetch("https://klippee.test" + path, { method: "HEAD" });
  try {
    for (const path of [
      `/assets/${entry}`,
      `/workers/${scadWorker}`,
      `/cad-runtime/${runtimeVersion}/openscad.wasm`,
      `/cad-runtime/${runtimeVersion}/python/pyodide.asm.wasm`,
    ]) {
      const response = await head(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable", path);
    }
    assert.match((await head(`/workers/${scadWorker}`)).headers.get("content-security-policy"), /'wasm-unsafe-eval'/);
    const legacy = await head("/cad-runtime/openscad.wasm");
    assert.equal(legacy.headers.get("content-type"), "application/wasm");
    assert.doesNotMatch(legacy.headers.get("cache-control") ?? "", /immutable/);

    const navigation = await head("/shared-configs");
    assert.equal(navigation.status, 200);
    assert.match(navigation.headers.get("content-type"), /text\/html/);
    assert.equal(navigation.headers.get("cache-control"), "no-store");

    for (const path of ["/assets/index-retired.js", "/cad-runtime/v-retired/openscad.wasm"]) {
      const missing = await head(path);
      assert.equal(missing.status, 404, path);
      assert.equal(missing.headers.get("cache-control"), "no-store", path);
    }
  } finally {
    await worker.dispose();
  }
});
