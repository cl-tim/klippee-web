# Gridfinity Rebuilt in OpenSCAD 2.0.0

- Release: https://github.com/kennetek/gridfinity-rebuilt-openscad/releases/tag/2.0.0
- Commit: `910e22d8607fd7f5f51ad5e5cbc5287a76810bfd`
- Archive: https://codeload.github.com/kennetek/gridfinity-rebuilt-openscad/zip/910e22d8607fd7f5f51ad5e5cbc5287a76810bfd
- Archive SHA-256: `227358c816ba266ae848fb69e480b74988132d6ff4a0dd347d46cd3b3bce7ab8`
- License: MIT. The upstream license in `LICENSE.gridfinity-rebuilt` also
  includes the Gridfinity MIT license. Ryan A. Colyer's `threads.scad`
  retains its CC0 notice.
- Klippee production runtime: OpenSCAD 2026.04.05.

Klippee loads the selected entry file and the shared sources with their upstream
paths intact. The editor passes typed Customizer values on the OpenSCAD command
line and translates saved settings in `libraries.ts`.

Klippee limits the fillet in `src/core/cutouts.scad` to the size of the
compartment cutter so shallow and narrow compartments can still render.
Bins and Lite Bins can mirror the scoop across each compartment. With two
scoops the cutter limits each radius to 45% of the compartment depth.
In `src/core/standard.scad`, the outer stacking lip profile aligns with the
outer wall to eliminate the small horizontal step at their join.
The Bins and Lite Bins entry points pass a configurable thickness to the
wall and compartment cutters. Lite Bin infill is inset where it overlaps
the hollow base shell to prevent coincident facets.
Both entry points can also use a thinner stacking rim at the same height.
The baseplate entry point can trim the plate along Y to a maximum depth for
Edge Strips, optionally filling the partial row solid.
`gridfinity-klippee-lid.scad` is a Klippee entry point. It combines the
upstream base and baseplate modules to make bin lids.
The entries below record the upstream digests before those changes.

## SHA-256 digests of the upstream files with LF line endings

```text
1733cf3d125b9c0a9ed3ed38afd294f9e0845ccd7938aafb97b2777231e99342  gridfinity-rebuilt-baseplate.scad
582c381faec8ba2ecc1bd58c036ad2e214810f15e8a337099d761108df415590  gridfinity-rebuilt-bins.scad
8002a03be7840ddb5540ee98abf37367d42a5ba537fd27729908a8996bd28c48  gridfinity-rebuilt-lite.scad
799eab97e99096cf4b731f3f7679c5f95e2fc085bd95d7b8b8949c2d40da5080  LICENSE.gridfinity-rebuilt
cd5a795ed4ca94c36889f8c246f7d86008027ee4d3206672a2e2deec6764839c  src/core/base.scad
f2308ba230d0e653800878fef21db51098adbb87c4dfaa8c13282d598f332a8e  src/core/bin.scad
cb4d1e1f6419e20e8350bdae2a3a8e5eb4773d96b3cd42ee4b2841b94c0c449a  src/core/cutouts.scad
88c6c00d9ce11c2035b614000877ff826940b65323a4cf46abdeba2eb831d9b4  src/core/gridfinity-baseplate.scad
e944025251a0c88f15bec7e2d37d5ad5ce6d039f184fa6d3b03db20b51d76baf  src/core/gridfinity-rebuilt-holes.scad
dee582646daedebf49722545f829b6deb7b8344956c1efc1135014c0c21f2a4a  src/core/gridfinity-rebuilt-utility.scad
6beb251db2a0f88be0c38e2fc48cb135cb45a3dbbb4ad4283ac758367954c786  src/core/standard.scad
fa61a3a660f6ffc66a85828781367324e9a2b1aa7b247018dd6004c4e47615dc  src/core/tab.scad
80d3134b36e8f3f3bc97fd04c7314520011bdbecd1fb920dad8cc64a0b7fa5b0  src/core/wall.scad
43ad776c3a2775ef4594812fe40f724af58be5b76c2331191dfa0d139dbe5ba4  src/external/threads-scad/threads.scad
aa8326cdacb8207f7312883cad465bd9a2f0b2e79255644c9ab0d07cf4b00fdd  src/helpers/angles.scad
d99ac4941c13164998eee92fd19e4391e5811d4a0096b9b033cd7e5218426ba5  src/helpers/generic-helpers.scad
bc7cf3d075ce889242702d106523d45e5b1e8e00ff92165e0587f584d91f51e1  src/helpers/grid_element.scad
e43d0fa6a966093b3cc30ff23f0a3c2aa69d43ce82068197ee770e4a8e7169af  src/helpers/grid.scad
71c22426338238f1d4ceb62959f5dfb851099a858642c89feb25b5a6ad36e8c3  src/helpers/list.scad
d4eb0898925c624d8bbe8b60a7bbfb4e58f90de50bc928ecdab5c76e3c679a10  src/helpers/shapes.scad
```
