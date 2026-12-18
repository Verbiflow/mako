import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRefused } from "@mako/host/contracts/agents"
import { personQuestions } from "@mako/host/contracts/children"
import { AgentsWorld } from "./lib/agents-world.ts"

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

const root = mkdtempSync(join(tmpdir(), "mako-fin-coordination-"))
const ack = Promise.withResolvers<void>()
const committed = Promise.withResolvers<void>()
const evidence = Promise.withResolvers<void>()
const checking = Promise.withResolvers<void>()
let starts = 0
let entered = Promise.withResolvers<void>()
const world = new AgentsWorld({
  root,
  script: async turn => {
    if (turn.text.includes("Wait for Stop")) { entered.resolve(); await turn.world.hold(turn.conversation) }
    return "ok"
  },
  replying: async options => {
    if (options.parent?.name !== "middle") return
    starts++
    committed.resolve()
    await ack.promise
    throw new Error("Response lost after commit")
  },
  changedFiles: async () => {
    checking.resolve()
    await evidence.promise
    return []
  },
})
try {
  const apex = await world.apex("codex", "full")
  const request = { name: "middle", clientKey: "original", harness: "claude", brief: { objective: "Coordinate" }, cwd: root }
  const launches = [world.agents.start(apex.caller, request), world.agents.start(apex.caller, request)]
  await committed.promise
  try {
    const receipt = kept(await world.agents.read(apex.caller, { child: "start:original" }))
    assert.equal(receipt.name, "middle")
    await world.settle(50)
    const id = world.agents.conversationFor(receipt.child)!
    kept(await world.agents.report(world.caller(id), { clientKey: "early", status: "done", summary: "First result" }))
  } finally { ack.resolve() }
  const [middle, repeated] = (await Promise.all(launches)).map(result => kept(result))
  assert.equal(middle!.child, repeated!.child)
  assert.equal(repeated!.deduped, true)
  assert.equal(starts, 1)
  await world.settle(60)
  await world.restart()
  assert.equal(kept(await world.agents.read(apex.caller, { child: "start:original" })).child, middle!.child)
  assert.ok("refused" in await world.agents.read(apex.caller, { child: "start:missing" }))
  assert.equal(kept(await world.agents.start(apex.caller, request)).deduped, true)
  assert.equal(starts, 1)
  assert.equal(world.store.reportsOf(middle!.child!).filter(report => report.summary === "First result").length, 1)
  const supervisor = world.caller(middle!.conversation!)
  const helper = kept(await world.agents.start(supervisor, { ...request, name: "helper", clientKey: "nested" }))
  await world.settle(60)
  kept(await world.agents.send(apex.caller, { to: middle!.child!, clientKey: "again", text: "Wait for Stop" }))
  await entered.promise
  kept(await world.agents.report(supervisor, { clientKey: "again", status: "progress", summary: "Coordinating the next step" }))
  const caller = world.caller(helper.conversation!)
  const action = kept(await world.agents.report(caller, { clientKey: "action", status: "done", summary: "Ready", action: "Review", followUp: { ref: "fixture", version: "one" } }))
  const privateAsk = kept(await world.agents.report(caller, { clientKey: "private", status: "done", summary: "Choice", question: "Person only?", decides: "person" }))
  const ask = kept(await world.agents.report(caller, { clientKey: "choose", status: "done", summary: "Review complete", question: "Which version?", options: [{ label: "One" }, { label: "Two" }] }))
  assert.ok(kept(await world.agents.read(supervisor, { child: helper.child! })).pending?.asks.some(item => item.id === ask.id))
  const inbox = () => world.agents.roster(middle!.conversation!).flatMap(personQuestions).map(item => item.ask?.id)
  assert.deepEqual(inbox(), [privateAsk.id])
  kept(await world.agents.report(supervisor, { clientKey: "finish", status: "done", summary: "Finished" }))
  world.release(middle!.conversation!)
  await world.settle(60)
  assert.deepEqual(inbox().sort(), [ask.id, privateAsk.id].sort())
  await world.restart()
  const next = await world.apex("codex", "full")
  const old = world.store.releaseEdge(middle!.child!, ["started"])!
  const placement = world.store.journalPlacement(next.conversation)!
  world.store.keepEdge({ ...old, parent: placement.thread, parentSession: placement.session, op: "attached:new", origin: "attached" })
  world.agents.membersChanged(old.parent, placement.thread)
  assert.ok("refused" in await world.agents.start(apex.caller, request), "replay after handoff must not recreate the supervisor")
  assert.equal(starts, 1)
  const reminders = () => world.agents.frontDoor(next.conversation, { actor: { kind: "service", name: "auto-continue" } }).join("\n")
  assert.ok(reminders().includes(ask.id) && reminders().includes(helper.child!))
  assert.ok(!reminders().includes("Person only?"))
  assert.deepEqual(inbox().sort(), [ask.id, privateAsk.id].sort())
  const answer = { to: helper.child!, ask: ask.id, answer: "One", clientKey: "answer" }
  assert.ok("refused" in await world.agents.answer(apex.caller, answer))
  assert.ok("refused" in await world.agents.answer(next.caller, { ...answer, ask: privateAsk.id }))
  assert.ok("refused" in await world.agents.answer(next.caller, { ...answer, to: helper.name }))
  const replies = await Promise.all([world.agents.answer(next.caller, answer), world.agents.respond(middle!.conversation!, { fin: helper.child!, request: randomUUID(), ask: ask.id, option: 1 })])
  assert.ok(!("refused" in replies[0]) && "refused" in replies[1])
  await world.settle(60)
  assert.deepEqual(inbox(), [privateAsk.id])
  assert.deepEqual(world.store.answerOf(ask.id)?.actor, next.caller)
  assert.equal(kept(await world.agents.answer(next.caller, answer)).deduped, true)
  assert.ok("refused" in await world.agents.answer(next.caller, { ...answer, clientKey: "another-answer" }))
  assert.ok(!reminders().includes(ask.id))
  assert.deepEqual(world.store.reportAction(action.id), action.followUp)
  assert.equal(world.prompts.filter(turn => turn.text.includes(ask.questionRef!)).length, 1)
  console.log("One receipt, read question handed back across restart and reassignment, private decision and action intact.")

  const worker = kept(await world.agents.start(next.caller, { ...request, name: "race", clientKey: "race", touches: ["sample.ts"] }))
  await world.settle(60)
  const run = async (clientKey: string) => {
    entered = Promise.withResolvers<void>()
    const sent = kept(await world.agents.send(next.caller, { to: worker.child!, clientKey, text: "Wait for Stop" }))
    if (clientKey === "first") assert.equal(sent.continuity, "reuse")
    await entered.promise
  }
  await run("first")
  const row = () => world.agents.roster(next.conversation).find(entry => entry.child?.thread === worker.child)!
  const first = row()
  world.options.heard = message => { if (message.kind === "steer") throw new Error("Lost steering acknowledgement") }
  const steer = { to: worker.child!, clientKey: "steer", text: "One change", deliver: "steer" as const }
  assert.equal(kept(await world.agents.send(next.caller, steer)).continuity, "uncertain")
  assert.equal(kept(await world.agents.send(next.caller, steer)).deduped, true)
  assert.equal(world.steers.filter(item => item.text.includes("One change")).length, 1)
  assert.equal(row().child?.stopId, first.child?.stopId)
  const revision = "a".repeat(40)
  const result = { status: "done" as const, artifacts: [{ kind: "commit" as const, ref: revision }] }
  const stale = world.agents.report(world.caller(worker.conversation!), { ...result, clientKey: "stale", summary: "Old result" })
  await checking.promise
  kept(await world.agents.stop(next.caller, { child: worker.child! }))
  world.release(worker.conversation!)
  await world.settle(60)
  await run("second")
  const dependent = { ...request, name: "downstream", clientKey: "after", requires: [{ kind: "commit" as const, fin: "race", revision }] }
  kept(await world.agents.start(next.caller, dependent))
  const launched = () => world.prompts.filter(turn => turn.text.includes("You're fin:downstream,")).length
  evidence.resolve()
  assert.ok("refused" in await stale)
  assert.equal(launched(), 0)
  assert.ok(first.child?.stopId)
  assert.notEqual(row().child?.stopId, first.child.stopId)
  assert.equal(await world.live.stopNativeAgent(next.conversation, first.child.stopId), false)
  const current = { ...result, clientKey: "current", summary: "Current result" }
  kept(await world.agents.report(world.caller(worker.conversation!), current))
  assert.equal(kept(await world.agents.report(world.caller(worker.conversation!), current)).deduped, true)
  world.release(worker.conversation!)
  await world.settle(100)
  assert.equal(launched(), 1)
  assert.equal(kept(await world.agents.start(next.caller, dependent)).deduped, true)
  await run("last")
  assert.equal(await world.live.stopNativeAgent(next.conversation, row().child!.stopId!), true)
  world.release(worker.conversation!)
  console.log("One uncertain steer, a refused stale report and Stop, one dependent launch from the current result.")
} finally {
  evidence.resolve()
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
