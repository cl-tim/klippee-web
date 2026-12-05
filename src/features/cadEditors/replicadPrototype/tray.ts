import {
  assembleWire, basicFaceExtrusion, draw, drawRoundedRectangle, drawText, loadFont,
  loft, makeBox, makeCompound, makeFace, makeLine, measureShapeVolumeProperties,
  CompoundSketch, Sketch, Sketches, Vector, type Edge, type Shape3D, type Wire,
} from "replicad";
import { gridfinityLayout, newCompartment, newGridfinityDesign, newRow } from "../gridfinityDesign";
import fixture from "./fixture.json";

const pitch = 42;
const wall = 1.2;
const frontWall = 1.9;
const corner = 3.75;
const baseHeight = 5;
const bevel = 2.4;
const overlap = 0.6;
const engravingDepth = 0.6;
const filletRadius = 0.6;
const filletReach = filletRadius / Math.tan(Math.PI / 8);

type Section = [x0: number, y0: number, x1: number, y1: number, radius: number, z: number];
type Cell = { x: number; y: number; width: number; depth: number; storageDepth: number; label: string };

function rectangle([x0, y0, x1, y1, radius, z]: Section) {
  return drawRoundedRectangle(x1 - x0, y1 - y0, radius)
    .translate([(x0 + x1) / 2, (y0 + y1) / 2]).blueprint.sketchOnPlane("XY", z);
}

function profile(sections: Section[]) {
  return loft(sections.map((section) => rectangle(section).wire), { ruled: true });
}

function feet() {
  const footSections: [inset: number, z: number][] = [
    [bevel + 0.8, 0], [bevel, 0.8], [bevel, 2.6], [0, baseHeight], [1, baseHeight + overlap],
  ];
  const foot = profile(footSections.map(([inset, z]) => {
    const half = pitch / 2 - inset;
    return [-half, -half, half, half, 4 - inset, z];
  }));
  return [20.75, 62.75].flatMap((x) => [20.75, 62.75].map((y) => foot.clone().translate([x, y, 0])));
}

function scoop(cell: Cell, top: number) {
  const { x, y, width, depth, storageDepth } = cell;
  const floor = top - storageDepth;
  const voidBox = makeBox([x, y, floor], [x + width, y + depth, top]);
  const radius = Math.min(15, storageDepth - 1, depth - 8);
  return voidBox
    .fillet(radius, (edge) => edge.containsPoint([x + width / 2, y, floor]))
    .fillet(corner - wall, (edge) => edge.containsPoint([x + width / 2, y + depth, floor]))
    .fillet((corner - wall) * 0.999, (edge) => edge.inDirection("Z"));
}

function tabWidth(cell: Cell) {
  return Math.min(13, cell.storageDepth - 0.5 - 1 - filletReach, cell.depth - 8 - filletReach);
}

function tab(cell: Cell, tabTop: number) {
  const back = cell.y + cell.depth;
  const reach = tabWidth(cell) + filletReach;
  return draw([back + overlap, tabTop]).lineTo([back - reach, tabTop])
    .customCorner(filletRadius, "fillet").lineTo([back + overlap, tabTop - reach - overlap])
    .close().blueprint.sketchOnPlane("YZ", cell.x).extrude(cell.width);
}

function polygonal(wire: Wire) {
  // Match the service's polyline approximation before cutting the glyphs.
  const segments: Edge[] = [];
  for (const edge of wire.edges) {
    const count = edge.geomType === "LINE" ? 1 : Math.max(3, Math.ceil(edge.length / 0.15));
    const points = Array.from({ length: count + 1 }, (_, index) => edge.pointAt(index / count).toTuple());
    for (let index = 0; index < count; index++) {
      segments.push(makeLine(points[index], points[index + 1]));
    }
  }
  return assembleWire(segments);
}

function labelFaces(cell: Cell, tabTop: number) {
  const width = tabWidth(cell);
  const height = Math.min(5, width - 1.5);
  const drawing = drawText(cell.label, { fontSize: height / 0.716 });
  const { width: glyphWidth, height: glyphHeight, center } = drawing.boundingBox;
  const scale = Math.min(1, (cell.width - 5) / glyphWidth, height / glyphHeight);
  const position: [number, number] = [cell.x + cell.width / 2, cell.y + cell.depth - width / 2];
  const sketch = drawing.translate([-center[0], -center[1]]).scale(scale).translate(position)
    .sketchOnPlane("XY", tabTop);
  const faces = sketch instanceof Sketches ? sketch.faces().faces
    : sketch instanceof Sketch || sketch instanceof CompoundSketch ? [sketch.face()] : [];
  if (!faces.length) throw new Error(`No outlines for ${cell.label}.`);
  return faces.map((face) => {
    const holes = face.clone().innerWires().map(polygonal);
    return makeFace(polygonal(face.outerWire()), holes);
  });
}

export async function buildFixture(): Promise<{ bin: Shape3D; labels: Shape3D }> {
  await loadFont("/fixture-font.ttf");
  const layout = gridfinityLayout(newGridfinityDesign("Replicad tray", {
    ...fixture,
    rows: fixture.rows.map((row) => newRow(row.compartments.map((cell) => ({ ...newCompartment(cell.label), ...cell })))),
  }));
  const { width, depth } = layout;
  const top = fixture.z * 7;
  const rim = layout.height;
  const ledge = corner - wall;
  let x = wall;
  const cells = layout.rows[0].compartments.map((cell): Cell => {
    const result = {
      x, y: frontWall, width: cell.fittedWidth, depth: cell.fittedDepth,
      storageDepth: cell.fittedStorageDepth, label: cell.label,
    };
    x += result.width + wall;
    return result;
  });
  const slab = rectangle([0, 0, width, depth, corner, baseHeight]).extrude(rim - baseHeight);
  const outline = rectangle([0, 0, width, depth, corner, -1]).extrude(rim + 2);
  const cutouts: Shape3D[] = [
    ...cells.map((cell) => scoop(cell, top)),
    rectangle([wall, frontWall, width - wall, depth - wall, ledge, top - 0.5]).extrude(0.5),
    profile([
      [-0.5 + bevel, -0.5 + bevel, width + 0.5 - bevel, depth + 0.5 - bevel, corner + 0.5 - bevel, top],
      [-0.5 + bevel, -0.5 + bevel, width + 0.5 - bevel, depth + 0.5 - bevel, corner + 0.5 - bevel, top + baseHeight - bevel],
      [-0.5, -0.5, width + 0.5, depth + 0.5, corner + 0.5, top + baseHeight],
    ]),
    profile([
      [wall, frontWall, width - wall, depth - wall, ledge, top],
      [wall + ledge, frontWall, width - wall - ledge, depth - wall - ledge, 0.5, top + ledge],
    ]),
  ];
  const shell = feet().reduce((body, foot) => body.fuse(foot), slab).intersect(outline);
  const cavity = cutouts.reduce((body, cutout) => body.cut(cutout), shell);
  const tabTop = top - 0.5;
  const body = cells.reduce((shape, cell) => shape.fuse(tab(cell, tabTop)), cavity);
  const faces = cells.flatMap((cell) => labelFaces(cell, tabTop));
  const inserts = faces.map((face) => basicFaceExtrusion(face, new Vector([0, 0, -engravingDepth])));
  const pockets = faces.map((face) => basicFaceExtrusion(
    face.translate([0, 0, 0.5]), new Vector([0, 0, -(engravingDepth + 0.5)]),
  ));
  const bin = pockets.reduce((shape, pocket) => shape.cut(pocket), body);
  const labels = makeCompound(inserts).asShape3D();
  const engravingVolume = measureShapeVolumeProperties(body).volume - measureShapeVolumeProperties(bin).volume;
  const labelVolume = measureShapeVolumeProperties(labels).volume;
  if (Math.abs(engravingVolume - labelVolume) > 0.001 * labelVolume) {
    throw new Error(`Engraving/inlay volume mismatch: ${engravingVolume.toFixed(4)} vs ${labelVolume.toFixed(4)} mm³.`);
  }
  return { bin, labels };
}
