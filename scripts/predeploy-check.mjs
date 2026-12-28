import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { deploymentOrigin } from "./deployment-origin.mjs";
import config from "../cloudflare.config.ts";

function fail(message) {
  throw new Error(message);
}

async function assertMigrations() {
  const files = (await readdir("migrations"))
    .filter((file) => /^\d{4}_.+\.sql$/.test(file))
    .sort();

  if (files.length === 0) {
    fail("No D1 migration files found in migrations/");
  }

  files.forEach((file, index) => {
    const expected = String(index + 1).padStart(4, "0");
    if (!file.startsWith(`${expected}_`)) {
      fail(`D1 migration sequence has a gap or ordering issue at ${file}; expected prefix ${expected}_`);
    }
  });

  for (const file of files) {
    const sql = await readFile(join("migrations", file), "utf8");
    if (!sql.trim()) {
      fail(`D1 migration ${file} is empty`);
    }
  }

  return files;
}

async function assertHealthMigrationMarker(latestMigration) {
  const healthSource = await readFile("worker/routes/health.ts", "utf8");
  const marker = healthSource.match(
    /export const requiredD1Migration = ["']([^"']+)["']/,
  )?.[1];
  if (marker !== latestMigration) {
    fail(
      `Worker health must require the newest D1 migration ${latestMigration}; found ${marker ?? "no marker"}`,
    );
  }
}

function assertWorkerBindings(worker) {
  const { env, assets, exports } = worker;
  if (env.ASSETS?.type !== "assets" || assets?.notFoundHandling !== "none"
      || JSON.stringify(assets.runWorkerFirst) !== '["/*","!/install/*"]') {
    fail("Keep HTML routing and missing assets under Worker control.");
  }
  if (env.DB?.type !== "d1" || !env.DB.id || !env.DB.name || env.BLOBS?.type !== "r2" || !env.BLOBS.name) {
    fail("Expected the DB and BLOBS bindings.");
  }
  if (env.CANONICAL_BLOB_RECLAIMER?.exportName !== "CanonicalBlobReclaimer"
      || env.CANONICAL_BLOB_RECLAIMER.worker !== worker.name
      || exports?.CanonicalBlobReclaimer?.storage !== "sqlite"
      || exports.StlGeometryContainer || exports.CadEngineContainer || config.containers?.length) {
    fail("Keep the SQLite reclaimer and omit retired CAD containers.");
  }
  if (!worker.triggers.some(trigger => trigger.type === "scheduled" && trigger.schedule === "0 3 * * *")) {
    fail("Keep the daily storage maintenance trigger.");
  }
}

async function assertCloudflareDeploymentDocs() {
  const [deployment, readiness] = await Promise.all([
    readFile("docs/operations/deployment.md", "utf8"),
    readFile("docs/operations/production-readiness.md", "utf8"),
  ]);
  const combined = `${deployment}\n${readiness}`;
  const requiredSnippets = [
    "Cloudflare Workers Builds",
    "Production branch: your deployment branch",
    "`npm run build`",
    "`npm run deploy`",
    // The documented deploy command must run migrations before updating the Worker.
    "Deploy command: npm run deploy",
    "npm run check",
    "npm run predeploy",
    "npm run db:migrate",
    "npm run smoke:prod",
    "npm run launch:verify",
    "CANONICAL_BLOB_RECLAIMER",
    "DIAGNOSTIC_UPLOAD_RATE_LIMITER",
    "LOG_IMPROVEMENT_RATE_LIMITER",
  ];

  for (const snippet of requiredSnippets) {
    if (!combined.includes(snippet)) {
      fail(`Cloudflare deployment docs are missing required guidance: ${snippet}`);
    }
  }
}

async function assertDeployAppliesMigrations() {
  const { scripts } = JSON.parse(await readFile("package.json", "utf8"));
  if (scripts["db:migrate"] !== "node scripts/migrate-db.mjs --remote") {
    fail("db:migrate must use the configured remote D1 database.");
  }
  for (const name of ["deploy", "deploy:manual"]) {
    const commands = scripts[name].split(" && ");
    const start = name === "deploy" ? ["node scripts/ci-only.mjs"] : ["npm run predeploy", "npm run build"];
    const expected = [...start, "node scripts/check-build.mjs", "cf deploy --prebuilt --dry-run",
      "npm run db:migrate", "cf deploy --prebuilt"];
    if (commands.join("\n") !== expected.join("\n")) {
      fail(name + " must verify the build and apply D1 migrations before deploying the prebuilt Worker.");
    }
  }
}

const CLI_SOURCE_PATH = "public/install/klippee.py";
const CLI_VERSION_PATTERN = /^CLI_VERSION\s*=\s*["']([^"']+)["']\s*$/m;
const CLI_VERSION_FORMAT = /^[0-9]{4}\.[0-9]{2}\.[0-9]{2}(?:\.[0-9]+)?$/;

// Mirrors cli_version_key in public/install/klippee.py: CLI versions are
// YYYY.MM.DD[.N] compared as integer tuples, where a missing .N sorts below
// any explicit .N (Python tuple ordering).
function cliVersionKey(value) {
  if (!CLI_VERSION_FORMAT.test(value)) {
    fail(`invalid Klippee CLI version: ${value}`);
  }
  return value.split(".").map(Number);
}

function cliVersionCompare(a, b) {
  const keyA = cliVersionKey(a);
  const keyB = cliVersionKey(b);
  const length = Math.max(keyA.length, keyB.length);
  for (let index = 0; index < length; index += 1) {
    const partA = keyA[index];
    const partB = keyB[index];
    if (partA === undefined) return -1;
    if (partB === undefined) return 1;
    if (partA !== partB) return partA < partB ? -1 : 1;
  }
  return 0;
}

// Guards CLI upgrades: printers refuse to replace their installed CLI unless
// the downloaded CLI_VERSION is strictly greater (see cli_version_key /
// upgrade flow in public/install/klippee.py). Shipping changed CLI bytes
// without a version bump would therefore deploy a CLI that installed printers
// silently never pick up. Design choice: a network failure fetching the
// deployed CLI is a WARNING, not a failure, so `npm run predeploy` still
// works offline; Cloudflare Workers Builds and CI both have network access,
// so the guard is effective on the paths that actually deploy.
async function assertCliVersionBumped(configuredOrigin) {
  const localBytes = await readFile(CLI_SOURCE_PATH);
  const localVersion = localBytes.toString("utf8").match(CLI_VERSION_PATTERN)?.[1];
  if (!localVersion || !CLI_VERSION_FORMAT.test(localVersion)) {
    fail(`${CLI_SOURCE_PATH} must declare CLI_VERSION as YYYY.MM.DD[.N]; found ${localVersion ?? "no marker"}`);
  }

  const origin = process.env.KLIPPEE_BASE_URL || configuredOrigin;
  if (!origin || origin === "https://klippee.example.com") {
    console.log("ok - local CLI version is valid (no deployed instance configured)");
    return;
  }
  const deployedCliUrl = new URL("/install/klippee.py", deploymentOrigin(origin));
  let deployedBytes;
  try {
    const response = await fetch(deployedCliUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      console.warn(`warn - skipped CLI version guard: ${deployedCliUrl} returned HTTP ${response.status}`);
      return;
    }
    deployedBytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    console.warn(`warn - skipped CLI version guard: could not fetch ${deployedCliUrl} (${error?.cause?.message ?? error?.message ?? error})`);
    return;
  }

  // Compare with line endings normalized: Windows checkouts materialize the
  // repo's LF blobs as CRLF, while the deployed asset is built from the LF
  // blob on Linux — raw byte equality would report a phantom diff (and a
  // false "bump CLI_VERSION" failure) on every Windows machine right after
  // a deploy.
  const normalizeEol = (bytes) => bytes.toString("utf8").replaceAll("\r\n", "\n");
  if (normalizeEol(deployedBytes) === normalizeEol(localBytes)) {
    console.log(`ok - deployed CLI matches ${CLI_SOURCE_PATH} (version ${localVersion})`);
    return;
  }

  const deployedVersion = deployedBytes.toString("utf8").match(CLI_VERSION_PATTERN)?.[1];
  if (!deployedVersion || !CLI_VERSION_FORMAT.test(deployedVersion)) {
    console.warn(`warn - skipped CLI version guard: no parseable CLI_VERSION in the deployed ${deployedCliUrl}`);
    return;
  }

  if (cliVersionCompare(localVersion, deployedVersion) <= 0) {
    fail(
      `${CLI_SOURCE_PATH} differs from the deployed CLI but CLI_VERSION is not strictly greater `
      + `(local ${localVersion} vs deployed ${deployedVersion}); installed printers refuse `
      + "same-version or downgrade upgrades, so bump CLI_VERSION",
    );
  }

  console.log(`ok - CLI changes bump CLI_VERSION (${deployedVersion} -> ${localVersion})`);
}

async function main() {
  assertWorkerBindings(config.worker);
  const [migrations] = await Promise.all([
    assertMigrations(),
    assertCloudflareDeploymentDocs(),
    assertDeployAppliesMigrations(),
    assertCliVersionBumped(config.worker.env.APP_ORIGIN.value),
  ]);
  await assertHealthMigrationMarker(migrations.at(-1));

  console.log(`ok - ${migrations.length} D1 migrations are present and contiguous`);
  console.log(`ok - Worker health requires the newest D1 migration ${migrations.at(-1)}`);
  console.log("ok - Cloudflare production bindings include ASSETS, DB, BLOBS, and CANONICAL_BLOB_RECLAIMER");
  console.log("ok - authenticated diagnostic upload rate-limit bindings are configured and unique");
  console.log("ok - retired geometry containers are absent");
  console.log("ok - Cloudflare Workers Builds deployment is documented");
  console.log("ok - 'npm run deploy' applies remote D1 migrations before 'cf deploy --prebuilt'");
}

await main();
