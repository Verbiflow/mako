import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { memorySecrets } from "@mako/host/base/secrets"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { toolHarnesses } from "@mako/host/harnesses/tool-harnesses"
import { accountMcpServers } from "@mako/host/tools/mcp-account"
import { McpList } from "@mako/host/tools/mcp-list"
import { mcpRegistry } from "@mako/host/tools/mcp-registry"
import type { ProviderMcpSource } from "@mako/host/tools/mcp-source"

const root = await mkdtemp(join(tmpdir(), "mako-mcp-account-"))
try {
  const native = join(root, "native.json")
  const original = JSON.stringify({ mcpServers: { local: { url: "https://example.com/local" } } })
  await writeFile(native, original)
  const harnesses = toolHarnesses(createHarnessHost(detachedHarnessContext(new NativeStores(false))))
  const source: ProviderMcpSource = {
    provider: "fixture", command: () => process.execPath, userFiles: () => [native], workspaceFiles: () => [],
    readFormat: "named-map", cliList: null, write: { kind: "file", format: { root: ["mcpServers"], command: "string", remote: "implicit" } },
  }
  const editable = harnesses.mcpEditing.list().find((entry) => entry.imports)
  assert.ok(editable)
  const list = new McpList(join(root, "mcp-servers.json"), memorySecrets())
  let allowed = true
  const registry = mcpRegistry({
    ...harnesses,
    mcpSources: { get: () => source, list: () => [source] },
    mcpEditing: { get: () => allowed ? editable : undefined, list: () => [] },
    account: async () => ({ env: {}, account: { name: "default" } }),
  }, undefined, { list })
  const entry = { name: "remote", transport: "http" as const, url: "https://example.com/remote", envNames: [], headerNames: [] }
  const launch = async () => (await registry.discover(root, "fixture")).servers.map((server) => server.name).sort()
  list.bind("a")
  list.accountServers = accountMcpServers([entry, { ...entry, name: "local" }, { ...entry, name: "needs-value", headerNames: ["Example"] }])
  assert.deepEqual(await launch(), ["local", "remote"])
  assert.deepEqual((await registry.discoverKept(root)).servers.map((server) => server.name), ["local"])
  allowed = false
  assert.deepEqual(await launch(), ["local"])
  allowed = true
  const delayed = launch()
  list.bind("b")
  await assert.rejects(delayed, /account changed/)
  assert.deepEqual(await launch(), ["local"])
  assert.equal(await readFile(native, "utf8"), original)
  assert.deepEqual(await list.servers(), [])
  console.log("ok  native files remain local, eligible launches see only their account and local names win")
} finally {
  await rm(root, { recursive: true, force: true })
}
