import { expect, it } from "vitest";
import { cadExportName } from "./exportName";
import { cadEditorLibraries, defaultValuesFor } from "./libraries";

const models = Object.values(cadEditorLibraries).flatMap((library) => library.models);

it.each([
  ["gridfinity-rebuilt-lite-bin", { gridx: 1.5, gridz: 32, gridz_define: "External height (mm)", lip_style: "Lite" },
    "gridfinity-lite-bin-1.5-2-32mm-external-lite-2x2"],
  ["gridfinity-rebuilt-baseplate", { gridx: 0, distancex: 240, enable_magnet: true },
    "gridfinity-baseplate-auto-4-skeletonized-width-240mm-magnets"],
  ["gridfinity-edge-strip", { max_depth: 60, trim_side: "Front", partial_row: "Solid" },
    "gridfinity-edge-strip-4-60mm-skeletonized-trim-front-solid"],
  ["gridfinity-lid", { gridx: 3, gridy: 1.5 }, "gridfinity-lid-3-1.5-flat"],
  ["gridfinity-lid", { lid_top: "Stackable", top_thickness: 1.2 }, "gridfinity-lid-2-2-stackable-plus-1.2mm"],
  ["gridfinity-lid", { grip: "Finger notch", grip_edge: "Left" }, "gridfinity-lid-2-2-flat-finger-notch-left"],
  ["gridfinity-lid", { grip: "None", grip_edge: "Back" }, "gridfinity-lid-2-2-flat-no-grip"],
  ["opengrid-full-tile", { Board_Width: 5, Tile_Thickness: 7.5, Stack_Count: 3 },
    "opengrid-tile-5-2-full-7.5mm-stack-3"],
  ["opengrid-fill-space", { Space_Depth: 280, Full_or_Lite: "Full" },
    "opengrid-fill-space-168mm-280mm-full-complete-tiles-only-max-3x3"],
  ["i-channel", { Channel_Length_Units: 5, Base_Top_or_Both: "Base", Mounting_Method: "Magnet" },
    "underware-i-channel-1-12-5-base-magnet-4x1.5mm-grid-25mm"],
  ["monokini-l-channel", { L_Channel_Length_in_Units_X_Axis: 4, L_Channel_Length_in_Units_Y_Axis: 2 },
    "monokini-l-channel-1-22-4-2-grid-28mm"],
  ["monokini-text-label", { Text: "USB / Power: 12V!", Text_Emboss: true },
    "monokini-text-label-1-1-grid-28mm-usb-power-12v-embossed"],
  ["item-holder", { Internal_Depth: 42.5, Backer_Only_Mode: true },
    "underware-item-holder-42.5-60-15-backer-opengrid-threaded-snap"],
  ["connectors", { Split_Printing: true }, "underware-connectors-3-1-3.6-split-snap-connector"],
] as const)("names %s from its editor settings", (id, changes, expected) => {
  const model = models.find((candidate) => candidate.id === id)!;
  expect(cadExportName(model, { ...defaultValuesFor(model), ...changes })).toBe(expected);
});

it.each(cadEditorLibraries.underware.models)("includes dimensions and family for $id", (model) => {
  const name = cadExportName(model, defaultValuesFor(model));
  expect(name).toMatch(/^(underware|monokini)-[a-z-]+-\d/);
  expect(name).not.toMatch(/undefined|[\\/:*?"<>|]/);
});
