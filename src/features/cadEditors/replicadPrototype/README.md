# Labelled Gridfinity tray prototype

This local prototype uses Replicad to generate a labelled 2 × 2 reference tray, display it in Klippee’s STL viewer, and export a body and matching inlay from a browser worker. It uses the fixed design in [fixture.json](fixture.json), which matches the former CAD service’s inlay fixture. The production Labelled Bins editor uses build123d and Open CASCADE Technology through Pyodide. [CAD runtime notices](../../../../server/CAD_NOTICE.md).

## Run

Run `npm install` and `npm run prototype:gridfinity` from the repo root. Open [the local prototype](http://127.0.0.1:4173/), generate the preview, and export the inlay ZIP. The first build runs Binaryen to generate the OpenCascade runtime and caches the translation under `artifacts/gridfinity-replicad/`. The command serves the separate Vite entry point on loopback. The CAD worker loads the generated runtime on its first request.

The local server reads the installed Arial Bold on Windows or Liberation Sans Bold on Linux so the browser can use the same font as the local CAD service. Set `GRIDFINITY_PROTOTYPE_FONT` to an explicit path if the system font is elsewhere.

## Compare

The original comparison requires a separate checkout of commit `15ef577`. Run `npm run dev:cad` from that checkout with its Python dependencies installed. With the prototype and reference service running, run the comparison from another terminal.

```sh
node src/features/cadEditors/replicadPrototype/compare.mjs
```

The comparison uses Chromium installed by `npm run test:ui:smoke:install`. It blocks browser API requests, checks the policy on the document, worker, and generated module, captures the rendered preview, downloads the browser ZIP, and obtains a separate reference ZIP from the local CAD service. It writes the strict-policy archives, screenshot, and geometry report under `output/playwright/gridfinity-replicad-csp/`. Set `GRIDFINITY_PROTOTYPE_CAD_URL` if the reference service listens at a different origin.

## OpenCascade build

The prototype’s Vite preview applies the baseline CSP from `public/_headers` to the page, worker script, and runtime module. That policy blocks dynamic JavaScript evaluation and native WebAssembly compilation through the JavaScript API. Production permits WebAssembly compilation on its dedicated CAD worker scripts. The prototype uses Replicad 0.23.1 with the matching `replicad-opencascadejs` 0.23.0 inputs. [Binaryen’s wasm2js](https://github.com/WebAssembly/binaryen#wasm2js) translates the pinned kernel ahead of time, and the build replaces the generated Embind functions that construct code at runtime with ordinary closures. Direct translation produced an empty intersection for overlapping boxes. Redirecting 64-bit floating-point loads and stores through little-endian `DataView` operations preserved the byte addresses and restored the expected 729 mm³ overlap. The minified runtime was 19.8 MiB uncompressed in the original run.

## Original comparison results

- Both outputs had a body measuring 83.5 × 83.5 × 17.8 mm and an inlay spanning Z = 12.9–13.5 mm. All four STLs had two incident faces on every edge after rounding vertices to five decimal places, matching the service fixture’s closure check.
- The browser body measured 58,923.83 mm³ versus 58,925.51 mm³ for the service. The maximum difference between the corresponding X or Y bounds of either label was 0.0115 mm. The browser ZIP was 242,265 bytes versus 184,783 bytes.
- In one local run after a clean build, the browser took 77.29 s to load and run the JavaScript engine and produce the preview STL. Export after preview took 0.44 s. The CAD service took 6.15 s to generate the reference ZIP in a fresh subprocess. These timings cover different operations. The browser took 9.66 s for its first preview in the earlier native WebAssembly experiment.
- The browser checked the volume removed by engraving against the volume of the matching inserts. Preview and export reuse the same body STL. The comparison used Chromium on Windows and the local build123d service with Arial Bold. Stacking fit and printability have yet to be verified with physical parts.
