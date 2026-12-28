import config from "../cloudflare.config.ts";
import { assertDeploymentTarget, checkBuild } from "./deployment.mjs";

// build:cloudflare needs a real target before the build. Both deployment
// paths must also verify the exact output before any remote D1 migrations.
assertDeploymentTarget(config.worker);
if (!process.argv.includes("--target")) await checkBuild(config.worker);
