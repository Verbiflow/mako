import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

/**
 * Proves, on Mako's own pinned builds of Codex and Grok in a scratch home, that a server in the person's own
 * `config.toml` is user scope (and so follows the account), one in a project's is workspace scope, and that every
 * probe of those harnesses' MCP servers and skills runs Mako's copy, never an install of the person's: the copies are
 * downloaded as Settings installs them (`PinnedBuilds`, held to the manifest's sha256) into the scratch home's
 * `.mako/harness-builds`, named by `MAKO_HARNESS_BUILDS`, and `PATH` holds only Node and the system's folders.
 *
 *   npx tsx scripts/prove-mcp-user-scope.ts --root /tmp/mcp-scope-proof [--keep]
 */
const { values } = parseArgs({ options: { root: { type: "string" }, keep: { type: "boolean", default: false } } })
assert.ok(values.root, "Pass --root <new scratch folder>")
const root = resolve(values.root)
const home = join(root, "home")
const project = join(root, "project")
const store = join(home, ".mako", "harness-builds")
await mkdir(store, { recursive: true })
// The resolvers read the process's own environment, as a host's do once it names its folder.
Object.assign(process.env, { HOME: home, MAKO_HARNESS_BUILDS: store, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` })
for (const name of ["CODEX_HOME", "GROK_HOME", "CODEX_EXECUTABLE", "CLAUDE_CODE_EXECUTABLE", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]) delete process.env[name]

const { PinnedBuilds, isPinnedBuild } = await import("@mako/host/harnesses/pinned-builds")
const { HARNESS_BUILDS } = await import("@mako/host/harnesses/harness-builds")
const { createHarnessHost, detachedHarnessContext } = await import("@mako/host/harnesses/harness-host")
const { toolHarnesses } = await import("@mako/host/harnesses/tool-harnesses")
const { mcpRegistry } = await import("@mako/host/tools/mcp-registry")
const { portableUserServers } = await import("@mako/host/tools/mcp-account")
const { NativeStores } = await import("@mako/sessions/read-only-sqlite")

const HARNESSES = ["codex", "grok"] as const
try {
  const builds = new PinnedBuilds({ root: store, progress: () => {} })
  for (const harness of HARNESSES) {
    const placed = await builds.install(harness)
    const version = execFileSync(placed.executable, ["--version"], { encoding: "utf8", env: process.env }).trim().split("\n").at(-1)
    console.log(`${harness}: Mako's copy ${HARNESS_BUILDS.builds[harness]?.version}, sha256-checked, says "${version}"`)
  }
  for (const folder of [".codex", ".grok"]) {
    await mkdir(join(home, folder), { recursive: true })
    await writeFile(join(home, folder, "config.toml"), `[mcp_servers.person-docs]\ncommand = "npx"\nargs = ["-y", "@modelcontextprotocol/server-everything"]\n`)
    await mkdir(join(project, folder), { recursive: true })
    await writeFile(join(project, folder, "config.toml"), `[mcp_servers.project-tool]\ncommand = "node"\nargs = ["tool.mjs"]\n`)
  }

  const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
  const harnesses = toolHarnesses(host)
  // Every probe Tools makes of these harnesses runs Mako's copy: the MCP listing and sign-in command, the skills' reading.
  for (const harness of HARNESSES) {
    const mcp = harnesses.mcpSources.get(harness)?.command(process.env)
    const skills = harnesses.skillSources.list().find((source) => source.provider === harness)?.command()
    assert.ok(mcp && isPinnedBuild(mcp), `${harness}'s MCP probe runs Mako's copy, not ${mcp}`)
    assert.ok(skills && isPinnedBuild(skills), `${harness}'s skills probe runs Mako's copy, not ${skills}`)
  }

  const snapshot = await mcpRegistry(harnesses).discover(project, "codex")
  const scopes = Object.fromEntries(snapshot.servers.flatMap((server) => server.origins
    .filter((origin) => HARNESSES.some((harness) => harness === origin.provider))
    .map((origin) => [`${origin.provider} ${server.name}`, origin.scope])))
  console.log(scopes)
  assert.equal(scopes["codex person-docs"], "user")
  assert.equal(scopes["grok person-docs"], "user")
  assert.equal(scopes["grok project-tool"], "workspace")
  // Codex reads a project's config only once the person trusts the folder, which this scratch home never did.
  assert.equal(scopes["codex project-tool"], undefined)
  const follows = portableUserServers(snapshot).map((server) => server.name)
  console.log("follows the account:", follows)
  assert.deepEqual(follows, ["person-docs"])
  console.log("PASS: on Mako's pinned Codex and Grok, the person's servers are user scope and follow the account; a project's are workspace; no probe ran an install of the person's")
} finally {
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
