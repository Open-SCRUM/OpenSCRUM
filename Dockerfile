FROM node:26-alpine
RUN npm install -g pnpm@11.20.0
WORKDIR /app
COPY . .
# Only the app is needed in the image, not the documentation site.
RUN pnpm install --frozen-lockfile --filter "@openscrum/web..." --filter "@openscrum/server..." \
  && pnpm build
ENV NODE_ENV=production
ENV WEB_DIST=/app/apps/web/dist
# The commit the image was built from, which recorded errors are marked with
# (see apps/server/src/errors.ts). The release pipeline passes it in.
ARG RELEASE=dev
ENV RELEASE=$RELEASE
EXPOSE 3000
# Lets "docker compose ps" show whether the app is healthy. /api/health also
# checks the database. There is no curl in the image, so Node asks.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3   CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "apps/server/src/index.ts"]
