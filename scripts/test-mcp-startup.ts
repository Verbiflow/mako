import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, delimiter } from "node:path"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import type { JsonObject } from "@mako/host/contracts/json"
import { mcpRegistry } from "@mako/host/tools/mcp-registry"
import { acpMcpServers, codexMcpConfig } from "@mako/host/tools/mcp-runtime"
import { toolHarnesses } from "@mako/host/harnesses/tool-harnesses"
import type { ProviderMcpSource } from "@mako/host/tools/mcp-source"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

// A provider CLI's MCP listing is read into the registry at startup.
const root = await mkdtemp(join(tmpdir(), "mako-mcp-startup-"))
await writeFile(
  join(root, "fixture-provider"),
  `#!${process.execPath}
console.log(${JSON.stringify(JSON.stringify({ mcpServers: { fixture: { url: "http://127.0.0.1:9/mcp" } } }))});
`,
  { mode: 0o700 }
)
const source: ProviderMcpSource = {
  provider: "startup-mcp-fixture",
  command: () => join(root, "fixture-provider"),
  userFiles: () => [],
  workspaceFiles: () => [],
  cliList: { inputs: () => [] },
  readFormat: "named-map-or-list",
  write: { kind: "none" },
}
const registry = mcpRegistry({ ...toolHarnesses(providerHost), mcpSources: { get: (provider) => provider === source.provider ? source : undefined, list: () => [source] } })
const previousPath = process.env.PATH
process.env.PATH = `${root}${delimiter}${previousPath ?? ""}`
try {
  const snapshot = await registry.discover(root)
  assert.ok(
    snapshot.servers.some((server) => server.name === "fixture"),
    "Provider CLI discovery contributes its servers"
  )
  assert.ok(
    !snapshot.servers.some((server) => ["mako-control", "mako-local-tools"].includes(server.name)),
    "Local control is attached per task with a scoped endpoint, never as an unscoped registry server"
  )
  await isolatedStart()
  console.log(
    "MCP startup keeps healthy sources, isolates optional account failures and retries on the next start"
  )
} finally {
  if (previousPath === undefined) delete process.env.PATH
  else process.env.PATH = previousPath
  await rm(root, { recursive: true, force: true })
}

async function isolatedStart() {
  const selected = "codex"
  const other = "other-fixture"
  const failure = Object.assign(new Error("private account path"), { code: "EPERM" })
  let broken: string | undefined = other
  let account = "first"
  const reads: string[] = []
  const files = (provider: string): ProviderMcpSource => ({
    ...source, provider, cliList: null, command: () => process.execPath,
    userFiles: ({ name }) => {
      reads.push(name)
      return [join(root, name + ".json")]
    },
  })
  const sources = [files(selected), files(other), files("sibling"), source]
  const harnesses = {
    ...toolHarnesses(providerHost),
    mcpSources: { list: () => sources, get: (id: string) => sources.find((item) => item.provider === id) },
    async account(provider: string) {
      if (provider === broken) throw failure
      return { account: { name: provider === other ? account : provider }, env: {} }
    },
  }
  const discovery = mcpRegistry(harnesses)
  const config = (name: string, mcpServers: JsonObject) => writeFile(join(root, name + ".json"), JSON.stringify({ mcpServers }))
  await config(selected, { native: { url: "https://example.com/native", disabled: true } })
  await config("default", { unexpected: { url: "https://example.com/default" } })
  await config("sibling", {
    native: { url: "https://example.com/native" },
    shared: { url: "https://example.com/shared" },
    restricted: { url: "https://example.com/restricted", bearer_token_env_var: "FIXTURE_AUTH" },
  })
  await config("first", {
    earlier: { url: "https://example.com/first" },
    shared: { url: "https://example.com/different" },
  })
  await config("second", { recovered: { url: "https://example.com/second" } })

  const logs: HostLogLine[] = []
  const stop = followHostLog((line) => logs.push(line))
  try {
    const partial = await discovery.discover(root, selected)
    assert.deepEqual(reads.sort(), [selected, "sibling"])
    assert.deepEqual(codexMcpConfig(partial), { mcp_servers: {
      fixture: { url: "http://127.0.0.1:9/mcp" }, shared: { url: "https://example.com/shared" },
    } })
    const unavailable = partial.providers.find((provider) => provider.id === other)
    assert.equal(unavailable?.available, false)
    assert.match(unavailable.detail ?? "", /permission denied/i)
    assert.equal(unavailable.account, "")
    assert.ok(logs.some((line) => line.fields?.harness === other && line.level === "warn"))
    assert.doesNotMatch(JSON.stringify({ partial, logs }), /private account path|unexpected|earlier/)
    await assert.rejects(discovery.discover(root, other), (error) => error === failure)
    await assert.rejects(discovery.discover(root), (error) => error === failure)
    await assert.rejects(discovery.discoverKept(root), (error) => error === failure)
    await assert.rejects(discovery.route(other, root), (error) => error === failure)
    const listFailure = new Error("required list unavailable")
    const required = mcpRegistry(harnesses, undefined, {
      list: {
        async definitions() { throw listFailure },
        async missing() { return new Map() },
        async signIns() { return new Map() },
      },
    })
    await assert.rejects(required.discover(root, selected), (error) => error === listFailure)

    broken = undefined
    const healthy = await discovery.discover(root, selected)
    assert.equal(healthy.servers.find((server) => server.name === "earlier")?.origins[0].account, "first")
    assert.equal(healthy.servers.find((server) => server.name === "shared")?.conflict, "drift")
    broken = other
    account = "second"
    const again = await discovery.discover(root, selected)
    assert.ok(!again.servers.some((server) => server.name === "earlier"))
    assert.deepEqual(codexMcpConfig(again), { mcp_servers: { fixture: { url: "http://127.0.0.1:9/mcp" } } },
      "losing an account must not promote an alternative for a conflicting server")
    broken = source.provider
    const recovered = await discovery.discover(root, selected)
    assert.deepEqual(acpMcpServers(recovered, selected, ["http"]).map((server) => server.name), ["recovered", "shared"],
      "a failed account contributes nothing even with a warm CLI listing")
    assert.equal(recovered.providers.find((provider) => provider.id === other)?.account, "second")
  } finally {
    stop()
  }
}
