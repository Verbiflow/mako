#!/bin/sh
# From the Mako root. Only dependencies are installed while connected.
set -eu
test "$(git -C "${CU_SOURCE:?}" rev-parse HEAD)" = f9ba8a76639e4ddc5efb17778b07a8a7b840b18c
test -z "$(git -C "$CU_SOURCE" status --porcelain --untracked-files=no -- engine include platform/linux)"
tmp=$(mktemp -d "${MAKO_THREAD_SCRATCH_DIR:?}/mousepad-XXXXXX")
out=$(mktemp -d "${MAKO_THREAD_DATA_DIR:?}/mousepad-XXXXXX")
echo "Evidence in $out"
container=
cleanup() {
    if [ -n "$container" ]; then docker rm -f "$container" >/dev/null; fi
    rm -rf "$tmp"
}
trap cleanup EXIT
testdir=packages/control-runtime/test
npm run build -w @mako/control-runtime
node_modules/.bin/esbuild "$testdir/cu-mousepad.mjs" --platform=node --bundle --format=esm \
    --external:sharp --outfile="$tmp/run.mjs"
container=$(docker run -d --rm -w /work node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f tail -f /dev/null)
docker exec "$container" sh -ec '
apt-get update
apt-get install -y --no-install-recommends libatspi2.0-dev libxcb-composite0-dev libxcb-res0-dev libxcb-keysyms1-dev libjson-glib-dev dbus-x11 at-spi2-core xvfb xauth libxtst6 openbox mousepad python3-gi gir1.2-atspi-2.0 python3-xlib scrot
'
docker network disconnect bridge "$container"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$CU_SOURCE" -cf "$tmp/source.tar" include/md_driver.h platform/linux/driver.c platform/linux/x11.c platform/linux/internal.h platform/linux/build.sh engine/build.sh engine/bridge.c engine/bridge.h engine/worker.cpp
docker exec -i "$container" tar xf - < "$tmp/source.tar"
docker exec "$container" sh -ec '
test "$(ls /sys/class/net)" = lo
sh platform/linux/build.sh
CC=gcc CXX=g++ sh engine/build.sh /work/out release
mv platform/linux/libmd_linux.so out/
dpkg-query -W mousepad at-spi2-core xvfb
node -v
'
docker cp "$tmp/run.mjs" "$container:/work/"
docker cp "$testdir/cu-mousepad.py" "$container:/work/"
docker exec "$container" mkdir frames
docker exec "$container" sh -c 'getconf CLK_TCK; uname -m' > "$out/platform"
for trial in 1-Ab 2-bA 3-bA 4-Ab 5-bA 6-Ab capture-Ab; do
    capture=no
    if [ "$trial" = capture-Ab ]; then capture=yes; fi
    docker exec -e MAKO_THREAD_PORT="${MAKO_THREAD_PORT:?}" -e CAPTURE="$capture" \
        -e ORDER="${trial#*-}" "$container" sh -ec '
        test "$(ls /sys/class/net)" = lo
        export HOME=$(mktemp -d)
        export XDG_RUNTIME_DIR=$HOME MAKO_THREAD_SCRATCH_DIR=$HOME GDK_BACKEND=x11
        export XDG_SESSION_TYPE=x11 NO_AT_BRIDGE=0 GTK_A11Y=always LANG=C.UTF-8
        timeout 60 xvfb-run -a -s "-screen 0 1280x1024x24 -noreset -nolisten tcp" dbus-run-session -- sh -ec "
            openbox >&2 &
            exec node run.mjs $ORDER > /work/result.json
        "
    '
    docker cp "$container:/work/result.json" "$out/$trial.json"
done
docker cp "$container:/work/proof.png" "$out/"
docker cp "$container:/work/frames" "$out/"
node "$testdir/cu-summary.mjs" "$out" > "$out/summary.json"
cat "$out/summary.json"
