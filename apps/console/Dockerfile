# Build context is the repo root (see docker-compose.prod.yml).
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /app

# The Console imports shared primitives from the company app's sources, so
# that package and its dependencies are part of this build.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/console/package.json apps/console/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
RUN pnpm install --frozen-lockfile --filter @routiq/console...

COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/domain packages/domain
COPY apps/web apps/web
COPY apps/console apps/console

RUN pnpm --filter @routiq/console build

FROM nginx:1.29-alpine
COPY apps/console/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/console/dist /usr/share/nginx/html
EXPOSE 80
