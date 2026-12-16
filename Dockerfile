# syntax=docker/dockerfile:1

# The one image every app service in compose.yaml runs: the web pages, the agent's replicas, the
# browser service, the scheduler, the migrations and `pnpm ctl`. They differ only in their command.
#
# Stages, so a push rebuilds only what it changed (decision RP3):
#   base     Node and the pinned pnpm
#   os       base plus what the running code calls: Chromium, ffmpeg and fonts
#   deps     every package the lockfile names, fetched. Cached until the lockfile changes
#   build    the source, installed offline from deps, built, then cut to what production runs
#   check    os plus the source and every dev package: where CI runs `pnpm check`, so the tests
#            pass on the same Debian, Node, pnpm, Chromium and ffmpeg that ship, plus Python, Pillow
#            and uv for the tests of the code machine's scripts
#   runtime  os plus build's output. The default target, and what compose runs
# Debian 13 (trixie): its security archive carries builds of Chromium and of ffmpeg, which the app
# runs on pages and on media people send; Debian 12's carries no ffmpeg at all (decision CI15).
FROM node:24-trixie-slim AS base
ENV COREPACK_HOME=/opt/corepack \
    EVE_TELEMETRY_DISABLED=1 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@11.29.0 --activate
WORKDIR /app

# ffmpeg with aac and libopus, for voice notes. Without it every voice note is a note saying it did
# not arrive. Full Chromium, and fonts for the alphabets people browse in, so a screenshot is
# readable. The browser adapter finds it at CHROMIUM_PATH and starts it with its sandbox on, as the
# user `node`, never root: Chromium refuses its sandbox as root. Versions are left to Debian on
# purpose: a browser has to take its security releases, and Debian removes the versions it replaces.
#
# Why Debian's ffmpeg, which is a GPL build, is in this image while the code machine's licence gate
# bans it by name (deploy/sandbox-image/licence/allowlist.json): ffmpeg runs here as a separate
# program the app starts, never linked into it (aggregation). The code machine's image is held to
# its own gate, so it carries the pinned LGPL build instead (deploy/sandbox-image/Dockerfile).
# Decision F19, 2026-11-19 (C3F19).
#
# A cached layer would keep the versions of its first build forever, so this one is installed anew
# whenever PACKAGES_AS_OF changes: the host's build passes the release's commit, and pulls the base
# afresh (`deploy/au-host/server.sh` image, `scripts/ship-image.sh`, `scripts/deploy.sh`), so every
# release installs what Debian ships that day. A build without it reuses the layer (decision CI16).
FROM base AS os
ARG PACKAGES_AS_OF=
# hadolint ignore=DL3008
RUN echo "system packages as of ${PACKAGES_AS_OF:-an earlier build}" \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates \
      chromium \
      ffmpeg \
      fonts-liberation \
      fonts-noto-cjk \
      fonts-noto-color-emoji \
      fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*
ENV CHROMIUM_PATH=/usr/bin/chromium

# Only the files that decide what gets downloaded, so a change to the source keeps this layer. The
# lockfile names eve's type-only patch by its hash, so the patch comes in before the fetch, here and
# in the `check` stage, and every install in the image installs eve patched (registry batch 7b,
# decision PRG230; `tests/registry/eve-patch-installed.test.ts`).
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm fetch --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm install --frozen-lockfile --offline
# These values are made up, because importing the app reads them and building it uses none of
# them. What a server really runs on comes from its environment when it starts. The origin is the
# exception: rewrites are decided here, so the web app is built knowing where the agent is.
# `next build`'s type check needs more than Node's default heap: at about 2 GB it ran out of memory
# on the first real build of this image (a 6 CPU, 10 GiB Linux VM, 2026-11-08). `eve build` has since
# reached 7.5 GB resident (an 8 GB Linux VM, 2026-11-14, decision HS2), so the build host needs 8 GB
# with swap, or more; what runs afterwards keeps the limits compose.yaml gives it. Round two's type
# check needs more than 4 GB of heap (5.4 GB resident, decision R2X11). The business apps' tree
# took `eve build` past 6 GB of heap (v0.29.2, decision BZ1), and the registry release beside
# v0.33.20 past 8 GB (8,499 MB live at its peak, PRG315), so the build takes 10 GB, the same as
# `buildHeap` in scripts/lib/scratch-tree.ts, which a local bot's own build uses.
# `.next/cache` is a BuildKit cache kept between builds on the build host (decision BLD3): it holds
# `next build`'s type check's own `.tsbuildinfo` (tsconfig.json's `incremental`), which records each
# file by a hash of its text, so the next build checks what changed and what depends on it and still
# fails on any type error; a build with no cache checks everything, as before. Its fetch cache is
# emptied first, so no page is ever built from an earlier build's answers. Nothing in the image
# changes: the cache is never part of a layer, and the step after this one removes the folder.
RUN --mount=type=cache,id=agent-next-cache,target=/app/.next/cache,sharing=locked \
    rm -rf .next/cache/fetch-cache \
    && export NODE_OPTIONS=--max-old-space-size=10240 \
      DATABASE_URL=postgresql://build:build@127.0.0.1:9/build \
      BETTER_AUTH_URL=https://build.invalid \
      BETTER_AUTH_SECRET=not-a-secret-only-for-importing-at-build \
      SECRET_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= \
      EVE_NEXT_PRODUCTION_ORIGIN=http://agent:3100 \
    && pnpm exec eve build \
    && pnpm exec next build
# What runs in production and no more. `pnpm ctl` reads its sources, so those stay.
RUN CI=1 pnpm prune --prod --ignore-scripts \
    && rm -rf .next/cache .eve tests evals docs .github compose.yaml compose.dev.yaml Dockerfile \
      .env.production.example \
    && find . \( -path ./node_modules -o -path ./.output -o -path ./.next \) -prune -o \
      \( -name '*.test.ts' -o -name '*.test.tsx' -o -type d \( -name tests -o -name _tests \) \) \
      -prune -exec rm -rf {} +

# `docker build --target check .` then `docker run ... agent:check pnpm check`. Not shipped, and
# nothing in compose runs it. It runs as `node`, as production does, so a test that starts Chromium
# starts it with its sandbox on.
#
# Python for the suites that run the code machine's scripts on this host (the data skill's library,
# datakit and the made-video builders), and uv with the machine's pinned Pillow in its cache for the
# images skill's batch script. Here only, never in `os`, which ships. Without them those suites
# skip loudly and fail under CI (`tests/helpers/python.ts`; cold audit c1 scripts-db-tests-7, 161).
FROM os AS check
# hadolint ignore=DL3008
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pil \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.13.5 /uv /usr/local/bin/uv
RUN chown node:node /app
USER node
# The pin is the machine's own (`deploy/sandbox-image/requirements.in`), fetched once here so the
# suite runs it with `uv run --offline`.
RUN --mount=type=bind,source=deploy/sandbox-image/requirements.in,target=/tmp/requirements.in \
    uv run --no-project --with "$(grep -E '^pillow==' /tmp/requirements.in)" \
      python -B -c "import PIL"
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node patches ./patches
RUN pnpm fetch --frozen-lockfile
COPY --chown=node:node . .
RUN pnpm install --frozen-lockfile --offline
ENV CI=true
CMD ["pnpm", "check"]

FROM os AS runtime
COPY --from=build --chown=node:node /app /app
ENV NODE_ENV=production
USER node
EXPOSE 3000 3100
CMD ["node", ".output/server/index.mjs"]
