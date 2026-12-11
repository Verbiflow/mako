# Mako's host as a Linux machine runs it: Node 24 with V8 pointer
# compression, as the Mac runs it inside Electron, the host's production
# install from the checkout's lockfile, no Electron, and the tools the host
# itself starts. Built only from the directory scripts/linux-host/prepare.mjs
# writes, never the checkout.
#
# `--build-arg DRIVER=driver-prebuilt` takes the computer-use driver from the context's `driver-prebuilt/` (its `bin/`
# and `doc/`, what the driver stage leaves in /out) rather than building it, which is most of the build:
# `test-host-linux.mjs --driver` keeps one built from the same pin, patch and Dockerfile.
ARG DRIVER=driver-build

FROM debian:bookworm-slim AS node
# Node publishes its pointer-compressed build from its unofficial-builds
# farm. Every native module the host loads is Node-API, which does not depend
# on V8's pointer size; each isolate's heap is capped at 4 GB. Its arm64 build
# (from 24.23.0) needs glibc 2.38, past this image's Debian 12, so on arm64 the
# image runs Node's own build; a machine set up over SSH runs the same builds,
# and the arm64 pointer-compressed one where its glibc runs it (MACHINE_NODE in
# packages/host/src/usage/machine-setup.ts, whose builds and sums these are).
ARG NODE_VERSION=24.23.0
ARG NODE_SHA256_X64=ba2a27957230a421e4b7fa54a9622940802fe8a994093f49abf90a90aa9e9bb1
ARG NODE_SHA256_ARM64=bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd
# git for Threads' repositories and worktrees; ps and lsof for the process
# table and ports; curl for the harnesses' own installers.
RUN set -e; case "$(dpkg --print-architecture)" in \
      amd64) url="https://unofficial-builds.nodejs.org/download/release/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64-pointer-compression.tar.gz" sum="$NODE_SHA256_X64" ;; \
      arm64) url="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.gz" sum="$NODE_SHA256_ARM64" ;; \
      *) echo "Mako's Linux host image is x64 or arm64" >&2; exit 1 ;; \
    esac \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git lsof procps \
    && rm -rf /var/lib/apt/lists/* \
    && curl --retry 5 --retry-max-time 180 --connect-timeout 20 --max-time 120 -fsSLo /tmp/node.tar.gz "$url" \
    && echo "${sum}  /tmp/node.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 --no-same-owner --exclude=CHANGELOG.md --exclude=README.md --exclude=LICENSE --exclude=include --exclude=share \
    && rm /tmp/node.tar.gz \
    && if [ "$(dpkg --print-architecture)" = amd64 ]; then node -e 'if (!process.config.variables.v8_enable_pointer_compression) throw new Error("this Node lacks pointer compression")'; fi

# Mako's video helper (native/video-linux): an X display or window captured when it
# changes and encoded with OpenH264, for computer use on a machine with a display.
# Debian's OpenH264, libyuv and libjpeg-turbo are BSD-style; nothing here is GPL.
FROM node AS video
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev pkg-config \
      libx11-dev libxext-dev libxdamage-dev libxfixes-dev libxcomposite-dev libopenh264-dev libyuv-dev libturbojpeg0-dev \
    && rm -rf /var/lib/apt/lists/*
COPY video/ /build/
RUN gcc -O2 -Wall -Werror -o /build/mako-video /build/mako-video.c /build/composite.c /build/scale.c -I/build \
      $(pkg-config --cflags --libs x11 xext xdamage xfixes xcomposite openh264 libturbojpeg) -lyuv -lm

# Mako's computer-use driver for Linux: Cua's driver at the commit vendor/cua-driver pins, with Mako's reviewed patch,
# built as scripts/package-control-driver-linux.mjs builds its release, on the same Debian. The host starts it only on
# a desktop (`linuxDesktop()`): a cloud machine whose Thread asked for one, whose agent starts its display.
# Cua is MIT; every crate it links has its notices beside it, written from the same lockfile. Cargo's sources and its
# build are dropped by the step that made them, never kept in cache mounts, which hold them on the builder's disk until
# the build ends: on a CI runner with the cloud's image build, the harnesses' install after them ran out of disk (53 MB
# left; Cursor's failed four times), and with them dropped it kept 752 MB at its lowest (2026-12-04).
FROM rust:1.93.1-bookworm AS driver-build
RUN apt-get update && apt-get install -y --no-install-recommends clang pkg-config libdbus-1-dev libxkbcommon-dev libx11-dev \
      libxi-dev libxtst-dev libxext-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY driver/ /mako/
RUN set -e \
    && base=$(node -p 'require("/mako/vendor/cua-driver/release.json").base') \
    && version=$(node -p 'require("/mako/vendor/cua-driver/release.json").version') \
    && git init -q /cua && git -C /cua fetch -q --depth=1 https://github.com/trycua/cua.git "$base" \
    && git -C /cua checkout -q --detach FETCH_HEAD && git -C /cua apply /mako/vendor/cua-driver/release.patch \
    && cd /cua/libs/cua-driver/rust \
    && CARGO_TARGET_DIR=/target cargo build --release --locked -p cua-driver --features portal-input \
    && install -D -m 755 /target/release/cua-driver /out/bin/cua-driver && strip /out/bin/cua-driver \
    && test "$(/out/bin/cua-driver --version)" = "cua-driver $version" \
    && ! grep -a -q -E 'gdigrab|x11grab|libx264|ffprobe' /out/bin/cua-driver \
    && install -D -m 644 /cua/LICENSE.md /out/doc/LICENSE-Cua.md \
    && node /mako/scripts/driver-third-party-notices.mjs /cua /out/doc/THIRD-PARTY-NOTICES-cua-driver.txt \
         --target="$(uname -m)-unknown-linux-gnu" --features=cua-driver/portal-input \
    && rm -rf /cua /target /usr/local/cargo/registry

# The driver a build before made from the same inputs, in place of the stage above (`DRIVER`).
FROM scratch AS driver-prebuilt
COPY driver-prebuilt/ /out/

FROM ${DRIVER} AS driver

# The host's production install, built once: the host below runs it as it is,
# and a device's copy carries only what its harnesses need (keep-harnesses.mjs).
FROM node AS install
WORKDIR /opt/mako
COPY app/ ./
# The install keeps only what runs (scripts/linux-host/prune-install.mjs): no type declarations, source maps or
# TypeScript sources. npm's compile cache, which it keeps in /tmp, isn't the image's either. `.mako-node` names the
# Node it runs on, which a machine's launcher starts it with (packages/host/src/base/linux-host-layout.ts).
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace @mako/host --no-audit --no-fund \
    && node scripts/linux-host/prune-install.mjs /opt/mako && rm -rf /tmp/node-compile-cache \
    && node -p process.versions.node >/opt/mako/.mako-node \
    && if node -e 'require.resolve("electron")' 2>/dev/null; then echo "electron resolves in the host's install" >&2; exit 1; fi

FROM node AS system
# Chromium, the machine's own browser, which the host starts when an agent
# first connects to it, headless, or headed on the machine's desktop where it
# has one; and fonts for the pages it renders. Bubblewrap, which Codex's
# sandbox runs each command of its sandboxed access levels under: without
# `bwrap` on PATH Codex warns on every Thread and falls back to a copy of its
# own. Both sandboxes need user namespaces, and bubblewrap mounts in its own: a
# VM gives them, Docker's default seccomp and AppArmor profiles refuse them, so
# the device's container runs with profiles of its own that allow only those
# (the device stage below, docs/linux-device.md), or Codex's sandboxed commands fail.
# poppler-utils: a PDF a run keeps gets its first page as a preview (`media/artifact-files.ts`).
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji bubblewrap poppler-utils \
      libopenh264-7 libyuv0 libturbojpeg0 libx11-6 libxext6 libxdamage1 libxfixes3 libxcomposite1 libxi6 libxkbcommon0 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 node && useradd --uid 1000 --gid node --shell /bin/bash --create-home node \
    && ln -s /opt/mako/node_modules/@mako/host/dist/mako-host.js /usr/local/bin/mako-host
# The video helper, on PATH, where the host finds it: live video of the
# machine's display or windows, and recordings. No FFmpeg is installed.
COPY --from=video /build/mako-video /usr/local/bin/mako-video
# The computer-use driver, on PATH, where the host finds it, with its licence and notices. Idle until a desktop.
COPY --from=driver /out/bin/cua-driver /usr/local/bin/cua-driver
COPY --from=driver /out/doc/ /usr/local/share/doc/cua-driver/
RUN cua-driver --version >/dev/null && ! ldd /usr/local/bin/cua-driver | grep -q "not found"
# Harnesses install into the user's home, as on a person's machine.
ENV NPM_CONFIG_PREFIX=/home/node/.local PATH=/home/node/.local/bin:$PATH
# A cloud machine runs exactly the version Mako tested and installed: each
# harness's own updater stays off where its vendor has a switch (Claude
# Code's DISABLE_AUTOUPDATER, OpenCode's OPENCODE_DISABLE_AUTOUPDATE,
# Grok's GROK_DISABLE_AUTOUPDATER, which Mako's Grok launches set anyway).
# Codex's app-server and Cursor's SDK don't update themselves; Devin's switch
# is in its config, set below. Antigravity's CLI updates itself in place and
# has no switch Mako knows of, so a machine's copy can move past the tested
# build. A person's own Mac keeps its vendors' updates.
ENV DISABLE_AUTOUPDATER=1 OPENCODE_DISABLE_AUTOUPDATE=1 GROK_DISABLE_AUTOUPDATER=1
# Mako's own copies of the harnesses (docs/pinned-harness-builds.md), which
# install-harnesses.mjs downloads here: every host this image runs reads them,
# whatever data root it's given.
ENV MAKO_HARNESS_BUILDS=/home/node/.mako/harness-builds
WORKDIR /home/node
ENTRYPOINT ["mako-host"]

# Mako's host as a Linux machine runs it, with every harness's payload the
# install carries. Root owns the host's code; the machine's user, who runs the
# host and its agents, can't change it.
FROM system AS host
COPY --from=install /opt/mako /opt/mako
RUN chmod 755 /opt/mako/packages/host/dist/mako-host.js && mako-host --help >/dev/null
USER node

# The host above with every harness it can install, installed by the host as
# Settings installs them (scripts/linux-host/install-harnesses.mjs): Mako's own
# copies of the release's pinned builds, in ~/.mako/harness-builds, which is
# what a cloud machine runs (docs/pinned-harness-builds.md). npm's download cache, as large as what it installs,
# stays out of the image, as do the builds for other machines a harness's
# npm package downloads and never runs, and what the installs leave in /tmp
# (install-harnesses.mjs). Only the two scripts the install runs are copied
# first, so a change to the proof doesn't install the harnesses again.
FROM host AS harnesses
COPY proof/host-process.mjs proof/install-harnesses.mjs /opt/mako/install/
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 node /opt/mako/install/install-harnesses.mjs /home/node/harnesses.json
# Devin's CLI reads its updater's switch from its config, not its environment:
# without `auto_update: false`, a machine's first `devin acp` replaced the
# tested 3000.10.23 with the newest build within 40 s (2026-10-20). What its
# setup wrote there stays.
RUN node -e 'const fs = require("node:fs"); const file = "/home/node/.config/devin/config.json"; const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}; fs.mkdirSync("/home/node/.config/devin", { recursive: true }); fs.writeFileSync(file, JSON.stringify({ ...config, auto_update: false }, null, 2) + "\n")'

# Mako on a machine of the person's own, as a device of their account
# (docs/linux-device.md): the host above with the harnesses it's given,
# OpenCode unless HARNESSES names others (`none` for none), installed the same
# way, and no other harness's payload. It joins
# with a code its log shows (`mako-host join`), then runs as that device. Its
# data, its sign-in and the key that seals it (a 0600 file, as there's no
# keychain here) are on the volume at /data, so a new container of the image
# is the same device; arguments go to `mako-host join` (`--name <name>`).
# The install with only the payloads of the harnesses it's given: Claude
# Code's build, which the Agent SDK carries, only with `claude` among them
# (scripts/linux-host/keep-harnesses.mjs). Settings installs it later.
FROM install AS device-install
ARG HARNESSES=opencode
RUN node scripts/linux-host/keep-harnesses.mjs /opt/mako ${HARNESSES}

# The host's build as the rolling host-linux release publishes it (scripts/linux-host/release.mjs): the device's install,
# which a machine following the release unpacks beside the build it runs. `--output type=local` writes it out.
FROM scratch AS release
COPY --from=device-install /opt/mako /

FROM system AS device
ARG HARNESSES=opencode
COPY --from=device-install /opt/mako /opt/mako
# The container's seccomp and AppArmor profiles (runtime/host/device-seccomp.json, device.apparmor): Docker's own
# defaults, plus the user namespaces and mounts Codex's sandbox and Chromium's make. The lines that start it read them
# from here (`containerCommand`, `CONTAINER_APPARMOR_COMMAND`), so they're always the ones this image needs.
COPY device/ /usr/local/share/mako/
RUN chmod 755 /opt/mako/packages/host/dist/mako-host.js && mako-host --help >/dev/null
USER node
COPY proof/host-process.mjs proof/install-harnesses.mjs /opt/mako/install/
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 node /opt/mako/install/install-harnesses.mjs /home/node/harnesses.json ${HARNESSES}
USER root
RUN install -d -o node -g node -m 700 /data
USER node
# The image's host is read-only. It follows the rolling host-linux release: a newer build is downloaded into the
# volume, and the launcher runs the newest of it and the image's own, moving to a new one once no turn runs
# (docs/linux-device.md, "How it stays current"). MAKO_HOST_UPDATES=ask or off changes that.
ENV MAKO_PROD=1 MAKO_DATA_ROOT=/data MAKO_HOST_ROOT=/data/mako-host MAKO_HOST_IMAGE_BUILD=/opt/mako MAKO_HOST_FOLLOWS=release
VOLUME /data
ENTRYPOINT ["/bin/sh", "-c", "mako-host join \"$@\" && exec mako-host launch", "mako-device"]

# The proof of item 1.1: those harnesses started by the host, and measured.
FROM harnesses AS proof
COPY proof/ /opt/mako/proof/
ENTRYPOINT ["node", "/opt/mako/proof/prove.mjs"]
CMD ["/evidence"]
