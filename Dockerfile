FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
# Explicit source allowlist: local credentials, printer captures and artifacts
# never enter the image, even if present in the build context.
COPY tsconfig*.json vite.config.ts index.html components.json ./
COPY cloudflare.config.ts ./
COPY src ./src
COPY worker ./worker
COPY public ./public
COPY plugins/orcaslicer/capture_core.py plugins/orcaslicer/restore_core.py plugins/orcaslicer/klippee_plugin.py plugins/orcaslicer/klippee_plugin.html ./plugins/orcaslicer/
COPY scripts/build-orca-plugin.mjs scripts/build-printer-cli.mjs scripts/prepare-browser-cad.mjs ./scripts/
COPY server/browser_cad.py server/build123d_runner.py server/cad_geometry.py server/gridfinity_layout.py server/gridfinity_runner.py server/scad_to_build123d.py ./server/
RUN npm run build && npm prune --omit=dev --offline --no-audit

FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
ENV NODE_ENV=production PORT=8080 KLIPPEE_DATA_DIR=/data
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.cloudflare/output/v1/workers/default/assets ./.cloudflare/output/v1/workers/default/assets
COPY --from=build --chown=node:node /app/.cloudflare/output/v1/workers/default/bundle/index.js ./.cloudflare/output/v1/workers/default/bundle/index.js
COPY --chown=node:node scripts/self-host.mjs scripts/worker-output.mjs ./scripts/self-host.mjs
COPY --chown=node:node migrations ./migrations
COPY LICENSE NOTICE.md package.json ./
COPY server/CAD_NOTICE.md ./server/CAD_NOTICE.md
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "scripts/self-host.mjs"]
