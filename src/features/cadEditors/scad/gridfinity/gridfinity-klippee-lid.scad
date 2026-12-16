// Klippee Gridfinity lid.
//
// The underside uses the standard Gridfinity feet, so the lid seats in the
// stacking lip of a bin with the same footprint, as a stacked bin would.
// The stackable top adds baseplate pockets so other bins can sit on the lid.
// Built on Gridfinity Rebuilt in OpenSCAD:
// https://github.com/kennetek/gridfinity-rebuilt-openscad

include <src/core/standard.scad>
include <src/core/gridfinity-baseplate.scad>
use <src/core/base.scad>
use <src/core/gridfinity-rebuilt-holes.scad>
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

// ===== IMPLEMENTATION ===== //

foot_pitch = [pitch / foot_divisions.x, pitch / foot_divisions.y];
feet = [round(gridx * foot_divisions.x), round(gridy * foot_divisions.y)];
outer_size = [feet.x * foot_pitch.x, feet.y * foot_pitch.y] - BASE_GAP_MM;
pockets = [floor(gridx + TOLLERANCE), floor(gridy + TOLLERANCE)];
top_height = top_thickness + (stackable ? BASEPLATE_HEIGHT : 0);

assert(min(feet) > 0, "The lid must be at least half a unit in each direction.");
assert(!stackable || min(pockets) > 0, "A stackable lid must be at least one unit in each direction.");

color("tomato") {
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
}
