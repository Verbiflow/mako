#!/bin/bash
# Before every job on a Mac: what an earlier job left in ec2-user's temporary folder, Mako's own folders under the home
# and stray app processes go. The runner kills a job's own processes when it ends; the checkout cleans itself.
pkill -9 -f 'Electron|electron-' 2>/dev/null || true
find "${TMPDIR:-/tmp}" -mindepth 1 -maxdepth 1 -user "$(id -u)" -exec rm -rf {} + 2>/dev/null || true
find /tmp -mindepth 1 -maxdepth 1 -user "$(id -u)" -exec rm -rf {} + 2>/dev/null || true
rm -rf "$HOME/.mako" "$HOME/Library/Application Support/Mako" "$HOME/Library/Application Support/Electron" 2>/dev/null || true
exit 0
