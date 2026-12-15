import { expect, it } from "vitest";
import { cadExportName } from "./exportName";
import { cadEditorLibraries, defaultValuesFor } from "./libraries";

const models = Object.values(cadEditorLibraries).flatMap((library) => library.models);

it.each([
  ["gridfinity-rebuilt-lite-bin", { gridx: 1.5, gridz: 32, gridz_define: "External height (mm)", lip_style: "Lite" },
    "gridfinity-lite-bin-1.5-2-32mm-external-lite-2x2"],
  ["gridfinity-rebuilt-baseplate", { gridx: 0, distancex: 240, enable_magnet: true },
    "gridfinity-baseplate-auto-4-skeletonized-width-240mm-magnets"],
  ["opengrid-full-tile", { Board_Width: 5, Tile_Thickness: 7.5, Stack_Count: 3 },
    "opengrid-tile-5-2-full-7.5mm-stack-3"],
  ["opengrid-fill-space", { Space_Depth: 280, Full_or_Lite: "Full" },
    "opengrid-fill-space-168mm-280mm-full-complete-tiles-only-max-3x3"],
] as const)("names %s from its editor settings", (id, changes, expected) => {
  const model = models.find((candidate) => candidate.id === id)!;
  expect(cadExportName(id, { ...defaultValuesFor(model), ...changes })).toBe(expected);
});
