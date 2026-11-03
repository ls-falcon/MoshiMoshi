# MoshiMoshi API image.
#
# Build from the REPOSITORY ROOT, never from apps/api:
#
#   docker build -f apps/api/Dockerfile -t moshimoshi-api:<tag> .
#
# The context must include packages/shared (consumed as TypeScript source,
# AGENTS.md §12) and pnpm-lock.yaml. `.dockerignore` at the root defines what
# reaches the daemon.
#
# Two stages: `build` compiles, `runtime` carries only what the container runs.

FROM node:22-bookworm-slim AS build

# Prisma's engines link against libssl, which the Debian slim base does not
# guarantee, and the API makes outbound HTTPS calls to Telnyx, Firebase and ECR,
# so the CA bundle has to be present.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Pinned to the version in pnpm-workspace.yaml, whose `nodeLinker: hoisted` the
# install below depends on. If Corepack ever fails to verify the signature, this
# line can be replaced with `npm install --global pnpm@11.5.1`.
RUN corepack enable && corepack prepare pnpm@11.5.1 --activate

WORKDIR /repo

# Manifests only, so a source-only change reuses the dependency layer. The
# workspace glob is `apps/*`, so pnpm resolves apps/mobile even though nothing
# from it is installed or copied into the image.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/shared/package.json packages/shared/package.json

# The `...` installs the filtered project's dependencies too, which is how
# @moshimoshi/shared is linked. Dev dependencies stay installed on purpose: the
# same image runs `prisma migrate deploy`, and the Prisma CLI is a devDependency.
RUN pnpm install --frozen-lockfile --filter @moshimoshi/api...

COPY packages/shared packages/shared
COPY apps/api apps/api

# `prisma:generate` has to run after the schema is copied. `build` is
# `nest build`, which webpacks src plus the shared sources into dist/main.js.
#
# The `mkdir` covers the hoisted layout: pnpm may not create
# apps/api/node_modules, and the runtime COPY below needs the directory to exist.
RUN pnpm --filter @moshimoshi/api prisma:generate \
 && pnpm --filter @moshimoshi/api build \
 && mkdir -p apps/api/node_modules

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /repo

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@11.5.1 --activate

# The whole hoisted node_modules is copied, dev dependencies included, because
# migrations run from this image and need the Prisma CLI. It also carries the
# generated Prisma client in node_modules/.prisma.
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/package.json ./apps/api/package.json
# The whole dist directory, not just main.js: the webpack build can emit extra
# chunks, and Firebase Cloud Messaging requires them at runtime.
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY --from=build /repo/apps/api/prisma ./apps/api/prisma
COPY --from=build /repo/packages/shared ./packages/shared
COPY --from=build /repo/pnpm-workspace.yaml /repo/package.json /repo/pnpm-lock.yaml ./

WORKDIR /repo/apps/api

# Uses PORT from the environment file; 8080 is the documented default and the
# target group port.
EXPOSE 8080

CMD ["node", "dist/main.js"]
