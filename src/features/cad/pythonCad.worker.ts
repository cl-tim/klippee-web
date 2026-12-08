import type { PyodideInterface } from "pyodide";
import type { PythonRequest } from "./browserCad";
import { cadRuntimePath } from "./runtimePath";
import { cadWorkerReply } from "./workerClient";
import runtime from "./browserCadRuntime.json";
import browserCad from "../../../server/browser_cad.py?raw";
import build123dRunner from "../../../server/build123d_runner.py?raw";
import cadGeometry from "../../../server/cad_geometry.py?raw";
import gridfinityLayout from "../../../server/gridfinity_layout.py?raw";
import gridfinityRunner from "../../../server/gridfinity_runner.py?raw";
import scadConverter from "../../../server/scad_to_build123d.py?raw";
import liberationBold from "../cadEditors/assets/LiberationSans-Bold.ttf?url";

const indexURL = new URL(import.meta.env.BASE_URL + cadRuntimePath + "python/", self.location.origin).href;
const entry = indexURL + "pyodide.mjs";
let interpreter: Promise<PyodideInterface> | undefined;
let packages: Promise<void> | undefined;

async function start() {
  const { loadPyodide } = await import(/* @vite-ignore */ entry) as typeof import("pyodide");
  const python = await loadPyodide({ indexURL });
  python.FS.mkdir("/klippee");
  python.FS.mkdir("/klippee/server");
  for (const [filename, source] of Object.entries({
    "__init__.py": "",
    "browser_cad.py": browserCad,
    "build123d_runner.py": build123dRunner,
    "cad_geometry.py": cadGeometry,
    "gridfinity_layout.py": gridfinityLayout,
    "gridfinity_runner.py": gridfinityRunner,
    "scad_to_build123d.py": scadConverter,
  })) python.FS.writeFile(`/klippee/server/${filename}`, source);
  python.runPython("import sys; sys.path.insert(0, '/klippee'); from server.browser_cad import execute");
  return python;
}

async function loadCad(python: PyodideInterface) {
  await python.loadPackage(runtime.pythonPackages);
  await python.loadPackage(runtime.pythonWheels.map(({ file }) => indexURL + file));
  const font = await fetch(liberationBold);
  if (!font.ok) throw new Error("Could not load the Gridfinity label font.");
  python.FS.writeFile("/klippee/LiberationSans-Bold.ttf", new Uint8Array(await font.arrayBuffer()));
}

async function run(request: PythonRequest) {
  const started = performance.now();
  interpreter ??= start();
  const python = await interpreter;
  if (request.kind !== "flattened") {
    packages ??= loadCad(python);
    await packages;
  }
  let payload: object = request;
  if (request.kind === "convert") {
    const { source, ...metadata } = request;
    if (source.byteLength > 64 * 1024 * 1024) throw new Error("The CAD input exceeds 64 MiB.");
    python.FS.writeFile("/klippee-cad-input", new Uint8Array(source));
    payload = metadata;
  }
  python.globals.set("_klippee_request", JSON.stringify(payload));
  try {
    const result = python.runPython("execute(_klippee_request)");
    const duration = performance.now() - started;
    if (typeof result === "string") return { ...JSON.parse(result), duration };
    try {
      const bytes = Uint8Array.from(result.toJs());
      if (bytes.byteLength <= 84 || bytes.byteLength > 64 * 1024 * 1024) {
        throw new Error("The browser CAD engine returned an empty or oversized file.");
      }
      return { buffer: bytes.buffer, duration };
    } finally {
      result.destroy();
    }
  } finally {
    python.globals.delete("_klippee_request");
  }
}

cadWorkerReply(run);
