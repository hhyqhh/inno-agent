# Stage 1: Build — compile TypeScript backend + Vite frontend
FROM node:22-bookworm AS build
WORKDIR /app

# Install build tools for native modules (node-pty) over HTTPS.
RUN sed -i 's|http://deb.debian.org/debian|https://mirrors.tuna.tsinghua.edu.cn/debian|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy package manifests for dependency installation
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/inno-agent/package.json apps/inno-agent/tsconfig.json apps/inno-agent/
COPY apps/inno-agent/web/package.json apps/inno-agent/web/tsconfig.json apps/inno-agent/web/tsconfig.node.json apps/inno-agent/web/
COPY apps/showcase/package.json apps/showcase/
# Vendored xlsx tarball only — keep vendor/libreoffice out of the image context.
COPY vendor/xlsx-*.tgz vendor/

RUN npm config set registry https://registry.npmmirror.com && ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci

# Copy source code and static runtime assets
COPY apps/inno-agent/src apps/inno-agent/src/
COPY apps/inno-agent/scripts apps/inno-agent/scripts/
COPY apps/inno-agent/presets apps/inno-agent/presets/
COPY apps/inno-agent/web/src apps/inno-agent/web/src/
COPY apps/inno-agent/web/public apps/inno-agent/web/public/
COPY apps/inno-agent/web/vite.config.ts apps/inno-agent/web/vite.shared.ts apps/inno-agent/web/vite.zod-alias.ts apps/inno-agent/web/index.html apps/inno-agent/web/

# Enable .br/.gz precompression for remote web clients (server/static-serve.ts serves them when present).
RUN INNO_PRECOMPRESS=1 npm run build

# Stage 2: Production dependencies only (excludes electron, vitest, vite, typescript, etc.)
FROM node:22-bookworm AS prod-deps
WORKDIR /app

RUN sed -i 's|http://deb.debian.org/debian|https://mirrors.tuna.tsinghua.edu.cn/debian|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY apps/inno-agent/package.json apps/inno-agent/
COPY apps/inno-agent/web/package.json apps/inno-agent/web/
COPY apps/showcase/package.json apps/showcase/
COPY vendor/xlsx-*.tgz vendor/

RUN npm config set registry https://registry.npmmirror.com \
    && ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --omit=dev

# Stage 3: Production runtime — web UI mode
FROM node:22-bookworm AS runtime
WORKDIR /app

# python3 is required at runtime for the pptx→svg preview converter
# (apps/inno-agent/scripts/pptx_to_svg). Stdlib-only, no pip packages.
RUN sed -i 's|http://deb.debian.org/debian|https://mirrors.tuna.tsinghua.edu.cn/debian|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    INNO_HOME=/var/lib/inno-agent \
    INNO_CONFIG_DIR=/etc/inno-agent \
    INNO_DATA_DIR=/var/lib/inno-agent/data \
    INNO_SKILLS_DIR=/var/lib/inno-agent/skills \
    INNO_WORKSPACE_DIR=/srv/inno-workspace \
    # HTTP/WS requires INNO_API_TOKEN when bound to 0.0.0.0 (or explicit opt-in behind an authenticated reverse proxy).
    INNO_HOST=0.0.0.0 \
    INNO_PORT=3000

# Copy root and app manifests so ESM ("type": "module") and version-check metadata work at runtime.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/inno-agent/package.json ./apps/inno-agent/package.json

# Copy production-only node_modules (devDependencies such as electron/vitest excluded).
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/inno-agent/node_modules ./apps/inno-agent/node_modules

# Copy compiled artifacts from build stage
COPY --from=build /app/apps/inno-agent/dist ./apps/inno-agent/dist
COPY --from=build /app/apps/inno-agent/web/dist ./apps/inno-agent/web/dist
# Vendored Python pptx→svg converter and bundled offline presets (not compiled by tsc, copied verbatim)
COPY --from=build /app/apps/inno-agent/scripts ./apps/inno-agent/scripts
COPY --from=build /app/apps/inno-agent/presets ./apps/inno-agent/presets

RUN mkdir -p /var/lib/inno-agent/data /var/lib/inno-agent/skills /etc/inno-agent /srv/inno-workspace \
    && chown -R node:node /var/lib/inno-agent /etc/inno-agent /srv/inno-workspace

USER node

EXPOSE 3000

CMD ["node", "apps/inno-agent/dist/server.js"]
