import { bindings, defineConfig, exports, triggers, type RateLimitBindingOptions, type WorkerConfig } from "cf/config";

// Keep the protected Workers Builds variable compatible with existing deployments.
// Only deployment-specific settings can override the public template.
type Overrides = {
  vars: Record<string, string>;
  d1_databases: { binding: string; database_name: string; database_id: string; migrations_table?: string }[];
  r2_buckets: { binding: string; bucket_name: string; jurisdiction?: string }[];
  ratelimits?: { name: string; namespace_id: string; simple: RateLimitBindingOptions["simple"] }[];
  placement?: WorkerConfig["placement"];
  observability?: WorkerConfig["observability"];
};

// cf validates UUID version and variant bits even for local databases.
export const localDatabaseId = "00000000-0000-4000-8000-000000000000";
const defaults: Overrides = {
  vars: { APP_ORIGIN: "https://klippee.example.com" },
  d1_databases: [{ binding: "DB", database_name: "klippee-example-db", database_id: localDatabaseId }],
  r2_buckets: [{ binding: "BLOBS", bucket_name: "klippee-example-blobs" }],
};

const rateLimits = {
  AUTH_RATE_LIMITER: ["1003", 20],
  CAD_RATE_LIMITER: ["1001", 20],
  DIAGNOSTIC_UPLOAD_RATE_LIMITER: ["1004", 4],
  LOG_IMPROVEMENT_RATE_LIMITER: ["1005", 24],
  PACKAGE_RATE_LIMITER: ["1002", 30],
} as const;

// Wrangler used snake_case for observability options, including nested logs and traces.
function observabilityOptions(input: object): WorkerConfig["observability"] {
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [
    key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
    value && typeof value === "object" && !Array.isArray(value) ? observabilityOptions(value) : value,
  ]));
}

export function workerConfig(raw?: string) {
  const settings: Overrides = raw ? JSON.parse(raw) : defaults;
  const allowed = ["vars", "d1_databases", "r2_buckets", "ratelimits", "placement", "observability"];
  if (!settings || Array.isArray(settings) || Object.keys(settings).some(key => !allowed.includes(key))) {
    throw new Error("Invalid KLIPPEE_WRANGLER_OVERRIDES. Only deployment settings can be overridden.");
  }

  const db = settings.d1_databases?.[0];
  const bucket = settings.r2_buckets?.[0];
  const origin = settings.vars?.APP_ORIGIN?.replace(/\/$/, "");
  if (origin && !URL.canParse(origin)) throw new Error("Invalid APP_ORIGIN.");
  if (!origin || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin
      || (raw && origin === defaults.vars.APP_ORIGIN)) {
    throw new Error("Set APP_ORIGIN to the deployment HTTPS origin.");
  }
  if (settings.d1_databases?.length !== 1 || db?.binding !== "DB" || !db.database_name
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(db.database_id)
      || (db.migrations_table && db.migrations_table !== "d1_migrations")
      || (raw && db.database_id === defaults.d1_databases[0].database_id)) {
    throw new Error("Set the existing DB database name and ID and use the default D1 migration ledger.");
  }
  if (settings.r2_buckets?.length !== 1 || bucket?.binding !== "BLOBS" || !bucket.bucket_name
      || (raw && bucket.bucket_name === defaults.r2_buckets[0].bucket_name)) {
    throw new Error("Set the existing BLOBS bucket name.");
  }

  const limits = settings.ratelimits ?? Object.entries(rateLimits).map(([name, [namespace_id, limit]]) =>
    ({ name, namespace_id, simple: { limit, period: 60 as const } }));
  if (limits.length !== Object.keys(rateLimits).length
      || new Set(limits.map(rate => rate.namespace_id)).size !== limits.length) {
    throw new Error("Each rate limiter needs a unique namespace.");
  }
  const limit = (name: keyof typeof rateLimits) => {
    const rate = limits.find(item => item.name === name);
    if (!rate || typeof rate.namespace_id !== "string" || !/^[1-9]\d*$/.test(rate.namespace_id)
        || rate.simple?.period !== 60 || !Number.isInteger(rate.simple.limit) || rate.simple.limit < 1
        || (name === "CAD_RATE_LIMITER" && rate.simple.limit < 20)
        || (["DIAGNOSTIC_UPLOAD_RATE_LIMITER", "LOG_IMPROVEMENT_RATE_LIMITER"].includes(name)
          && rate.simple.limit !== rateLimits[name][1])) {
      throw new Error(`Invalid or missing rate limit for ${name}.`);
    }
    return bindings.rateLimit({ namespace: rate.namespace_id, simple: rate.simple });
  };

  const name = "klippee";
  return {
    name,
    compatibilityDate: "2026-05-12",
    entrypoint: "./worker/index.ts",
    // The Worker adds a per-request nonce and handles SPA navigation and asset misses.
    assets: { notFoundHandling: "none", runWorkerFirst: ["/*", "!/install/*"] },
    triggers: [triggers.scheduled({ schedule: "0 3 * * *" })],
    ...(settings.placement && { placement: settings.placement }),
    ...(settings.observability && { observability: observabilityOptions(settings.observability) }),
    env: {
      ...Object.fromEntries(Object.entries(settings.vars).map(([key, value]) =>
        [key, typeof value === "string" ? bindings.text(value) : bindings.json(value)])),
      APP_ORIGIN: bindings.text(origin),
      ASSETS: bindings.assets(),
      DB: bindings.d1({ name: db.database_name, id: db.database_id }),
      BLOBS: bindings.r2({ name: bucket.bucket_name, ...(bucket.jurisdiction && { jurisdiction: bucket.jurisdiction }) }),
      CANONICAL_BLOB_RECLAIMER: bindings.durableObject({ worker: name, exportName: "CanonicalBlobReclaimer" }),
      AUTH_RATE_LIMITER: limit("AUTH_RATE_LIMITER"),
      CAD_RATE_LIMITER: limit("CAD_RATE_LIMITER"),
      DIAGNOSTIC_UPLOAD_RATE_LIMITER: limit("DIAGNOSTIC_UPLOAD_RATE_LIMITER"),
      LOG_IMPROVEMENT_RATE_LIMITER: limit("LOG_IMPROVEMENT_RATE_LIMITER"),
      PACKAGE_RATE_LIMITER: limit("PACKAGE_RATE_LIMITER"),
    },
    // Only the SQLite reclaimer remains after the v1 through v5 Wrangler migrations.
    exports: { CanonicalBlobReclaimer: exports.durableObject({ storage: "sqlite" }) },
  } satisfies WorkerConfig;
}

// Generated Worker declarations import this module without the Node globals.
declare const process: { env: { KLIPPEE_WRANGLER_OVERRIDES?: string } };
export default defineConfig({ worker: workerConfig(process.env.KLIPPEE_WRANGLER_OVERRIDES) });
