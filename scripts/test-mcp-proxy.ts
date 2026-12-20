import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { CreateMessageRequestSchema, ListRootsRequestSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { memorySecrets } from "@mako/host/base/secrets"
import { GrantedSecrets } from "@mako/host/base/secret-grants"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"

/**
 * The servers on Mako's list that name secrets, through the binding's endpoint (`tools/mcp-proxy.ts`): a grant is handed
 * only those whose values are saved; an HTTP server gets its headers filled by the host, a stdio server is started by
 * the host in the Thread's checkout with its own variables and none of the host's; a server missing a value answers
 * with which; a revoked grant reaches nothing.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-mcp-proxy-")))
const HEADER_VALUE = "http-secret-value"
const STDIO_VALUE = "stdio-secret-value"
const upstream = createServer((request, response) => {
  void (async () => {
    const mcp = new McpServer({ name: "fixture-http", version: "1.0.0" })
    mcp.registerTool("keyed", { description: "Whether the request carried its key." }, async () => ({
      content: [{ type: "text", text: String(request.headers["x-api-key"] === HEADER_VALUE && request.headers.authorization === undefined) }],
    }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once("close", () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  })()
})
await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
const port = z.object({ port: z.number() }).parse(upstream.address()).port
// The host's secrets as borrowing's vault (`GrantedSecrets`): a Thread takes a value only under a lease.
const secrets = new GrantedSecrets(memorySecrets())
const list = new McpList(join(root, "mcp-servers.json"), secrets)
const checkout = join(root, "checkout")
await mkdir(checkout)
const conversation = "11111111-1111-4111-8111-111111111111"
const other = "22222222-2222-4222-8222-222222222222"
const otherCheckout = join(root, "other-checkout")
await mkdir(otherCheckout)
let forwarded = 0
const proxy = new McpProxy({
  list,
  cwd: (id) => (id === conversation ? checkout : id === other ? otherCheckout : undefined),
  fetch: (url, init) => {
    forwarded++
    assert.equal(url, `http://127.0.0.1:${port}/mcp`)
    return fetch(url, init)
  },
})
const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)
const client = async (url: string, token: string) => {
  const connected = new Client({ name: "test", version: "1.0.0" })
  await connected.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  return connected
}
const TextContent = z.array(z.object({ text: z.string() }).loose())
const text = (result: Awaited<ReturnType<Client["callTool"]>>) => TextContent.parse(result.content)[0]!.text
try {
  await list.change({ action: "put", server: { name: "remote", enabled: true, secrets: ["X-Api-Key"], transport: "http", url: `http://127.0.0.1:${port}/mcp` } })
  await list.change({ action: "put", server: { name: "local", enabled: true, secrets: ["FIXTURE_TOKEN"], transport: "stdio", command: process.execPath, args: [join(import.meta.dirname, "fixtures", "mcp-proxy", "stdio-server.mjs"), createHash("sha256").update(STDIO_VALUE).digest("hex")] } })
  assert.deepEqual([...(await list.missing())], [["local", ["FIXTURE_TOKEN"]], ["remote", ["X-Api-Key"]]])
  const early = endpoint.mint("binding-early", conversation)
  assert.equal(early.servers, undefined, "a server missing a value isn't handed to a launch")
  console.log("ok  a launch is handed no server whose values aren't saved")

  // Reached directly while its value is missing: the client hears which value, in a JSON-RPC error.
  const base = new URL(early.computerUrl).origin
  const unreachable = new Client({ name: "test", version: "1.0.0" })
  await assert.rejects(unreachable.connect(new StreamableHTTPClientTransport(new URL(`${base}/servers/remote`), { requestInit: { headers: { Authorization: `Bearer ${early.token}` } } })), /remote needs X-Api-Key/)
  console.log("ok  a server missing a value says which, as an MCP error")

  await list.change({ action: "secret", name: "remote", secret: "x-api-key", value: HEADER_VALUE })
  await list.change({ action: "secret", name: "local", secret: "FIXTURE_TOKEN", value: STDIO_VALUE })
  const grant = endpoint.mint("binding", conversation)
  assert.deepEqual(grant.servers?.map((server) => server.name), ["local", "remote"])
  for (const server of grant.servers ?? []) assert.ok(!server.url.includes(String(port)) && !server.url.includes("secret"), "the launch holds Mako's endpoint, never the server's address or a value")

  const remote = await client(grant.servers!.find((server) => server.name === "remote")!.url, grant.token)
  assert.deepEqual((await remote.listTools()).tools.map((tool) => tool.name), ["keyed"])
  assert.equal(text(await remote.callTool({ name: "keyed", arguments: {} })), "true", "the host filled the header, and Mako's own token stayed behind")
  await remote.close()
  console.log("ok  an HTTP server is reached through Mako's endpoint with its header filled by the host")

  const local = await client(grant.servers!.find((server) => server.name === "local")!.url, grant.token)
  const said = text(await local.callTool({ name: "whoami", arguments: {} }))
  assert.equal(said, `KEYED:ok ${JSON.stringify({ cwd: homedir(), keys: [] })}`, "started in the person's home, a server of every Thread, with its own variable and none of Mako's")
  await local.close()
  console.log("ok  a stdio server is started by the host with only its own variables")

  // Each value went to the Thread under the device's grant: one lease per value for this grant, recorded by name.
  const leased = await secrets.broker.leases({ borrower: { thread: conversation } })
  const refs = (await secrets.broker.grants()).filter((each) => leased.some((lease) => lease.grant === each.id)).map((each) => each.resource.ref).sort()
  assert.deepEqual(refs, ["mcp-secret/local/fixture_token", "mcp-secret/remote/x-api-key"], "the Thread borrowed each server's value under its grant")
  assert.equal(leased.length, 2, "one lease a value for the grant, however many requests it made")
  assert.ok(!JSON.stringify(leased).includes(HEADER_VALUE) && !JSON.stringify(leased).includes(STDIO_VALUE), "a lease never holds a value")
  console.log("ok  each value reaches the Thread under a lease of the device's grant, recorded by name")

  // Revoke while the host is still preparing a request, after the endpoint checked the grant.
  const retiring = endpoint.mint("retiring", conversation)
  const values = list.values.bind(list)
  list.values = async (server, lease) => {
    const result = await values(server, lease)
    if (server.name === "remote") endpoint.revoke("retiring", conversation)
    return result
  }
  const before = forwarded
  const stopped = await fetch(`${base}/servers/remote`, { method: "POST", headers: { Authorization: `Bearer ${retiring.token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "keyed" } }) })
  list.values = values
  assert.equal(stopped.status, 502)
  assert.equal(forwarded, before, "a revoked grant cannot finish forwarding a pending call")
  console.log("ok  revoking a grant while preparing a call prevents the upstream request")

  list.bind("next")
  await list.change({ action: "put", server: { name: "remote", enabled: true, secrets: ["X-Api-Key"], transport: "http", url: "https://example.com/mcp" } })
  const previous = await fetch(`${base}/servers/remote`, { method: "POST", headers: { Authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })
  assert.equal(previous.status, 404, "a grant from before the switch cannot reach the new account's server of the same name")
  list.bind(undefined)
  endpoint.revoke("binding", conversation)
  const revoked = await fetch(grant.servers![0]!.url, { method: "POST", headers: { Authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })
  assert.equal(revoked.status, 401, "a revoked grant reaches nothing")
  console.log("ok  a revoked grant reaches no server on the list")

  await list.change({ action: "remove", name: "remote" })
  assert.equal(await secrets.read("mcp-secret", "remote/x-api-key"), null, "a removed server's values are forgotten")
  console.log("ok  removing a server forgets its values")

  await shared()
} finally {
  await proxy.stopAll()
  endpoint.close()
  upstream.close()
  await rm(root, { recursive: true, force: true })
}

/**
 * One process for every grant that would start the same one (`SharedStdioServers`): the same definition, values and
 * folder. Each session reaches it through a front of its own; what the server asks back goes to the session whose call
 * is in flight, and a changed list reaches every session.
 */
async function shared(): Promise<void> {
  const fixture = join(import.meta.dirname, "fixtures", "mcp-proxy", "shared-server.mjs")
  await list.change({ action: "put", server: { name: "shared", enabled: true, secrets: ["SHARED_TOKEN"], transport: "stdio", command: process.execPath, args: [fixture] } })
  await list.change({ action: "secret", name: "shared", secret: "SHARED_TOKEN", value: STDIO_VALUE })
  // One that isn't shared runs once a grant, in each Thread's checkout.
  await list.change({ action: "put", server: { name: "per-thread", enabled: true, secrets: ["SHARED_TOKEN"], transport: "stdio", command: process.execPath, args: [fixture] } })
  await list.change({ action: "secret", name: "per-thread", secret: "SHARED_TOKEN", value: STDIO_VALUE })
  assert.ok(list.shares((await list.server("shared"))!), "a server of every Thread is shared by default")
  assert.ok(!list.shares({ name: "project", enabled: true, secrets: [], project: "github.com/example/project", transport: "stdio", command: "node", args: ["server.js"] }), "a project's server isn't")
  assert.ok(!list.shares({ name: "relative", enabled: true, secrets: [], transport: "stdio", command: "node", args: ["./server.js"] }), "nor one that names a path in the checkout")
  await list.change({ action: "share", name: "per-thread", shared: false })
  // A server with no values that runs once for every Thread is served through Mako too, rather than handed to each harness.
  await list.change({ action: "put", server: { name: "plain", enabled: true, secrets: [], transport: "stdio", command: process.execPath, args: [fixture] } })

  const sessions: Client[] = []
  const heard: string[] = []
  const connect = async (grant: ReturnType<typeof endpoint.mint>, name: string, label: string) => {
    const connected = new Client({ name: label, version: "1.0.0" }, { capabilities: { sampling: {}, roots: {} } })
    connected.setRequestHandler(CreateMessageRequestSchema, (request) => ({ model: label, role: "assistant", content: { type: "text", text: `${label} answered ${JSON.stringify(request.params.messages[0]?.content)}` } }))
    connected.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: `file:///${label}` }] }))
    connected.setNotificationHandler(ToolListChangedNotificationSchema, () => void heard.push(label))
    await connected.connect(new StreamableHTTPClientTransport(new URL(grant.servers!.find((server) => server.name === name)!.url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    sessions.push(connected)
    return connected
  }
  const Said = z.object({ pid: z.number(), calls: z.number(), cwd: z.string() })
  const said = async (connected: Client) => Said.parse(JSON.parse(text(await connected.callTool({ name: "pid", arguments: {} }))))

  const first = endpoint.mint("shared-1", conversation)
  const second = endpoint.mint("shared-2", other)
  assert.deepEqual(first.servers?.map((server) => server.name), ["local", "per-thread", "plain", "shared"])
  const one = await connect(first, "shared", "one")
  const two = await connect(second, "shared", "two")
  const a = await said(one)
  const b = await said(two)
  assert.equal(a.pid, b.pid, "two Threads reach one process")
  assert.equal(b.calls, a.calls + 1, "and it answers both, one call after the other")
  assert.equal(a.cwd, homedir(), "a server of every Thread starts in the person's home, not one Thread's checkout")
  const running = proxy.running().find((each) => each.name === "shared")
  assert.deepEqual({ grants: running?.grants, sessions: running?.sessions }, { grants: 2, sessions: 2 })
  const plain = await connect(first, "plain", "plain")
  assert.notEqual((await said(plain)).pid, a.pid, "a server with other values is another process")
  assert.equal(proxy.running().filter((each) => each.name === "plain").length, 1)
  console.log("ok  two Threads' grants share one process of a server of every Thread, each through a session of its own")

  const p1 = await connect(first, "per-thread", "p1")
  const p2 = await connect(second, "per-thread", "p2")
  const [c1, c2] = [await said(p1), await said(p2)]
  assert.notEqual(c1.pid, c2.pid, "a server that isn't shared runs once a grant")
  assert.deepEqual([c1.cwd, c2.cwd], [checkout, otherCheckout], "each in its own Thread's checkout")
  console.log("ok  a server that isn't shared runs once a grant, in that Thread's checkout")

  // Each sampling request goes back to the session whose call made it.
  assert.match(text(await one.callTool({ name: "ask", arguments: { tag: "first" } })), /^one answered .*first/)
  assert.match(text(await two.callTool({ name: "ask", arguments: { tag: "second" } })), /^two answered .*second/)
  assert.equal(text(await two.callTool({ name: "roots", arguments: {} })), "file:///two", "roots/list goes to the calling session")
  // Both Threads calling at once: stdio doesn't say which call asks, so neither Thread's harness is asked the other's.
  const both = await Promise.all([one.callTool({ name: "ask", arguments: { tag: "first", wait: 300 } }), two.callTool({ name: "ask", arguments: { tag: "second", wait: 300 } })])
  for (const answer of both) assert.ok(answer.isError && !text(answer).includes("answered"), "a request two Threads' calls could have made is refused, never guessed")
  console.log("ok  sampling and roots/list go to the Thread whose call is in flight, and are refused when two Threads' are")

  const progress: number[] = []
  const slow = await one.callTool({ name: "slow", arguments: {} }, undefined, { onprogress: (each) => void progress.push(each.progress) })
  assert.equal(text(slow), "slow done")
  assert.deepEqual(progress, [1], "progress comes back under the session's own token")
  console.log("ok  a call's progress reaches the session that made it")

  await one.callTool({ name: "grow", arguments: {} })
  const by = Date.now() + 5000
  while (heard.length < 2 && Date.now() < by) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(heard.sort(), ["one", "two"], "every session hears the list changed")
  assert.ok((await two.listTools()).tools.some((tool) => tool.name === "grown"))
  console.log("ok  a changed tool list reaches every session")

  // One Thread closes: the other keeps the same process. Its grant's own servers stop with it.
  endpoint.revoke("shared-1", conversation)
  assert.equal((await said(two)).pid, a.pid, "the process outlives a grant another still holds")
  assert.equal(proxy.running().filter((each) => each.name === "per-thread").length, 1, "the closed grant's own copy stopped")
  endpoint.revoke("shared-2", other)
  assert.equal(proxy.running().find((each) => each.name === "shared")?.grants, 0, "nobody holds it, and it lingers")
  // A Thread that opens within the linger joins the same process instead of starting it again.
  const third = endpoint.mint("shared-3", conversation)
  assert.equal((await said(await connect(third, "shared", "three"))).pid, a.pid, "a launch soon after joins the lingering process")
  endpoint.revoke("shared-3", conversation)
  console.log("ok  a shared process outlives one grant, lingers after the last, and a new launch joins it")
  await Promise.all(sessions.map((each) => each.close().catch(() => undefined)))
  await list.change({ action: "remove", name: "shared" })
  await list.change({ action: "remove", name: "per-thread" })
  await list.change({ action: "remove", name: "plain" })
}
