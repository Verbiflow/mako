import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { projectedMcpServers, reachableMcpServers } from "@mako/host/contracts/mcp-reach"
import type { McpRegistrySnapshot } from "@mako/host/contracts/mcp-skills-integrations"
import { memorySecrets } from "@mako/host/base/secrets"
import { McpList } from "@mako/host/tools/mcp-list"
import { mergeMcpDefinitions, type McpDiscoveredDefinition } from "@mako/host/tools/mcp-registry"
import { acpMcpServers, codexMcpConfig } from "@mako/host/tools/mcp-runtime"

/**
 * Mako's own MCP servers (`tools/mcp-list.ts`): added once, every harness's launch gets them, a harness with its own
 * server of that name keeps its own; the list keeps no secret, refuses Mako's own names, and never overwrites a file it
 * couldn't read.
 */
const root = await mkdtemp(join(tmpdir(), "mako-mcp-list-"))
try {
  const file = join(root, "mcp-servers.json")
  const list = new McpList(file, memorySecrets())
  await list.change({ action: "put", server: { name: "linear", enabled: true, secrets: [], transport: "http", url: "https://mcp.linear.app/mcp" } })
  await list.change({ action: "put", server: { name: "files", enabled: true, secrets: [], transport: "stdio", command: "npx", args: ["-y", "@scope/files"] } })
  assert.deepEqual((await new McpList(file, memorySecrets()).servers()).map((server) => server.name), ["files", "linear"], "kept in the file, read back by another host")
  await assert.rejects(list.change({ action: "put", server: { name: "leaky", enabled: true, secrets: [], transport: "stdio", command: "server", args: ["--api-key", "abc123"] } }), /credentials in command arguments: Mako's list keeps no secret/)
  await assert.rejects(list.change({ action: "put", server: { name: "keyed", enabled: true, secrets: [], transport: "http", url: "https://example.com/mcp?token=abc" } }), /credentials in its URL/)
  await assert.rejects(list.change({ action: "put", server: { name: "mako", enabled: true, secrets: [], transport: "http", url: "https://example.com/mcp" } }), /Mako's own/)
  await assert.rejects(list.change({ action: "remove", name: "missing" }), /no server named missing/)
  await list.change({ action: "put", server: { name: "files-local", enabled: true, secrets: [], transport: "stdio", command: "npx", args: ["-y", "@scope/files"] }, replaces: "files" })
  await list.change({ action: "enable", name: "linear", enabled: false })
  assert.deepEqual(await list.servers(), [
    { name: "files-local", enabled: true, secrets: [], transport: "stdio", command: "npx", args: ["-y", "@scope/files"] },
    { name: "linear", enabled: false, secrets: [], transport: "http", url: "https://mcp.linear.app/mcp" },
  ], "renamed in place, switched off")
  assert.equal(JSON.parse(await readFile(file, "utf8")).version, 1)
  console.log("ok  Mako's list keeps its servers, refuses a secret and Mako's own names, renames and switches")

  // Every harness gets the list's servers; one whose own file has the name keeps its own; one switched off reaches none.
  // A stdio server each harness session starts itself, as the person chose for this one, goes through the projection.
  await list.change({ action: "enable", name: "linear", enabled: true })
  await list.change({ action: "share", name: "files-local", shared: false })
  await list.change({ action: "put", server: { name: "off", enabled: false, secrets: [], transport: "http", url: "https://example.com/off" } })
  const listed = await list.definitions()
  const clean: McpRegistrySnapshot = { cwd: root, generatedAt: 0, providers: [], servers: mergeMcpDefinitions(listed) }
  for (const harness of ["claude", "codex", "cursor", "grok", "devin", "opencode", "antigravity"])
    assert.deepEqual(projectedMcpServers(clean, harness, ["stdio", "http"]).map((server) => server.name).sort(), ["files-local", "linear"], `${harness} gets Mako's servers`)
  const claudeOwn = (args: string[]): McpDiscoveredDefinition => ({
    definition: { name: "files-local", transport: "stdio", command: "npx", args, envNames: [], headerNames: [], portable: true },
    origin: { provider: "claude", account: "default", scope: "user", provenance: "~/.claude.json" },
  })
  const same: McpRegistrySnapshot = { ...clean, servers: mergeMcpDefinitions([...listed, claudeOwn(["-y", "@scope/files"])]) }
  assert.deepEqual(projectedMcpServers(same, "claude", ["stdio", "http"]).map((server) => server.name), ["linear"], "Claude loads its own copy itself")
  assert.deepEqual(projectedMcpServers(same, "codex", ["stdio", "http"]).map((server) => server.name).sort(), ["files-local", "linear"])
  const drift: McpRegistrySnapshot = { ...clean, servers: mergeMcpDefinitions([...listed, claudeOwn(["other"])]) }
  assert.deepEqual(projectedMcpServers(drift, "codex", ["stdio", "http"]).map((server) => server.name), ["linear"], "a name two sources define differently is projected nowhere")
  assert.ok(!reachableMcpServers(clean, "claude", ["stdio", "http"]).some((server) => server.name === "off"), "a server switched off reaches no harness")
  assert.deepEqual(acpMcpServers(clean, "grok", ["stdio", "http", "sse"]).map((server) => server.name).sort(), ["files-local", "linear"])
  assert.deepEqual(Object.keys(z.record(z.string(), z.json()).parse(codexMcpConfig(clean).mcp_servers)).sort(), ["files-local", "linear"])
  console.log("ok  every harness's launch gets Mako's servers; a switched-off one reaches none")

  // A server that names a secret is never projected: every harness reaches it through Mako's endpoint once it's saved.
  await list.change({ action: "put", server: { name: "keyed", enabled: true, secrets: ["API_KEY"], transport: "stdio", command: "keyed-server", args: [] } })
  const keyed: McpRegistrySnapshot = { cwd: root, generatedAt: 0, providers: [], servers: mergeMcpDefinitions(await list.definitions()) }
  assert.ok(!projectedMcpServers(keyed, "codex", ["stdio", "http"]).some((server) => server.name === "keyed"), "no launch is handed its command")
  assert.ok(reachableMcpServers(keyed, "codex", ["stdio", "http"]).some((server) => server.name === "keyed"), "the menu offers it once its values are saved")
  keyed.servers = keyed.servers.map((server) => (server.name === "keyed" ? { ...server, missing: ["API_KEY"] } : server))
  assert.ok(!reachableMcpServers(keyed, "codex", ["stdio", "http"]).some((server) => server.name === "keyed"), "and not while one is missing")
  await assert.rejects(list.change({ action: "put", server: { name: "twice", enabled: true, secrets: ["KEY", "key"], transport: "stdio", command: "x", args: [] } }), /named once/)
  console.log("ok  a server that names a secret reaches harnesses only through Mako's endpoint")

  // A stdio server that runs once for every Thread is handed to no harness to start: every launch reaches the one
  // process through Mako's endpoint, as a server that names a secret does.
  await list.change({ action: "share", name: "files-local", shared: true })
  const shared: McpRegistrySnapshot = { cwd: root, generatedAt: 0, providers: [], servers: mergeMcpDefinitions(await list.definitions()) }
  assert.equal(shared.servers.find((server) => server.name === "files-local")?.origins[0]?.shared, true, "its card says it's shared")
  for (const harness of ["claude", "codex", "grok"]) {
    assert.ok(!projectedMcpServers(shared, harness, ["stdio", "http"]).some((server) => server.name === "files-local"), `${harness} isn't handed its command`)
    assert.ok(reachableMcpServers(shared, harness, ["stdio", "http"]).some((server) => server.name === "files-local"), `${harness}'s menu still offers it`)
  }
  assert.ok(!acpMcpServers(shared, "grok", ["stdio", "http", "sse"]).some((server) => server.name === "files-local"))
  assert.ok(!(("files-local") in z.record(z.string(), z.json()).parse(codexMcpConfig(shared).mcp_servers)))
  assert.deepEqual(list.served().map((server) => server.name), ["files-local", "keyed"], "every launch is served it through Mako")
  console.log("ok  a stdio server that runs once for every Thread reaches harnesses only through Mako's endpoint")

  // A project folder of several repositories was kept by its path before it had a portable identity. A server kept so
  // still reaches its Threads, in the folder or any of its repositories, now that they're named by the identity.
  // A repository of it is reached by the project's key, then by its own, which a server was kept by before it filed
  // under the project folder (`ProjectIdentities.keys`); a clone of that repository on its own has its own only.
  const identities = new Map([["/Users/someone/platform", ["github.com/acme/api/.."]], ["/Users/someone/platform/web", ["github.com/acme/api/..", "github.com/acme/web"]], ["/Users/someone/shop", ["github.com/acme/shop"]], ["/Users/someone/code/web", ["github.com/acme/web"]]])
  const scoped = new McpList(join(root, "scoped.json"), memorySecrets(), async (folder) => identities.get(folder) ?? [])
  await scoped.change({ action: "put", server: { name: "old-platform", enabled: true, secrets: [], transport: "http", url: "https://example.com/platform", auth: "oauth", project: "/Users/someone/platform" } })
  await scoped.change({ action: "put", server: { name: "platform", enabled: true, secrets: [], transport: "http", url: "https://example.com/folder", project: "github.com/acme/api/.." } })
  await scoped.change({ action: "put", server: { name: "everywhere", enabled: true, secrets: [], transport: "http", url: "https://example.com/all" } })
  await scoped.change({ action: "put", server: { name: "web-repo", enabled: true, secrets: [], transport: "http", url: "https://example.com/web", project: "github.com/acme/web" } })
  const reached = async (cwd: string) => (await scoped.definitions(cwd)).map((server) => server.definition.name).sort()
  assert.deepEqual(await reached("/Users/someone/platform/web"), ["everywhere", "old-platform", "platform", "web-repo"], "a repository of the folder reaches the server kept by the folder's path, and the one kept by its repository's key")
  assert.equal(await scoped.project("/Users/someone/platform/web"), "github.com/acme/api/..", "a server added there now is kept by the project's key")
  assert.deepEqual(await reached("/Users/someone/platform"), ["everywhere", "old-platform", "platform"], "the folder's other Threads don't reach one repository's server")
  assert.deepEqual(await reached("/Users/someone/code/web"), ["everywhere", "web-repo"], "and a clone of that repository on its own still does")
  assert.deepEqual(await reached("/Users/someone/shop"), ["everywhere"], "another project reaches none of them")
  assert.deepEqual(scoped.served("/Users/someone/platform/web").map((server) => server.name), ["old-platform"], "and a launch there is served it through Mako")
  assert.deepEqual(scoped.served("/Users/someone/shop"), [])
  console.log("ok  a server kept by a project folder's path, or by a repository's key before it filed under one, reaches the project it is now")

  // Whether a stdio server runs once for every Thread: the default, unless the person switched it, which this device
  // keeps beside the list and never in a definition that follows the account.
  const sharing = new McpList(join(root, "sharing.json"), memorySecrets())
  await sharing.change({ action: "put", server: { name: "ynab", enabled: true, secrets: [], transport: "stdio", command: "node", args: ["dist/index.js"] } })
  await sharing.change({ action: "put", server: { name: "repo-tool", enabled: true, secrets: [], project: "github.com/acme/web", transport: "stdio", command: "node", args: ["tool.mjs"] } })
  await sharing.change({ action: "put", server: { name: "remote", enabled: true, secrets: [], transport: "http", url: "https://example.com/mcp" } })
  const shares = async (each: McpList, name: string) => each.shares((await each.server(name))!)
  assert.deepEqual([await shares(sharing, "ynab"), await shares(sharing, "repo-tool"), await shares(sharing, "remote")], [true, false, false], "on for a server of every Thread, off for a project's, never for one Mako doesn't start")
  await sharing.change({ action: "share", name: "ynab", shared: false })
  await sharing.change({ action: "share", name: "repo-tool", shared: true })
  const reread = new McpList(join(root, "sharing.json"), memorySecrets())
  assert.deepEqual([await shares(reread, "ynab"), await shares(reread, "repo-tool")], [false, true], "the choice is kept in the file and read back")
  assert.ok((await reread.servers()).every((server) => !("shared" in server)), "and is no part of a server's definition")
  await sharing.change({ action: "put", server: { name: "budget", enabled: true, secrets: [], transport: "stdio", command: "node", args: ["dist/index.js"] }, replaces: "ynab" })
  assert.equal(await shares(sharing, "budget"), false, "a renamed server keeps its choice")
  await sharing.change({ action: "share", name: "repo-tool", shared: false })
  await sharing.change({ action: "remove", name: "budget" })
  assert.equal(JSON.parse(await readFile(join(root, "sharing.json"), "utf8")).shared, undefined, "a choice back at the default, or a removed server's, is forgotten")
  await assert.rejects(sharing.change({ action: "share", name: "remote", shared: true }), /only a server Mako starts/)
  console.log("ok  each stdio server is shared by default unless it's a project's, and the person's switch is kept on this device")

  // A file that isn't JSON: the launch reads no servers from it, and a change refuses rather than writing over it.
  const broken = join(root, "broken.json")
  await writeFile(broken, "{ not json")
  const unread = new McpList(broken, memorySecrets())
  assert.deepEqual(await unread.definitions(), [])
  await assert.rejects(unread.change({ action: "put", server: { name: "x", enabled: true, secrets: [], transport: "http", url: "https://example.com/mcp" } }))
  assert.equal(await readFile(broken, "utf8"), "{ not json", "the file is left as it was")
  console.log("ok  a list file Mako can't read is never written over")
} finally {
  await rm(root, { recursive: true, force: true })
}
