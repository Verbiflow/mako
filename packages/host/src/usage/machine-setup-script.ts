/**
 * What a Mac runs on a Linux machine over SSH to make it a device of the account (`machine-setup.ts`): one POSIX shell
 * script, sent on the SSH session's stdin with a step and its arguments, as the machine's own user and never as root.
 * Every step can run again: an install already there is kept, a host already joined stays joined, and a host already
 * running moves to the build just sent once no turn runs there, never in the middle of one. It lays the host out as the Linux image does (runtime/host/Dockerfile):
 * Node, then the host's production install from the Mac's own lockfile (`npm ci --omit=dev --workspace @mako/host`),
 * pruned by `scripts/linux-host/prune-install.mjs`, and runs it as `mako-host.service` does, a systemd user service
 * where the machine has one.
 *
 * Every line the Mac reads starts `MAKO-`: `MAKO-PROBE <json>`, `MAKO-HAVE <json>`, `MAKO-SANDBOX <json>`,
 * `MAKO-FAIL <problem> <words>`, `MAKO-STARTED <json>`, `MAKO-AGENT <json>`, `MAKO-LEFT <json>`; `join` passes
 * `mako-host join --json` through.
 *
 * Layout, under `~/.mako-host`, as `base/linux-host-layout.ts` reads it: `node/v<version>` (Node, as the Mac sent it),
 * `builds/<build>` (the host's install), `current` (the build that runs), `staged` (a build sent while a host ran, which
 * it moves to once no turn runs), `previous` (the one before, to go back to), `follows` (`mac`: this machine follows the
 * Mac that set it up, never the published release), `bin/mako-host` (what `~/.local/bin/mako-host` and the service run:
 * the host through its launcher, `mako-host launch`), `incoming/` (what the Mac sends before it's laid out). The host's
 * data is the installed host's, `~/.mako`.
 */
export const MACHINE_SETUP_SCRIPT = String.raw`set -eu
M="$HOME/.mako-host"
fail() { printf 'MAKO-FAIL %s %s\n' "$1" "$2"; exit 3; }
step="$1"; shift

# What the machine is, and what of Mako it has already.
if [ "$step" = probe ]; then
  os=$(uname -s); arch=$(uname -m)
  glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | sed 's/^glibc //' || true)
  systemd=false
  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then systemd=true; fi
  build=""; [ -L "$M/current" ] && build=$(basename "$(readlink "$M/current")")
  staged=""; [ -L "$M/staged" ] && staged=$(basename "$(readlink "$M/staged")")
  node=""; for each in "$M"/node/v*; do [ -x "$each/bin/node" ] && node=$(basename "$each" | sed 's/^v//'); done
  printf 'MAKO-PROBE {"os":"%s","arch":"%s","glibc":"%s","systemd":%s,"build":"%s","staged":"%s","node":"%s","host":"%s","user":"%s"}\n' \
    "$os" "$arch" "$glibc" "$systemd" "$build" "$staged" "$node" "$(hostname 2>/dev/null || uname -n)" "$(id -un)"
  exit 0
fi

# Lays out what the Mac sent: Node at <version>, then the host's install of <build>. With no build running yet it's
# current at once; beside a running one it's staged, which the running host moves to once no turn runs (start).
if [ "$step" = install ]; then
  build="$1"; version="$2"
  node="$M/node/v$version"
  if [ ! -x "$node/bin/node" ]; then
    [ -f "$M/incoming/node-v$version.tar.gz" ] || fail missing-node "Node $version didn't arrive"
    rm -rf "$node.part"; mkdir -p "$node.part"
    tar -xzf "$M/incoming/node-v$version.tar.gz" -C "$node.part" --strip-components=1 --no-same-owner
    "$node.part/bin/node" -e 'process.exit(0)' || fail node-runs "Node $version doesn't run here"
    rm -rf "$node"; mv "$node.part" "$node"
  fi
  rm -f "$M/incoming/node-v$version.tar.gz"
  app="$M/builds/$build"
  if [ ! -f "$app/.installed" ]; then
    [ -f "$M/incoming/$build.tgz" ] || fail missing-build "the host's build didn't arrive"
    rm -rf "$app.part"; mkdir -p "$app.part"
    tar -xzf "$M/incoming/$build.tgz" -C "$app.part" --no-same-owner
    cd "$app.part"
    PATH="$node/bin:$PATH" npm ci --omit=dev --workspace @mako/host --no-audit --no-fund --loglevel=error >"$M/install.log" 2>&1 \
      || fail npm "$(tail -n 3 "$M/install.log" | tr '\n' ' ')"
    PATH="$node/bin:$PATH" node scripts/linux-host/prune-install.mjs "$app.part" >>"$M/install.log" 2>&1 || true
    chmod 755 packages/host/dist/mako-host.js
    printf '%s\n' "$version" >.mako-node
    touch .installed
    cd "$M"; rm -rf "$app"; mv "$app.part" "$app"
  fi
  [ -f "$app/.mako-node" ] || printf '%s\n' "$version" >"$app/.mako-node"
  rm -f "$M/incoming/$build.tgz"
  # This machine follows the Mac that set it up, never the published release.
  printf 'mac\n' >"$M/follows"
  real() { (cd "$1" 2>/dev/null && pwd -P) || true; }
  current=$(real "$M/current")
  if [ -z "$current" ]; then ln -sfn "$app" "$M/current"; rm -f "$M/staged"
  elif [ "$current" = "$(real "$app")" ]; then rm -f "$M/staged"
  else ln -sfn "$app" "$M/staged"; fi
  # The builds the layout names stay: the one running, the one waiting and the one before. A build another host still
  # runs from goes only once nothing names it.
  for old in "$M"/builds/*; do
    [ -d "$old" ] || continue
    each=$(real "$old")
    if [ "$each" = "$(real "$M/current")" ] || [ "$each" = "$(real "$M/staged")" ] || [ "$each" = "$(real "$M/previous")" ]; then continue; fi
    rm -rf "$old"
  done
  mkdir -p "$M/bin" "$HOME/.local/bin"
  cat >"$M/bin/mako-host" <<'WRAPPER'
#!/bin/sh
# Mako's host, as Mako set it up from a Mac: an installed host, its harnesses in ~/.local as Settings installs them.
# Set up by Mako: it runs cloud Threads in its slots unless its person turns that off (Settings › Devices).
# With no command it runs the host through its launcher, which starts it again on a new build once no turn runs.
M="$HOME/.mako-host"
export MAKO_PROD=1 MAKO_DEVICE_SLOTS=1 NPM_CONFIG_PREFIX="$HOME/.local" MAKO_HOST_ROOT="$M"
node="$M/node/v$(cat "$M/current/.mako-node" 2>/dev/null)/bin/node"
[ -x "$node" ] || node=$(ls -d "$M"/node/v*/bin/node 2>/dev/null | tail -n 1)
export PATH="$HOME/.local/bin:$(dirname "$node"):$PATH"
[ $# -eq 0 ] && set -- launch
exec "$node" "$M/current/packages/host/dist/mako-host.js" "$@"
WRAPPER
  chmod 755 "$M/bin/mako-host"
  ln -sfn "$M/bin/mako-host" "$HOME/.local/bin/mako-host"
  printf 'MAKO-HAVE {"build":"%s","node":"%s"}\n' "$build" "$version"
  exit 0
fi

# Bubblewrap, which Codex's sandbox runs each command of its sandboxed access levels under: with no bwrap on PATH
# Codex warns on every Thread and falls back to a copy of its own. Only root installs it, so it's installed by the
# machine's package manager where this user is root or sudo asks no password, as is Ubuntu's AppArmor profile for it
# where the kernel keeps unprivileged user namespaces from it (Ubuntu 24.04). Then whether it makes the namespaces
# Codex's sandbox needs. Nothing here fails the setup: bubblewrap is had, installed or missing.
if [ "$step" = sandbox ]; then
  as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }
  root=false
  if [ "$(id -u)" = 0 ] || { command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; }; then root=true; fi
  packages() {
    if command -v apt-get >/dev/null 2>&1; then
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "$@" \
        || { as_root apt-get update -q && as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "$@"; }
    elif command -v dnf >/dev/null 2>&1; then as_root dnf install -y -q "$@"
    elif command -v yum >/dev/null 2>&1; then as_root yum install -y -q "$@"
    elif command -v zypper >/dev/null 2>&1; then as_root zypper --non-interactive install "$@"
    elif command -v pacman >/dev/null 2>&1; then as_root pacman -S --noconfirm --needed "$@"
    else return 1; fi
  }
  bubblewrap=had
  if ! command -v bwrap >/dev/null 2>&1; then
    bubblewrap=missing
    if [ "$root" = true ] && packages bubblewrap >>"$M/install.log" 2>&1 && command -v bwrap >/dev/null 2>&1; then bubblewrap=installed; fi
  fi
  profile=/etc/apparmor.d/bwrap-userns-restrict
  if [ "$root" = true ] && [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && [ ! -f "$profile" ]; then
    extra=/usr/share/apparmor/extra-profiles/bwrap-userns-restrict
    [ -f "$extra" ] || packages apparmor-profiles >>"$M/install.log" 2>&1 || true
    if [ -f "$extra" ]; then as_root install -m 0644 "$extra" "$profile" && as_root apparmor_parser -r "$profile" >>"$M/install.log" 2>&1 || true; fi
  fi
  works=false
  if command -v bwrap >/dev/null 2>&1 && bwrap --unshare-user --unshare-net --ro-bind / / /bin/true >/dev/null 2>&1; then works=true; fi
  printf 'MAKO-SANDBOX {"bubblewrap":"%s","root":%s,"works":%s}\n' "$bubblewrap" "$root" "$works"
  exit 0
fi

# The host's own service, stopped: a join needs the data root to itself.
stop_host() {
  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then systemctl --user stop mako-host.service >/dev/null 2>&1 || true; fi
  "$M/bin/mako-host" stop >/dev/null 2>&1 || fail start "the host did not confirm it stopped"
}

# Joins the account with a code the person confirms, unless it's joined already.
if [ "$step" = join ]; then
  name="$1"; cloud="$2"
  if ! "$M/bin/mako-host" status --json 2>/dev/null | grep -q '"status": "signed-in"'; then stop_host; fi
  if [ -n "$name" ]; then exec "$M/bin/mako-host" join --json --cloud "$cloud" --name "$name"; fi
  exec "$M/bin/mako-host" join --json --cloud "$cloud"
fi

# Runs the host on the build just laid out, as a systemd user service where there is one, and waits for its links. A
# host already running isn't restarted: it moves to a build waiting beside it once no turn runs there (update).
if [ "$step" = start ]; then
  service=process; linger=false; update=current
  systemd=false
  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then systemd=true; service=systemd; fi
  if [ "$systemd" = true ]; then
    mkdir -p "$HOME/.config/systemd/user"
    cat >"$HOME/.config/systemd/user/mako-host.service" <<UNIT
[Unit]
Description=Mako host
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
ExecStart="%h/.mako-host/bin/mako-host"
KillMode=mixed
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
OOMScoreAdjust=-900
OOMPolicy=continue
MemoryLow=512M

[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable mako-host.service >/dev/null 2>&1
    # Kept running while nobody is logged in; a machine that doesn't allow it runs the host while its user is.
    if loginctl enable-linger "$(id -un)" >/dev/null 2>&1 || [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ]; then linger=true; fi
  elif command -v crontab >/dev/null 2>&1; then
    # With no user systemd, cron starts it again when the machine restarts, where the machine has cron.
    { crontab -l 2>/dev/null | grep -v '# mako-host$' || true; echo '@reboot "$HOME/.mako-host/bin/mako-host" launch --recover >>"$HOME/.mako-host/host.log" 2>&1 # mako-host'; } | crontab - 2>/dev/null && linger=true
  fi
  # The newest build's own command line asks the running host, whichever build that host is.
  newest="$M/current"; [ -d "$M/staged" ] && newest="$M/staged"
  cli_node="$M/node/v$(cat "$newest/.mako-node" 2>/dev/null)/bin/node"
  [ -x "$cli_node" ] || cli_node=$(ls -d "$M"/node/v*/bin/node 2>/dev/null | tail -n 1)
  export MAKO_PROD=1 MAKO_DEVICE_SLOTS=1 MAKO_HOST_ROOT="$M"
  asked=0; answer=$("$cli_node" "$newest/packages/host/dist/mako-host.js" update --json 2>/dev/null) || asked=$?
  if [ "$asked" = 2 ]; then
    # Only an absent socket permits a fresh start. A service still starting needs no restart.
    if [ -d "$M/staged" ]; then ln -sfn "$(cd "$M/staged" && pwd -P)" "$M/current"; rm -f "$M/staged"; fi
    if [ "$systemd" = true ]; then systemctl --user start mako-host.service
    else nohup "$M/bin/mako-host" launch --recover >>"$M/host.log" 2>&1 </dev/null & fi
    update=restarted
  elif [ "$asked" != 0 ]; then
    fail start "the running host could not confirm the update"
  elif [ -L "$M/staged" ]; then
    case "$answer" in
      *'"kind":"installing"'*|*'"kind":"downloading"'*|*'"kind":"checking"'*) update=once-idle ;;
      *'"kind":"unsupported"'*)
        # Only a host without its own updater needs a handoff. Wait for its turns and a confirmed stop before
        # changing current. A newer setup may have replaced this build while we waited.
        staged=$(cd "$M/staged" && pwd -P)
        detach=""; command -v setsid >/dev/null 2>&1 && detach=setsid
        nohup $detach sh -ec '
          "$1" "$2/packages/host/dist/mako-host.js" stop --timeout 86400
          cd "$MAKO_HOST_ROOT"
          [ "$(cd staged && pwd -P)" = "$2" ] || exit 0
          ln -sfn "$2" current
          rm -f staged
          if [ "$3" = true ]; then exec systemctl --user start mako-host.service; fi
          exec bin/mako-host launch --recover >>host.log 2>&1
        ' mako-update "$cli_node" "$staged" "$systemd" >>"$M/install.log" 2>&1 </dev/null &
        update=once-idle
        ;;
      *) fail start "the running host did not accept the staged build" ;;
    esac
  fi
  tries=0
  until "$M/bin/mako-host" status 2>/dev/null | grep -q '^Links: *account connected'; do
    tries=$((tries + 1))
    [ "$tries" -gt 92 ] && fail start "the host didn't connect to the account within 3 minutes"
    case "$tries" in
      1) sleep 0.25 ;;
      2) sleep 0.5 ;;
      3) sleep 1 ;;
      *) sleep 2 ;;
    esac
  done
  printf 'MAKO-STARTED {"service":"%s","linger":%s,"update":"%s"}\n' "$service" "$linger" "$update"
  exit 0
fi

# Installs each named harness through the running host's own call, as Settings › Harnesses presses Install.
if [ "$step" = agents ]; then
  for harness in "$@"; do
    "$M/bin/mako-host" harness install "$harness" --json 2>>"$M/install.log" || printf 'MAKO-AGENT {"harness":"%s","outcome":"failed"}\n' "$harness"
  done
  exit 0
fi

# Signs out and removes the device from the account, then stops and removes the host, and of the host's data (~/.mako)
# keeps only the person's own history: the Thread store, the sessions' records, what's remembered of them and the
# attribution of their changes. Everything else goes, its secrets and every sign-in, key and setting the host kept.
if [ "$step" = leave ]; then
  left=false
  if [ -x "$M/bin/mako-host" ]; then "$M/bin/mako-host" leave >/dev/null 2>&1 && left=true; stop_host; fi
  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    systemctl --user disable mako-host.service >/dev/null 2>&1 || true
    rm -f "$HOME/.config/systemd/user/mako-host.service"; systemctl --user daemon-reload || true
  fi
  if command -v crontab >/dev/null 2>&1 && crontab -l 2>/dev/null | grep -q '# mako-host$'; then crontab -l 2>/dev/null | grep -v '# mako-host$' | crontab - 2>/dev/null || true; fi
  if [ "$(readlink "$HOME/.local/bin/mako-host" 2>/dev/null)" = "$M/bin/mako-host" ]; then rm -f "$HOME/.local/bin/mako-host"; fi
  rm -rf "$M"
  data="$HOME/.mako"
  if [ -d "$data" ]; then
    for entry in "$data"/* "$data"/.[!.]*; do
      [ -e "$entry" ] || [ -L "$entry" ] || continue
      case "$(basename "$entry")" in
        threads.sqlite|threads.sqlite-wal|threads.sqlite-shm|session-memory.sqlite|session-memory.sqlite-wal|session-memory.sqlite-shm|records|attribution) ;;
        *) rm -rf "$entry" ;;
      esac
    done
  fi
  printf 'MAKO-LEFT {"left":%s}\n' "$left"
  exit 0
fi

fail step "no step $step"
`
