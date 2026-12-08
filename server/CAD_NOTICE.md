# Browser CAD Runtime Notices

Klippee downloads the pinned browser engines and libraries at build time and
serves them from the application origin. The OpenSCAD snapshot, BOSL2 archive
and Python wheels are listed with checksums in
[`browserCadRuntime.json`](../src/features/cad/browserCadRuntime.json). The npm
lockfile pins Pyodide. Its `pyodide-lock.json` records the versions and
checksums of the additional wheels. Both production CAD workers load their
assets from the versioned `/cad-runtime/v-<digest>/` directory.

- OpenSCAD is Copyright (C) the OpenSCAD developers and contributors. Its
  source is licensed under GPL-2.0-or-later. Klippee serves the
  official 2026.04.05 WebAssembly snapshot and selects the Manifold backend.
  Manifold is Apache-2.0 licensed. [OpenSCAD source](https://github.com/openscad/openscad/tree/34f7a2ffd07a55d27de9668bf6ba2cfc7eb982d4),
  [WebAssembly build sources](https://github.com/openscad/openscad-wasm), and
  [Manifold source and license](https://github.com/elalish/manifold/tree/cf01c7bee2c93a6b5747b428a6d91cc69fcd5bf5).
- BOSL2 is licensed under BSD-2-Clause and provides the `BOSL2/` includes.
  Klippee repacks the browser archive with the upstream `.scad` files and license.
  [BOSL2 v2.0.747 source and license](https://github.com/BelfrySCAD/BOSL2/tree/v2.0.747).
- Pyodide is licensed under MPL-2.0. Its distribution includes CPython and
  separate Python packages under their respective licenses.
  [Pyodide source and build](https://github.com/pyodide/pyodide).
- build123d and the upstream CadQuery OCP bindings are licensed under Apache-2.0.
  [build123d source](https://github.com/gumyr/build123d/tree/v0.13.0)
  and [CadQuery OCP source](https://github.com/CadQuery/OCP).
- OCP.wasm provides the `cadquery-ocp-novtk-OCP.wasm` and `lib3mf-OCP.wasm`
  wheels. The build project is MIT-licensed. Its wheels contain upstream
  components with separate licenses. Open CASCADE Technology 8.0.1 uses
  LGPL-2.1 with the OCCT exception. lib3mf 2.5.0 uses BSD-2-Clause.
  [OCP.wasm build source](https://github.com/yeicor/OCP.wasm),
  [Open CASCADE Technology source and license](https://github.com/Open-Cascade-SAS/OCCT/tree/V8_0_1),
  [OCCT exception](https://github.com/Open-Cascade-SAS/OCCT/blob/V8_0_1/OCCT_LGPL_EXCEPTION.txt),
  and [lib3mf source and license](https://github.com/3MFConsortium/lib3mf/tree/v2.5.0).
- `threejs-materials` is an Apache-2.0 Python dependency of build123d. The
  browser wheel retains its Python modules and license metadata. The
  [Three.js viewer](https://github.com/mrdoob/three.js/blob/dev/LICENSE) uses the separate MIT-licensed npm
  package. [threejs-materials source and license](https://github.com/bernhard-42/threejs-materials).
- Liberation Sans Regular and Bold come from Debian's `fonts-liberation2`
  2.1.5-1 package. OpenSCAD uses the faces for text and Gridfinity uses Bold for
  labels. [Bundled SIL Open Font License 1.1](../src/features/cadEditors/assets/LiberationSans-LICENSE.txt)
  and [Liberation Fonts source](https://github.com/liberation-fonts/liberation-fonts).

Source and part terms for the bundled CAD models are recorded in
[project notices](../NOTICE.md). User-provided CAD retains its own terms.

## Local Replicad prototype

The [prototype](../src/features/cadEditors/replicadPrototype/README.md) uses
the MIT-licensed Replicad and `replicad-opencascadejs` packages. Its underlying
OCCT kernel carries the OCCT license and exception. The prototype build uses
Apache-2.0-licensed Binaryen to translate its WebAssembly.
[Replicad source](https://github.com/sgenoud/replicad),
[OpenCascade.js wrapper source](https://github.com/sgenoud/replicad/tree/19fb8212e0bb12a07a7a49f96950f8903903d469/packages/replicad-opencascadejs),
and [Binaryen source and license](https://github.com/WebAssembly/binaryen).
