import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { nativeAsk, personOnly } from "@mako/host/conversations/fin-asks"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"
import { ThreadActTool } from "@mako/host/conversations/thread-act-tool"
import { AgentsWorld, STARTABLE } from "./lib/agents-world.ts"

function approvalGate(host: AgentsWorld) {
  const gate = new AgentAskGate(host.live.asks)
  gate.runs.model = (id, want) => {
    assert.equal(host.live.asks.modelSettings(id, want)?.model, "second")
  }
  return gate
}

const root = mkdtempSync(join(tmpdir(), "thread-model-"))
const world = new AgentsWorld({ root, script: async ({ world, conversation, caller, text }) => {
  if (!text.includes("propose")) return "done"
  const gate = approvalGate(world)
  const tool = new ThreadActTool({
    gate, tier: () => "full", threadOf: () => undefined, invoke: async () => assert.fail(),
    conversationOf: () => conversation,
    proposeModel: (id, model) => world.live.asks.proposeModel(id, model, gate),
  })
  const input = { action: "model" as const, clientKey: randomUUID(), model: "second" }
  assert.ok("refused" in await tool.act(caller, { ...input, conversation: "elsewhere" }))
  assert.ok("refused" in await tool.act(caller, { ...input, model: "missing" }))
  const answer = await tool.act(caller, input)
  assert.ok("outcome" in answer && answer.outcome === "asked")
  assert.deepEqual(await tool.act(caller, input), answer)
  const pending = world.live.asks.pending(conversation)
  assert.ok(pending?.personOnly && personOnly(nativeAsk(pending)))
  if (text.includes("deny now")) {
    await gate.answer(conversation, answer.ask, false)
    assert.ok("refused" in await tool.act(caller, input))
  }
  return "proposed"
} })
function catalog() {
  world.live.asks.models = () => [{ id: "second", label: "Second", options: [] }]
}
try {
  catalog()
  for (const harness of STARTABLE) {
    const { conversation } = await world.apex(harness, "full", { model: "first" })
    const placement = world.store.journalPlacement(conversation)
    world.say(conversation, "propose")
    await world.settle()
    const [ask] = world.live.asks.open(conversation)
    assert.ok(ask)
    const gate = approvalGate(world)
    assert.equal((await gate.answer(conversation, ask.id, true)).outcome, "answered")
    assert.equal((await gate.answer(conversation, ask.id, true)).outcome, "missing")
    if (harness === STARTABLE[0]) {
      await world.restart()
      catalog()
    }
    const before = world.prompts.length
    const request = randomUUID()
    world.live.submit(conversation, request, "next")
    await world.settle()
    assert.equal(world.prompts.at(-1)?.settings?.model, "second", harness)
    world.live.submit(conversation, request, "next")
    assert.equal(world.prompts.length, before + 1)
    assert.deepEqual(world.store.journalPlacement(conversation), placement)
    assert.equal(world.live.snapshot(conversation)?.control?.modelDecision, undefined)
  }
  const denied = await world.apex(STARTABLE[0])
  world.say(denied.conversation, "propose and deny now")
  await world.settle()
  assert.equal(world.live.asks.open(denied.conversation).length, 0)

  for (const action of ["deny", "stop", "override", "withdraw", "late", "unknown"]) {
    catalog()
    const { conversation } = await world.apex(STARTABLE[0])
    world.say(conversation, "propose")
    await world.settle()
    const [ask] = world.live.asks.open(conversation)
    const gate = approvalGate(world)
    if (action === "unknown") {
      gate.runs.model = () => { throw new Error("No catalog response") }
      await assert.rejects(gate.answer(conversation, ask.id, true), /No catalog response/)
    } else if (action !== "late") {
      await gate.answer(conversation, ask.id, action !== "deny")
    }
    if (action === "stop") await world.live.cancel(conversation)
    if (action === "withdraw") world.live.asks.models = () => []
    world.live.submit(conversation, randomUUID(), "next", [], action === "override" ? { model: "mine" } : undefined)
    await world.settle()
    assert.equal((await gate.answer(conversation, ask.id, true)).outcome, "missing")
    assert.equal(world.prompts.at(-1)?.settings?.model, action === "override" ? "mine" : undefined, action)
  }
  console.log("Thread model proposals passed across", STARTABLE.length, "scripted harnesses")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
