import type { ParameterValue } from "./underwareModels";

function slug(value: ParameterValue) {
  return String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
}

export function labelledBinName(name: string, bin: { x: number; y: number; z: number; lipStyle: string }) {
  return ["gridfinity-labelled-bin", bin.x, bin.y, bin.z, slug(bin.lipStyle), slug(name)].filter(Boolean).join("-");
}

// Use editor values before the renderer converts styles to indexes and subdivides feet.
export function cadExportName(id: string, p: Record<string, ParameterValue>) {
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
