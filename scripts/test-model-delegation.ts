import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { modelGrantLogin } from "@mako/host/base/model-grant"
import { launchContext } from "@mako/host/base/execution-context"
import { withHostClient } from "@mako/host/base/host-client"
import { declareConversationMethods } from "@mako/host/conversations/index"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"
import { ThreadActTool } from "@mako/host/conversations/thread-act-tool"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { AgentsWorld, STARTABLE } from "./lib/agents-world.ts"

const root = mkdtempSync(join(tmpdir(), "model-grant-"))
const harness = STARTABLE[0]
const choices = ["small", "large"]
const submittedTurn = Promise.withResolvers<void>()
let revokeAtSend = false
let blocked = false
const principal = "person@example.com"
const account = { name: "default" }
const context = launchContext("scripted", { kind: "reported", via: "fixture" }, account)
const proof = {
  device: "desktop", principal, selected: account.name, credential: "original", route: "subscription" as const,
  context: { ...context, identity: { kind: "reported" as const, principal, backend: "fixture", via: "fixture" } },
}
for (const route of ["unknown", "api"] as const) assert.throws(() => modelGrantLogin({ ...proof, route }))
for (const changed of [{ principal: "someone@example.com" }, { context }, { pin: "other" }, { selected: "other" }])
  assert.throws(() => modelGrantLogin({ ...proof, ...changed }))
assert.notEqual(modelGrantLogin(proof), modelGrantLogin({ ...proof, device: "another" }))
const world = new AgentsWorld({
  root, accounts: { [harness]: [{ name: "default" }] },
  refusePrompt: async id => {
    if (revokeAtSend) {
      revokeAtSend = false
      await edit(id, [])
    }
    return undefined
  },
  script: async ({ conversation, caller, text, world }) => {
    if (text.includes("lose response")) {
      submittedTurn.resolve()
      await world.hold(conversation)
    }
    const requested = /choose (small|large)\b/.exec(text)?.[1]
    if (!requested) return "ready"
    const gate = new AgentAskGate(world.live.asks)
    const tool = new ThreadActTool({
      gate, tier: () => "full", threadOf: () => undefined, invoke: async () => assert.fail(),
      conversationOf: () => conversation,
      proposeModel: (id, model) => world.live.asks.proposeModel(id, model, gate),
    })
    const input = { action: "model" as const, clientKey: randomUUID() }
    assert.deepEqual(await tool.act(caller, input), { outcome: "choices", models: choices })
    assert.ok("refused" in await tool.act(caller, { ...input, model: "outside" }))
    const result = await tool.act(caller, { ...input, model: requested })
    assert.ok("outcome" in result && result.outcome === "selected", JSON.stringify(result))
    assert.equal(gate.open(conversation).length, 0)
    return "selected"
  },
})
let change!: typeof world.live.asks.delegate
function configure() {
  const table = { handle(channel: string, handler: typeof change) {
    if (channel === "mako:live-model-grant") change = handler
  } }
  // SAFETY: this isolated table only invokes the grant handler. Only the local live conversation service is needed.
  declareConversationMethods(table as never, {
    conversations: { live: world.live }, threads: { catalog: {} }, workspaces: {}, movers: {}, lifecycle: {}, telemetry: {}, files: {},
  } as never)
  world.live.asks.models = () => [...choices, "outside"].map(id => ({ id, label: id, options: [] }))
  world.live.asks.delegation = {
    owner: () => "owner",
    login: async () => modelGrantLogin(proof),
    validate: async () => { if (blocked) throw new Error("Account at limit") },
  }
}
function control(id: string) {
  const snapshot = world.live.snapshot(id)
  assert.ok(snapshot?.control)
  return snapshot.control
}
function edit(id: string, models: string[], owner = "owner") {
  const current = control(id)
  return change(id, owner, current.activeBindingId, current.modelGrant?.id ?? null, models)
}
async function send(id: string, text: string) {
  world.say(id, text)
  await world.settle(60)
}
async function child(id: string, name: string) {
  const result = await world.agents.start(world.caller(id), { name, clientKey: name, harness, cwd: root, brief: { objective: "Check the work" }, wake: "never" })
  assert.ok("conversation" in result && result.conversation, JSON.stringify(result))
  await world.settle(60)
  return result.conversation
}
try {
  assert.equal(hostCallReplay("mako:live-model-grant"), "never")
  configure()
  const ordinary = (await world.apex(harness, "full")).conversation
  const apex = (await world.apex(harness, "full")).conversation
  const parent = await child(apex, "coordinator")
  const nested = await child(parent, "tester")
  for (const id of [ordinary, nested]) {
    const placement = world.store.journalPlacement(id)
    assert.equal(control(id).modelGrant, undefined)
    assert.throws(() => withHostClient("gateway:web:device", () => edit(id, choices)), /computer/)
    assert.throws(() => withHostClient("agent", () => edit(id, choices), false, undefined, { sessionProof: "fixture" }), /computer/)
    await assert.rejects(edit(id, choices, "another"))
    await assert.rejects(edit(id, ["missing"]))
    await edit(id, choices)
    await assert.rejects(change(id, "owner", control(id).activeBindingId, null, []))
    assert.equal(control(parent).modelGrant, undefined)
    await send(id, "choose small")
    assert.equal(control(id).modelGrant?.picked?.model, "small")
    await world.restart()
    configure()
    await send(id, "choose large")
    assert.equal(world.prompts.at(-1)?.settings?.model, "small")
    assert.equal(control(id).modelGrant?.pending, undefined)
    assert.equal(world.live.snapshot(id)?.requests.at(-1)?.tuning?.model, "small")
    await send(id, "continue")
    assert.equal(world.prompts.at(-1)?.settings?.model, "large")
    assert.deepEqual(world.store.journalPlacement(id), placement)
    await send(id, "choose small")
    await edit(id, [])
    await send(id, "after revoke")
    assert.equal(world.prompts.at(-1)?.settings, undefined)
  }
  for (const scenario of ["manual", "stop", "limit", "revoke", "login"]) {
    const { conversation: id } = await world.apex(harness, "full")
    await send(id, "ready")
    await edit(id, choices)
    await send(id, "choose small")
    const count = world.prompts.length
    blocked = scenario === "limit"
    revokeAtSend = scenario === "revoke"
    if (scenario === "login") proof.credential = "changed"
    if (scenario === "stop") await world.live.cancel(id)
    const request = randomUUID()
    world.live.submit(id, request, "next", [], scenario === "manual" ? { model: "manual" } : undefined)
    await world.settle(60)
    if (scenario === "manual" || scenario === "stop") {
      assert.equal(world.prompts.at(-1)?.settings?.model, scenario === "manual" ? "manual" : undefined)
    } else {
      assert.equal(world.prompts.length, count, scenario)
      assert.equal(world.live.snapshot(id)?.requests.find(row => row.id === request)?.status, "held")
    }
    assert.equal(control(id).modelGrant, undefined)
  }
  const inFlight = edit(ordinary, choices)
  const cancelled = assert.rejects(inFlight, /Reopen/)
  await world.live.cancel(ordinary)
  await cancelled
  assert.equal(control(ordinary).modelGrant, undefined)
  await edit(ordinary, choices)
  await send(ordinary, "choose small")
  const request = randomUUID()
  world.live.submit(ordinary, request, "lose response")
  await submittedTurn.promise
  assert.equal(world.prompts.at(-1)?.settings?.model, "small")
  const delivered = world.prompts.length
  await world.crashed()
  configure()
  const interrupted = world.live.snapshot(ordinary)?.requests.find(row => row.id === request)
  assert.equal(interrupted?.status, "interrupted")
  assert.equal(interrupted?.nativeDelivery?.evidence.kind, "uncertain")
  assert.equal(control(ordinary).modelGrant?.pending, undefined)
  assert.equal(world.prompts.length, delivered)
  console.log("Model delegation passed for an ordinary Thread and a nested Fin, including restart, overrides, limits and handoff revocation")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
