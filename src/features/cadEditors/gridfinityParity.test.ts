import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { gridfinityLayout, gridfinityLipStyles, gridfinityWallThickness } from "./gridfinityDesign";
import { gridfinityPresetOptions, newDesignFromPreset } from "./gridfinityPresets";

it("matches the Python bin layout for every labelled preset, including legacy walls", () => {
  const walls = [undefined, gridfinityWallThickness.min, gridfinityWallThickness.default, 1.35, gridfinityWallThickness.max];
  const cases = [];
  for (const group of gridfinityPresetOptions) {
    if (!group.items) continue;
    for (const { value } of group.items) {
      const design = newDesignFromPreset(value)!;
      for (const wallThickness of walls) {
        for (const lipStyle of gridfinityLipStyles) {
          const layout = gridfinityLayout({ ...design, wallThickness, lipStyle });
          cases.push({
            name: `${value} / ${wallThickness ?? "legacy"} / ${lipStyle}`,
            payload: layout.payload,
            dimensions: [layout.width, layout.depth, layout.height],
            cells: layout.rows.flatMap(row => row.compartments.map(cell =>
              [cell.fittedWidth, cell.fittedDepth, cell.fittedStorageDepth])),
          });
        }
      }
    }
  }
  expect(cases.length).toBeGreaterThanOrEqual(210);
  const result = spawnSync(process.execPath, ["scripts/python-env.mjs", "check-gridfinity-layout"], {
    input: JSON.stringify(cases), encoding: "utf8",
  });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
});
