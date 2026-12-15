# syntax=docker/dockerfile:1

# Build the web app and install production server dependencies once on the
# builder's native architecture, avoiding slow QEMU emulation for linux/arm64.
# All production dependencies of @openscrum/server are pure JS/TS and
# apps/web/dist is static files.
FROM --platform=$BUILDPLATFORM node:26-alpine AS base
RUN npm install -g pnpm@11.20.0
WORKDIR /app

FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/n8n-nodes-openscrum/package.json ./packages/n8n-nodes-openscrum/
COPY packages/zapier-openscrum/package.json ./packages/zapier-openscrum/
COPY apps/web/package.json ./apps/web/
COPY apps/server/package.json ./apps/server/
COPY docs/package.json ./docs/

FROM manifests AS web-build
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --filter "@openscrum/web..."
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/web ./apps/web
RUN pnpm --filter @openscrum/web build

FROM manifests AS prod-deps
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --prod --filter "@openscrum/server..."

FROM node:26-alpine
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps /app/apps/server/node_modules ./apps/server/node_modules
COPY package.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src
COPY apps/server/package.json ./apps/server/
COPY apps/server/drizzle ./apps/server/drizzle
COPY apps/server/src ./apps/server/src
COPY --from=web-build /app/apps/web/dist ./apps/web/dist
ENV NODE_ENV=production
ENV WEB_DIST=/app/apps/web/dist
# The commit the image was built from, which recorded errors are marked with
# (see apps/server/src/errors.ts). The release pipeline passes it in.
ARG RELEASE=dev
ENV RELEASE=$RELEASE
EXPOSE 3000
# Lets "docker compose ps" show whether the app is healthy. /api/health also
# checks the database. There is no curl in the image, so Node asks.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=3s --retries=3 CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "apps/server/src/index.ts"]
