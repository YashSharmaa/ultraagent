#!/usr/bin/env bash
# Fetches the planned `video` bundle into a folder for the proof run (B6, decision MMV4): Node 22
# (HyperFrames needs 22 or later; the image's own Node is 20), hyperframes 0.9.56 installed with
# --ignore-scripts and its lockfile, and a pinned headless shell. Chrome for Testing has no
# linux-arm64 build, so on arm64 it is Playwright 1.61.1's build of Google's headless shell, as
# HyperFrames' own render image does. Playwright's FFmpeg download is deleted: ours encodes.
# The network is used here, never in the machine.  Usage: fetch-bundle.sh <out folder>
set -euo pipefail
out="$(cd "${1:?out folder}" && pwd)"
podman run --rm -v "$out:/out" --entrypoint sh \
  -e DO_NOT_TRACK=1 -e HYPERFRAMES_NO_TELEMETRY=1 -e npm_config_update_notifier=false \
  -e npm_config_fund=false -e npm_config_audit=false \
  docker.io/library/node:22.21.1-bookworm-slim -c '
    set -e
    mkdir -p /out/bin && cp /usr/local/bin/node /out/bin/node && cd /out
    npm init -y >/dev/null
    npm install --ignore-scripts --omit=dev "hyperframes@0.9.56" >/dev/null 2>&1
    PLAYWRIGHT_BROWSERS_PATH=/out/browsers npx --yes playwright-core@1.61.1 install chromium-headless-shell >/out/playwright.log 2>&1 || true
    rm -rf /out/browsers/ffmpeg-*
    find /out/browsers \( -name headless_shell -o -name chrome-headless-shell \) -type f | head -1 \
      | sed "s#^/out#/opt/sandbox/bundles/video#" > /out/shell-path
    test -s /out/shell-path'
