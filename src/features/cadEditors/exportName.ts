import type { CadComponentModel } from "./libraries";
import type { ParameterValue } from "./underwareModels";

function slug(value: ParameterValue) {
  return String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
}

export function labelledBinName(name: string, bin: { x: number; y: number; z: number; lipStyle: string }) {
  return ["gridfinity-labelled-bin", bin.x, bin.y, bin.z, slug(bin.lipStyle), slug(name)].filter(Boolean).join("-");
}

const dimensionGroups = new Set(["Channel", "Path", "Item", "Snap", "Keyhole", "Rack"]);

function underwareName(model: CadComponentModel, p: Record<string, ParameterValue>) {
  const parts = [model.family === "Monokini" ? model.id : `underware-${model.id}`];
  // Follow each design's control order, including independent legs and transition sizes.
  for (const { key, type, group } of model.fields) {
    if (type !== "number" || key === "Number_of_Cord_Cutouts") continue;
    if (dimensionGroups.has(group) || ["Slot_Count", "Hook_Depth", "Label_Width_in_Units", "Label_Length_Units"].includes(key)) {
      parts.push(String(p[key]));
    }
  }
  if (p.ClamShell_Mode) parts.push(`span-${p.total_item_width}mm`);
  if (p.Backer_Only_Mode) parts.push("backer");
  if (p.Half_Bridge) parts.push("half");
  if (p.Mirror_Channel) parts.push("mirrored");
  if (p.Split_Printing) parts.push("split");
  if (p.Show_Attached) parts.push("assembled");
  if (p.Number_of_Cord_Cutouts) parts.push(`${p.Number_of_Cord_Cutouts}-cutouts`, slug(p.Cord_Side_Cutouts));
  for (const key of ["Output_Direction", "Y_Output_Direction", "Texture_Type", "Base_Top_or_Both",
    "Show_Part", "Mounting_Surface", "Mounting_Style", "Mounting_Method"]) {
    if (p[key]) parts.push(slug(p[key]));
  }
  if (p.Mounting_Method === "Magnet") parts.push(`${p.Magnet_Diameter}x${p.Magnet_Thickness}mm`);
  if (p.Mounting_Surface === "Custom") parts.push(`${p.Custom_Distance_Between_Slots}mm`);
  if (p.Grid_Size) parts.push(`grid-${p.Grid_Size}mm`);
  if (p.Add_Label && p.Text) {
    const label = Array.from(slug(p.Text)).slice(0, 24).join("").replace(/-$/, "");
    if (label) parts.push(label);
    if (p.Text_Emboss) parts.push("embossed");
  }
  return parts.join("-");
}

// Use editor values before the renderer converts styles to indexes and subdivides feet.
export function cadExportName(model: CadComponentModel, p: Record<string, ParameterValue>) {
  if (model.family === "Underware 2.0" || model.family === "Monokini") return underwareName(model, p);
  const { id } = model;
  switch (id) {
    case "gridfinity-rebuilt-bin":
    case "gridfinity-rebuilt-lite-bin": {
      const lite = id === "gridfinity-rebuilt-lite-bin";
      const height = p.gridz_define === "7 mm units" ? p.gridz
        : `${p.gridz}mm-${p.gridz_define === "Internal height (mm)" ? "internal" : "external"}`;
      const parts = [lite ? "gridfinity-lite-bin" : "gridfinity-bin", p.gridx, p.gridy, height, slug(p.lip_style)];
      if (p.divx !== 1 || p.divy !== 1) parts.push(`${p.divx}x${p.divy}`);
      if (p.style_tab !== (lite ? "Auto" : "Full")) parts.push(`tab-${slug(p.style_tab)}`);
      if (p.style_hole !== "None") parts.push(slug(p.style_hole));
      return parts.join("-");
    }
    case "gridfinity-rebuilt-baseplate": {
      const parts = ["gridfinity-baseplate", p.gridx || "auto", p.gridy || "auto", slug(p.style_plate)];
      if (p.distancex) parts.push(`width-${p.distancex}mm`);
      if (p.distancey) parts.push(`depth-${p.distancey}mm`);
      if (p.enable_magnet) parts.push("magnets");
      if (p.style_hole !== "None") parts.push(slug(p.style_hole));
      return parts.join("-");
    }
    case "gridfinity-edge-strip": {
      const parts = ["gridfinity-edge-strip", p.gridx || "auto", `${p.max_depth}mm`, slug(p.style_plate)];
      if (p.trim_side !== "Back") parts.push(`trim-${slug(p.trim_side)}`);
      if (p.partial_row === "Solid") parts.push("solid");
      if (p.distancex) parts.push(`width-${p.distancex}mm`);
      if (p.enable_magnet) parts.push("magnets");
      if (p.style_hole !== "None") parts.push(slug(p.style_hole));
      return parts.join("-");
    }
    case "gridfinity-lid": {
      const parts = ["gridfinity-lid", p.gridx, p.gridy, slug(p.lid_top)];
      if (Number(p.top_thickness) > 0) parts.push(`plus-${p.top_thickness}mm`);
      if (p.grip === "None") parts.push("no-grip");
      else {
        if (p.grip !== "Pull tab") parts.push(slug(p.grip));
        if (p.grip_edge !== "Front") parts.push(slug(p.grip_edge));
      }
      if (p.length !== 42) parts.push(`pitch-${p.length}mm`);
      return parts.join("-");
    }
    case "opengrid-lite-tile":
    case "opengrid-full-tile":
    case "opengrid-fill-space": {
      const parts = id === "opengrid-fill-space"
        ? [id, `${p.Space_Width}mm`, `${p.Space_Depth}mm`, slug(p.Full_or_Lite), slug(p.Fill_Space_Mode),
          `max-${p.Max_Tile_Width}x${p.Max_Tile_Depth}`]
        : ["opengrid-tile", p.Board_Width, p.Board_Height, slug(p.Full_or_Lite)];
      const thickness = p.Full_or_Lite === "Lite" ? p.Lite_Tile_Thickness : p.Tile_Thickness;
      if (thickness !== (p.Full_or_Lite === "Lite" ? 4 : 6.8)) parts.push(`${thickness}mm`);
      if (p.Tile_Size !== 28) parts.push(`pitch-${p.Tile_Size}mm`);
      if (p.Screw_Mounting !== "Corners") parts.push(`screws-${slug(p.Screw_Mounting)}`);
      if (Number(p.Stack_Count) > 1) parts.push(`stack-${p.Stack_Count}`);
      return parts.join("-");
    }
    default:
      return id;
  }
}
