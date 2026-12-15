# The apps/web image (docs/dev/deploy.md). Build from the repo root:
#   docker build --file apps/web/Dockerfile --tag skill-scope-web:<sha> .
FROM node:22.24.0-bookworm-slim AS base
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# No dependency install script runs; the root prepare script needs git, which is not here.
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts \
  && pnpm --filter @skill-scope/web build \
  && rm -rf apps/web/.next/cache

# The workspace layout is kept, so node_modules/@skill-scope/* stay links to packages/*, whose
# TypeScript source Node runs with type stripping.
FROM base AS runtime
COPY . .
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter @skill-scope/web...
# The app's files stay owned by root; node may write only Next's cache.
COPY --from=build /app/apps/web/.next /app/apps/web/.next
RUN mkdir -p /app/apps/web/.next/cache && chown node:node /app/apps/web/.next/cache
WORKDIR /app/apps/web
ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
CMD ["sh", "-c", "node_modules/.bin/node-pg-migrate up -m migrations && exec node server.ts"]
