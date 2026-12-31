import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { FinDefaultsStore } from "@mako/host/harnesses/fin-defaults"
import { routingSettings } from "@mako/host/contracts/limit-policy"
import { AgentAskGate, registerThreadTools, ThreadActTool, ThreadMoveAnswerSchema } from "@mako/host/conversations"
import { registerAgentTools, AgentAnswerSchema } from "@mako/host/conversations/agent-tools"
import { AgentsWorld, STARTABLE } from "./lib/agents-world.ts"

const root = mkdtempSync(join(tmpdir(), "own-model-"))
const preferences = {
  owner: "a".repeat(64), value: () => undefined, change: () => assert.fail(), edit: () => assert.fail(), offerEach: () => assert.fail(),
}
const routing = new FinDefaultsStore(join(root, "fin-defaults.json"), preferences)
function setRouting(modelRouting: boolean) {
  routing.limitApproval({ ...routing.limitApproval(), modelRouting })
}
const models = ["basic", "fast", "deep-1", "deep-2", "offline"].map(id => ({
  id, label: id === "deep-2" ? "Deep Two" : id, options: [], ...(id === "offline" && { unavailable: "Unavailable" }),
}))
let login = "original"
let spent = false
let catalogs = 0
let nested = ""
let failedHandoff = false
const turn = Promise.withResolvers<void>()
const world = new AgentsWorld({
  root, catalogs: { [STARTABLE[0]]: models }, refusePrompt: () => {
    if (failedHandoff) setRouting(false)
    return undefined
  },
  script: async ({ world, caller, conversation, text, harness }) => {
    if (text.includes("lost response")) {
      turn.resolve()
      await world.hold(conversation)
    }
    if (!text.includes("choose") && !text.includes("change it")) return "ready"
    const gate = new AgentAskGate(world.live.asks)
    const tool = new ThreadActTool({
      gate, tier: () => "ask", threadOf: () => undefined, invoke: async () => assert.fail(),
      conversationOf: session => caller.kind === "agent" && session === caller.session ? conversation : undefined,
      model: (id, key, asked) => world.live.models.select(id, key, asked),
    })
    assert.ok("refused" in await tool.act(caller, { action: "model", conversation: "another", clientKey: "foreign" }))
    const server = new McpServer({ name: "mako", version: "1" })
    registerThreadTools(server, { caller: () => caller, invoke: async (channel, args) => {
      assert.equal(channel, "mako:threads-act")
      const [who, input] = hostCallSchema("mako:threads-act").parse(args)
      return ThreadMoveAnswerSchema.parse(await tool.act(who, input))
    } }, conversation === nested ? "fin" : "thread")
    const [host, peer] = InMemoryTransport.createLinkedPair()
    await server.connect(host)
    const client = new Client({ name: "scripted", version: "1" })
    await client.connect(peer)
    try {
      const listed = (await client.listTools()).tools.find(item => item.name === "thread")
      assert.ok(listed?.inputSchema.properties?.model)
      assert.ok(!listed.inputSchema.properties.conversation)
      assert.match(listed.description ?? "", /change it to X/)
      const tools = { mako: { thread: async (input: { model?: string; clientKey: string }) => {
        const reply = await client.callTool({ name: "thread", arguments: { action: "model", ...input } })
        return JSON.stringify(reply.content)
      } } }
      const list = await tools.mako.thread({ clientKey: "list" })
      assert.match(list, /preferred.*fast.*basic.*other.*deep-1.*deep-2/)
      assert.doesNotMatch(list, /offline/)
      for (const model of ["deep", "missing", "offline"]) assert.match(await tools.mako.thread({ model, clientKey: model }), /refused/)
      if (conversation !== nested) assert.match(await tools.mako.thread({ model: "basic", clientKey: "same" }), /unchanged/)
      const model = text.includes("change it") ? "Deep Two" : text.includes("wider") ? "deep-1" : "fast"
      const input = { model, clientKey: randomUUID() }
      const answer = await tools.mako["thread"](input)
      if (text.includes("disabled")) assert.match(answer, /routing is off/)
      else {
        assert.match(answer, /selected.*next ordinary message/)
        assert.match(await tools.mako.thread(input), /No change was repeated/)
        assert.match(await tools.mako.thread({ ...input, model: "other" }), /refused/)
      }
      assert.equal(gate.open(conversation).length, 0)
      if (harness === STARTABLE[0] && text.includes("change it")) console.log(text, list, answer)
    } finally {
      await client.close()
      await server.close()
    }
    return "done"
  },
})
function configure() {
  world.live.models.access = {
    owner: () => preferences.owner, routing: () => routingSettings(routing.limitApproval()).modelRouting,
    login: async () => login,
    catalog: async id => {
      catalogs++
      const harness = world.live.session(id)!.harness
      return { models, order: [{ harness, model: "fast" }, { harness }], preferred: "basic" }
    },
    validate: async () => !spent,
  }
}
async function send(id: string, message: string) {
  world.say(id, message)
  await world.settle(70)
}
async function child(id: string, name: string) {
  const result = await world.agents.start(world.caller(id), { name, clientKey: name, harness: STARTABLE[0], cwd: root, brief: { objective: "Check the work" }, wake: "never" })
  assert.ok("conversation" in result && result.conversation, JSON.stringify(result))
  await world.settle(70)
  return result.conversation
}
try {
  configure()
  const apex = await world.apex(STARTABLE[0])
  const parent = await child(apex.conversation, "coordinator")
  nested = await child(parent, "tester")
  for (const harness of STARTABLE) {
    const { conversation: id } = await world.apex(harness, "ask", { model: "basic" })
    const placement = world.store.journalPlacement(id)
    await send(id, "choose disabled")
    await send(id, "hey just change it to Deep Two")
    const receipt = world.live.snapshot(id)?.requests.at(-1)?.nextModel
    assert.ok(receipt && receipt.model === "deep-2")
    const count = catalogs
    await world.restart()
    configure()
    const repeated = await world.live.models.select(id, receipt.key, receipt.asked)
    assert.match(JSON.stringify(repeated), /No change was repeated/)
    assert.equal(catalogs, count)
    const request = world.say(id, "continue")
    await world.settle(70)
    assert.equal(world.prompts.at(-1)?.settings?.model, "deep-2")
    assert.deepEqual(world.store.journalPlacement(id), placement)
    const sent = world.prompts.length
    world.live.submit(id, request, "continue")
    assert.equal(world.prompts.length, sent)
    assert.equal(catalogs, count)
  }
  setRouting(true)
  await send(nested, "choose for speed")
  await send(nested, "continue")
  assert.equal(world.prompts.at(-1)?.settings?.model, "fast")
  await send(nested, "choose wider for this analysis")
  await send(nested, "continue")
  assert.equal(world.prompts.at(-1)?.settings?.model, "deep-1")
  // The parent can retune its own idle Fin through the existing move door, under the same catalog.
  const server = new McpServer({ name: "mako", version: "1" })
  registerAgentTools(server, { caller: () => world.caller(parent), filled: () => ({ cwd: root }), invoke: async (channel, args) => {
    assert.equal(channel, "mako:agents-move")
    const [who, input] = hostCallSchema("mako:agents-move").parse(args)
    return AgentAnswerSchema.parse(await world.agents.move(who, input))
  } }, "fin-lead")
  const [host, peer] = InMemoryTransport.createLinkedPair()
  await server.connect(host)
  const client = new Client({ name: "parent", version: "1" })
  await client.connect(peer)
  try {
    const move = (model: string) => client.callTool({ name: "agents_move", arguments: { child: "tester", harness: STARTABLE[0], model, clientKey: model } })
    assert.match(JSON.stringify((await move("deep")).content), /several models/)
    const result = await move("Deep Two")
    assert.ok(!result.isError, JSON.stringify(result.content))
    assert.equal(world.live.session(nested)?.settings?.model, "deep-2")
  } finally {
    await client.close()
    await server.close()
  }
  for (const scenario of ["manual", "stop", "limit", "login", "owner", "handoff", "uncertain"]) {
    const { conversation: id } = await world.apex(STARTABLE[0], "full", { model: "basic" })
    setRouting(true)
    await send(id, "choose for speed")
    if (scenario === "stop") await world.live.cancel(id)
    if (scenario === "login") login = "changed"
    if (scenario === "owner") preferences.owner = "b".repeat(64)
    spent = scenario === "limit"
    failedHandoff = scenario === "handoff"
    const count = world.prompts.length
    const request = randomUUID()
    world.live.submit(id, request, scenario === "uncertain" ? "lost response" : "next", [], scenario === "manual" ? { model: "mine" } : undefined)
    if (scenario === "uncertain") {
      await turn.promise
      await world.crashed()
      assert.equal(world.live.snapshot(id)?.requests.at(-1)?.nativeDelivery?.evidence.kind, "uncertain")
      assert.equal(world.prompts.length, count + 1)
      break
    }
    await world.settle(70)
    if (scenario === "manual" || scenario === "stop")
      assert.equal(world.prompts.at(-1)?.settings?.model, scenario === "manual" ? "mine" : undefined)
    else {
      assert.equal(world.prompts.length, count, scenario)
      assert.equal(world.live.snapshot(id)?.requests.at(-1)?.status, "held")
      assert.match(world.live.snapshot(id)?.requests.at(-1)?.error ?? "", /selected model/)
    }
    spent = failedHandoff = false
  }
  console.log("Direct model choice through MCP passed across", STARTABLE.length, "scripted harnesses and a nested Fin")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
