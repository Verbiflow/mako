# One self-hosted runner slot: Ubuntu 24.04 as GitHub's ubuntu-24.04 image is, with what Mako's jobs call that a bare
# Ubuntu lacks (Xvfb, Electron's libraries, a compiler, fonts). Each slot runs in a container of its own so its ports,
# processes and files are its own (`host.sh` starts them). Node comes from `actions/setup-node`, as on GitHub's runners.
FROM ubuntu:24.04
ARG RUNNER_VERSION=2.338.2
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 ImageOS=ubuntu24 RUNNER_TOOL_CACHE=/opt/hostedtoolcache AGENT_TOOLSDIRECTORY=/opt/hostedtoolcache
RUN apt-get update -q && apt-get install -yq --no-install-recommends \
      ca-certificates curl git git-lfs jq sudo unzip zip zstd xz-utils tar gzip file procps psmisc lsof iproute2 netcat-openbsd \
      build-essential pkg-config python3 python3-pip python-is-python3 \
      xvfb xauth x11-utils dbus dbus-x11 at-spi2-core \
      libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libgbm1 libgtk-3-0t64 libasound2t64 libxss1 \
      libxshmfence1 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libxtst6 libpango-1.0-0 libcairo2 libsecret-1-0 \
      libnotify4 libgl1 libegl1 libvulkan1 mesa-vulkan-drivers \
      fonts-liberation fonts-dejavu-core fonts-noto-core fonts-noto-color-emoji fontconfig \
      ffmpeg gh openssh-client \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash runner && echo "runner ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/runner \
    && mkdir -p /opt/hostedtoolcache /actions-runner && chown runner:runner /opt/hostedtoolcache /actions-runner
USER runner
WORKDIR /actions-runner
RUN curl -fsSL "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz" | tar xz \
    && sudo ./bin/installdependencies.sh && sudo rm -rf /var/lib/apt/lists/*
COPY --chown=runner:runner slot.sh job-started.sh /actions-runner/
ENTRYPOINT ["/actions-runner/slot.sh"]
