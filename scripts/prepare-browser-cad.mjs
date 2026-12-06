import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "public", "cad-runtime");
const cache = join(root, "artifacts", "browser-cad");
const pyodide = join(root, "node_modules", "pyodide");
const pyOutput = join(output, "python");
const manifest = JSON.parse(await readFile(join(root, "src/features/cad/browserCadRuntime.json"), "utf8"));
const lock = JSON.parse(await readFile(join(pyodide, "pyodide-lock.json"), "utf8"));
const pythonVersion = JSON.parse(await readFile(join(pyodide, "package.json"), "utf8")).version;
const pythonBase = `https://cdn.jsdelivr.net/pyodide/v${pythonVersion}/full/`;
const packageNames = new Set();

function addPackage(name) {
  name = name.replaceAll("_", "-");
  if (packageNames.has(name)) return;
  const entry = lock.packages[name];
  assert(entry, `Missing locked Pyodide package ${name}`);
  packageNames.add(name);
  for (const dependency of entry.depends) addPackage(dependency);
}

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fetchAsset(target, url, checksum, pythonModulesOnly = false) {
  const existing = await readFile(target).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const marker = pythonModulesOnly ? await readFile(target + ".sha256", "utf8").catch(() => "") : "";
  if (existing && (pythonModulesOnly ? marker === `${checksum}:${digest(existing)}` : digest(existing) === checksum)) return;
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Could not download ${url} (${response.status})`);
  let bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(digest(bytes), checksum, `Unexpected digest for ${url}`);
  if (pythonModulesOnly) {
    // build123d imports the material library when it starts. Our STL and
    // reconstruction entry points do not use its bundled glTF texture images.
    const modules = unzipSync(bytes, {
      filter: ({ name }) => name.endsWith(".py") || name.endsWith(".typed") || name.includes(".dist-info/"),
    });
    bytes = Buffer.from(zipSync(modules));
  }
  assert(bytes.byteLength <= 25 * 1024 * 1024, `Asset exceeds Cloudflare's file limit: ${url}`);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, target);
  if (pythonModulesOnly) await writeFile(target + ".sha256", `${checksum}:${digest(bytes)}`);
}

await mkdir(pyOutput, { recursive: true });
await mkdir(cache, { recursive: true });
const scadArchive = join(cache, "openscad-web.zip");
for (const name of manifest.pythonPackages) addPackage(name);
await Promise.all([
  ...["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "pyodide-lock.json", "python_stdlib.zip"]
    .map((name) => copyFile(join(pyodide, name), join(pyOutput, name))),
  fetchAsset(scadArchive, manifest.openScad.url, manifest.openScad.sha256),
  fetchAsset(join(output, "bosl2.zip"), manifest.scadLibrary.url, manifest.scadLibrary.sha256),
  ...[...packageNames].map((name) => {
    const entry = lock.packages[name];
    return fetchAsset(join(pyOutput, entry.file_name), pythonBase + entry.file_name, entry.sha256);
  }),
  ...manifest.pythonWheels.map(({ name, file, url, sha256 }) =>
    fetchAsset(join(pyOutput, file), url, sha256, name === "threejs-materials")),
]);
const scad = unzipSync(await readFile(scadArchive));
await Promise.all([
  writeFile(join(output, "openscad.mjs"), scad["openscad.js"]),
  writeFile(join(output, "openscad.wasm"), scad["openscad.wasm"]),
]);
