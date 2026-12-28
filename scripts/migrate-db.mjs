import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import config from "../cloudflare.config.ts";
import { assertDeploymentTarget } from "./deployment.mjs";

const mode = process.argv[2];
if (mode !== "--local" && mode !== "--remote") throw new Error("Specify --local or --remote.");
if (mode === "--remote") assertDeploymentTarget(config.worker);

// cf takes the D1 UUID and defaults to remote. Require the caller to choose.
const cf = join(dirname(createRequire(import.meta.url).resolve("cf/package.json")), "bin", "cf");
const args = ["d1", "migrations", "apply", config.worker.env.DB.id];
if (mode === "--local") args.push("--local");
execFileSync(process.execPath, [cf, ...args], { stdio: "inherit" });
