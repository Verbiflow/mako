import assert from "node:assert/strict"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { startConversationMcp, type MakoTools } from "@mako/host/tools/conversation-mcp"

/**
 * The `mako` server an HTTP harness reaches is registered once for each set of inputs a grant's requests have
 * (`RegisteredFrom`), not for every request. What a registrar reads as it registers is among them, so a change to it
 * lists the tools it registers now; inputs seen before answer with the server registered from them; a new fit of the
 * person's servers registers again; each call still checks its turn; and a cached listing still says what the agent
 * was listed (`listed`, `readOnlyTool`). Without them, every request's server is registered whole, as before.
 */

let role = "thread"
let inTurn = true
let registered = 0
const asked: string[] = []
// What a registrar reads as it registers: here the role, which decides whether `report` is listed.
const tools: MakoTools = (server, conversationId) => {
  registered += 1
  server.registerTool("status", { description: "Says the role.", inputSchema: z.object({}).strict(), annotations: { readOnlyHint: true } }, () =>
    ({ content: [{ type: "text", text: `${conversationId()} ${role}` }] }))
  if (role === "fin") server.registerTool("report", { description: "Reports.", inputSchema: z.object({ summary: z.string() }).strict() }, ({ summary }) =>
    ({ content: [{ type: "text", text: summary }] }))
}
const owner = {
  authorizeAgent() {
    if (!inTurn) throw new Error("No turn is active")
  },
}

const servers = await startConversationMcp(owner, async () => null, [tools], undefined, undefined, undefined, undefined, undefined, (conversation, authorized) => {
  const inputs = JSON.stringify([role, (() => {
    try {
      return authorized() === conversation
    } catch {
      return false
    }
  })()])
  asked.push(inputs)
  return inputs
})
const whole = await startConversationMcp(owner, async () => null, [tools])
try {
  const grant = servers.mint("binding", "conversation")
  const connect = async (url: string, token: string) => {
    const client = new Client({ name: "agent", version: "1.0.0" })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    return client
  }
  const before = registered
  const client = await connect(grant.makoUrl!, grant.token)
  const names = async () => (await client.listTools()).tools.map((tool) => tool.name)

  // Registered once for these inputs, however many requests ask; a listing kept still says what was listed.
  assert.deepEqual(await names(), ["status"])
  assert.deepEqual(await names(), ["status"])
  assert.equal(registered - before, 1, "two listings and a handshake with the same inputs register once")
  assert.deepEqual([...servers.listed("conversation") ?? []], ["status"], "a kept listing is still the agent's")
  assert.ok(grant.readOnlyTool?.("status"), "and still says which tools only read")
  const called = await client.callTool({ name: "status", arguments: {} })
  assert.deepEqual(called.content, [{ type: "text", text: "conversation thread" }])
  assert.equal(registered - before, 1, "a call answers with the server registered for its inputs")

  // What a registrar reads changed: the next request lists what it registers now.
  role = "fin"
  assert.deepEqual(await names(), ["status", "report"], "a new role lists its own tools")
  assert.equal(registered - before, 2)
  assert.deepEqual((await client.callTool({ name: "report", arguments: { summary: "done" } })).content, [{ type: "text", text: "done" }])
  assert.ok(servers.listed("conversation")?.has("report"), "what was listed last is the agent's")
  // Back to inputs seen before: their server answers, nothing registers.
  role = "thread"
  assert.deepEqual(await names(), ["status"])
  assert.equal(registered - before, 2, "inputs seen before aren't registered again")
  assert.ok(!servers.listed("conversation")?.has("report"), "and its listing is the agent's again")

  // Between turns the grant lists (a harness reads its tools as it opens), but a call still needs a turn.
  inTurn = false
  assert.deepEqual(await names(), ["status"], "a listing before a turn")
  assert.equal(registered - before, 3, "before a turn is an input of its own (pull_request_merge's words follow it)")
  const refused = await client.callTool({ name: "status", arguments: {} }).then((answer) => JSON.stringify(answer), String)
  assert.match(refused, /No turn is active/, "a call from a kept server still checks the turn")
  inTurn = true

  // A new fit of the person's servers registers again: more_tools reaches the servers it was registered with.
  await grant.fitTools?.([], 56_000, { cwd: process.cwd(), env: {} })
  await names()
  assert.equal(registered - before, 4, "a new fit registers the server again")
  await client.close()

  // Without them, every request's server is registered whole.
  const plain = whole.mint("binding", "conversation")
  const plainClient = await connect(plain.makoUrl!, plain.token)
  const counted = registered
  await plainClient.listTools()
  await plainClient.listTools()
  assert.ok(registered - counted >= 2, "a host that doesn't say them registers each request's server")
  await plainClient.close()

  // A grant revoked is refused before any server is built.
  servers.revoke("binding", "conversation")
  const gone = await fetch(grant.makoUrl!, { method: "POST", headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })
  assert.equal(gone.status, 401)
} finally {
  servers.close()
  whole.close()
}
assert.ok(asked.length > 0)
console.log("PASS: the mako server is registered once for what its tools are registered from, and again when that changes")
