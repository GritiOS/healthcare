# syntax=docker/dockerfile:1
# API and worker image (same image, different command). Built from the repository root.
FROM node:24-alpine AS build
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
# Optional build secret `extra_ca`: CA certificate of a TLS-inspecting proxy (not needed in CI).
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi \
 && corepack enable \
 && pnpm install --frozen-lockfile --filter @hms/api... \
 && pnpm --filter @hms/api... build \
 && pnpm --filter @hms/api deploy --prod --legacy /out \
 && cp -r apps/api/dist apps/api/migrations /out/

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
# Document storage directory (STORAGE_DRIVER=local); a named volume mounted here keeps this ownership.
RUN mkdir -p /data/files && chown node:node /data/files && chmod 700 /data/files
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1
# Worker: docker run ... node dist/src/main.worker.js   Migrations: node dist/src/platform/database/migrate.cli.js
CMD ["node", "dist/src/main.http.js"]
