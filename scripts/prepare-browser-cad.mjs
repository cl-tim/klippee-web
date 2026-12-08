import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cache = join(root, "artifacts", "browser-cad");
const output = join(cache, "runtime");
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
const bosl2Source = ({ name }) => name.endsWith(".scad") || /^[^/]+\/LICENSE$/u.test(name);
// build123d loads the material library, but the browser CAD paths only use its Python modules.
const materialModule = ({ name }) => name.endsWith(".py") || name.endsWith(".typed") || name.includes(".dist-info/");

async function fetchAsset(target, url, checksum, filter) {
  const existing = await readFile(target).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const existingDigest = existing && digest(existing);
  const marker = filter ? await readFile(target + ".sha256", "utf8").catch(() => "") : "";
  if (existing && (filter ? marker === `${checksum}:${existingDigest}` : existingDigest === checksum)) return;

  let bytes = existing;
  if (existingDigest !== checksum) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`Could not download ${url} (${response.status})`);
    bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(digest(bytes), checksum, `Unexpected digest for ${url}`);
  }
  if (filter) bytes = Buffer.from(zipSync(unzipSync(bytes, { filter }), { mtime: new Date(2000, 0, 1) }));
  assert(bytes.byteLength <= 25 * 1024 * 1024, `Asset exceeds Cloudflare's file limit: ${url}`);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, target);
  if (filter) await writeFile(target + ".sha256", `${checksum}:${digest(bytes)}`);
}

await mkdir(pyOutput, { recursive: true });
await mkdir(cache, { recursive: true });
const scadArchive = join(cache, "openscad-web.zip");
for (const name of manifest.pythonPackages) addPackage(name);
const pyodideFiles = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "pyodide-lock.json", "python_stdlib.zip"];
await Promise.all([
  ...pyodideFiles.map((name) => copyFile(join(pyodide, name), join(pyOutput, name))),
  fetchAsset(scadArchive, manifest.openScad.url, manifest.openScad.sha256),
  fetchAsset(join(output, "bosl2.zip"), manifest.scadLibrary.url, manifest.scadLibrary.sha256, bosl2Source),
  ...[...packageNames].map((name) => {
    const entry = lock.packages[name];
    return fetchAsset(join(pyOutput, entry.file_name), pythonBase + entry.file_name, entry.sha256);
  }),
  ...manifest.pythonWheels.map(({ name, file, url, sha256 }) =>
    fetchAsset(join(pyOutput, file), url, sha256, name === "threejs-materials" ? materialModule : undefined)),
]);
const scad = unzipSync(await readFile(scadArchive));
await Promise.all([
  writeFile(join(output, "openscad.mjs"), scad["openscad.js"]),
  writeFile(join(output, "openscad.wasm"), scad["openscad.wasm"]),
]);

// Hash the served bytes, including the filtered archives and bundled Pyodide files.
const servedFiles = [
  "openscad.mjs",
  "openscad.wasm",
  "bosl2.zip",
  ...[
    ...pyodideFiles,
    ...[...packageNames].map((name) => lock.packages[name].file_name),
    ...manifest.pythonWheels.map(({ file }) => file),
  ].map((file) => `python/${file}`),
].sort();
const runtimeHash = createHash("sha256");
for (const file of servedFiles) {
  runtimeHash.update(`${file}\0${digest(await readFile(join(output, file)))}\n`);
}
const runtimeVersion = `v-${runtimeHash.digest("hex").slice(0, 32)}`;
const publicRuntime = join(root, "public", "cad-runtime", runtimeVersion);
await mkdir(join(publicRuntime, "python"), { recursive: true });
await Promise.all(servedFiles.map((file) => copyFile(join(output, file), join(publicRuntime, file))));
const versionFile = join(cache, "runtime-version.txt");
await writeFile(`${versionFile}.${process.pid}.tmp`, runtimeVersion);
await rename(`${versionFile}.${process.pid}.tmp`, versionFile);
