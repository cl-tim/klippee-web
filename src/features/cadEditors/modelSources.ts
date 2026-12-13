import type { CadEditorKind } from "./libraries";

const sources = import.meta.glob<string>("./scad/*/*.scad", { import: "default", query: "?raw" });
const underwareIncludes = ["underware_common.scad", "underware_profiles.scad", "underware_backers.scad"];

async function loadFile(directory: string, name: string) {
  const load = sources[`./scad/${directory}/${name}`];
  if (!load) throw new Error(`Missing OpenSCAD source: ${name}`);
  return { name, source: await load() };
}

export async function loadModelSources(kind: CadEditorKind, mainFile: string) {
  if (kind === "gridfinity") {
    const [entry, { gridfinityIncludes }] = await Promise.all([
      loadFile(kind, mainFile),
      import("./gridfinityIncludes"),
    ]);
    return [entry, ...gridfinityIncludes];
  }
  if (kind === "underware") {
    // Monokini designs are standalone. Only Underware 2.0 needs local includes.
    if (`./scad/monokini/${mainFile}` in sources) return [await loadFile("monokini", mainFile)];
    return Promise.all([mainFile, ...underwareIncludes].map(name => loadFile(kind, name)));
  }
  return [await loadFile(kind, mainFile)];
}
