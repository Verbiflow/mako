// The root .npmrc's `node-options=--require=@mako/seal` loads this into every Node process npm starts here, wherever
// in the repository it runs: the seal alone (scripts/lib/harness-launch-guard.mjs, docs/development.md). A script that
// starts a harness imports the guard itself, which adds the host's check on each launch.
import "../../scripts/lib/harness-launch-guard.mjs?seal-only"
