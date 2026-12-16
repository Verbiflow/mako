#!/bin/sh
# Mako's host on a Linux machine of your own, from the rolling host-linux release (docs/linux-device.md, "Join with a
# code"). As your own user, never root:
#
#   curl -fsSL https://github.com/Verbiflow/mako/releases/download/host-linux/install.sh | sh
#
# It lays the host out in ~/.mako-host (or MAKO_HOST_ROOT), as the host's updater keeps it: the build for this
# machine and the Node it runs on, each checked by its sha256, and ~/.local/bin/mako-host, which runs the host through
# its launcher. The host then follows the release by itself, moving to a new build once no turn runs. Running this
# again installs the release's build now. release.mjs fills in the values between @ signs as it publishes.
set -eu
M="${MAKO_HOST_ROOT:-$HOME/.mako-host}"
BASE="@BASE@"
say() { printf '%s\n' "$*"; }
die() { printf 'mako install: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" != 0 ] || die "run this as the user the host runs as, not root"
[ "$(uname -s)" = Linux ] || die "this is Mako's host for Linux"
case "$(uname -m)" in
  x86_64 | amd64) arch=x64; asset="@X64_ASSET@"; sum="@X64_SHA256@"; node_url="@NODE_X64_URL@"; node_sum="@NODE_X64_SHA256@" ;;
  aarch64 | arm64) arch=arm64; asset="@ARM64_ASSET@"; sum="@ARM64_SHA256@"; node_url="@NODE_ARM64_URL@"; node_sum="@NODE_ARM64_SHA256@" ;;
  *) die "Mako's host runs on Linux x64 and arm64; this is $(uname -m)" ;;
esac
[ -n "$asset" ] || die "this release has no build for Linux $arch"
glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | sed 's/^glibc //' || true)
[ -n "$glibc" ] || die "Mako's host needs a glibc Linux such as Ubuntu, Debian or Fedora"
at_least() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n 1)" = "$2" ]; }
at_least "$glibc" 2.28 || die "Mako's host needs glibc 2.28 or later; this has $glibc"
# arm64 runs Node's pointer-compressed build where its glibc runs it, as machine setup does.
if [ "$arch" = arm64 ] && at_least "$glibc" "@NODE_ARM64PC_GLIBC@"; then node_url="@NODE_ARM64PC_URL@"; node_sum="@NODE_ARM64PC_SHA256@"; fi
command -v curl >/dev/null 2>&1 || die "curl is needed"
if command -v sha256sum >/dev/null 2>&1; then check() { printf '%s  %s\n' "$2" "$1" | sha256sum -c - >/dev/null; }
else check() { [ "$(shasum -a 256 "$1" | cut -d' ' -f1)" = "$2" ]; }; fi
fetch() {
  curl --retry 5 --connect-timeout 20 -fsSLo "$2.part" "$1" || die "couldn't download $1"
  check "$2.part" "$3" || { rm -f "$2.part"; die "$1 didn't match its sha256"; }
  mv "$2.part" "$2"
}

mkdir -p "$M/downloads" "$M/builds" "$M/node"
version="@NODE_VERSION@"
if [ ! -x "$M/node/v$version/bin/node" ]; then
  say "Downloading Node $version"
  fetch "$node_url" "$M/downloads/node.tar.gz" "$node_sum"
  rm -rf "$M/node/v$version.part"; mkdir -p "$M/node/v$version.part"
  tar -xzf "$M/downloads/node.tar.gz" -C "$M/node/v$version.part" --strip-components=1 --no-same-owner
  "$M/node/v$version.part/bin/node" -e 'process.exit(0)' || die "Node $version doesn't run here"
  mv "$M/node/v$version.part" "$M/node/v$version"; rm -f "$M/downloads/node.tar.gz"
fi
build="$M/builds/$(basename "$asset" .tar.gz | sed "s/^mako-host-linux-$arch-//")"
if [ ! -f "$build/.installed" ]; then
  say "Downloading Mako's host @VERSION@ for Linux $arch"
  fetch "$BASE$asset" "$M/downloads/host.tar.gz" "$sum"
  rm -rf "$build.part"; mkdir -p "$build.part"
  tar -xzf "$M/downloads/host.tar.gz" -C "$build.part" --no-same-owner
  touch "$build.part/.installed"
  rm -rf "$build"; mv "$build.part" "$build"; rm -f "$M/downloads/host.tar.gz"
fi
printf 'release\n' >"$M/follows"
# A host already running here moves to this build once no turn runs, as its own updater would have; with none running,
# it's the build the host starts on.
if [ -L "$M/current" ] && [ "$(cd "$M/current" && pwd -P)" != "$(cd "$build" && pwd -P)" ]; then
  ln -sfn "$build" "$M/staged"
  # Ask through the new build. An older CLI also reported a failed health check as an absent host.
  asked=0
  answer=$(MAKO_PROD=1 MAKO_HOST_ROOT="$M" "$M/node/v$version/bin/node" "$build/packages/host/dist/mako-host.js" update --json 2>/dev/null) || asked=$?
  case "$asked:$answer" in
    2:*) ln -sfn "$build" "$M/current"; rm -f "$M/staged" ;;
    0:*'"kind":"installing"'* | 0:*'"kind":"downloading"'* | 0:*'"kind":"checking"'*) say "The running host moves to it once no turn runs." ;;
    *) die "The host didn't confirm the update. Check mako-host status before trying again." ;;
  esac
else
  ln -sfn "$build" "$M/current"
fi
mkdir -p "$M/bin" "$HOME/.local/bin"
cat >"$M/bin/mako-host" <<WRAPPER
#!/bin/sh
# Mako's host, from the host-linux release: an installed host, its harnesses in ~/.local as Settings installs them.
# With no command it runs the host through its launcher, which starts it again on a new build once no turn runs.
export MAKO_PROD=1 NPM_CONFIG_PREFIX="\$HOME/.local" MAKO_HOST_ROOT="$M"
node="$M/node/v\$(cat "$M/current/.mako-node" 2>/dev/null)/bin/node"
[ -x "\$node" ] || node=\$(ls -d "$M"/node/v*/bin/node 2>/dev/null | tail -n 1)
export PATH="\$HOME/.local/bin:\$(dirname "\$node"):\$PATH"
[ \$# -eq 0 ] && set -- launch
exec "\$node" "$M/current/packages/host/dist/mako-host.js" "\$@"
WRAPPER
chmod 755 "$M/bin/mako-host"
ln -sfn "$M/bin/mako-host" "$HOME/.local/bin/mako-host"
say "Mako's host @VERSION@ is in $M, and ~/.local/bin/mako-host runs it."
say "Next: mako-host join --cloud https://api.runmako.co, then run it as a service (docs/linux-device.md, \"As a service\")."
