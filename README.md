# klippee

If you like this project, you can [support me here](https://ko-fi.com/tquinn)

Read the [Klippee documentation](https://cl-tim.github.io/klippee-web/).

Klippee stores, syncs, and shares Klipper printer configurations. It includes:

- Public config packages that people can browse, compare, fork, and reuse. A
  linked printer workspace serves the applied configuration its owner most
  recently reviewed and published. Later printer applies remain private until
  the owner explicitly reviews their exact files and republishes them.
- Private printer workspaces with a mutable draft for editing and a separate
  last-applied configuration established only by an explicit physical-printer
  `apply` or `capture`.
- Browser-based config editing with reviewable changes, recovery history, and
  target-aware printer configuration management.
- Browser-based Gridfinity, openGrid, Underware, and Monokini component editors,
  plus CAD reconstruction, 3D preview, and STL export.
- Local-first Klippy log diagnostics with failure classification, MCU and
  thermal telemetry, event timelines, and self-contained HTML reports.

The public site is [klippee.xyz](https://klippee.xyz). Browse community printer
configurations in [Shared Configs](https://klippee.xyz/shared-configs), or open
[shared Orca profiles](https://klippee.xyz/shared-configs?type=orca).

## Install

Start with the [Getting started guide](https://cl-tim.github.io/klippee-web/getting-started/). To self-host, download the Compose file, environment template and checksums from one [`selfhost-v*` release](https://github.com/cl-tim/klippee-web/releases), then follow the [self-hosting guide](https://cl-tim.github.io/klippee-web/operations/self-hosting/). Compose pulls the prebuilt app image from GHCR. The same release also provides an offline image archive.

Browse the [full documentation](https://cl-tim.github.io/klippee-web/) or read it locally under [`docs/`](docs/).

## Technology and credits

Klippee uses React, TypeScript, and Vite for the web app, with a Cloudflare
Worker for the hosted API and Miniflare for self-hosting. Mantine and shadcn/ui
provide UI components. CodeMirror powers the source editors.

Three.js displays the CAD previews. OpenSCAD with Manifold generates models
from Gridfinity Rebuilt, openGrid, Underware, and Monokini sources. Klippee’s
Labelled Bins and CAD reconstruction use build123d and CadQuery OCP bindings
to Open CASCADE Technology in Pyodide. Replicad is used by a separate local
prototype.

Klippee’s own code is licensed under [GPL-2.0-or-later](LICENSE). See the
[third-party library reference](docs/reference/third-party.md) for each
library’s role and links to dependency pins. [Project notices](NOTICE.md) and
[CAD runtime notices](server/CAD_NOTICE.md) cover third-party source and
license details, including the separate licenses for bundled model sources
and their parts.

## Development

For local setup and contribution instructions, see [Development](https://cl-tim.github.io/klippee-web/development/).
