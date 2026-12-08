# Klippee Notices

Klippee’s own code is licensed under the GNU General Public License, version 2
or (at your option) any later version. See [LICENSE](LICENSE). Third-party
libraries, fonts, and model sources have their own terms.

## Browser CAD

OpenSCAD with Manifold and the Pyodide-based build123d stack generate CAD
geometry in separate browser workers. Three.js displays the preview mesh.
[CAD runtime notices](server/CAD_NOTICE.md) record the engine, library, and
font licenses and the corresponding upstream sources.

The CAD runtime is provided without warranty. Local CAD inputs and generated
models are processed in memory in the browser. The optional public URL import
fetches source files through the Worker.

## Pre-loaded Parametric Model Sources

The OpenGrid Underware Editor includes Underware 2.0 and Monokini OpenSCAD
sources by Hands on Katie and BlackjackDuck (Andy). Those files and derived
parts are licensed under Creative Commons Attribution-NonCommercial-ShareAlike
4.0 International (CC BY-NC-SA 4.0). The original attribution and change-log
headers are retained in the bundled `.scad` files.

See the [Underware guide](https://handsonkatie.com/underware-2-0-the-made-to-measure-collection/),
[Underware generator sources](https://github.com/AndyLevesque/QuackWorks/tree/main/Underware),
and [Monokini model](https://www.printables.com/model/1263973-monokini-underware-for-opengrid).

The Gridfinity Editor includes the model files from Gridfinity Rebuilt in
OpenSCAD 2.0.0 by kennetek, licensed under the MIT License. The
[Gridfinity provenance record](src/features/cadEditors/scad/gridfinity/UPSTREAM.md)
lists the upstream checksums and Klippee’s patches. The retained
[MIT license notices](src/features/cadEditors/scad/gridfinity/LICENSE.gridfinity-rebuilt)
credit Kenneth Hodson, Zachary Freedman, and Voidstar Lab LLC. The release also
includes [Ryan A. Colyer’s CC0 `threads.scad`](src/features/cadEditors/scad/gridfinity/src/external/threads-scad/threads.scad).
[Gridfinity Rebuilt source](https://github.com/kennetek/gridfinity-rebuilt-openscad).

Klippee’s build123d Labelled Bins generator uses foot and Full lip profiles
based on Lev Mishin’s Gridfinity add-in for Fusion. The reference project
publishes its source under CC BY-NC-SA 4.0.
[Fusion Gridfinity Generator license](https://github.com/Le0Michine/FusionGridfinityGenerator/blob/master/LICENSE.md).

Gridfinity was created by Zack Freedman. The OpenGrid Editor includes the
`openGrid.scad` design by David D. and OpenSCAD implementation by BlackjackDuck
(Andy). The supplied source and derived parts are respectively licensed under
Creative Commons Attribution-NonCommercial-ShareAlike 4.0 and Creative Commons
Attribution 4.0 as stated in the [bundled source header](src/features/cadEditors/scad/opengrid/openGrid.scad).
See the [openGrid provenance record](src/features/cadEditors/scad/opengrid/UPSTREAM.md).

## Web application

The checked-in [shadcn/ui components](src/components/ui/) come from the
MIT-licensed shadcn/ui registry. Lucide’s license includes its ISC notice and
the MIT notice for Feather-derived icons by Cole Bemis.
[shadcn/ui license](https://github.com/shadcn-ui/ui/blob/main/LICENSE.md) and
[Lucide and Feather notices](https://github.com/lucide-icons/lucide/blob/main/LICENSE).

The [third-party library reference](docs/reference/third-party.md) describes
the application libraries. [`package-lock.json`](package-lock.json) records
the resolved npm packages and their available license metadata.
