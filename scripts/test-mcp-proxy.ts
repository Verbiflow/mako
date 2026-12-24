import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import type { LeaseEvent } from "@mako/protocol/borrow"
import { memorySecrets } from "@mako/host/base/secrets"
import { GrantedSecrets } from "@mako/host/base/secret-grants"
import { openedSecrets } from "@mako/host/base/host-secrets"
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
// Handed through the facade the host gives its domains (`openedSecrets`), as a real host's list is.
const list = new McpList(join(root, "mcp-servers.json"), openedSecrets(() => secrets))
const checkout = join(root, "checkout")
await mkdir(checkout)
const conversation = "11111111-1111-4111-8111-111111111111"
let forwarded = 0
/** The login shell's PATH as the host reads it (`LoginPath`), which an app opened from the Finder doesn't have. */
const loginBin = join(root, "login-bin")
const proxy = new McpProxy({
  list,
  cwd: (id) => (id === conversation ? checkout : undefined),
  path: async () => `${loginBin}${delimiter}${process.env.PATH ?? ""}`,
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
/** Waits for what a closed grant does after it closed (its servers stop, then its leases are released). */
async function until(done: () => Promise<boolean>): Promise<void> {
  for (const started = Date.now(); !(await done()); await new Promise((resolve) => setTimeout(resolve, 10)))
    if (Date.now() - started > 5000) throw new Error("timed out waiting")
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
  assert.equal(said, `KEYED:ok ${JSON.stringify({ cwd: checkout, keys: ["MAKO_STARTED_BY"], path: loginBin })}`, "started in the Thread's checkout on the login PATH, with its own variable and of Mako's only the mark it's ended by, which grants nothing")
  await local.close()
  console.log("ok  a stdio server is started by the host in the Thread's checkout on the login PATH, with only its own variables")

  // Each value went to the Thread under the device's grant: one lease per value for this grant, recorded by name.
  const leased = await secrets.broker.leases({ borrower: { thread: conversation } })
  const refs = (await secrets.broker.grants()).filter((each) => leased.some((lease) => lease.grant === each.id)).map((each) => each.resource.ref).sort()
  assert.deepEqual(refs, ["mcp-secret/local/fixture_token", "mcp-secret/remote/x-api-key"], "the Thread borrowed each server's value under its grant")
  assert.equal(leased.length, 2, "one lease a value for the grant, however many requests it made")
  assert.ok(!JSON.stringify(leased).includes(HEADER_VALUE) && !JSON.stringify(leased).includes(STDIO_VALUE), "a lease never holds a value")
  console.log("ok  each value reaches the Thread under a lease of the device's grant, recorded by name")

  // A grant's leases are released as it closes; another launch of the same Thread, open at once, keeps its own.
  const grantLeases = async (token: string) => {
    const prefix = `mcp-proxy:${createHash("sha256").update(token).digest("hex").slice(0, 16)}:`
    const events: LeaseEvent[] = []
    for await (const event of secrets.broker.events()) if (event.correlationId?.startsWith(prefix)) events.push(event)
    const ids = new Set(events.flatMap((event) => (event.lease ? [event.lease] : [])))
    const live = (await secrets.broker.leases({ borrower: { thread: conversation } })).filter((lease) => ids.has(lease.id)).map((lease) => lease.id).sort()
    return { live, released: events.filter((event) => event.event === "released").length }
  }
  const remoteUrl = grant.servers!.find((server) => server.name === "remote")!.url
  const callRemote = async (token: string) => {
    const connected = await client(remoteUrl, token)
    try {
      return text(await connected.callTool({ name: "keyed", arguments: {} }))
    } finally {
      await connected.close()
    }
  }
  const localUrl = grant.servers!.find((server) => server.name === "local")!.url
  const callLocal = async (token: string) => {
    const connected = await client(localUrl, token)
    try {
      return text(await connected.callTool({ name: "whoami", arguments: {} }))
    } finally {
      await connected.close()
    }
  }
  const closing = endpoint.mint("closing", conversation)
  const staying = endpoint.mint("staying", conversation)
  assert.equal(await callRemote(closing.token), "true")
  assert.equal(await callRemote(staying.token), "true")
  // Its handshake was kept from the first launch: the stdio server hasn't started, so its value isn't lent yet.
  assert.equal((await grantLeases(closing.token)).live.length, 1, "a stdio server that hasn't started borrows nothing")
  assert.match(await callLocal(closing.token), /^KEYED:ok /)
  assert.match(await callLocal(staying.token), /^KEYED:ok /)
  const closingBefore = await grantLeases(closing.token)
  const stayingBefore = await grantLeases(staying.token)
  // Its stdio server's value, lent as it started on its first call, and its HTTP server's.
  assert.equal(closingBefore.live.length, 2, "each launch borrows each value under a lease of its own")
  assert.equal(stayingBefore.live.length, 2)
  assert.ok(!closingBefore.live.some((id) => stayingBefore.live.includes(id)), "no lease is shared between launches")
  endpoint.revoke("closing", conversation)
  await until(async () => (await grantLeases(closing.token)).released === 2)
  assert.deepEqual(await grantLeases(closing.token), { live: [], released: 2 }, "a closed grant's leases are released, the log saying so")
  assert.deepEqual(await grantLeases(staying.token), stayingBefore, "another live launch's leases of the same values stay")
  assert.equal(await callRemote(staying.token), "true", "and it's still answered")
  assert.deepEqual(await grantLeases(staying.token), stayingBefore, "under the leases it had: none new")
  endpoint.revoke("staying", conversation)
  await until(async () => (await grantLeases(staying.token)).released === 2)
  console.log("ok  a grant's leases are released as it closes, and only its own: another launch open at once keeps its leases")

  // Revoke while the host is still preparing a request, after the endpoint checked the grant.
  const retiring = endpoint.mint("retiring", conversation)
  assert.match(await callLocal(retiring.token), /^KEYED:ok /)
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
  await until(async () => (await grantLeases(retiring.token)).live.length === 0)
  assert.equal((await grantLeases(retiring.token)).released, 2, "its leases are released")
  // Closed before the value is lent: the release as it closed found nothing to release, so the lease is released after.
  const late = endpoint.mint("late", conversation)
  assert.match(await callLocal(late.token), /^KEYED:ok /)
  await until(async () => (await grantLeases(late.token)).live.length === 1)
  list.values = async (server, lease) => {
    if (server.name === "remote") {
      endpoint.revoke("late", conversation)
      // Lent once the release as it closed is done: its stdio server's lease is released.
      await until(async () => (await grantLeases(late.token)).released === 1)
    }
    return values(server, lease)
  }
  const lateAnswer = await fetch(`${base}/servers/remote`, { method: "POST", headers: { Authorization: `Bearer ${late.token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "keyed" } }) })
  list.values = values
  assert.equal(lateAnswer.status, 502)
  await until(async () => (await grantLeases(late.token)).released === 2)
  assert.deepEqual((await grantLeases(late.token)).live, [], "a value lent after its grant closed is released too")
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
} finally {
  endpoint.close()
  upstream.close()
  await rm(root, { recursive: true, force: true })
}
