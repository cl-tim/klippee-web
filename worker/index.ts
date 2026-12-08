/// <reference types="vite/client" />
import {
  CanonicalBlobBudgetError,
  CanonicalBlobReclaimInProgressError,
  canonicalBlobBudgetResponse,
  canonicalBlobReclaimInProgressResponse,
} from "./blobBudget";
import { json, withSecurityHeaders } from "./http";
import { cadRuntimePath } from "../src/features/cad/runtimePath";
import { handleApi } from "./router";
import { runScheduledMaintenance } from "./scheduledMaintenance";
import { unwrapDatabaseError } from "./databaseErrors";
import type { Env } from "./types";

export { CanonicalBlobReclaimer } from "./canonicalBlobReclaimer";

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);

    try {
      if (url.pathname === "/registry" || url.pathname === "/registry/") {
        url.pathname = "/shared-configs";
        return withSecurityHeaders(Response.redirect(url.toString(), 308));
      }

      if (url.pathname.startsWith("/api/")) {
        return await handleApi(request, env);
      }

      const allowWasm = /^\/workers\/(?:openScad|pythonCad)\.worker-[\w-]+\.js$/.test(url.pathname)
        || (import.meta.env.DEV && /^\/src\/features\/cad\/(?:openScad|pythonCad)\.worker\.ts$/.test(url.pathname));
      // Existing clients and health probes can still use the pre-versioned URLs.
      const legacyFile = url.pathname.match(/^\/cad-runtime\/(openscad\.(?:mjs|wasm)|bosl2\.zip|python\/.+)$/)?.[1];
      const assetRequest = legacyFile ? new Request(new URL("/" + cadRuntimePath + legacyFile, url), request) : request;
      let asset = await env.ASSETS.fetch(assetRequest);
      const isAssetPath = /^\/(?:assets|workers|cad-runtime|install)\//.test(url.pathname);
      if (asset.status === 404 && !isAssetPath && (request.method === "GET" || request.method === "HEAD")) {
        asset = await env.ASSETS.fetch(new Request(new URL("/", url), request));
      }
      const response = withSecurityHeaders(asset, { viteDevelopment: import.meta.env.DEV, allowWasm });
      const fingerprintedAsset = /^\/(?:assets|workers)\/[^/]+-[\w-]{8,}\.[\w]+$/.test(url.pathname)
        || /^\/cad-runtime\/v-[a-f0-9]{32}\//.test(url.pathname);
      if (isAssetPath && response.status === 404) {
        response.headers.set("cache-control", "no-store");
      } else if (!import.meta.env.DEV && fingerprintedAsset && (response.ok || response.status === 304)
        && response.headers.get("cache-control") !== "no-store") {
        response.headers.set("cache-control", "public, max-age=31536000, immutable");
      }
      return response;
    } catch (caught) {
      const err = unwrapDatabaseError(caught);
      if (err instanceof CanonicalBlobBudgetError) {
        return withSecurityHeaders(canonicalBlobBudgetResponse(err));
      }
      if (
        err instanceof CanonicalBlobReclaimInProgressError
        || (err instanceof Error && err.message.toLowerCase().includes("reclamation in progress"))
      ) {
        return withSecurityHeaders(canonicalBlobReclaimInProgressResponse());
      }
      const message = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack : undefined;

      console.error(
        JSON.stringify({
          level: "error",
          type: "unhandled_exception",
          method: request.method,
          path: url.pathname,
          message,
          stack,
        }),
      );

      return json({ error: "Internal server error" }, { status: 500 });
    }
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduledMaintenance(controller, env));
  },
};
