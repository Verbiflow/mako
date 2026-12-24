import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { PinnedBuilds, pinnedExecutable, placedBuilds } from "@mako/host/harnesses/pinned-builds"
import { PINNED_INSTALL, RuntimeUpdates } from "@mako/host/harnesses/runtime-updates"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

/**
 * Proves Mako's own harness builds on this machine, in a scratch home (`docs/pinned-harness-builds.md`): each pinned
 * harness is installed the way Settings installs it (`RuntimeUpdates.install`, a download held to the manifest's
 * sha256 into the scratch home's `.mako/harness-builds`), its resolvers find Mako's copy and only it, it reports the
 * pinned version, and then it runs a turn against the scripted model (`harness:decode-pairs <harness> <scenario>
 * --native <Mako's copy>`), so no account is used.
 *
 *   npx tsx scripts/prove-own-harness-builds.ts --root /tmp/pinned-proof [--scenario read-and-answer] [harness...]
 */
const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: "string" }, scenario: { type: "string", default: "read-and-answer" }, keep: { type: "boolean", default: false } } })
assert.ok(values.root, "Pass --root <new scratch folder>")
const root = resolve(values.root)
const home = join(root, "home")
const store = join(home, ".mako", "harness-builds")
await mkdir(store, { recursive: true })
const env: NodeJS.ProcessEnv = { ...withoutAccounts(process.env), HOME: home, MAKO_HARNESS_BUILDS: store }
// The resolvers read the process's own environment, as a host's do once it names its folder.
process.env.MAKO_HARNESS_BUILDS = store

const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
const builds = new PinnedBuilds({ root: store, progress: ({ harness, received, size }) => {
  if (received === size) console.log(`  ${harness}: ${(size / 1e6).toFixed(0)} MB received`)
} })
const updates = new RuntimeUpdates({
  sources: () => host.updateSources.list(),
  processes: new DiscoveryProcesses(),
  path: join(root, "runtime-readings.json"),
  emit: () => {},
  env: () => env,
  label: (provider) => provider,
})
updates.useBuilds(builds)
const harnesses = positionals.length ? positionals : builds.harnesses()
const results: string[] = []
try {
  const before = await updates.refresh()
  for (const harness of harnesses) {
    const version = HARNESS_BUILDS.builds[harness]?.version
    assert.ok(version, `${harness} has no pinned build`)
    const row = before[harness]
    let binary = row?.binary
    if (!binary) {
      assert.equal(row?.install?.command, PINNED_INSTALL, `${harness}'s Install downloads Mako's copy`)
      const began = performance.now()
      const after = await updates.install(harness)
      assert.equal(after.result?.outcome, "installed", `${harness}: ${after.result?.message ?? JSON.stringify(after)}`)
      binary = after.binary
      assert.equal(after.installed, version, `${harness} reports the pinned version`)
      assert.equal(after.managedBy, "Mako")
      console.log(`${harness} ${after.installed}: downloaded, sha256-checked and in place at ${binary} in ${Math.round(performance.now() - began)} ms`)
    } else {
      // Claude Code's build is the Agent SDK's in Mako's install: the copy downloads only on a host without it.
      console.log(`${harness} ${row?.installed}: bundled with Mako at ${binary}`)
      const placed = await builds.install(harness)
      console.log(`  its download too: sha256-checked and in place at ${placed.executable}`)
    }
    assert.ok(binary)
    const resolved = pinnedExecutable(harness, env)
    if (harness !== "claude") assert.equal(resolved, binary, `${harness}'s resolvers find Mako's copy`)
    const copy = resolved ?? binary
    // agy's turn is its own recorder's (a scripted Gemini endpoint); Devin's recorder runs the build its path setting names.
    const turn = harness === "antigravity"
      ? spawnSync("node", ["scripts/record-antigravity-pair.mjs", copy, join(root, "agy-pair")], { stdio: "inherit" })
      : spawnSync(process.execPath, ["--import", "tsx", "scripts/harness-decode-pairs.ts", harness, values.scenario, ...harness === "devin" ? [] : ["--native", copy]], { stdio: "inherit", env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.app.json", MAKO_HARNESS_BUILDS: "none", ...harness === "devin" && { DEVIN_CLI_PATH: copy } } })
    results.push(`${harness} ${version}: ${turn.status === 0 ? "a turn ran on Mako's copy against the scripted model" : `the turn failed (exit ${turn.status})`}`)
  }
  console.log(`\nMako's copies in ${store}:\n${(await placedBuilds(store)).join("\n")}\n\n${results.join("\n")}`)
  assert.ok(results.every((line) => !line.includes("failed")), "every harness ran a turn")
} finally {
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
