# Third-party libraries and model sources

Klippee’s own code is licensed under GPL-2.0-or-later. Third-party libraries,
fonts, and model sources carry their own licenses. See the
[project notices](https://github.com/cl-tim/klippee-web/blob/main/NOTICE.md)
and [CAD runtime notices](https://github.com/cl-tim/klippee-web/blob/main/server/CAD_NOTICE.md)
for upstream sources and license terms.

## Browser CAD

| Feature | Library or source |
| --- | --- |
| 3D preview | [Three.js](https://threejs.org/) displays the STL mesh produced by the CAD worker. |
| Gridfinity Bins, Lite Bins, and Baseplates | Patched [Gridfinity Rebuilt in OpenSCAD 2.0.0](https://github.com/kennetek/gridfinity-rebuilt-openscad/releases/tag/2.0.0) sources, based on [Zack Freedman’s Gridfinity](https://gridfinity.xyz/). |
| OpenGrid Editor | [openGrid](https://www.printables.com/model/1214361-opengrid-walldesk-mounting-framework-and-ecosystem) design by David D. and a supplied OpenSCAD generator by [BlackjackDuck (Andy)](https://github.com/AndyLevesque/QuackWorks/tree/main/openGrid). |
| OpenGrid Underware Editor | [Underware 2.0](https://handsonkatie.com/underware-2-0-the-made-to-measure-collection/) and [Monokini](https://www.printables.com/model/1263973-monokini-underware-for-opengrid) OpenSCAD models by Hands on Katie and BlackjackDuck. |
| SCAD generation and export | [OpenSCAD](https://openscad.org/) WebAssembly with the [Manifold](https://github.com/elalish/manifold) backend. [BOSL2](https://github.com/BelfrySCAD/BOSL2) supplies includes for openGrid, Underware, Monokini, and compatible user scripts. |
| Gridfinity Labelled Bins and solid CAD reconstruction | Klippee’s Python code uses [build123d](https://build123d.readthedocs.io/) and [CadQuery OCP](https://github.com/CadQuery/OCP) bindings to [Open CASCADE Technology](https://github.com/Open-Cascade-SAS/OCCT). [Pyodide](https://pyodide.org/) runs Python in the browser, and [OCP.wasm](https://github.com/yeicor/OCP.wasm) provides browser wheels. |
| CAD text and ZIP downloads | [Liberation Sans](https://github.com/liberation-fonts/liberation-fonts) Regular and Bold for OpenSCAD text and Bold for Labelled Bins. The Python standard library builds the inlay ZIP. [fflate](https://github.com/101arrowz/fflate) handles JavaScript ZIP operations, including opening the BOSL2 archive. |

Labelled Bins use Klippee’s build123d implementation with foot and Full lip
profiles based on [Lev Mishin’s Gridfinity add-in for Fusion](https://github.com/Le0Michine/FusionGridfinityGenerator).
The [Replicad prototype](https://github.com/cl-tim/klippee-web/tree/main/src/features/cadEditors/replicadPrototype)
runs through a separate local Vite entry point with Replicad,
`replicad-opencascadejs`, and Binaryen.

The bundled Gridfinity Rebuilt source includes its MIT license and Ryan A.
Colyer’s `threads.scad` with its CC0 notice. The supplied openGrid generator’s
header specifies CC BY-NC-SA 4.0 for the source and CC BY 4.0 for derived
parts. The Underware and Monokini headers specify CC BY-NC-SA 4.0 for both
the source and derived parts. See the [project notices](https://github.com/cl-tim/klippee-web/blob/main/NOTICE.md)
for links to the retained headers and provenance records.

## Web app and tooling

| Area | Main dependencies |
| --- | --- |
| App, routing, and server data | [React](https://react.dev/), [React Router](https://reactrouter.com/), and [TanStack Query](https://tanstack.com/query). |
| UI components and styling | [Mantine](https://mantine.dev/), checked-in [shadcn/ui](https://ui.shadcn.com/) components, [Radix Primitives](https://www.radix-ui.com/primitives), [`cn`](https://github.com/shadcn-ui/cn), [Tailwind CSS](https://tailwindcss.com/), and [Lucide](https://lucide.dev/) icons. [React Aria Components](https://react-aria.adobe.com/) supplies the workspace file tree. |
| Source and configuration editors | [CodeMirror 6](https://codemirror.net/) and [Lezer](https://lezer.codemirror.net/). |
| API and storage | [Cloudflare Workers](https://developers.cloudflare.com/workers/) with D1 and R2 bindings, and [Drizzle ORM](https://orm.drizzle.team/) for D1 queries. The Docker distribution uses [Miniflare](https://github.com/cloudflare/workers-sdk/tree/main/packages/miniflare) to run the Worker with local storage. |
| Development and testing | Node.js, TypeScript, Vite, the Cloudflare Vite plugin, Wrangler, ESLint, Vitest, Testing Library, jsdom, and Playwright. MkDocs builds this site. |

## Version and source records

- [`package.json`](https://github.com/cl-tim/klippee-web/blob/main/package.json)
  declares the direct npm dependencies. [`package-lock.json`](https://github.com/cl-tim/klippee-web/blob/main/package-lock.json)
  records the resolved npm versions, integrity hashes, and available license metadata.
- [`browserCadRuntime.json`](https://github.com/cl-tim/klippee-web/blob/main/src/features/cad/browserCadRuntime.json)
  records the OpenSCAD and BOSL2 archives, external Python wheels, and their
  checksums. The installed Pyodide package includes `pyodide-lock.json`, which
  pins the additional Python packages and their dependencies.
- [`server/cad-requirements.txt`](https://github.com/cl-tim/klippee-web/blob/main/server/cad-requirements.txt)
  pins build123d for native geometry tests. [`requirements-docs.txt`](https://github.com/cl-tim/klippee-web/blob/main/requirements-docs.txt)
  pins MkDocs for the documentation build.
