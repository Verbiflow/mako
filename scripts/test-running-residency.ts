import assert from "node:assert/strict"
import { mock } from "node:test"
import { auditSnapshot, auditId } from "./performance-audit-fixtures"
import { ContentWeights } from "@mako/host/contracts/residency"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { LiveHistoryRead } from "@mako/host/contracts/live-history"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"

/**
 * Threads at work that no pane shows keep within the window's budget while they stream. They're pinned (never unloaded
 * whole), and their finished turns used to be skipped as well, so a desk with Fins working for hours held every turn
 * they streamed: six of them, a thousand turns each, held 101 MB of heap and grew 9 MB every hundred turns. Their
 * finished turns go now as any other's; their newest turns, the turn in flight and an unfinished call stay.
 */
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
installMockBridge()
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { applyLiveSnapshot, applyLiveBatch } = await import("../src/state/live-recovery")
const { watchLiveResidency } = await import("../src/state/live-residency")

const idle = async () => { for (let n = 0; n < 20; n++) await new Promise(resolve => setTimeout(resolve, 2)) }
const weights = new ContentWeights()
const BUDGET = 2 * 1024 * 1024
const RUNNING = 3
const TURNS = 120
// A turn's call output, different every time so no two blocks share a string.
const output = (id: string, turn: number) => `${id} ${turn} `.repeat(400)

const host = new LiveHistoryReader()
const sources = new Map<string, ReturnType<typeof auditSnapshot>>()
const running: string[] = []
for (let index = 0; index <= RUNNING; index++) {
  const source = auditSnapshot(index === RUNNING ? 3 : 10, "fixture", 512, 512)
  source.session = { ...source.session, id: auditId(7000 + index), status: index === RUNNING ? "ready" : "running" }
  source.requests = source.requests.map(request => ({ ...request, status: "completed" }))
  source.epoch = "g1.running-residency.a"
  sources.set(source.session.id, source)
  applyLiveSnapshot(host.capture(source, { blocks: 0, base: 0 }))
  if (index < RUNNING) running.push(source.session.id)
}
const reads = mock.method(getMako(), "liveRead", (id: string, input: LiveHistoryRead) => host.read(id, input, async () => sources.get(id)!))
acpStore.set({ activeKey: auditId(7000 + RUNNING) })
const stop = watchLiveResidency({ bytes: BUDGET, recent: 2 })

function stream(id: string, turn: number, last: boolean) {
  const source = sources.get(id)!
  const requestId = `${id.slice(-4)}-r${turn}`
  const request: LiveRequest = { id: requestId, text: `Step ${turn}.`, attachments: [], status: last ? "dispatching" : "completed" }
  const call = { kind: "tool" as const, id: `${requestId}-call`, title: "Run", toolKind: "execute", status: last ? "in_progress" : "completed", output: output(id, turn) }
  const from = source.blocks.length
  // The host's own copy holds none of these strings: what the window keeps is the window's alone.
  source.blocks.push({ type: "user", text: request.text, requestId }, { ...call, type: "tool", output: "" }, { type: "text", id: `${requestId}-text`, text: "" })
  source.requests.push(request)
  source.revision += 1
  applyLiveBatch({ id, epoch: source.epoch, revision: source.revision, changedFrom: from, blockCount: source.blocks.length, requestChanges: [request],
    updates: [{ kind: "user", text: request.text, requestId }, call, { kind: "text", id: `${requestId}-text`, text: `Answer ${turn}.` }] })
}

// What a Thread drew while shown, before it left the screen, is what it keeps as `behind`: it goes with the turns too.
const SHOWN_TURNS = 20
try {
  for (const id of running) {
    acpStore.set({ activeKey: id })
    for (let turn = 0; turn < SHOWN_TURNS; turn++) stream(id, turn, false)
  }
  acpStore.set({ activeKey: auditId(7000 + RUNNING) })
  for (let turn = SHOWN_TURNS; turn < TURNS; turn++) {
    for (const id of running) stream(id, turn, turn === TURNS - 1)
    if (turn % 20 === 19) await idle()
  }
  await idle()
  await idle()
  const conversations = Object.values(acpStore.get().conversations)
  const held = conversations.reduce((total, conversation) => total + (conversation.hydrated ? weights.of(conversation) : 0), 0)
  // Each Thread streamed about 1 MB by weight: well over the budget all together.
  assert.ok(held <= BUDGET * 1.1, `Threads at work off screen stay within the window's budget: ${(held / 1048576).toFixed(1)} MB held`)
  for (const id of running) {
    const conversation = acpStore.get().conversations[id]!
    assert.equal(conversation.hydrated, true, "A Thread at work stays loaded")
    assert.ok(conversation.releasedTurns?.length, "A Thread at work off screen lets its finished turns go")
    const released = new Set(conversation.releasedTurns!.map(turn => turn.id))
    const exchanges = conversation.projection?.exchanges ?? conversation.behind?.exchanges ?? []
    for (const exchange of exchanges.slice(-3)) assert.ok(!released.has(exchange.id), "Its newest turns stay, for its first paint")
    // Nothing the window keeps of it, drawn or not, still holds a released turn's output.
    const kept = JSON.stringify([conversation.blocks, conversation.projection, conversation.behind])
    for (const turn of conversation.releasedTurns!) {
      const index = Number(/-r(\d+)$/.exec(turn.id)?.[1])
      if (Number.isInteger(index)) assert.ok(!kept.includes(output(id, index)), `Released turn ${index} is let go of, its last drawing too`)
    }
    const tail = conversation.blocks.at(-2)
    assert.ok(tail?.type === "tool" && tail.output === output(id, TURNS - 1), "The turn in flight keeps its unfinished call")
  }
  assert.equal(reads.mock.callCount(), 0, "Releasing turns of a streaming Thread reads nothing back")
  console.log(`Threads at work off screen: ${(held / 1048576).toFixed(1)} MB held of a ${BUDGET / 1048576} MB budget`)
} finally {
  stop()
  reads.mock.restore()
}
