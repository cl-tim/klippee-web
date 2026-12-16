// Klippee Gridfinity lid.
//
// The underside uses the standard Gridfinity feet, so the lid seats in the
// stacking lip of a bin with the same footprint, as a stacked bin would.
// The stackable top adds baseplate pockets so other bins can sit on the lid.
// A pull tab or finger notch on one edge helps lift the lid off.
// Built on Gridfinity Rebuilt in OpenSCAD:
// https://github.com/kennetek/gridfinity-rebuilt-openscad

include <src/core/standard.scad>
include <src/core/gridfinity-baseplate.scad>
use <src/core/base.scad>
use <src/core/gridfinity-rebuilt-holes.scad>
use <src/core/wall.scad>
use <src/helpers/grid.scad>
use <src/helpers/shapes.scad>

/* [Setup Parameters] */
$fa = 4;
$fs = 0.25;

/* [Size] */
// Lid width in Gridfinity units. Use multiples of 0.5.
gridx = 2; // .5
// Lid depth in Gridfinity units. Use multiples of 0.5.
gridy = 2; // .5
// Size of one Gridfinity unit in millimetres.
pitch = 42;
// Feet per unit along each axis. Use 2 for half-unit sizes.
foot_divisions = [1, 1];

/* [Top] */
// Add baseplate pockets on top so bins can stack on the lid.
stackable = false;
// Extra solid thickness above the feet. Units: mm
top_thickness = 0; // .2

/* [Grip] */
// How to lift the lid off the bin.
grip = 1; // [0:None, 1:Pull tab, 2:Finger notch]
// Edge with the grip.
grip_edge = 0; // [0:Front, 1:Right, 2:Back, 3:Left]
// Width of the tab or notch along the edge. Units: mm
grip_width = 20;
// How far the pull tab reaches out from the lid. Units: mm
tab_reach = 5;
// Thickness of the pull tab. Units: mm
tab_thickness = 2;
// How far the finger notch reaches under the lid. Units: mm
notch_depth = 6;

// ===== IMPLEMENTATION ===== //

foot_pitch = [pitch / foot_divisions.x, pitch / foot_divisions.y];
feet = [round(gridx * foot_divisions.x), round(gridy * foot_divisions.y)];
outer_size = [feet.x * foot_pitch.x, feet.y * foot_pitch.y] - BASE_GAP_MM;
pockets = [floor(gridx + TOLLERANCE), floor(gridy + TOLLERANCE)];
top_height = top_thickness + (stackable ? BASEPLATE_HEIGHT : 0);

// The pull tab and notch start above the bin's stacking lip.
grip_floor = BASE_PROFILE_HEIGHT;
// Keep a solid skin above the notch, below any baseplate pockets.
notch_top = BASE_HEIGHT + top_thickness - 1.4;
notch_bottom = stacking_lip_height() + 0.05;

assert(min(feet) > 0, "The lid must be at least half a unit in each direction.");
assert(!stackable || min(pockets) > 0, "A stackable lid must be at least one unit in each direction.");

/**
 * @brief Place children on a lid edge, facing outward along +X.
 * @details 0 is the front (-Y) edge. The edge is at x = 0.
 */
module on_grip_edge() {
    rotation = [-90, 0, 90, 180][grip_edge];
    reach = grip_edge % 2 == 0 ? outer_size.y / 2 : outer_size.x / 2;
    rotate([0, 0, rotation])
    translate([reach, 0, 0])
    children();
}

function grip_span() =
    let(edge_length = grip_edge % 2 == 0 ? outer_size.x : outer_size.y)
    min(grip_width, edge_length - 2 * BASE_TOP_RADIUS - 1);

/**
 * @brief A tab that rises outward at 45 degrees, so it prints without supports.
 */
module pull_tab() {
    span = grip_span();
    vertical_thickness = tab_thickness * sqrt(2);
    overlap = 0.3;
    intersection() {
        rotate([90, 0, 0])
        linear_extrude(span, center=true)
        polygon([
            [-overlap, grip_floor],
            [tab_reach, grip_floor + tab_reach + overlap],
            [tab_reach, grip_floor + tab_reach + overlap + vertical_thickness],
            [-overlap, grip_floor + vertical_thickness],
        ]);

        // Round the outer corners of the tab.
        translate([(tab_reach - overlap) / 2, 0, 0])
        linear_extrude(grip_floor + tab_reach + vertical_thickness + 1)
        rounded_square([tab_reach + overlap, span], min(2, span / 2 - TOLLERANCE), center=true);
    }
}

/**
 * @brief A slot under the lid edge for a fingernail or fingertip.
 */
module finger_notch() {
    span = grip_span();
    translate([0, 0, notch_bottom])
    linear_extrude(notch_top - notch_bottom)
    translate([-notch_depth / 2 + 0.5, 0])
    rounded_square([notch_depth + 1, span], min(2, span / 2 - TOLLERANCE), center=true);
}

color("tomato")
difference() {
  union() {
    gridfinityBase(feet,
        grid_dimensions=foot_pitch,
        hole_options=bundle_hole_options());

    if (top_height > 0) {
        difference() {
            translate([0, 0, BASE_HEIGHT - TOLLERANCE])
            linear_extrude(top_height + TOLLERANCE)
            rounded_square(outer_size, BASE_TOP_RADIUS, center=true);

            if (stackable) {
                translate([0, 0, BASE_HEIGHT + top_thickness])
                pattern_grid(pockets, [pitch, pitch], true, true)
                baseplate_cutter([pitch, pitch], BASEPLATE_HEIGHT + TOLLERANCE);
            }
        }
    }

    if (grip == 1) on_grip_edge() pull_tab();
  }

  if (grip == 2) on_grip_edge() finger_notch();
}
