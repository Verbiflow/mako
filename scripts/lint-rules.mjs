import { spawn } from "node:child_process"
import { availableParallelism } from "node:os"

/**
 * The repository's own lint rules (`npm run lint:rules`), several at once: each is a script that reads the sources and
 * says what it found. One after another they took 91 s of CI's lint job, the host's children check 27 s of it; at once,
 * about as long as the longest. Each check's output is printed whole when it ends, in the order they end, and the run
 * fails when any does, naming every one that failed.
 *
 *   node scripts/lint-rules.mjs
 */
const CHECKS = [
  // The longest first, so the rest fill in around them.
  "node scripts/check-host-children.mjs",
  "npm run lint:anti-slop",
  "node scripts/check-inline-schemas.mjs",
  "node scripts/check-child-input.mjs",
  "node scripts/check-host-pure-import.mjs",
  "node scripts/test-host-pure-import.mjs",
  "node scripts/cursor-sdk-pins.mjs --check",
  "node scripts/lazy-schemas.mjs",
  "node scripts/check-test-scratch.mjs",
  "node scripts/check-test-page-loads.mjs",
  "node scripts/check-design-tokens.mjs",
  "node scripts/check-sibling-selectors.mjs",
  "node scripts/check-ui-sleeps.mjs --test",
  "node scripts/check-centered-modals.mjs --test",
  "node scripts/check-actionable-toasts.mjs",
  "node scripts/check-late-landings.mjs --test",
  "node scripts/check-computer-words.mjs",
  "node scripts/check-script-paths.mjs",
  "node scripts/check-host-electron.mjs",
  "node scripts/check-package-dependencies.mjs",
  "node scripts/check-host-boundaries.mjs",
  "node scripts/check-host-platform.mjs",
  "node scripts/check-host-module-state.mjs",
  "node scripts/check-host-children.mjs --test",
  "node scripts/check-host-start-set.mjs",
  "node scripts/check-main-start-set.mjs",
  "node scripts/check-atomic-writes.mjs",
  "node scripts/check-chromium-launch-flags.mjs --test",
  "node scripts/check-repo-rules.mjs --test",
  "node scripts/ci-changes.mjs --check-ui-scope",
]

const failed = []
const began = Date.now()

function run(command) {
  return new Promise((done) => {
    const started = Date.now()
    const child = spawn("bash", ["-c", command], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR ?? "0" } })
    let output = ""
    child.stdout.on("data", (bytes) => { output += bytes })
    child.stderr.on("data", (bytes) => { output += bytes })
    child.once("error", (error) => { output += `${error.message}\n` })
    child.once("close", (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1)
      process.stdout.write(`${code === 0 ? "passed" : "FAILED"} in ${seconds} s: ${command}\n${output}${output.endsWith("\n") || !output ? "" : "\n"}`)
      if (code !== 0) failed.push(command)
      done()
    })
  })
}

const waiting = [...CHECKS]
// Local checkouts share a machine. Only the dedicated CI runner can give each rule its own core.
const lanes = process.env.GITHUB_ACTIONS === "true" ? Math.min(availableParallelism(), waiting.length) : 1
await Promise.all(Array.from({ length: lanes }, async () => {
  for (let command = waiting.shift(); command; command = waiting.shift()) {
    await run(command)
  }
}))
console.log(`lint rules: ${CHECKS.length - failed.length} of ${CHECKS.length} passed in ${((Date.now() - began) / 1000).toFixed(1)} s, ${lanes} at a time`)
if (failed.length) {
  console.error(`Failed:\n${failed.map((command) => `  ${command}`).join("\n")}`)
  process.exit(1)
}
