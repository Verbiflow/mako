// The root .npmrc's `node-options=--import=@mako/seal` loads this into every Node process npm starts here, wherever
// in the repository it runs: the launch guard and its seal (scripts/lib/harness-launch-guard.mjs, docs/development.md).
import "../../scripts/lib/harness-launch-guard.mjs"
