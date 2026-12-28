# Development

The current source repository is [`cl-tim/klippee-web`](https://github.com/cl-tim/klippee-web).

## Local setup

Use Node.js 26 or Node.js 24.15 and later in the 24.x series. A fresh clone can use:

```bash
npm run setup:dev
npm run test:ui:smoke:install
npm run dev
```

`npm run setup:dev` installs npm packages, creates `.dev.vars` from `.dev.vars.example`, creates a local Python `.venv`, installs the native CAD test dependencies, and applies local D1 migrations. Chromium is needed once for the startup check.

Run `npm run check` before submitting code. It runs linting, the license audit, production build, Worker smoke tests, UI guardrails, CLI tests, native Python geometry tests, and the Cloudflare/Vite startup check in Chromium.

CAD tools run in browser workers with assets prepared by `npm run dev` and `npm run build`. When a local D1 error reports a missing table, apply migrations with `npm run db:migrate:local`. See [CAD development](../guides/openscad.md#local-development).

For screenshot-based browser review, run `npm run test:ui:smoke:install` once, then `npm run test:ui:smoke`. The runner saves desktop and mobile screenshots plus browser-error reports under `artifacts/ui-smoke/`; see [UI visual QA](ui-visual-qa.md).

## Standalone printer client

Edit the Python sources under `src/cli/printer/` and run `npm run build:printer-cli`. Commit the generated `public/install/klippee.py` alongside source changes. The build assembles a single file for printer hosts running Python 3.7. Run `npm run test:cli` to check the download and its behaviour. The full check also detects stale output before rebuilding.

## Documentation site

The documentation is built with MkDocs from the pinned `requirements-docs.txt`. Install it with `python -m pip install -r requirements-docs.txt`, then run `python -m mkdocs serve` for local preview or `python -m mkdocs build --strict` to validate links and anchors. The GitHub Pages workflow builds the docs only; it does not build or deploy the application.

## Technical references

- [Architecture](architecture.md)
- [Configuration editor implementation](config-editor.md)
- [Web editing and history](web-editing-history.md)
- [UI components and theme](ui-components.md)
- [UI visual QA](ui-visual-qa.md)
- [Third-party libraries and version records](../reference/third-party.md)

### Dependency maintenance

The Vite plugin v2 and `cf` use `cloudflare.config.ts` and local state in
`.cloudflare/state/`. Run `npm run db:migrate:local` before the first v2 dev
session. Old `.wrangler/` data remains separate. Run `npm run build` before
`npm run test:deployment` or `npm run test:self-host`.

After updating Wrangler, cf or the Cloudflare Vite plugin, run `npm ls undici ws`
and `npm audit`. Check the versions used by both the Vite plugin and the
self-hosted app in [`package-lock.json`](https://github.com/cl-tim/klippee-web/blob/main/package-lock.json).
See the [npm override checks](https://github.com/cl-tim/klippee-web/blob/main/AGENTS.md#npm-overrides)
when removing an override.
