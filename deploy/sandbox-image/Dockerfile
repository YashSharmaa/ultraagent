# The code machine's image (decisions HX11 and HX50 to HX58).
#
# Build it with ./build.sh: it assembles the context (this folder plus the code
# agent's skills), passes every pin from image.json, builds with the timestamps
# fixed, runs the self-check as the machine will run (no network, read-only
# root, not root), and gates the SBOM, the licences and the size. The argument
# defaults below are image.json's, and tools/spec.ts fails a test when they part.
#
# Nothing in the image reaches a network at run time: the machine has none.

ARG BASE=docker.io/library/debian:trixie-20261104-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

# ---------------------------------------------------------------------------
# Debian from one dated snapshot, so the same build gets the same packages.
FROM ${BASE} AS base
ARG DEBIAN_SNAPSHOT=20261110T000000Z
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8
RUN set -eux; \
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/*; \
    for archive in debian debian-security; do \
      if [ "$archive" = debian ]; then suites='trixie trixie-updates'; else suites='trixie-security'; fi; \
      printf 'Types: deb\nURIs: http://snapshot.debian.org/archive/%s/%s\nSuites: %s\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n\n' \
        "$archive" "$DEBIAN_SNAPSHOT" "$suites" >> /etc/apt/sources.list.d/snapshot.sources; \
    done; \
    printf '%s\n' 'Acquire::Check-Valid-Until "false";' 'Acquire::Retries "8";' \
      'APT::Install-Recommends "false";' 'APT::Install-Suggests "false";' \
      > /etc/apt/apt.conf.d/50snapshot

# ---------------------------------------------------------------------------
# The Python stack: hashed wheels only, never a source build, and no pip left
# in the venv (no installs at run time, SB5).
FROM base AS python-build
# setuptools' .pth hook imports _distutils_hack at every interpreter start, and
# would write a .pyc stamped with the build's time; compileall -f then rewrites
# every .pyc as an unchecked hash, so two builds write the same bytes (HX50).
ENV PYTHONDONTWRITEBYTECODE=1
RUN set -eux; \
    apt-get update; \
    apt-get install -y python3.13 python3-pip ca-certificates; \
    rm -rf /var/lib/apt/lists/*
COPY requirements.lock /tmp/requirements.lock
RUN set -eux; \
    python3.13 -m venv --without-pip /opt/sandbox/venv; \
    python3.13 -m pip --python /opt/sandbox/venv/bin/python install \
      --no-cache-dir --disable-pip-version-check --no-compile \
      --require-hashes --only-binary=:all: --no-deps \
      -r /tmp/requirements.lock; \
    python3.13 -m pip --python /opt/sandbox/venv/bin/python check; \
    find /opt/sandbox/venv -name '__pycache__' -type d -prune -exec rm -rf {} +; \
    PYTHONHASHSEED=0 /opt/sandbox/venv/bin/python -m compileall -f -q -j 0 \
      --invalidation-mode unchecked-hash /opt/sandbox/venv/lib

# ---------------------------------------------------------------------------
# FFmpeg: the FFmpeg-Builds LGPL build (no --enable-gpl, no --enable-nonfree, and
# none of the libraries its own scripts keep out of LGPL builds, libzvbi among them: HX212),
# pinned by file and sha256 per architecture. Dated release assets rotate away
# (HX58, HX211): FFMPEG_BASE may name a mirror of the same files, and build.sh
# puts our own copy in the context's ffmpeg/ when SANDBOX_FFMPEG_MIRROR is a
# folder; that copy is used before any download, under the same sha256 check.
FROM base AS ffmpeg
ARG TARGETARCH
ARG FFMPEG_BASE=https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45
ARG FFMPEG_AMD64_FILE=ffmpeg-n9.1-7-gb19b76de55-linux64-lgpl-shared-9.1.tar.xz
ARG FFMPEG_AMD64_SHA256=aa4a7da5ba80ffa819dd4eed785a40a5b3e28b513d72e48670208ec8f2afbbfc
ARG FFMPEG_ARM64_FILE=ffmpeg-n9.1-7-gb19b76de55-linuxarm64-lgpl-shared-9.1.tar.xz
ARG FFMPEG_ARM64_SHA256=db3966c106193787308e1fcbdd3d5357f837c1fc51c3d48c2275fcc912ea9f59
COPY ffmpeg/ /tmp/ffmpeg-copy/
RUN set -eux; \
    apt-get update; \
    apt-get install -y curl ca-certificates xz-utils; \
    rm -rf /var/lib/apt/lists/*; \
    case "$TARGETARCH" in \
      amd64) file="$FFMPEG_AMD64_FILE"; sum="$FFMPEG_AMD64_SHA256" ;; \
      arm64) file="$FFMPEG_ARM64_FILE"; sum="$FFMPEG_ARM64_SHA256" ;; \
      *) echo "no FFmpeg pin for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    if [ -f "/tmp/ffmpeg-copy/$file" ]; then \
      mv "/tmp/ffmpeg-copy/$file" /tmp/ffmpeg.tar.xz; \
    else \
      curl -fsSL --retry 5 -o /tmp/ffmpeg.tar.xz "$FFMPEG_BASE/$file"; \
    fi; \
    echo "$sum  /tmp/ffmpeg.tar.xz" | sha256sum -c -; \
    mkdir -p /opt/ffmpeg; \
    tar -xJf /tmp/ffmpeg.tar.xz -C /opt/ffmpeg --strip-components=1 --no-same-owner; \
    rm -rf /tmp/ffmpeg.tar.xz /tmp/ffmpeg-copy /opt/ffmpeg/include /opt/ffmpeg/lib/pkgconfig \
      /opt/ffmpeg/doc /opt/ffmpeg/man /opt/ffmpeg/bin/ffplay; \
    find /opt/ffmpeg/lib -maxdepth 1 -type l -name '*.so' -delete

# ---------------------------------------------------------------------------
# The npm set for the Office skills, from its lockfile, with no install scripts.
FROM base AS node-build
RUN set -eux; \
    apt-get update; \
    apt-get install -y nodejs npm ca-certificates; \
    rm -rf /var/lib/apt/lists/*
COPY node/package.json node/package-lock.json /opt/sandbox/node/
RUN set -eux; \
    cd /opt/sandbox/node; \
    npm ci --ignore-scripts --omit=dev --no-audit --no-fund --cache /tmp/npm-cache; \
    rm -rf /tmp/npm-cache

# ---------------------------------------------------------------------------
# The machine itself.
FROM base AS runtime
ARG SOURCE_DATE_EPOCH=1794268800
COPY apt-packages.txt /tmp/apt-packages.txt
# One step, so nothing it touches is copied into a later layer: the packages;
# font folders dated to SOURCE_DATE_EPOCH before fontconfig's cache records
# them (the build clamps every later date to it, and a cache whose folder dates
# differ is rebuilt on every run); the machine's user, uid 1000 as
# core/ports/compute.ts's machineUser says, owning its workspace and home; the
# empty mount points.
RUN set -eux; \
    apt-get update; \
    grep -v -e '^#' -e '^[[:space:]]*$' /tmp/apt-packages.txt | xargs apt-get install -y; \
    find /usr/share/fonts -type d -exec touch -h -d "@${SOURCE_DATE_EPOCH}" {} +; \
    fc-cache -fs; \
    printf '%s\n' 'sandbox:x:1000:1000:code machine:/home/sandbox:/bin/bash' >> /etc/passwd; \
    printf '%s\n' 'sandbox:x:1000:' >> /etc/group; \
    printf '%s\n' 'sandbox:!:::::::' >> /etc/shadow; \
    printf '%s\n' 'sandbox:!::' >> /etc/gshadow; \
    mkdir -p /workspace /opt/sandbox/bundles /home/sandbox/.agents; \
    chown 1000:1000 /workspace /home/sandbox; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/* /var/log/* /var/cache/ldconfig/aux-cache \
      /var/lib/dpkg/*-old /var/cache/debconf/*-old /tmp/apt-packages.txt
COPY --from=python-build /opt/sandbox/venv /opt/sandbox/venv
COPY --from=ffmpeg /opt/ffmpeg /opt/ffmpeg
COPY --from=node-build /opt/sandbox/node /opt/sandbox/node
COPY rootfs/ /
COPY python/ /opt/sandbox/python/
COPY office/ /opt/sandbox/office/
# The machine's user owns its skills, so a machine's own copy of the template's skills goes over
# them (HX184).
COPY --chown=1000:1000 skills/ /home/sandbox/.agents/skills/
RUN set -eux; \
    chown 1000:1000 /home/sandbox/.agents; \
    echo /opt/sandbox/python > /opt/sandbox/venv/lib/python3.13/site-packages/sandbox-tools.pth; \
    PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1 /opt/sandbox/venv/bin/python -m compileall -f -q \
      --invalidation-mode unchecked-hash /opt/sandbox/python /opt/sandbox/office; \
    /opt/sandbox/venv/bin/python -m sandbox_tools.fontcache /opt/sandbox/mplcache; \
    /opt/sandbox/venv/bin/python -m sandbox_tools.sbom \
      --sbom /opt/sandbox/sbom.cdx.json --manifest /opt/sandbox/image-manifest.json \
      --source-date-epoch "${SOURCE_DATE_EPOCH}"; \
    rm -rf /var/log/* /var/cache/ldconfig/aux-cache /root/.cache

ENV HOME=/home/sandbox \
    PATH=/opt/sandbox/bin:/opt/sandbox/venv/bin:/opt/ffmpeg/bin:/usr/local/bin:/usr/bin:/bin \
    NODE_PATH=/opt/sandbox/node/node_modules \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    XDG_CACHE_HOME=/tmp/.cache \
    XDG_CONFIG_HOME=/tmp/.config \
    XDG_DATA_HOME=/tmp/.local/share \
    MPLCONFIGDIR=/tmp/.config/matplotlib \
    MPLBACKEND=Agg \
    MATPLOTLIBRC=/opt/sandbox/matplotlibrc \
    TESSDATA_PREFIX=/usr/share/tesseract-ocr/5/tessdata \
    U2NET_HOME=/opt/sandbox/bundles/models \
    SANDBOX_IMAGE=1
USER 1000:1000
WORKDIR /workspace
CMD ["/opt/sandbox/bin/sandbox-keepalive"]
