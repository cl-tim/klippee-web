// The Vite v2 build has a single default Worker. Only assets/ is public.
export const buildOutput = ".cloudflare/output/v1";
export const workerOutput = `${buildOutput}/workers/default`;
export const workerBundle = `${workerOutput}/bundle/index.js`;
export const clientAssets = `${workerOutput}/assets`;
