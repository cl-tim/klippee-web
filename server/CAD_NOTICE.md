# Browser CAD Runtime Notices

Klippee downloads the pinned browser engines and libraries at build time and
serves them from the application origin. The OpenSCAD snapshot, BOSL2 archive
and Python wheels are listed with checksums in
[`browserCadRuntime.json`](../src/features/cad/browserCadRuntime.json). The npm
lockfile pins Pyodide and its package lock supplies the checksums for its wheels.

- OpenSCAD is licensed under GPL-2.0-or-later. Klippee distributes the official
  2026.04.05 WebAssembly snapshot. [OpenSCAD source](https://github.com/openscad/openscad/tree/34f7a2ffd07a55d27de9668bf6ba2cfc7eb982d4) and [WebAssembly build sources](https://github.com/openscad/openscad-wasm).
- BOSL2 is licensed under BSD-2-Clause and provides the `BOSL2/` includes.
  The browser archive contains the original SCAD sources and license file.
  [BOSL2 v2.0.747 source and license](https://github.com/BelfrySCAD/BOSL2/tree/v2.0.747).
- Pyodide is licensed under MPL-2.0. Its distribution includes CPython and
  separate Python packages under their respective licenses.
  [Pyodide source and build](https://github.com/pyodide/pyodide).
- build123d and CadQuery OCP bindings are licensed under Apache-2.0.
  [build123d source](https://github.com/gumyr/build123d/tree/v0.13.0)
  and [CadQuery OCP source](https://github.com/CadQuery/OCP).
- OpenCascade Technology is licensed under LGPL-2.1 with the OCCT exception.
  [OpenCascade Technology license and source](https://dev.opencascade.org/resources/licensing)
  and [OCP.wasm source and build](https://github.com/yeicor/OCP.wasm).
- Liberation Sans Regular and Bold come from Debian's `fonts-liberation2`
  2.1.5-1 package. OpenSCAD uses the faces for text and Gridfinity uses Bold for
  labels. [Bundled SIL Open Font License 1.1](../src/features/cadEditors/assets/LiberationSans-LICENSE.txt)
  and [Liberation Fonts source](https://github.com/liberation-fonts/liberation-fonts).

User-provided sources and generated geometry retain their own rights.
