import assert from "node:assert/strict"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { AGENT_TOOL_ROLES } from "@mako/host/contracts/agent-tools"
import type { JsonValue } from "@mako/host/contracts/json"
import { asksNobody } from "@mako/host/contracts/apexes"
import { readsOnly } from "@mako/host/contracts/merged-tools"
import { readOnlyMakoOption } from "@mako/host/harnesses/acp-access"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { registerEnvironmentTools, type EnvironmentTools } from "@mako/host/workspaces/environment-tools"
import { makoRegistrars } from "./lib/mako-tool-list.ts"

// A stale client can skip tools/list. Check dispatch on the same HTTP server a harness calls.
const retired = ["app_restart", "app_probe", "appearance_get", "recipe_guide", "agents_wait", "thread_history"]
for (const role of AGENT_TOOL_ROLES) {
  const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, makoRegistrars(role, { fullAccess: true }))
  const client = new Client({ name: "test", version: "1.0.0" })
  try {
    const grant = endpoint.mint("binding", "22222222-2222-4222-8222-222222222222")
    await client.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    const { tools } = await client.listTools()
    const names = new Set(tools.map((tool) => tool.name))
    for (const name of retired) {
      assert.ok(!names.has(name), `${role} must not list ${name}`)
      const result = await client.callTool({ name, arguments: {} })
      assert.equal(result.isError, true)
      assert.match(JSON.stringify(result.content), /not found/i, `${name} must have no handler`)
    }
    for (const name of ["app_start", "app_status", "recipe_save", "wait", "thread_search", "thread_read"]) {
      assert.ok(names.has(name), `${role} lists ${name}`)
    }
    assert.equal(names.has("appearance_set"), role === "thread" || role === "lead")
  } finally {
    await client.close()
    endpoint.close()
  }
}

// Each mode calls what its old tool called, with the same arguments.
{
  const calls: string[] = []
  // SAFETY: each tool's handler only calls one of EnvironmentTools' methods and relays the text it resolves to.
  const tools = new Proxy({}, { get: (_target, method) => (...args: unknown[]) => {
    calls.push(`${String(method)}(${JSON.stringify(args.slice(1))})`)
    return Promise.resolve(`${String(method)} answered`)
  } }) as EnvironmentTools
  const server = new McpServer({ name: "mako", version: "test" })
  registerEnvironmentTools(server, tools, () => "conversation")
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1.0.0" })
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
  const call = async (name: string, args: Record<string, JsonValue>) => {
    calls.length = 0
    const answer = await client.callTool({ name, arguments: args })
    return { calls: [...calls], answer: JSON.stringify(answer.content), failed: answer.isError === true }
  }
  assert.deepEqual((await call("app_start", { restart: true, target: "web" })).calls, ['restart([null,"web"])'])
  assert.deepEqual((await call("app_start", { target: "web" })).calls, ['start([null,"web"])'], "without restart it only starts")
  assert.deepEqual((await call("app_status", { probe: true })).calls, ['probe([])'])
  assert.deepEqual((await call("app_status", {})).calls, ['status([{"versions":false,"recipe":false}])'])
  assert.deepEqual((await call("recipe_save", { guide: "index" })).calls, ['guide([null])'])
  assert.deepEqual((await call("recipe_save", { guide: "save" })).calls, ['guide(["save"])'])
  assert.deepEqual((await call("recipe_save", { version: 3, reason: "Go back" })).calls, ['restore([3,"Go back"])'], "saving is as it was")
  const mixed = await call("recipe_save", { guide: "index", version: 3, reason: "Go back" })
  assert.ok(mixed.failed && !mixed.calls.length, "a guide read saves nothing, and says so")
  const unexplained = await call("recipe_save", { version: 3 })
  assert.ok(unexplained.failed && /reason/.test(unexplained.answer) && !unexplained.calls.length, "a save still says why")
  await client.close()
}

// A read-only mode asks nobody, at any access, as the read-only tool it replaced didn't (`asksNobody`, agy's
// `readOnlyMakoOption`); every other call of the same tool asks as it did.
for (const [tool, input] of [["wait", { action: "hold", on: [{ fin: "a" }] }], ["recipe_save", { guide: "index" }], ["appearance_set", {}], ["appearance_set", { tokens: true }]] as const) {
  assert.ok(readsOnly(tool, input) && asksNobody(tool, input), `${tool} ${JSON.stringify(input)} only reads`)
}
for (const [tool, input] of [["wait", { description: "Waiting for CI", on: [{ pull: "o/r#1" }] }], ["wait", {}], ["recipe_save", { recipe: {}, reason: "x" }], ["recipe_save", { guide: "index", version: 2 }], ["appearance_set", { theme: "Abyss" }], ["appearance_set", { save: true }], ["app_start", { restart: true }]] as const) {
  assert.ok(!readsOnly(tool, input) && !asksNobody(tool, input), `${tool} ${JSON.stringify(input)} asks as before`)
}
const options = [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }]
const listedReadOnly = (tool: string) => tool === "app_status"
assert.equal(readOnlyMakoOption("wait", listedReadOnly, options, { action: "hold" }), "allow", "agy's ask for a held wait is answered")
assert.equal(readOnlyMakoOption("wait", listedReadOnly, options, { action: "start" }), undefined, "an armed wait is the person's, as before")
assert.equal(readOnlyMakoOption("wait", listedReadOnly, options), undefined, "a request without its input reads nothing")
assert.equal(readOnlyMakoOption("app_status", listedReadOnly, options, { probe: true }), "allow")

for (const tool of ["recipe_save", "appearance_set"]) {
  const read = tool === "recipe_save" ? { guide: "index" } : { tokens: true }
  const write = tool === "recipe_save" ? { version: 2 } : { theme: "Abyss" }
  assert.equal(readOnlyMakoOption(tool, listedReadOnly, options, read), "allow")
  assert.equal(readOnlyMakoOption(tool, listedReadOnly, options, write), undefined)
}
assert.equal(readOnlyMakoOption("app_start", listedReadOnly, options, { restart: true }), undefined)
console.log("PASS: six retired names absent and uncallable for every role, canonical modes keep their access checks")
