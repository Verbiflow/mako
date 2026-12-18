import assert from "node:assert/strict"
import { branchOf, decide, unbumped } from "./harness-release-watch.mjs"

/** The release watch's decisions on planted feed readings and bump runs: start the bump only for a release nobody took. */

const reading = (provider, current, newest, extra = {}) => ({ provider, current, newest, bump: newest !== current, ...extra })
const readings = [
  reading("codex", "0.177.0", "0.177.1"),
  reading("antigravity", "1.5.28", "1.5.29"),
  reading("grok", "1.0.106", "1.0.106"),
  { provider: "devin", current: "3000.17.16", error: "feed answered 503", bump: false },
]

assert.equal(branchOf(readings[0]), "harness-versions/codex-0.177.1", "the branch harness-versions.yml opens the release's pull request from")
console.log("PASS: a release's branch is the one the bump names")

const none = () => false
assert.deepEqual(unbumped(readings, none).map((r) => r.provider), ["codex", "antigravity"], "each newer release, never a current or unreadable feed")
assert.deepEqual(unbumped(readings, (branch) => branch === "harness-versions/codex-0.177.1").map((r) => r.provider), ["antigravity"], "a release whose pull request exists, in any state, is taken")
assert.deepEqual(unbumped([reading("devin", "3000.17.16", "3000.17.15", { bump: true, withdrawn: "404" })], none).map((r) => r.newest), ["3000.17.15"], "a withdrawn tested build's move counts like a release")
console.log("PASS: only releases a bump would take and no pull request has are missing")

assert.deepEqual(decide([], [{ status: "completed" }]), { act: "none" })
assert.deepEqual(decide([readings[0]], [{ status: "completed" }, { status: "completed" }]), { act: "dispatch" }, "nothing going: start it")
assert.deepEqual(decide([readings[0]], []), { act: "dispatch" })
for (const status of ["queued", "in_progress", "waiting", "pending", "requested"])
  assert.deepEqual(decide([readings[0]], [{ status, html_url: "https://example.com/run" }]), { act: "wait", run: "https://example.com/run" }, `a ${status} bump run takes it`)
console.log("PASS: the bump starts only when a release is missing and no bump run is queued or running")
