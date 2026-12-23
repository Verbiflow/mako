import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { aesSealer, fileSecrets, memorySecrets, type Secrets } from "@mako/host/base/secrets"
import { GrantedSecrets } from "@mako/host/base/secret-grants"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"

/**
 * What Mako's hop adds to a call to a server on its list (`McpProxy`, `/servers/<name>`), against the same stand-in
 * server reached directly: an HTTP server with one header value, and a stdio server with one variable. Secrets are
 * kept as the host keeps them (sealed files, and the device's borrowing state on disk, where each value a Thread takes
 * is a lease), or in memory with `--memory`. `--leases` first fills the borrowing state with that many other leases, as
 * a Mac whose worktrees borrow files holds thousands (a megabyte for each 800 or so; filling is slow, a minute for 800).
 * Prints each path's p50 and p95 per `tools/call`, this process's CPU per call, and what starting a stdio server for a
 * grant costs. Stand-ins answer at once: what's timed is the hop.
 *
 *   npm run bench:mcp-proxy [-- --calls 300] [--memory] [--leases 800]
 */
const { values: options } = parseArgs({ options: { calls: { type: "string", default: "300" }, memory: { type: "boolean", default: false }, leases: { type: "string", default: "0" } } })
const calls = z.coerce.number().int().positive().parse(options.calls)
const seeded = z.coerce.number().int().nonnegative().parse(options.leases)
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-bench-mcp-proxy-")))
const VALUE = "bench-value"

const upstream = createServer((request, response) => {
  void (async () => {
    const mcp = new McpServer({ name: "stand-in", version: "1.0.0" })
    mcp.registerTool("echo", { description: "Answers at once.", inputSchema: { n: z.number().optional() } }, async () => ({ content: [{ type: "text", text: String(request.headers["x-api-key"] === VALUE) }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once("close", () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  })()
})
await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
const port = z.object({ port: z.number() }).parse(upstream.address()).port
const stdioServer = join(import.meta.dirname, "fixtures", "mcp-proxy", "stdio-server.mjs")

const key = randomBytes(32)
const inner: Secrets = options.memory ? memorySecrets() : fileSecrets(join(root, "secrets"), aesSealer({ available: async () => true, key: async () => key }))
const secrets = new GrantedSecrets(inner, options.memory ? undefined : join(root, "borrowing"))
const list = new McpList(join(root, "mcp-servers.json"), secrets)
const checkout = join(root, "checkout")
await mkdir(checkout)
const conversation = "11111111-1111-4111-8111-111111111111"
const proxy = new McpProxy({ list, cwd: () => checkout })
const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)

function stats(label: string, times: number[], cpuMicros: number) {
  const sorted = [...times].sort((left, right) => left - right)
  const at = (share: number) => (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0).toFixed(2)
  console.log(`  ${label}: p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, ${(cpuMicros / 1000 / times.length).toFixed(2)} ms of this process's CPU a call`)
}

async function timed(label: string, client: Client, tool: string) {
  for (let warm = 0; warm < 20; warm++) await client.callTool({ name: tool, arguments: {} })
  const times: number[] = []
  const cpu = process.cpuUsage()
  for (let call = 0; call < calls; call++) {
    const started = performance.now()
    await client.callTool({ name: tool, arguments: {} })
    times.push(performance.now() - started)
  }
  const spent = process.cpuUsage(cpu)
  stats(label, times, spent.user + spent.system)
}

const connect = async (url: string, token?: string) => {
  const client = new Client({ name: "bench", version: "1.0.0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {}))
  return client
}

try {
  await list.change({ action: "put", server: { name: "remote", enabled: true, secrets: ["X-Api-Key"], transport: "http", url: `http://127.0.0.1:${port}/mcp` } })
  await list.change({ action: "put", server: { name: "local", enabled: true, secrets: ["FIXTURE_TOKEN"], transport: "stdio", command: process.execPath, args: [stdioServer, "unused"] } })
  await list.change({ action: "secret", name: "remote", secret: "x-api-key", value: VALUE })
  await list.change({ action: "secret", name: "local", secret: "FIXTURE_TOKEN", value: VALUE })
  await list.missing()
  if (seeded) {
    await secrets.write("saved-key", "seed", VALUE)
    for (let each = 0; each < seeded; each++) await secrets.lend("saved-key", "seed", { thread: `seed-${each % 50}` }, "fills the state", `seed-${each}`)
  }
  const state = options.memory ? undefined : await stat(join(root, "borrowing", "state.json")).catch(() => undefined)
  console.log(`\n${calls} tools/call each, secrets ${options.memory ? "in memory" : `on disk (sealed files, borrowing state of ${((state?.size ?? 0) / 1e6).toFixed(2)} MB)`}`)

  const direct = await connect(`http://127.0.0.1:${port}/mcp`)
  await direct.callTool({ name: "echo", arguments: {} })
  await timed("HTTP, direct", direct, "echo")
  await direct.close()

  const grant = endpoint.mint("binding", conversation)
  const url = (name: string) => grant.servers!.find((server) => server.name === name)!.url
  const remote = await connect(url("remote"), grant.token)
  await timed("HTTP, through Mako", remote, "echo")
  await remote.close()

  const stdioDirect = new Client({ name: "bench", version: "1.0.0" })
  await stdioDirect.connect(new StdioClientTransport({ command: process.execPath, args: [stdioServer, "unused"], env: { FIXTURE_TOKEN: VALUE, PATH: process.env.PATH ?? "" } }))
  await timed("stdio, direct", stdioDirect, "whoami")
  await stdioDirect.close()

  const local = await connect(url("local"), grant.token)
  await timed("stdio, through Mako", local, "whoami")
  await local.close()

  // A stdio server for each grant, started as the grant is minted (`McpProxy.open`): until it answers a first call.
  const starts: number[] = []
  for (let launch = 0; launch < 10; launch++) {
    const started = performance.now()
    const each = endpoint.mint(`launch-${launch}`, conversation)
    const client = await connect(each.servers!.find((server) => server.name === "local")!.url, each.token)
    await client.callTool({ name: "whoami", arguments: {} })
    starts.push(performance.now() - started)
    await client.close()
    endpoint.revoke(`launch-${launch}`, conversation)
  }
  stats("a grant's stdio server, minted to first answer", starts, 0)
  const leases = await secrets.broker.leases({})
  console.log(`  leases kept: ${leases.length}`)
} finally {
  endpoint.close()
  upstream.close()
  await rm(root, { recursive: true, force: true })
}
