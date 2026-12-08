#!/bin/bash
# Before every job: nothing an earlier job left in the slot survives but the runner, the Node versions setup-node keeps
# and npm's tarballs (content-addressed, so a tarball can only be the one its hash names). The checkout's own leftovers
# go with `actions/checkout`'s clean, and the runner kills a job's processes when it ends.
find /tmp -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
find "$HOME" -mindepth 1 -maxdepth 1 ! -name .npm -exec rm -rf {} + 2>/dev/null || true
find "$HOME/.npm" -mindepth 1 -maxdepth 1 ! -name _cacache -exec rm -rf {} + 2>/dev/null || true
# The folders GitHub's image has in its home, which tests read as given (harness-conformance scans ~/.config).
mkdir -p "$HOME/.config" "$HOME/.cache" "$HOME/.local/share"
exit 0
