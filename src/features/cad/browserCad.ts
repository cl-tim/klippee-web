import { cadWorker } from "./workerClient";

export type ScadValue = string | number | boolean | ScadValue[];
export type ScadInput = {
  files: { name: string; source: string }[];
  mainFile: string;
  parameters: Record<string, ScadValue>;
};
export type ScadRequest = ScadInput & {
  mode: "preview" | "export" | "csg";
  repairStlFacets?: boolean;
};
export type CadDimensions = { width: number; depth: number; height: number };
export type CadRenderResult = { buffer: ArrayBuffer; duration: number; dimensions?: CadDimensions };
export type PythonRequest =
  | { kind: "flattened"; csg: string; mainFile: string }
  | { kind: "convert"; source: ArrayBuffer; format: "step" | "iges" | "brep"; filename: string; target: "scad" | "build123d" }
  | { kind: "build123d"; plan: Record<string, unknown>; parameters: Record<string, ScadValue>; mode: "preview" | "export" }
  | { kind: "gridfinity"; design: object; mode: "preview" | "stl" | "inlay" };

export const runScad = cadWorker<ScadRequest>(() => new Worker(
  new URL("./openScad.worker.ts", import.meta.url), { type: "module" },
));
export const runPythonCad = cadWorker<PythonRequest>(() => new Worker(
  new URL("./pythonCad.worker.ts", import.meta.url), { type: "module" },
));
