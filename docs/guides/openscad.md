# Parametric CAD Editors

Klippee includes focused editors for Gridfinity, openGrid, and OpenGrid
Underware components. Each editor opens with its model library, parameters, 3D
preview, and STL export in one workspace. Gridfinity Bins, Lite Bins, Lids, and
Baseplates use patched [Gridfinity Rebuilt in OpenSCAD 2.0.0](https://github.com/kennetek/gridfinity-rebuilt-openscad/releases/tag/2.0.0)
sources. OpenGrid uses the supplied `openGrid.scad` generator by BlackjackDuck
(Andy) for David D.’s design. The OpenGrid Underware Editor includes Underware
2.0 and Monokini SCAD sources by Hands on Katie and BlackjackDuck.

Klippee loads the selected model and its shared SCAD files on demand.
OpenSCAD runs these sources in a browser worker with the Manifold backend.
BOSL2 supplies the includes for openGrid, Underware, and Monokini. Klippee’s
Labelled Bins use build123d and Open CASCADE Technology through Pyodide.
Three.js renders the resulting mesh in each preview. See [third-party
libraries and model sources](../reference/third-party.md) for upstream links.

## Focused Editor Workflow

1. Open **Gridfinity Editor**, **OpenGrid Editor**, or **OpenGrid Underware
   Editor** from the primary navigation.
2. Choose the component type in the left panel.
3. Adjust its dimensions and fit controls in the right panel.
4. Inspect the interactive preview. It generates automatically and updates after you edit the parameters.
5. Export the STL. Klippee generates the export locally and downloads it.

Gridfinity and openGrid filenames include the model and its main dimensions.
For example, `gridfinity-bin-4-4-4-full.stl` is a 4 × 4 × 4 bin with a full
stacking lip, and `opengrid-tile-3-2-lite.stl` is a 3 × 2 Lite tile.
Labelled Bin STL and inlay ZIP downloads also include the saved design name.

Underware and Monokini filenames list the main dimensions in editor order.
For example, `monokini-i-channel-1-22-3-grid-28mm.stl` identifies a straight
channel one unit wide, 22 mm high and three units long on a 28 mm grid.
Enabled labels contribute up to 24 characters of label text to the filename.

CAD generation runs in browser workers. The first operation loads the engine
from Klippee. The focused editors remember the selected component and its
parameter values in that browser.

### Gridfinity bins

**Overall size (mm)** shows the finished outside width (X), depth (Y) and
height (Z), including the base and any stacking lip. Bins and Lite Bins update
the measurements when the preview finishes. Labelled Bins uses the current
layout, so you can check the fit while editing the plan.

Choose **Scooped floor → Both ends** to curve the floor up the front and
back walls of each compartment. Short compartments use smaller curves to
keep a flat area in the middle. Bins and Labelled Bins default to **Front**.
Lite Bins defaults to **None**. Bins and Lite Bins also let you turn scoops off.

### Gridfinity edge strips

**Edge Strips** fills a gap beside a baseplate that is too narrow for whole
units. Set **Maximum depth (Y)** to the gap in millimetres. The strip uses as
many whole rows as fit and trims the last row to the remaining depth. A 60 mm
gap gives one full row and an 18 mm partial row.

- **Trimmed edge** is the edge against the drawer wall. The other edge keeps
  whole cells, so it lines up with the main baseplate.
- **Partial row → Trimmed pockets** keeps the cut grid. **Solid** fills the
  partial row as a flat spacer at the plate's height.
- X, drawer width, plate style, magnets and screw holes work as they do for
  **Baseplates**.

For example, `gridfinity-edge-strip-4-21mm-skeletonized.stl` is a 4-unit strip
trimmed to 21 mm deep.

### Gridfinity lids

**Lids** generates a lid for a bin with a stacking lip. Set X and Y to the
bin's size. The underside uses standard Gridfinity feet, so the lid seats in
the lip the same way a stacked bin does. Lids fit Full and Lite stacking lips,
but not bins whose stacking lip is set to **None**.

- **Top → Flat** makes a 7 mm lid with a flat top. Print it feet down.
- **Top → Stackable** adds baseplate pockets on top so other bins can stand on
  the lid. It needs at least 1 × 1 units. Half-unit edges stay solid.
- **Extra top thickness** adds solid material above the feet.
- **Grip → Pull tab** adds a 20 mm tab that rises outward at 45° from the
  chosen edge, so it prints without supports. It reaches 5 mm past the bin, so
  put it on an edge with clear space, such as the front of a drawer.
- **Grip → Finger notch** cuts a 6 mm deep slot under the chosen edge for a
  fingernail. It stays within the bin's footprint, so it suits tightly packed
  bins.
- **Grip edge** chooses the front, right, back or left edge.

For example, `gridfinity-lid-4-4-stackable.stl` is a stackable lid for a
4 × 4 bin with a front pull tab, and `gridfinity-lid-4-4-flat-finger-notch-left.stl`
is a flat lid with a finger notch on the left edge.

## Advanced OpenSCAD Workspace

The unlisted `/openscad-studio` route retains the general-purpose workspace for
uploading or dropping `.scad` files, importing public SCAD URLs, and
reconstructing STEP, IGES, or BREP files as OpenSCAD or build123d.
Each format has its own source file and renderer. The workspace is intended for
source-level CAD work rather than the common component-generator workflow.

## OpenSCAD to build123d

The unlisted `/scad-to-build123d` route converts a single OpenSCAD script into
[build123d](https://build123d.readthedocs.io/) Python source. Paste or drop a
`.scad` file, convert, then copy or download the result.

It does not parse OpenSCAD directly. OpenSCAD's own `csg` export flattens the
script first, resolving every module, function, loop, variable, and `$fn` into a
canonical tree of primitives and transforms, and that tree is what gets
translated. Conversion is therefore resolution independent: a `circle` stays a
circle rather than becoming the polygon a mesh export would produce.

Most of the CSG vocabulary maps directly. `multmatrix` becomes a `Pos` or a
`Matrix` transform, the booleans become `+`, `-`, and `&`, `linear_extrude`
becomes `extrude`, and `rotate_extrude` becomes `revolve`. An OpenSCAD
`linear_extrude` with `scale` lofts between two profiles rather than using a
draft angle, because OpenSCAD scales the profile instead of applying a constant
taper.

Some OpenSCAD operations have no build123d equivalent:

- 3D `hull` has no OCCT convex hull. 2D `hull` maps to `make_hull`.
- `minkowski` only converts when its second operand is a sphere, which is a
  uniform 3D offset. General Minkowski sums do not convert.
- `polyhedron`, `projection`, `surface`, and twisted `linear_extrude` are not
  converted.

Those emit a `FIXME` comment and a call that raises, so generated code is never
quietly wrong about geometry, and they are listed with a coverage percentage
after conversion. Enumerated values are reported per operation rather than as a
single pass or fail.

The browser runs OpenSCAD and translates the flattened tree in Python. The
converted Python is source text for download.

## CAD Conversion

STEP, IGES, and BREP files contain final boundary representation geometry, but
usually do not contain a portable history of the source CAD operations. Klippee
recognizes defensible native primitives and constant-section profiles, initially
boxes, cylinders, tubes, and linear extrusions. It emits readable dimensions
and positions as parameters shared by both output formats.

Bodies that cannot be reconstructed confidently remain clearly labelled,
dimensionally adjustable reference geometry. OpenSCAD embeds a reference mesh;
build123d embeds the exact BREP body. Recognition coverage is shown after
conversion, and reference geometry can be hidden with `show_reference_parts`.
It is intended as a scaffold for replacing unresolved modules, not as a claim
that sketches, constraints, fillets, or the original feature tree were recovered.

You can open STEP, IGES, and BREP files up to 64 MiB locally. Public URL
imports support up to 64 SCAD files, 1 MB per file and 8 MB total. OpenSCAD
resolves includes from the workspace and the bundled BOSL2 library.

### build123d previews

The browser uses build123d to render the validated reconstruction plan and its
typed parameter values. The generated Python is displayed as read-only source
and can be downloaded for local editing.

## Parameter Detection

The workspace recognizes scalar OpenSCAD Customizer assignments:

```scad
/* [Shape] */
// Overall outside width in millimetres.
width = 40; // [10:0.5:100]
profile = "round"; // [round:Round,square:Square]
centered = true;
label = "Klippee"; // Text embossed on the model.

/* [Hidden] */
internal_value = 12;
```

Numeric ranges become number controls, option lists become selects, booleans
become checkboxes, and strings become text fields. Values are passed to
OpenSCAD with validated `-D` definitions, including bounded vectors. Where a
bundled generator takes an integer for an enumerated choice, as Gridfinity
Rebuilt does for its height mode, tab, hole, and plate styles, the editor shows
readable labels and maps them back to the upstream integers rather than editing
the source. The pinned runtime enables OpenSCAD's `textmetrics` feature for
models that generate labels.

## Local Development

Run `npm run setup:dev` and `npm run dev`. The development server and
production build prepare the same pinned runtime assets. OpenSCAD and
Pyodide/OpenCascade run in separate browser workers. Their worker responses
permit WebAssembly compilation through CSP. The app document keeps the normal
script policy. The native Python environment supports geometry regression tests.

The build puts the CAD runtime under `/cad-runtime/v-<digest>/` and embeds
that path in both browser workers. The digest covers the served files,
including the filtered archives. An app-only build can reuse the cached
runtime. A change to a runtime file produces a new path. The Worker also serves
the current runtime at unversioned compatibility URLs for health checks.

## Licensing

Klippee’s own code is licensed under GPL-2.0-or-later. The [project notices](https://github.com/cl-tim/klippee-web/blob/main/NOTICE.md)
and [browser CAD runtime notices](https://github.com/cl-tim/klippee-web/blob/main/server/CAD_NOTICE.md)
list the terms and sources for the bundled libraries, fonts, and models.
Klippee processes user-provided CAD and generated geometry in the browser.

build123d is Apache-2.0 licensed. Install it locally to run downloaded Python
source. Converted source inherits the rights of the OpenSCAD script it came from.
