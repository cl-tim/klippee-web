import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import config, { workerConfig } from "../../cloudflare.config.ts";
import { assertBuildMatches, assertDeploymentTarget, checkBuild } from "../../scripts/deployment.mjs";
import { clientAssets, workerOutput } from "../../scripts/worker-output.mjs";

const target = {
  vars: { APP_ORIGIN: "https://app.example.org" },
  d1_databases: [{ binding: "DB", database_name: "test-db", database_id: "11111111-2222-4333-8444-555555555555" }],
  r2_buckets: [{ binding: "BLOBS", bucket_name: "test-bucket" }],
  observability: { enabled: true, logs: { head_sampling_rate: 0.5 } },
};
const makeWorker = overrides => workerConfig(JSON.stringify({ ...target, ...overrides }));

test("production output separates client assets from the Worker and deployment metadata", async () => {
  await checkBuild(config.worker);
  const files = await readdir(clientAssets, { recursive: true });
  assert.ok(files.includes("index.html"));
  for (const file of files) {
    assert.doesNotMatch(file, /(^|[\\/])(worker\.config\.json|\.dev\.vars.*|\.env.*|index\.js|wrangler\.json)$/);
  }
  const output = JSON.parse(await readFile(`${workerOutput}/worker.config.json`, "utf8"));
  assert.deepEqual(output.assets.runWorkerFirst, ["/*", "!/install/*"]);
  assert.deepEqual(output.exports, { CanonicalBlobReclaimer: { type: "durable-object", storage: "sqlite" } });
  assert.deepEqual(output.triggers, [{ type: "scheduled", schedule: "0 3 * * *" }]);
});

test("the protected build variable preserves D1, R2, rate limits and observability", () => {
  const worker = makeWorker();
  assertDeploymentTarget(worker);
  assert.equal(worker.env.DB.id, target.d1_databases[0].database_id);
  assert.equal(worker.env.BLOBS.name, "test-bucket");
  assert.equal(worker.observability.logs.headSamplingRate, 0.5);
  const ratelimits = Object.entries(worker.env).filter(([, binding]) => binding.type === "rate-limit")
    .map(([name, { simple }], i) => ({ name, namespace_id: String(3000 + i), simple }));
  assert.equal(ratelimits.length, 5);
  assert.equal(worker.env.DIAGNOSTIC_UPLOAD_RATE_LIMITER.simple.limit, 4);
  assert.equal(worker.env.LOG_IMPROVEMENT_RATE_LIMITER.simple.limit, 24);
  assert.equal(makeWorker({ ratelimits }).env.AUTH_RATE_LIMITER.namespace, "3000");
  assert.throws(() => makeWorker({ ratelimits: ratelimits.slice(1) }), /rate limiter/);
  ratelimits[1].namespace_id = ratelimits[0].namespace_id;
  assert.throws(() => makeWorker({ ratelimits }), /unique namespace/);
});

test("placeholder deployments, unsafe overrides and stale builds fail closed", () => {
  assert.throws(() => assertDeploymentTarget(workerConfig()), /example/);
  assert.throws(() => makeWorker({ entrypoint: "./other.ts" }), /deployment settings/);
  assert.throws(() => makeWorker({ vars: { APP_ORIGIN: "http://app.example.org" } }), /HTTPS/);
  assert.throws(() => makeWorker({ d1_databases: [] }), /database/);
  assert.throws(() => makeWorker({ r2_buckets: [] }), /bucket/);
  const worker = makeWorker();
  const root = { producer: { name: "@cloudflare/vite-plugin" }, buildContext: { mode: "production", isPreview: false } };
  const output = { ...structuredClone(worker), manifest: { mainModule: "index.js" } };
  delete output.entrypoint;
  assertBuildMatches(worker, root, output);
  output.env.DB.id = "11111111-2222-4333-8444-666666666666";
  assert.throws(() => assertBuildMatches(worker, root, output), /does not match/);
  root.buildContext.isPreview = true;
  assert.throws(() => assertBuildMatches(worker, root, output), /production Vite build/);
});
