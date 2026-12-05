# Labelled Gridfinity tray prototype

This local prototype answers whether Replicad can generate the existing labelled 2 × 2 reference tray, display it in Klippee’s STL viewer, and export a printable body and matching inlay from a browser worker. It uses the fixed design in [fixture.json](fixture.json), which matches the CAD service’s inlay fixture.

## Run

Run `npm install` and `npm run prototype:gridfinity` from the repo root. Open [the local prototype](http://127.0.0.1:4173/), generate the preview, and export the inlay ZIP. The command builds a separate Vite entry point and serves it on loopback. The page lazily loads Replicad 1.2.1 and its single-threaded OpenCascade WebAssembly package on the first CAD action.

The local server reads the installed Arial Bold on Windows or Liberation Sans Bold on Linux so the browser can use the same font as the local CAD service. Set `GRIDFINITY_PROTOTYPE_FONT` to an explicit path if the system font is elsewhere.

## Compare

With the prototype running, start `npm run dev:cad` and run the comparison from another terminal.

```sh
node src/features/cadEditors/replicadPrototype/compare.mjs
```

The comparison uses Chromium installed by `npm run test:ui:smoke:install`. It blocks browser API requests, captures the rendered preview, downloads the browser ZIP, and obtains a separate reference ZIP from the local CAD service. It writes both archives, the screenshot, and the geometry report under `output/playwright/gridfinity-replicad/`. Set `GRIDFINITY_PROTOTYPE_CAD_URL` if the reference service listens at a different origin.

## Findings

- Both outputs had a body measuring 83.5 × 83.5 × 17.8 mm and an inlay spanning Z = 12.9–13.5 mm. All four STLs had two incident faces on every edge after rounding vertices to five decimal places, matching the service fixture’s closure check.
- The browser body measured 58,923.87 mm³ versus 58,925.51 mm³ for the service. The maximum difference between the corresponding X or Y bounds of either label was 0.0115 mm. The browser ZIP was 232,003 bytes versus 184,783 bytes.
- In one local sequential run, the browser took 9.66 s to load WASM, build the tray, and produce the preview STL. Export after preview took 0.20 s. The CAD service took 7.42 s to generate the reference ZIP in a fresh subprocess. These timings cover different operations.
- The browser checked the volume removed by engraving against the volume of the matching inserts. Preview and export reuse the same body STL. The comparison used Chromium on Windows and the local build123d service with Arial Bold. Stacking fit and printability have yet to be verified with physical parts.
- The uncompressed WASM asset is 21.9 MiB. The locally tested stock Embind loader requires dynamic JavaScript. Chromium rejected it when the prototype worker was restricted to `'wasm-unsafe-eval'`. The local preview server allows `'unsafe-eval'` only on the prototype worker script. Set `GRIDFINITY_PROTOTYPE_STRICT_CSP=1` before starting the prototype to reproduce the failure. A public rollout needs an OpenCascade build that can run under Klippee’s CSP.
