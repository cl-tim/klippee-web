import { unzipSync } from "fflate";
import type { ScadRequest } from "./browserCad";
import { cadRuntimePath } from "./runtimePath";
import { cadWorkerReply } from "./workerClient";
import liberationBold from "../cadEditors/assets/LiberationSans-Bold.ttf?url";
import liberationRegular from "../cadEditors/assets/LiberationSans-Regular.ttf?url";

const runtimeUrl = new URL(import.meta.env.BASE_URL + cadRuntimePath, self.location.origin).href;
const engineUrl = runtimeUrl + "openscad.mjs";
type FS = {
  mkdir(path: string): void;
  writeFile(path: string, content: string | Uint8Array): void;
  readFile(path: string, options: { encoding: "binary" }): Uint8Array;
  readFile(path: string, options: { encoding: "utf8" }): string;
};
type OpenScadModule = {
  default(options: {
    noInitialRun: boolean;
    print: (line: string) => void;
    printErr: (line: string) => void;
    locateFile: (path: string) => string;
  }): Promise<{ FS: FS; callMain(args: string[]): number }>;
};

let engine: Promise<OpenScadModule> | undefined;
let library: Promise<Record<string, Uint8Array>> | undefined;
let fonts: Promise<Uint8Array[]> | undefined;

function safePath(name: string) {
  if (/[\\<>]/u.test(name) || Array.from(name).some((character) => character.charCodeAt(0) < 32)
    || name.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("The OpenSCAD workspace contains an invalid path.");
  }
  return name;
}

function writeFile(fs: FS, name: string, content: string | Uint8Array, directories: Set<string>) {
  const parts = name.split("/");
  let parent = "";
  for (const part of parts.slice(0, -1)) {
    if (!part) continue;
    parent += "/" + part;
    if (!directories.has(parent)) {
      fs.mkdir(parent);
      directories.add(parent);
    }
  }
  fs.writeFile(name, content);
}

async function loadLibrary() {
  const response = await fetch(runtimeUrl + "bosl2.zip");
  if (!response.ok) throw new Error("Could not load the built-in BOSL2 library.");
  return unzipSync(new Uint8Array(await response.arrayBuffer()), { filter: ({ name }) => name.endsWith(".scad") });
}

async function loadFont(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load the OpenSCAD fonts.");
  return new Uint8Array(await response.arrayBuffer());
}

function repairStlFacets(stl: Uint8Array) {
  const headerSize = 84;
  const facetSize = 50;
  const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const count = view.getUint32(80, true);
  if (stl.byteLength !== headerSize + count * facetSize) return { stl };

  // Float32 conversion can collapse vertices or leave oppositely wound slivers
  // at shared surfaces. Remove exact collapses and exact cancelling pairs.
  const slivers = new Map<string, number>();
  const cancelled = new Set<number>();
  // Measure the outside dimensions while the facet coordinates are already in memory.
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let end = headerSize;
  for (let facet = headerSize; facet < stl.byteLength; facet += facetSize) {
    const a = facet + 12;
    const ax = view.getFloat32(a, true);
    const ay = view.getFloat32(a + 4, true);
    const az = view.getFloat32(a + 8, true);
    const bx = view.getFloat32(a + 12, true);
    const by = view.getFloat32(a + 16, true);
    const bz = view.getFloat32(a + 20, true);
    const cx = view.getFloat32(a + 24, true);
    const cy = view.getFloat32(a + 28, true);
    const cz = view.getFloat32(a + 32, true);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    if ((ux === 0 && uy === 0 && uz === 0) || (vx === 0 && vy === 0 && vz === 0) || (bx === cx && by === cy && bz === cz)) continue;

    // Keep the candidate map small by considering only facets with very little
    // area relative to their edge lengths. Pairing still requires exact vertices.
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const edgeScale = ux * ux + uy * uy + uz * uz + vx * vx + vy * vy + vz * vz
      + (bx - cx) ** 2 + (by - cy) ** 2 + (bz - cz) ** 2;
    if (Math.abs(nx) + Math.abs(ny) + Math.abs(nz) < 1e-6 * edgeScale) {
      const vertices = [`${ax},${ay},${az}`, `${bx},${by},${bz}`, `${cx},${cy},${cz}`];
      const first = vertices.indexOf([...vertices].sort()[0]);
      const [p, q, r] = [vertices[first], vertices[(first + 1) % 3], vertices[(first + 2) % 3]];
      const reverseKey = `${p}|${r}|${q}`;
      const reverse = slivers.get(reverseKey);
      if (reverse !== undefined) {
        cancelled.add(reverse);
        slivers.delete(reverseKey);
        continue;
      }
      slivers.set(`${p}|${q}|${r}`, end);
    }
    minX = Math.min(minX, ax, bx, cx);
    minY = Math.min(minY, ay, by, cy);
    minZ = Math.min(minZ, az, bz, cz);
    maxX = Math.max(maxX, ax, bx, cx);
    maxY = Math.max(maxY, ay, by, cy);
    maxZ = Math.max(maxZ, az, bz, cz);
    if (end !== facet) stl.copyWithin(end, facet, facet + facetSize);
    end += facetSize;
  }
  if (cancelled.size) {
    const limit = end;
    end = headerSize;
    for (let facet = headerSize; facet < limit; facet += facetSize) {
      if (cancelled.has(facet)) continue;
      if (end !== facet) stl.copyWithin(end, facet, facet + facetSize);
      end += facetSize;
    }
  }
  view.setUint32(80, (end - headerSize) / facetSize, true);
  return {
    stl: stl.subarray(0, end),
    dimensions: { width: maxX - minX, depth: maxY - minY, height: maxZ - minZ },
  };
}

async function render(request: ScadRequest) {
  const started = performance.now();
  if (request.files.length < 1 || request.files.length > 64) throw new Error("Provide between 1 and 64 OpenSCAD files.");
  const encoder = new TextEncoder();
  const sourceBytes = request.files.reduce((total, { source }) => total + encoder.encode(source).byteLength, 0);
  if (sourceBytes > 32 * 1024 * 1024) throw new Error("The OpenSCAD source exceeds 32 MiB.");
  const messages: string[] = [];
  const record = (message: string) => {
    messages.push(message);
    if (messages.length > 64) messages.shift();
  };
  engine ??= import(/* @vite-ignore */ engineUrl);
  fonts ??= Promise.all([loadFont(liberationRegular), loadFont(liberationBold)]);
  const [{ default: createOpenScad }, [regular, bold]] = await Promise.all([engine, fonts]);
  const scad = await createOpenScad({
    noInitialRun: true, print: record, printErr: record, locateFile: (path) => runtimeUrl + path,
  });
  const fs = scad.FS;
  fs.mkdir("/fonts");
  fs.writeFile("/fonts/fonts.conf", '<?xml version="1.0"?><fontconfig><dir>/fonts</dir></fontconfig>');
  fs.writeFile("/fonts/LiberationSans-Regular.ttf", regular);
  fs.writeFile("/fonts/LiberationSans-Bold.ttf", bold);
  const directories = new Set<string>();
  if (request.files.some(({ source }) => /\b(?:use|include)\s*<BOSL2\//u.test(source))) {
    library ??= loadLibrary();
    for (const [path, bytes] of Object.entries(await library)) {
      writeFile(fs, "/project/BOSL2/" + safePath(path.slice(path.indexOf("/") + 1)), bytes, directories);
    }
  }
  for (const file of request.files) writeFile(fs, "/project/" + safePath(file.name), file.source, directories);
  const output = request.mode === "csg" ? "/output.csg" : "/output.stl";
  const args = ["--backend=manifold", "--enable=textmetrics", "-o", output, "/project/" + safePath(request.mainFile)];
  for (const [key, value] of Object.entries(request.parameters)) {
    if (!/^\$?[A-Za-z_][A-Za-z_0-9]*$/u.test(key)) throw new Error("Invalid OpenSCAD parameter name.");
    args.push("-D", `${key}=${JSON.stringify(value)}`);
  }
  if (request.mode !== "csg") args.push("--export-format=binstl", "-D", `$fn=${request.mode === "preview" ? 24 : 48}`);
  try {
    const exitCode = scad.callMain(args);
    if (exitCode) throw new Error(`OpenSCAD exited with code ${exitCode}.`);
    if (request.mode === "csg") return { csg: fs.readFile(output, { encoding: "utf8" }) };
    const bytes = fs.readFile(output, { encoding: "binary" });
    if (bytes.byteLength > 64 * 1024 * 1024) throw new Error("The OpenSCAD STL exceeds 64 MiB.");
    const { stl, dimensions } = request.repairStlFacets && bytes.byteLength > 84 ? repairStlFacets(bytes) : { stl: bytes };
    if (stl.byteLength <= 84) throw new Error("OpenSCAD produced an empty STL.");
    return { buffer: Uint8Array.from(stl).buffer, dimensions, duration: performance.now() - started };
  } catch (error) {
    const detail = messages.filter((line) => /error|warning/u.test(line.toLowerCase())).slice(0, 5).join("\n");
    const failure = new Error(detail || (error instanceof Error ? error.message : "OpenSCAD could not produce output."));
    throw Object.assign(failure, { cause: error });
  }
}

cadWorkerReply(render);
