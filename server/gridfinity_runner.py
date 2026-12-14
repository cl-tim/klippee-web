"""Build printable labelled bins from the reference Gridfinity Generator profiles."""

import argparse
from copy import deepcopy
from dataclasses import replace
from functools import lru_cache
import json
import math
import os
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile

import build123d as cad
from OCP.Font import Font_FTFont
from OCP.NCollection import NCollection_String

from server.gridfinity_layout import (
    BASE_HEIGHT, CLEARANCE, PITCH,
    BinGeometry, BinLayout, Compartment, GridfinityDesignError, parse_bin,
)

CORNER = 4.0 - CLEARANCE
BASE_BEVEL = 2.4
LITE_LIP_INSET = 1.8
TAB_CLEARANCE = 0.5
TAB_FILLET = 0.6
TAB_FILLET_REACH = TAB_FILLET / math.tan(math.pi / 8)
ENGRAVE_DEPTH = 0.6
OVERLAP = 0.6


def rounded_face(x0, y0, x1, y1, radius, z):
    width, depth = x1 - x0, y1 - y0
    with cad.BuildSketch() as sketch:
        cad.RectangleRounded(width, depth, min(radius, width / 2 - 0.01, depth / 2 - 0.01))
    return sketch.sketch.faces()[0].translate(((x0 + x1) / 2, (y0 + y1) / 2, z))


def rounded_prism(x0, y0, x1, y1, radius, bottom, top):
    return cad.extrude(rounded_face(x0, y0, x1, y1, radius, bottom), amount=top - bottom)


def profile_loft(sections):
    return cad.loft([rounded_face(*section) for section in sections], ruled=True)


def single_solid(shape):
    solids = shape.solids()
    if len(solids) != 1:
        raise GridfinityDesignError("The current dimensions did not produce one connected bin.")
    return solids[0]


def base_foot():
    """One 42 mm foot with the two 45-degree bevels and a straight middle."""
    sections = []
    for inset, z in (
        (BASE_BEVEL + 0.8, 0), (BASE_BEVEL, 0.8), (BASE_BEVEL, 2.6),
        (0, BASE_HEIGHT), (1, BASE_HEIGHT + OVERLAP),
    ):
        half = PITCH / 2 - inset
        sections.append((-half, -half, half, half, 4.0 - inset, z))
    return profile_loft(sections)


def bin_shell(layout):
    width, depth, rim = layout.width, layout.depth, layout.height
    body = rounded_prism(0, 0, width, depth, CORNER, BASE_HEIGHT, rim)
    outline = rounded_prism(0, 0, width, depth, CORNER, -1, rim + 1)
    foot = base_foot()
    feet = [
        foot.translate((PITCH * (x + 0.5) - CLEARANCE, PITCH * (y + 0.5) - CLEARANCE, 0))
        for x in range(layout.x_units)
        for y in range(layout.y_units)
    ]
    return single_solid(body.fuse(*feet) & outline)


def rim_cutouts(layout):
    width, depth, top = layout.width, layout.depth, layout.top
    wall, front_wall = layout.geometry.wall, layout.geometry.front_wall
    ledge = CORNER - wall
    inset = LITE_LIP_INSET if layout.lip_style == "Lite" else BASE_BEVEL
    low = -2 * CLEARANCE
    high_x, high_y = width + 2 * CLEARANCE, depth + 2 * CLEARANCE
    radius = CORNER + 2 * CLEARANCE
    step = (low + inset, low + inset, high_x - inset, high_y - inset, radius - inset)
    return (
        rounded_prism(wall, front_wall, width - wall, depth - wall, ledge, top - TAB_CLEARANCE, top),
        profile_loft([(*step, top), (*step, top + BASE_HEIGHT - inset), (low, low, high_x, high_y, radius, top + BASE_HEIGHT)]),
        profile_loft([
            (wall, front_wall, width - wall, depth - wall, ledge, top),
            (wall + ledge, front_wall, width - wall - ledge, depth - wall - ledge, 0.5, top + ledge),
        ]),
    )


def scoop_cutout(cell: Compartment, top, geometry: BinGeometry, scoop_position: str):
    floor = top - cell.storage_depth
    void = cad.Solid.make_box(cell.width, cell.depth, cell.storage_depth, cad.Plane(origin=(cell.x, cell.y, floor)))

    def floor_edge(shape, y):
        return [edge for edge in shape.edges() if abs(edge.center().Y - y) < 1e-6 and abs(edge.center().Z - floor) < 1e-6]

    # Reserve 8 mm of flat floor and at least 1 mm of upright wall.
    both = scoop_position == "Both ends"
    reach = (cell.depth - 8) / (2 if both else 1)
    scoop = min(geometry.scoop_radius, cell.storage_depth - 1, reach)
    corner = CORNER - geometry.wall
    void = void.fillet(scoop, floor_edge(void, cell.y))
    void = void.fillet(scoop if both else corner, floor_edge(void, cell.y + cell.depth))
    # The reference leaves the two side floor edges square for watertight STL tessellation.
    vertical = void.edges().filter_by(cad.Axis.Z)
    return void.fillet(corner * 0.999, vertical)


def tab_width(cell, limit):
    return min(limit, cell.storage_depth - TAB_CLEARANCE - 1 - TAB_FILLET_REACH, cell.depth - 8 - TAB_FILLET_REACH)


def label_tab(cell, tab_top, geometry: BinGeometry):
    back = cell.y + cell.depth
    reach = tab_width(cell, geometry.tab_width) + TAB_FILLET_REACH
    overlap = min(OVERLAP, geometry.wall / 2)
    # Extend the 45-degree underside into the back wall for a true union.
    with cad.BuildSketch(cad.Plane.YZ.offset(cell.x)) as profile:
        cad.Polygon(
            (back + overlap, tab_top),
            (back - reach, tab_top),
            (back + overlap, tab_top - reach - overlap),
            align=None,
        )
        cad.fillet(profile.vertices().sort_by(cad.Axis.X)[0], TAB_FILLET)
    return cad.extrude(profile.sketch, amount=cell.width)


def polygonal(wire):
    points = []
    for edge in wire.order_edges():
        count = 1 if edge.geom_type == cad.GeomType.LINE else max(3, math.ceil(edge.length / 0.15))
        points.extend(edge.position_at(index / count) for index in range(count))
    return cad.Wire.make_polygon(points, close=True)


def label_font(font_path=None):
    family = "Arial" if os.name == "nt" else "Liberation Sans"
    name, path, _ = cad.Compound.resolve_font(family, font_path=font_path, font_style=cad.FontStyle.BOLD)
    font = Font_FTFont()
    if not font.Init(NCollection_String(path), 12, 96):
        raise GridfinityDesignError("Could not load the Gridfinity label font.")
    return name, font


def label_solids(cell, tab_top, geometry: BinGeometry, font_name, font):
    unsupported = next((char for char in cell.label if not char.isspace() and not font.HasSymbol(char)), None)
    if unsupported:
        raise GridfinityDesignError(f"The label font does not include {unsupported!r} (U+{ord(unsupported):04X}).")
    tab = tab_width(cell, geometry.tab_width)
    height = min(geometry.label_height, tab - 1.5)
    text = cad.Compound.make_text(
        cell.label, height / 0.716, font=font_name, font_style=cad.FontStyle.BOLD,
        align=(cad.Align.CENTER, cad.Align.CENTER),
    )
    box = text.bounding_box()
    if not text.faces() or box.size.X <= 0 or box.size.Y <= 0:
        raise GridfinityDesignError(f"Label {cell.label!r} has no printable outlines.")
    scale = min(1.0, (cell.width - 5) / box.size.X, height / box.size.Y)
    centre = (cell.x + cell.width / 2, cell.y + cell.depth - tab / 2, tab_top)
    pockets, inlay = [], []
    for face in text.scale(scale).faces():
        # Spline glyphs can cut the wrong volume in OCCT. Polygonise before extruding.
        flat = cad.Face(polygonal(face.outer_wire()), [polygonal(wire) for wire in face.inner_wires()])
        flat = flat.translate(centre)
        inlay.append(cad.Solid.extrude(flat, (0, 0, -ENGRAVE_DEPTH)))
        pockets.append(cad.Solid.extrude(flat.translate((0, 0, 0.5)), (0, 0, -(ENGRAVE_DEPTH + 0.5))))
    return pockets, inlay


def _unengraved_bin(layout: BinLayout):
    model = bin_shell(layout)
    cavities = (scoop_cutout(cell, layout.top, layout.geometry, layout.scoop_position) for cell in layout.compartments)
    model = single_solid(model.cut(*cavities))
    if layout.lip_style != "None":
        for tool in rim_cutouts(layout):
            model = single_solid(model.cut(tool))

    tab_top = layout.top - TAB_CLEARANCE
    return single_solid(model.fuse(*(label_tab(cell, tab_top, layout.geometry) for cell in layout.compartments)))


_cached_unengraved_bin = lru_cache(maxsize=1)(_unengraved_bin)


def build_bin(layout: BinLayout, font_path=None, *, use_body_cache=False):
    if use_body_cache:
        body_layout = replace(layout, compartments=tuple(replace(cell, label="") for cell in layout.compartments))
        # Keep any triangulation and boolean side effects out of the cached shape.
        model = deepcopy(_cached_unengraved_bin(body_layout))
    else:
        model = _unengraved_bin(layout)
    tab_top = layout.top - TAB_CLEARANCE
    pockets, inlays = [], []
    if any(cell.label for cell in layout.compartments):
        font_name, font = label_font(font_path)
        for cell in layout.compartments:
            if cell.label:
                pocket, inlay = label_solids(cell, tab_top, layout.geometry, font_name, font)
                pockets.extend(pocket)
                inlays.extend(inlay)
        combined_inlay = inlays[0].fuse(*inlays[1:]) if len(inlays) > 1 else inlays[0]
        original_volume = model.volume
        model = single_solid(model.cut(*pockets))
        if not math.isclose(original_volume - model.volume, combined_inlay.volume, rel_tol=0.001, abs_tol=0.001):
            raise GridfinityDesignError("The label inlay did not fit the engraving. Check the label and compartment sizes.")
    else:
        combined_inlay = None
    if not model.is_valid or (combined_inlay is not None and not combined_inlay.is_valid):
        raise GridfinityDesignError("The CAD engine could not make a valid bin with these dimensions.")
    return model, combined_inlay


def render(layout, mode, output, font_path=None):
    # Export directly from the design so preview tessellation cannot affect the output.
    model, inlay = build_bin(layout, font_path, use_body_cache=mode == "preview")
    if mode != "inlay":
        cad.export_stl(model, output, tolerance=0.02 if mode == "preview" else 0.01, angular_tolerance=0.2)
        return
    body = output.with_name("bin.stl")
    cad.export_stl(model, body, tolerance=0.01, angular_tolerance=0.2)
    with ZipFile(output, mode="w", compression=ZIP_DEFLATED) as archive:
        archive.write(body, body.name)
        if inlay is not None:
            labels = output.with_name("labels.stl")
            cad.export_stl(inlay, labels, tolerance=0.01, angular_tolerance=0.2)
            archive.write(labels, labels.name)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--mode", choices=("preview", "stl", "inlay"), required=True)
    args = parser.parse_args()
    try:
        render(parse_bin(json.loads(args.input.read_text(encoding="utf-8"))), args.mode, args.output)
    except GridfinityDesignError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
