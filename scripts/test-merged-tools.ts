import assert from "node:assert/strict"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { LINK_VERSION } from "@mako/protocol"
import type { JsonValue } from "@mako/host/contracts/json"
import { asksNobody } from "@mako/host/contracts/apexes"
import { MERGED_TOOLS, MERGED_TOOLS_KEPT_UNTIL_LINK, readsOnly } from "@mako/host/contracts/merged-tools"
import { readOnlyMakoOption } from "@mako/host/harnesses/acp-access"
import { hideMergedTools } from "@mako/host/tools/compact-schema"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { registerEnvironmentTools, type EnvironmentTools } from "@mako/host/workspaces/environment-tools"
import { makoRegistrars } from "./lib/mako-tool-list.ts"

/**
 * Four `mako` tools merged into the tool each was a mode of (`MERGED_TOOLS`):
 * app_restart into app_start (restart), app_probe into app_status (probe), appearance_get into appearance_set (naming
 * nothing to change) and recipe_guide into recipe_save (guide). No listing names the old ones, every old name still
 * answers a call, each new mode does what its old tool did, a read-only mode asks nobody as the read-only tool did, and
 * the old names go at a recorded link version.
 */

// Listed: the tool each became, never the old name, for an agent of every role and before its turn.
const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, makoRegistrars("thread", { fullAccess: true }))
try {
  const grant = endpoint.mint("binding", "22222222-2222-4222-8222-222222222222")
  const client = new Client({ name: "test", version: "1.0.0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
  const { tools } = await client.listTools()
  const names = new Set(tools.map((tool) => tool.name))
  for (const [old, { into }] of MERGED_TOOLS) {
    assert.ok(!names.has(old), `${old} isn't listed`)
    assert.ok(names.has(into), `${into}, which ${old} became, is`)
    // Still answered: a session listed it before the merge. The stub behind every tool throws when it's called, so the
    // call reached the tool, not the SDK's "not found".
    const called = await client.callTool({ name: old, arguments: {} })
    const text = JSON.stringify(called.content)
    assert.doesNotMatch(text, /not found/i, `${old} still answers: ${text}`)
  }
  for (const name of ["agents_wait", "thread_history"]) {
    assert.ok(!names.has(name))
    const result = await client.callTool({ name, arguments: {} })
    assert.match(JSON.stringify(result.content), /not found/i, name + " must have no handler")
  }
  await client.close()
} finally {
  endpoint.close()
}

// Each mode calls what its old tool called, with the same arguments.
{
  const calls: string[] = []
  // SAFETY: each tool's handler only calls one of EnvironmentTools' methods and relays the text it resolves to.
  const tools = new Proxy({}, { get: (_target, method) => (...args: unknown[]) => {
    calls.push(`${String(method)}(${JSON.stringify(args.slice(1))})`)
    return Promise.resolve(`${String(method)} answered`)
  } }) as EnvironmentTools
  const server = hideMergedTools(new McpServer({ name: "mako", version: "test" }))
  registerEnvironmentTools(server, tools, () => "conversation")
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1.0.0" })
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
  const call = async (name: string, args: Record<string, JsonValue>) => {
    calls.length = 0
    const answer = await client.callTool({ name, arguments: args })
    return { calls: [...calls], answer: JSON.stringify(answer.content), failed: answer.isError === true }
  }
  assert.deepEqual((await call("app_start", { restart: true, target: "web" })).calls, (await call("app_restart", { target: "web" })).calls)
  assert.deepEqual((await call("app_start", { target: "web" })).calls, ['start([null,"web"])'], "without restart it only starts")
  assert.deepEqual((await call("app_status", { probe: true })).calls, (await call("app_probe", {})).calls)
  assert.deepEqual((await call("app_status", {})).calls, ['status([{"versions":false,"recipe":false}])'])
  assert.deepEqual((await call("recipe_save", { guide: "index" })).calls, (await call("recipe_guide", {})).calls, "the index is recipe_guide with no section")
  assert.deepEqual((await call("recipe_save", { guide: "save" })).calls, (await call("recipe_guide", { section: "save" })).calls)
  assert.deepEqual((await call("recipe_save", { version: 3, reason: "Go back" })).calls, ['restore([3,"Go back"])'], "saving is as it was")
  const mixed = await call("recipe_save", { guide: "index", version: 3, reason: "Go back" })
  assert.ok(mixed.failed && !mixed.calls.length, "a guide read saves nothing, and says so")
  const unexplained = await call("recipe_save", { version: 3 })
  assert.ok(unexplained.failed && /reason/.test(unexplained.answer) && !unexplained.calls.length, "a save still says why")
  const { tools: listed } = await client.listTools()
  assert.deepEqual(listed.filter((tool) => MERGED_TOOLS.has(tool.name)), [], "hideMergedTools lists none of the old names")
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

// The old names go once every build that listed them is replaced: at the recorded link version, this fails until then.
assert.ok(LINK_VERSION < MERGED_TOOLS_KEPT_UNTIL_LINK, `LINK_VERSION reached ${MERGED_TOOLS_KEPT_UNTIL_LINK}: remove MERGED_TOOLS' old names, their registrations and this check`)
console.log(`PASS: ${MERGED_TOOLS.size} merged tools are listed only as the tool each became, still answer by their old names until link ${MERGED_TOOLS_KEPT_UNTIL_LINK}, and their reads ask nobody`)
