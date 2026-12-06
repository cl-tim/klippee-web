type Dimension = number | string;

export type GridfinityCompartment = {
  id: string;
  label: string;
  width: Dimension;
  depth?: Dimension;
  storageDepth: Dimension;
};

export type GridfinityRow = {
  id: string;
  depth: Dimension;
  depthWeight?: number;
  compartments: GridfinityCompartment[];
};

export type GridfinityGeometry = {
  tabWidth?: number;
  scoopRadius?: number;
  labelHeight?: number;
};

export type GridfinityDesign = {
  id: string;
  name: string;
  x: Dimension;
  y: Dimension;
  z: Dimension;
  rows: GridfinityRow[];
  geometry?: GridfinityGeometry;
};

export const maxGridfinityCompartments = 32;
const wall = 1.2;
const frontWall = 1.9;
const dimensionEpsilon = 1e-8;

function designId() {
  return crypto.getRandomValues(new Uint32Array(4)).join("-");
}

export function newCompartment(label = ""): GridfinityCompartment {
  return { id: designId(), label, width: "", depth: "", storageDepth: "" };
}

export function newRow(compartments = [newCompartment()]): GridfinityRow {
  return { id: designId(), depth: "", compartments };
}

export function newGridfinityDesign(name: string, options: Partial<Omit<GridfinityDesign, "id" | "name">> = {}): GridfinityDesign {
  return {
    id: designId(),
    name,
    x: options.x ?? 1,
    y: options.y ?? 1,
    z: options.z ?? 4,
    rows: options.rows ?? [newRow()],
    geometry: options.geometry,
  };
}

function number(value: Dimension, min: number, max: number, name: string) {
  const result = value === "" ? NaN : Number(value);
  if (!Number.isFinite(result) || result < min - dimensionEpsilon || result > max + dimensionEpsilon) {
    throw new Error(`${name} must be between ${min} and ${Number(max.toFixed(3))}.`);
  }
  return Math.min(max, Math.max(min, result));
}

function optionalNumber(value: Dimension, min: number, max: number, name: string) {
  return value === "" ? null : number(value, min, max, name);
}

function fitDimensions(values: Dimension[], span: number, minimum: number, name: string, weights?: number[]) {
  const dimensions = values.map((value) => optionalNumber(value, minimum, span, name));
  const open = dimensions.filter((value) => value === null).length;
  const remaining = span - dimensions.reduce<number>((total, value) => total + (value ?? 0), 0);
  if (!open && Math.abs(remaining) > 0.001) {
    throw new Error(`${name} must total ${span.toFixed(3)} mm or leave a field on Auto.`);
  }
  const weightTotal = dimensions.reduce<number>(
    (total, value, index) => total + (value === null ? weights?.[index] ?? 1 : 0), 0,
  );
  const fitted = dimensions.map((value, index) => {
    if (value !== null) return value + (!open && index === values.length - 1 ? remaining : 0);
    // The reference apportions the row pitches, including one divider per row.
    const depth = weights ? (remaining + open * wall) * weights[index] / weightTotal - wall : remaining / open;
    if (depth < minimum - dimensionEpsilon) {
      throw new Error(`${name} leave less than ${minimum} mm for an automatic dimension.`);
    }
    return depth;
  });
  return { dimensions, fitted };
}

export function gridfinityLayout(design: Omit<GridfinityDesign, "id" | "name">) {
  const x = number(design.x, 1, 8, "X width");
  const y = number(design.y, 1, 8, "Y depth");
  const z = number(design.z, 2, 20, "Z height");
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    throw new Error("X width and Y depth must use whole Gridfinity units.");
  }
  const width = 42 * x - 0.5;
  const depth = 42 * y - 0.5;
  const height = z * 7 + 3.8;
  const maxStorageDepth = z * 7 - 6;
  const rowWeights = design.rows.some((row) => row.depthWeight !== undefined)
    ? design.rows.map((row) => row.depthWeight ?? 1)
    : undefined;
  const rowDepths = fitDimensions(
    design.rows.map((row) => row.depth),
    depth - frontWall - design.rows.length * wall,
    18,
    "Row depths",
    rowWeights,
  );
  const rows = design.rows.map((row, index) => {
    const widths = fitDimensions(
      row.compartments.map((cell) => cell.width),
      width - (row.compartments.length + 1) * wall,
      12,
      `Widths in row ${index + 1}`,
    );
    return {
      id: row.id,
      depth: rowDepths.dimensions[index],
      fittedDepth: rowDepths.fitted[index],
      compartments: row.compartments.map((cell, column) => {
        const name = `Row ${index + 1}, compartment ${column + 1}`;
        const compartmentDepth = optionalNumber(cell.depth ?? "", 18, rowDepths.fitted[index], `${name} front-to-back depth`);
        const storageDepth = optionalNumber(
          cell.storageDepth, 8, maxStorageDepth, `${name} storage depth`,
        );
        return {
          id: cell.id,
          label: cell.label,
          width: widths.dimensions[column],
          fittedWidth: widths.fitted[column],
          depth: compartmentDepth,
          fittedDepth: compartmentDepth ?? rowDepths.fitted[index],
          storageDepth,
          fittedStorageDepth: storageDepth ?? maxStorageDepth,
        };
      }),
    };
  });

  return {
    width, depth, height, rows, maxStorageDepth,
    payload: {
      x, y, z,
      geometry: design.geometry,
      rows: rows.map((row) => ({
        depth: rowWeights ? row.fittedDepth : row.depth,
        compartments: row.compartments.map(({ label, width, depth, storageDepth }) => ({ label, width, depth, storageDepth })),
      })),
    },
  };
}
