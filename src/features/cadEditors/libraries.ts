import { tabLabels } from "../../app/constants";
import { cadModelAttribution } from "./attribution";
import { gridfinityLipDescription, gridfinityLipStyles, gridfinityWallThickness } from "./gridfinityDesign";
import {
  MODEL_CHOICES as exploredUnderwareChoices,
  MODELS as exploredUnderwareModels,
  familyFor,
  variantKeyFor,
  type ModelDefinition as ExploredUnderwareModel,
  type ParameterField,
  type ParameterValue,
} from "./underwareModels";

export type CadEditorKind = "gridfinity" | "opengrid" | "underware";

export type CadRenderParameter = ParameterValue | CadRenderParameter[];

export type CadComponentModel = {
  accent: string;
  category: string;
  description: string;
  family?: string;
  fields: ParameterField[];
  file: string;
  fixedValues?: Record<string, ParameterValue>;
  id: string;
  name: string;
  renderParameters?: (values: Record<string, ParameterValue>) => Record<string, CadRenderParameter>;
  shortName: string;
  variantKey?: string;
};

export type CadEditorLibrary = {
  attribution: Array<{ label: string; url: string }>;
  description: string;
  id: CadEditorKind;
  models: CadComponentModel[];
  componentChoices?: CadComponentModel[];
  storageKey: string;
  title: string;
};

const number = (
  key: string,
  label: string,
  group: string,
  defaultValue: number,
  min: number,
  max: number,
  step = 1,
  description?: string,
): ParameterField => ({
  defaultValue,
  description,
  group,
  key,
  label,
  max,
  min,
  step,
  type: "number",
});

const boolean = (
  key: string,
  label: string,
  group: string,
  defaultValue: boolean,
  description?: string,
): ParameterField => ({
  defaultValue,
  description,
  group,
  key,
  label,
  type: "boolean",
});

const select = (
  key: string,
  label: string,
  group: string,
  defaultValue: string,
  options: string[],
  description?: string,
): ParameterField => ({
  defaultValue,
  description,
  group,
  key,
  label,
  options,
  type: "select",
});

const text = (
  key: string,
  label: string,
  group: string,
  defaultValue: string,
  description?: string,
): ParameterField => ({
  defaultValue,
  description,
  group,
  key,
  label,
  type: "text",
});

// Gridfinity Rebuilt uses integer Customizer values. Klippee maps readable
// option labels back to their upstream indexes before rendering.
const GRIDFINITY_HEIGHT_MODES = ["7 mm units", "Internal height (mm)", "External height (mm)"];
const GRIDFINITY_TAB_STYLES = ["Full", "Auto", "Left", "Centre", "Right", "None"];
const GRIDFINITY_BIN_HOLES = [
  "None",
  "Magnets",
  "Magnets and screws",
  "Magnets and screws (printable slit)",
];
const GRIDFINITY_PLATE_STYLES = ["Thin", "Weighted", "Skeletonized"];
const GRIDFINITY_PLATE_HOLES = ["None", "Countersink", "Counterbore"];

function upstreamIndex(options: string[], value: ParameterValue): number {
  const index = options.indexOf(String(value));
  return index < 0 ? 0 : index;
}

function gridfinityHeightFields(defaultHeight: number): ParameterField[] {
  return [
    select(
      "gridz_define",
      "Z measured in",
      "Size",
      GRIDFINITY_HEIGHT_MODES[0],
      GRIDFINITY_HEIGHT_MODES,
      "Choose how Z is measured.",
    ),
    number("gridz", "Z", "Size", defaultHeight, 1, 240, 0.5, "Height in units or millimetres, per the mode above"),
    boolean("enable_zsnap", "Snap to 7 mm", "Size", false, "Round the height up to the next 7 mm increment."),
  ];
}

function gridfinityBaseFields(): ParameterField[] {
  return [
    select("style_hole", "Base holes", "Base", GRIDFINITY_BIN_HOLES[0], GRIDFINITY_BIN_HOLES),
    number("div_base_x", "Base divisions across", "Base", 0, 0, 4, 1, "0 chooses automatically"),
    number("div_base_y", "Base divisions down", "Base", 0, 0, 4, 1, "0 chooses automatically"),
    number("length", "Grid pitch", "Base", 42, 20, 100, 0.5, "The Gridfinity standard is 42 mm."),
  ];
}

function baseDivisions(size: number, divisions: ParameterValue): number {
  // Match the legacy automatic subdivisions for fractional grid sizes.
  return Math.round(Number(divisions)) || [1, 2, 3, 4, 5].find((count) =>
    Math.abs(size * count - Math.round(size * count)) < 0.001) || 1;
}

function gridfinityBinParameters(values: Record<string, ParameterValue>, lite = false): Record<string, CadRenderParameter> {
  const {
    length, div_base_x, div_base_y, gridx, gridy, gridz_define,
    style_hole, style_tab, lip_style, scoop_position, ...settings
  } = values;
  const holeStyle = upstreamIndex(GRIDFINITY_BIN_HOLES, style_hole);
  const heightMode = upstreamIndex(GRIDFINITY_HEIGHT_MODES, gridz_define);
  const includeLip = lip_style !== "None";
  const width = Number(gridx);
  const depth = Number(gridy);
  const divisionsX = baseDivisions(width, div_base_x);
  const divisionsY = baseDivisions(depth, div_base_y);
  // Keep the footprint when dividing only the feet, and keep clearance fixed at 0.5 mm per foot.
  const pitch = [Number(length) / divisionsX, Number(length) / divisionsY];
  return {
    ...settings,
    gridx: width * divisionsX,
    gridy: depth * divisionsY,
    GRID_DIMENSIONS_MM: pitch,
    BASE_TOP_DIMENSIONS: pitch.map((axis) => axis - 0.5),
    gridz_define: heightMode === 2 && includeLip ? 3 : heightMode,
    lite_lip: lip_style === "Lite",
    style_tab: upstreamIndex(GRIDFINITY_TAB_STYLES, style_tab),
    refined_holes: false,
    magnet_holes: holeStyle > 0,
    screw_holes: holeStyle > 1,
    printable_hole_top: holeStyle === 3,
    scoop: scoop_position === "None" ? 0 : 1,
    scoop_both_ends: scoop_position === "Both ends",
    ...(lite ? { style_lip: includeLip ? 0 : 1, place_tab: 0 } : { include_lip: includeLip }),
  };
}

const GRIDFINITY_EDGE_SIDES = ["Back", "Front"];
const GRIDFINITY_EDGE_PARTIAL = ["Trimmed pockets", "Solid"];

function gridfinityEdgeParameters(values: Record<string, ParameterValue>): Record<string, CadRenderParameter> {
  const { trim_side, partial_row, max_depth, ...plate } = values;
  return {
    ...gridfinityBaseplateParameters(plate),
    max_depth: Number(max_depth),
    trim_side: upstreamIndex(GRIDFINITY_EDGE_SIDES, trim_side),
    solid_partial: partial_row === "Solid",
  };
}

const GRIDFINITY_LID_TOPS = ["Flat", "Stackable"];
const GRIDFINITY_LID_GRIPS = ["None", "Pull tab", "Finger notch"];
const GRIDFINITY_LID_EDGES = ["Front", "Right", "Back", "Left"];

function gridfinityLidParameters(values: Record<string, ParameterValue>): Record<string, CadRenderParameter> {
  const width = Number(values.gridx);
  const depth = Number(values.gridy);
  return {
    gridx: width,
    gridy: depth,
    pitch: Number(values.length),
    // Half-unit lids use half-size feet, like bins of the same size.
    foot_divisions: [baseDivisions(width, 0), baseDivisions(depth, 0)],
    // Baseplate pockets need at least one whole unit along each side.
    stackable: values.lid_top === "Stackable" && width >= 1 && depth >= 1,
    top_thickness: Number(values.top_thickness),
    grip: upstreamIndex(GRIDFINITY_LID_GRIPS, values.grip),
    grip_edge: upstreamIndex(GRIDFINITY_LID_EDGES, values.grip_edge),
  };
}

function gridfinityBaseplateParameters(values: Record<string, ParameterValue>): Record<string, CadRenderParameter> {
  const { length, ...settings } = values;
  return {
    ...settings,
    l_grid: length,
    style_hole: upstreamIndex(GRIDFINITY_PLATE_HOLES, values.style_hole),
    style_plate: upstreamIndex(GRIDFINITY_PLATE_STYLES, values.style_plate),
  };
}

const gridfinityWallField = number(
  "wall_thickness", "Wall thickness (mm)", "Construction",
  gridfinityWallThickness.default, gridfinityWallThickness.min, gridfinityWallThickness.max, gridfinityWallThickness.step,
);
const gridfinityLipField = select("lip_style", "Stacking lip", "Construction", "Full", [...gridfinityLipStyles], gridfinityLipDescription);

function gridfinityScoopField(initial: "Front" | "None") {
  return select("scoop_position", "Scooped floor", "Compartments", initial, ["None", "Front", "Both ends"],
    "Curve the floor up to the front wall or both end walls of each compartment.");
}

const gridfinityModels: CadComponentModel[] = [
  {
    accent: "#67d8bd",
    category: "Storage",
    description: "Bins with equal compartments, label tabs, and scooped floors.",
    family: "Gridfinity Rebuilt",
    fields: [
      number("gridx", "X", "Size", 2, 0.5, 16, 0.5, "Width in Gridfinity units (42 mm each)"),
      number("gridy", "Y", "Size", 1, 0.5, 16, 0.5, "Depth in Gridfinity units (42 mm each)"),
      ...gridfinityHeightFields(6),
      number("divx", "Columns", "Compartments", 1, 1, 12, 1),
      number("divy", "Rows", "Compartments", 1, 1, 12, 1),
      select("style_tab", "Label tab", "Compartments", "Full", GRIDFINITY_TAB_STYLES,
        "Full spans the compartment. Auto places a shorter shelf based on its column."),
      gridfinityScoopField("Front"),
      gridfinityLipField,
      gridfinityWallField,
      number("height_internal", "Internal height override", "Construction", 0, 0, 240, 0.5,
        "Millimetres; 0 uses the calculated height."),
      ...gridfinityBaseFields(),
    ],
    file: "gridfinity-rebuilt-bins.scad",
    id: "gridfinity-rebuilt-bin",
    name: "Bins",
    renderParameters: gridfinityBinParameters,
    shortName: "Bins",
  },
  {
    accent: "#f6b94b",
    category: "Storage",
    description: "Bins with a hollow base to save filament and print time.",
    family: "Gridfinity Rebuilt",
    fields: [
      number("gridx", "X", "Size", 2, 0.5, 16, 0.5, "Width in Gridfinity units (42 mm each)"),
      number("gridy", "Y", "Size", 2, 0.5, 16, 0.5, "Depth in Gridfinity units (42 mm each)"),
      ...gridfinityHeightFields(6),
      number("divx", "Columns", "Compartments", 2, 1, 12, 1),
      number("divy", "Rows", "Compartments", 2, 1, 12, 1),
      select("style_tab", "Label tab", "Compartments", GRIDFINITY_TAB_STYLES[1], GRIDFINITY_TAB_STYLES,
        "Choose where the label shelf sits, or select None."),
      gridfinityScoopField("None"),
      gridfinityLipField,
      gridfinityWallField,
      ...gridfinityBaseFields(),
    ],
    file: "gridfinity-rebuilt-lite.scad",
    id: "gridfinity-rebuilt-lite-bin",
    name: "Lite Bins",
    renderParameters: (values) => gridfinityBinParameters(values, true),
    shortName: "Lite Bins",
  },
  {
    accent: "#71b8e8",
    category: "Foundation",
    description: "Thin, weighted, or skeletonized plates with magnet and screw options.",
    family: "Gridfinity Rebuilt",
    fields: [
      number("gridx", "X", "Size", 4, 0, 16, 1, "Width in Gridfinity units. Set to 0 to fill the drawer width below."),
      number("gridy", "Y", "Size", 4, 0, 16, 1, "Depth in Gridfinity units. Set to 0 to fill the drawer depth below."),
      number("distancex", "Drawer width", "Fit to drawer", 0, 0, 800, 1, "Millimetres; 0 ignores this."),
      number("distancey", "Drawer depth", "Fit to drawer", 0, 0, 800, 1, "Millimetres; 0 ignores this."),
      select("style_plate", "Plate style", "Construction", GRIDFINITY_PLATE_STYLES[2], GRIDFINITY_PLATE_STYLES),
      boolean("enable_magnet", "Magnet pockets", "Hardware", false),
      select("style_hole", "Screw holes", "Hardware", GRIDFINITY_PLATE_HOLES[0], GRIDFINITY_PLATE_HOLES),
      number("length", "Grid pitch", "Construction", 42, 20, 100, 0.5, "The Gridfinity standard is 42 mm."),
    ],
    file: "gridfinity-rebuilt-baseplate.scad",
    id: "gridfinity-rebuilt-baseplate",
    name: "Baseplates",
    renderParameters: gridfinityBaseplateParameters,
    shortName: "Baseplates",
  },
  {
    accent: "#e8857a",
    category: "Foundation",
    description: "Baseplate strips trimmed to a maximum depth, for gaps too narrow for a full plate.",
    family: "Gridfinity Rebuilt",
    fields: [
      number("gridx", "X", "Size", 4, 0, 16, 1, "Width in Gridfinity units. Set to 0 to fill the drawer width below."),
      number("max_depth", "Maximum depth (Y)", "Size", 21, 5, 800, 0.5,
        "Millimetres. Whole units fill the depth first; the last row is trimmed to fit."),
      number("distancex", "Drawer width", "Fit to drawer", 0, 0, 800, 1, "Millimetres; 0 ignores this."),
      select("trim_side", "Trimmed edge", "Construction", GRIDFINITY_EDGE_SIDES[0], GRIDFINITY_EDGE_SIDES,
        "The edge that faces the drawer wall. The opposite edge keeps whole cells to meet the main baseplate."),
      select("partial_row", "Partial row", "Construction", GRIDFINITY_EDGE_PARTIAL[0], GRIDFINITY_EDGE_PARTIAL,
        "Keep the trimmed pockets, or fill the partial row solid as a spacer."),
      select("style_plate", "Plate style", "Construction", GRIDFINITY_PLATE_STYLES[2], GRIDFINITY_PLATE_STYLES),
      boolean("enable_magnet", "Magnet pockets", "Hardware", false),
      select("style_hole", "Screw holes", "Hardware", GRIDFINITY_PLATE_HOLES[0], GRIDFINITY_PLATE_HOLES),
      number("length", "Grid pitch", "Construction", 42, 20, 100, 0.5, "The Gridfinity standard is 42 mm."),
    ],
    file: "gridfinity-rebuilt-baseplate.scad",
    fixedValues: { distancey: 0, gridy: 1 },
    id: "gridfinity-edge-strip",
    name: "Edge Strips",
    renderParameters: gridfinityEdgeParameters,
    shortName: "Edge Strips",
  },
  {
    accent: "#c79bf2",
    category: "Storage",
    description: "Lids that seat in the stacking lip of a bin with the same footprint.",
    family: "Gridfinity Rebuilt",
    fields: [
      number("gridx", "X", "Size", 2, 0.5, 16, 0.5, "Width in Gridfinity units. Match the bin."),
      number("gridy", "Y", "Size", 2, 0.5, 16, 0.5, "Depth in Gridfinity units. Match the bin."),
      select("lid_top", "Top", "Construction", GRIDFINITY_LID_TOPS[0], GRIDFINITY_LID_TOPS,
        "Stackable adds baseplate pockets so bins can sit on the lid. It needs at least 1 × 1 units."),
      number("top_thickness", "Extra top thickness (mm)", "Construction", 0, 0, 10, 0.2,
        "Solid material added above the feet."),
      select("grip", "Grip", "Grip", GRIDFINITY_LID_GRIPS[1], GRIDFINITY_LID_GRIPS,
        "A pull tab rises outward from the edge. A finger notch is a slot under the edge that stays within the footprint."),
      select("grip_edge", "Grip edge", "Grip", GRIDFINITY_LID_EDGES[0], GRIDFINITY_LID_EDGES),
      number("length", "Grid pitch", "Construction", 42, 20, 100, 0.5, "The Gridfinity standard is 42 mm."),
    ],
    file: "gridfinity-klippee-lid.scad",
    id: "gridfinity-lid",
    name: "Lids",
    renderParameters: gridfinityLidParameters,
    shortName: "Lids",
  },
];

const openGridFinishFields: ParameterField[] = [
  select("Chamfers", "Chamfers", "Edges", "Corners", ["Everywhere", "Corners", "None"]),
  boolean("Chamfer_Top_Left", "Top-left corner", "Edges", true),
  boolean("Chamfer_Top_Right", "Top-right corner", "Edges", true),
  boolean("Chamfer_Bottom_Left", "Bottom-left corner", "Edges", true),
  boolean("Chamfer_Bottom_Right", "Bottom-right corner", "Edges", true),
  boolean("Connector_Holes", "Connector holes", "Connectors", true),
  boolean("Connector_Holes_Top", "Top edge", "Connectors", true),
  boolean("Connector_Holes_Right", "Right edge", "Connectors", true),
  boolean("Connector_Holes_Bottom", "Bottom edge", "Connectors", true),
  boolean("Connector_Holes_Left", "Left edge", "Connectors", true),
];

const openGridScrewFields: ParameterField[] = [
  select("Screw_Mounting", "Screw layout", "Mounting", "Corners", [
    "Everywhere",
    "Corners",
    "By Row and Column",
    "Custom",
    "None",
  ]),
  number("Screw_Every_X_Rows", "Every X rows", "Mounting", 1, 1, 12, 1),
  number("Screw_Every_X_Columns", "Every X columns", "Mounting", 2, 1, 12, 1),
  text(
    "Screw_Custom_Positions",
    "Custom screw positions",
    "Mounting",
    "011110",
    "Read left-to-right, top-to-bottom; 1 adds a screw.",
  ),
  number("Screw_Diameter", "Screw diameter", "Mounting", 4.1, 1, 12, 0.1),
  number("Screw_Head_Diameter", "Head diameter", "Mounting", 7.2, 1, 18, 0.1),
  number("Screw_Head_Inset", "Head inset", "Mounting", 1, 0, 6, 0.1),
  boolean("Screw_Head_Is_CounterSunk", "Countersunk head", "Mounting", true),
  number("Screw_Head_CounterSunk_Degree", "Countersink angle", "Mounting", 90, 45, 135, 1),
];

const openGridStackFields: ParameterField[] = [
  number("Stack_Count", "Tiles in stack", "Print stack", 1, 1, 6, 1),
  select("Stacking_Method", "Separation method", "Print stack", "Interface Layer", [
    "Interface Layer",
    "Ironing - BETA",
  ]),
  number("Interface_Thickness", "Interface thickness", "Print stack", 0.4, 0.1, 1.2, 0.1),
  number("Interface_Separation", "Interface separation", "Print stack", 0.1, 0, 0.6, 0.05),
];

function openGridTileFields(kind: "Full" | "Lite"): ParameterField[] {
  return [
    number("Board_Width", "Width", "Tile", 2, 1, 12, 1, "openGrid units (28 mm by default)"),
    number("Board_Height", "Height", "Tile", 2, 1, 12, 1, "openGrid units (28 mm by default)"),
    number("Tile_Size", "Grid pitch", "Tile", 28, 20, 50, 0.5, "The openGrid standard is 28 mm."),
    kind === "Lite"
      ? number("Lite_Tile_Thickness", "Tile thickness", "Tile", 4, 2, 6.8, 0.1)
      : number("Tile_Thickness", "Tile thickness", "Tile", 6.8, 4, 12, 0.1),
    ...openGridFinishFields,
    ...openGridScrewFields,
    ...openGridStackFields,
  ];
}

const openGridModels: CadComponentModel[] = [
  {
    accent: "#67d8bd",
    category: "Tiles",
    description: "The lightweight tile from BlackjackDuck's openGrid generator, with real connector, chamfer, screw, and print-stack controls.",
    family: "openGrid",
    fields: openGridTileFields("Lite"),
    file: "openGrid.scad",
    fixedValues: { Fill_Space_Mode: "None", Full_or_Lite: "Lite" },
    id: "opengrid-lite-tile",
    name: "openGrid Lite Tile",
    shortName: "Lite Tile",
  },
  {
    accent: "#71b8e8",
    category: "Tiles",
    description: "The full-thickness tile from BlackjackDuck's openGrid generator, including its mounting and edge options.",
    family: "openGrid",
    fields: openGridTileFields("Full"),
    file: "openGrid.scad",
    fixedValues: { Fill_Space_Mode: "None", Full_or_Lite: "Full" },
    id: "opengrid-full-tile",
    name: "openGrid Full Tile",
    shortName: "Full Tile",
  },
  {
    accent: "#f6b94b",
    category: "Layouts",
    description: "Use the supplied fill-space generator to arrange complete tiles or clip a tile set to an available wall area.",
    family: "openGrid",
    fields: [
      select("Full_or_Lite", "Tile type", "Layout", "Lite", ["Lite", "Full"]),
      select("Fill_Space_Mode", "Fill mode", "Layout", "Complete Tiles Only", [
        "Complete Tiles Only",
        "Fill Available Space",
      ]),
      number("Space_Width", "Available width", "Layout", 168, 28, 1_000, 1, "Millimetres"),
      number("Space_Depth", "Available height", "Layout", 168, 28, 1_000, 1, "Millimetres"),
      number("Max_Tile_Width", "Maximum tile width", "Tile limits", 3, 1, 12, 1, "openGrid units"),
      number("Max_Tile_Depth", "Maximum tile height", "Tile limits", 3, 1, 12, 1, "openGrid units"),
      number("Tile_Spacing", "Spacing between tiles", "Tile limits", 5, 0, 25, 0.5, "Millimetres"),
      number("Tile_Size", "Grid pitch", "Tile limits", 28, 20, 50, 0.5, "The openGrid standard is 28 mm."),
      number("Tile_Thickness", "Full tile thickness", "Tile limits", 6.8, 4, 12, 0.1),
      number("Lite_Tile_Thickness", "Lite tile thickness", "Tile limits", 4, 2, 6.8, 0.1),
      ...openGridFinishFields,
      ...openGridScrewFields,
    ],
    file: "openGrid.scad",
    id: "opengrid-fill-space",
    name: "openGrid Fill-space Layout",
    shortName: "Fill-space Layout",
  },
];

function underwareModel(model: ExploredUnderwareModel): CadComponentModel {
  return {
    accent: model.accent,
    category: model.category,
    description: model.description,
    family: familyFor(model),
    fields: model.fields,
    file: model.file,
    id: model.id,
    name: model.name,
    shortName: model.shortName,
    variantKey: variantKeyFor(model),
  };
}

export const cadEditorLibraries: Record<CadEditorKind, CadEditorLibrary> = {
  gridfinity: {
    attribution: cadModelAttribution.gridfinity,
    description: "Generate bins, baseplates, and custom labelled trays.",
    id: "gridfinity",
    models: gridfinityModels,
    storageKey: "klippee.cad-editor.gridfinity-rebuilt.v2",
    title: tabLabels.Gridfinity,
  },
  opengrid: {
    attribution: cadModelAttribution.opengrid,
    description: "Generate real Full and Lite openGrid tiles using BlackjackDuck's supplied OpenSCAD model.",
    id: "opengrid",
    models: openGridModels,
    storageKey: "klippee.cad-editor.opengrid-blackjackduck.v1",
    title: tabLabels.OpenGrid,
  },
  underware: {
    attribution: cadModelAttribution.underware,
    description: "Select a cable-management component, choose the Underware or Monokini design, and tune its fit before export.",
    id: "underware",
    models: exploredUnderwareModels.map(underwareModel),
    componentChoices: exploredUnderwareChoices.map(underwareModel),
    storageKey: "klippee.cad-editor.underware.v1",
    title: tabLabels.Underware,
  },
};

export function defaultValuesFor(model: CadComponentModel): Record<string, ParameterValue> {
  return {
    ...Object.fromEntries(model.fields.map((field) => [field.key, field.defaultValue])),
    ...model.fixedValues,
  };
}

export function renderParametersFor(
  model: CadComponentModel,
  values: Record<string, ParameterValue>,
): Record<string, CadRenderParameter> {
  return {
    ...(model.renderParameters ? model.renderParameters(values) : values),
    ...model.fixedValues,
  };
}
