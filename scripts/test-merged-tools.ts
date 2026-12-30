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
import { registerWorkspaceTools, type WorkspaceTools } from "@mako/host/workspaces/tools"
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
  let allowed = true
  let fail = ""
  let revoke = ""
  const authorize = () => {
    if (!allowed) throw new Error("revoked")
    return "conversation"
  }
  // SAFETY: these handlers only call methods that return text. The proxy records each call before answering.
  const tools = new Proxy({}, { get: (_target, method) => (...args: unknown[]) => {
    calls.push(`${String(method)}(${JSON.stringify(args.slice(1))})`)
    if (calls.at(-1) === revoke) allowed = false
    if (calls.at(-1) === fail) throw new Error("fixture failure")
    return Promise.resolve(`${String(method)} answered`)
  } }) as EnvironmentTools & WorkspaceTools
  const server = new McpServer({ name: "mako", version: "test" })
  registerEnvironmentTools(server, tools, authorize)
  registerWorkspaceTools(server, tools, authorize)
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
  for (const recipe of [true, false]) for (const versions of [true, false]) for (const probe of [true, false]) {
    const result = await call("app_status", { recipe, versions, probe })
    const status = `status(${JSON.stringify([{ versions, recipe }])})`
    assert.deepEqual(result.calls, [...!probe || recipe || versions ? [status] : [], ...probe ? ["probe([])"] : []])
    if (probe && (recipe || versions)) assert.match(result.answer, /status answered.*Subsequent probe.*probe answered/)
  }
  fail = "probe([])"
  const partial = await call("app_status", { probe: true, recipe: true })
  assert.ok(partial.failed && /status answered.*probe failed.*fixture failure/.test(partial.answer))
  fail = ""
  assert.deepEqual((await call("port_holder", { port: 1 })).calls, ["port([1])"])
  const ports = [65535, 1, 1, 8, 7, 6, 5, 4, 3, 2]
  const batch = await call("port_holder", { port: ports })
  assert.deepEqual(batch.calls, ports.map(port => `port([${port}])`))
  assert.deepEqual(batch.answer.match(/Port [0-9]+/g), ports.map(port => `Port ${port}`))
  for (const port of [0, 65536, [], [...ports, 1], [1, 0], [1, 1.5], [2, "3"]]) {
    const bad = await call("port_holder", { port })
    assert.ok(bad.failed && !bad.calls.length)
  }
  fail = "port([2])"
  const stopped = await call("port_holder", { port: [1, 2, 3] })
  assert.deepEqual(stopped.calls, ["port([1])", fail])
  assert.ok(stopped.failed && /Port 1.*port answered.*Port 2 failed/.test(stopped.answer))
  revoke = "port([1])"
  const revoked = await call("port_holder", { port: [1, 2] })
  assert.deepEqual(revoked.calls, [revoke])
  assert.ok(revoked.failed && /revoked/.test(revoked.answer) && !revoked.answer.includes("answered"))
  assert.deepEqual((await call("port_holder", { port: [1] })).calls, [])
  allowed = true
  fail = 'start([["web","api"],null])'
  const failed = await call("app_start", { processes: ["web", "api"] })
  assert.ok(failed.failed && failed.calls.length === 1 && failed.answer.includes("fixture failure"))
  fail = ""
  for (const [name, field, bad, good, count] of [
    ["app_start", "processes", {}, "web", 20],
    ["worktree_bring", "entries", "file", { path: "file" }, 20],
    ["worktree_bring", "putBack", {}, "file", 100],
  ] as const) {
    const wrong = await call(name, { [field]: Array.from({ length: count }, () => bad) })
    assert.ok(wrong.failed && !wrong.calls.length && wrong.answer.includes(`indices 0..${count - 1}`) && wrong.answer.includes(field))
    assert.equal((await call(name, { [field]: [good] })).calls.length, 1)
  }
  for (const processes of [[1], [1, {}], [1, "ok", 1]]) {
    const bad = await call("app_start", { processes })
    assert.ok(bad.failed && !bad.calls.length && !bad.answer.includes("indices") && bad.answer.includes("processes[0]"), bad.answer)
  }
  const oversized = await call("app_start", { processes: Array.from({ length: 21 }, () => 1) })
  assert.ok(oversized.failed && !oversized.calls.length && /<=20 items at processes/.test(oversized.answer))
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
