import { newCompartment, newGridfinityDesign, newRow, type GridfinityGeometry } from "./gridfinityDesign";

type Preset = {
  name: string;
  units: readonly [x: number, y: number, z: number];
  rows: ReadonlyArray<{ labels: readonly string[]; depthWeight?: number }>;
  geometry?: GridfinityGeometry;
};

// Footprints, preview heights, and row pitches from reference/gridfinity-bins/bin_specs.py.
const screwLayouts = [
  { thread: "M2", units: [3, 3, 2], pitches: [5, 5, 6], lengths: [[3, 4, 5, 6], [8, 10, 12, 14], [16, 18, 20]] },
  { thread: "M2.5", units: [3, 3, 4], pitches: [5, 5, 6], lengths: [[4, 5, 6, 8], [10, 12, 14, 16], [18, 20, 25]] },
  { thread: "M3", units: [4, 4, 6], pitches: [4, 5, 7], lengths: [[4, 5, 6, 8, 10, 12], [14, 16, 18, 20, 25, 30], [35, 40, 45, 50]] },
  { thread: "M4", units: [4, 4, 6], pitches: [4, 5, 7], lengths: [[6, 8, 10, 12, 14], [16, 18, 20, 25], [30, 35, 40, 45, 50]] },
  { thread: "M5", units: [4, 4, 6], pitches: [8, 9, 15], lengths: [[6, 8, 10, 12, 14], [16, 18, 20], [25, 30, 35, 40, 45, 50]] },
  { thread: "M6", units: [4, 5, 6], pitches: [8, 10, 14], lengths: [[8, 10, 12, 14, 16], [18, 20, 25, 30, 35], [40, 45, 50, 55, 60]] },
  { thread: "M8", units: [4, 6, 6], pitches: [16, 21, 27], lengths: [[10, 12, 16, 20], [25, 30, 35, 40], [45, 50, 55, 60]] },
] as const;

// Insert labels contain thread size, length, and outside diameter, in that order.
const insertSizes = [
  ["M2", [[3, 3.5], [4, 3.5]]],
  ["M2.5", [[4, 3.5], [5, 3.5]]],
  ["M3", [[3, 4], [4, 5], [5, 5], [6, 5]]],
  ["M4", [[4, 6], [8, 6]]],
  ["M5", [[6, 7], [10, 7]]],
  ["M6", [[8, 8], [12, 8]]],
  ["M8", [[10, 10], [12, 10]]],
] as const;

const presets = new Map<string, Preset>();
const screwOptions = screwLayouts.map(({ thread, units, pitches, lengths }) => {
  const value = `screw-${thread}`;
  const name = `${thread} socket-head screws`;
  const totalPitch = pitches.reduce<number>((total, pitch) => total + pitch, 0);
  const geometry = thread === "M2" || thread === "M2.5"
    ? { tabWidth: 9, scoopRadius: 10, labelHeight: thread === "M2.5" ? 4.5 : undefined }
    : undefined;
  presets.set(value, {
    name,
    units,
    geometry,
    rows: lengths.map((row, index) => ({
      depthWeight: pitches[index] * lengths.length / totalPitch,
      labels: row.map((length) => `${thread}x${length}`),
    })),
  });
  return { label: name, value };
});

const insertOptions = insertSizes.map(([thread, sizes]) => {
  const value = `insert-${thread}`;
  const name = `${thread} heat-set inserts`;
  const labels = sizes.map(([length, diameter]) => `${thread}x${length}x${diameter}`);
  presets.set(value, {
    name,
    units: [labels.length, 2, 6],
    geometry: labels.some((label) => label.length > 9) ? { labelHeight: 4.5 } : undefined,
    rows: [{ labels }],
  });
  return { label: name, value };
});

export const gridfinityPresetOptions = [
  { label: "Choose a preset", value: "", disabled: true },
  { group: "Socket-head screw bins", items: screwOptions },
  { group: "Heat-set insert trays", items: insertOptions },
];

export function newDesignFromPreset(value: string) {
  const preset = presets.get(value);
  if (!preset) return undefined;
  const [x, y, z] = preset.units;
  const rows = preset.rows.map(({ labels, depthWeight }) => ({
    ...newRow(labels.map(newCompartment)),
    depthWeight,
  }));
  const geometry = preset.geometry && { ...preset.geometry };
  return newGridfinityDesign(preset.name, { x, y, z, rows, geometry });
}
