# The rehearsal's stand-in for the code machine's image (decision HS3): only what the runner's
# boundary probe asks of a machine (HX31), on Debian trixie slim pinned by digest. The real image
# (deploy/sandbox-image, about 2 GB with the data stack) is built and pinned on a runner of its own,
# and a runner never pulls one, so ultra-host's runner builds this instead: the image's own user
# (uid 1000, never root), bash, and a workspace and home that user can write.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2
RUN useradd --uid 1000 --create-home --home-dir /home/sandbox --shell /bin/bash sandbox \
    && mkdir /workspace \
    && chown 1000:1000 /workspace
USER 1000
WORKDIR /workspace
