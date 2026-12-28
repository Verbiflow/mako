import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TurnWaitInput } from "@mako/host/contracts/thread-tools"
import { turnWaitId } from "@mako/host/conversations/turn-waits"
import { waitDigest } from "@mako/host/conversations/wait-admission"
import { WaitRuns } from "@mako/host/workspaces/wait-runs"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = mkdtempSync(join(tmpdir(), "wait-admission-"))
let subscriptions = 0
let finish: ((words: string) => void) | undefined
let closed = false
let shutdown = false
let reads = 0
let starts = 0
let interrupted: "spawn" | "ack" | undefined
class StubRuns extends WaitRuns {
  override async start() {
    const job = `job-${++starts}`
    if (job === "job-5") throw new Error("Second dispatch lost")
    if (interrupted === "spawn") throw new Error("Lost job acknowledgement")
    return { job }
  }
  override async syntax() { return undefined }
  override async commandOf() { return undefined }
  override async ended() {
    if (interrupted === "ack") throw new Error("Lost job completion")
    return { code: 0, log: "log", ms: 1, output: "ok" }
  }
  override async stop() {}
}
const runs = new StubRuns({ root, environment: async () => undefined })
const world = new AgentsWorld({
  root, saysMode: true, script: async () => "ok", waitRuns: () => runs,
  watchCheck: async (_conversation, _tier, end) => {
    subscriptions++
    finish = end
    return true
  },
  readPull: async () => {
    reads++
    if (shutdown) world.agents.dispose()
    finish?.("check finished during setup")
    return closed ? { state: "closed", url: "https://example.com/owner/repo/pull/2", checks: [], reviews: [] } : null
  },
})
try {
  const { caller, conversation } = await world.apex("claude", "full")
  await world.settle()
  const wait = (input: TurnWaitInput) => world.agents.turnWait(caller, input)
  const pull = { pull: "owner/repo#2", until: "checks" } as const
  const run = { run: "marker" }
  const invalid: TurnWaitInput[] = [
    { on: [{ check: "full", target: "desk" }, { check: "full", target: "web" }, pull, run] },
    { on: [{ check: "quick" }, pull, { pull: "https://example.com/Owner/Repo/pull/2", until: "merge" }, run] },
    { on: Array.from({ length: 17 }, (_, i) => ({ pull: `#${i + 1}` })) },
    { on: [pull, run, { job: "gone" }] },
    { on: [pull, run, { passes: " " }] },
    { on: [pull, run, run] },
    { on: [pull, run, { ...run, cwd: "." }] },
    { on: [pull, run], seconds: 0 },
    { on: [pull, run], at: "invalid" },
  ]
  for (const input of invalid) {
    const answer = await wait({ description: "Proof", ...input })
    assert.ok("refused" in answer)
    if (input.on?.some((item) => "job" in item)) assert.match(answer.why, /job ID.*device.*do not restart/i)
    assert.deepEqual({ reads, starts, subscriptions }, { reads: 0, starts: 0, subscriptions: 0 })
  }
  await wait({ description: "Keep this", seconds: 3600 })
  assert.ok("refused" in await wait({ action: "cancel", on: [run], seconds: 2 }))
  assert.ok(world.store.armedTurnWaitOf(conversation))

  const input = { description: "Once", on: [run], clientKey: "once" }
  const [done, joined, conflict] = await Promise.all([wait(input), wait({ ...input, returnWhen: "any" }), wait({ ...input, on: [{ run: "other" }] })])
  assert.ok("refused" in conflict && /clientKey/.test(conflict.why))
  assert.ok("outcome" in done && done.outcome === "already-done")
  assert.deepEqual(joined, done)
  assert.equal(starts, 1)
  for (const changed of [{ on: [{ run: "other" }] }, { seconds: 3 }, { returnWhen: "all" as const }]) {
    const result = await wait({ ...input, ...changed })
    assert.ok("refused" in result && /clientKey/.test(result.why))
  }
  assert.equal(starts, 1)
  assert.equal(waitDigest({ on: [pull] }), waitDigest({ on: [{ ...pull, pull: "https://example.com/Owner/Repo/pull/2" }] }))
  const reserved = { ...input, clientKey: "reserved" }
  const id = turnWaitId(conversation, reserved.clientKey)
  assert.ok(world.store.reserveWaitStart(id, waitDigest(reserved), true))
  assert.equal(world.store.reserveWaitStart(id, waitDigest(reserved), true), false)
  const interruptedCalls = [reserved]
  for (const phase of ["spawn", "ack"] as const) {
    interrupted = phase
    const call = { ...input, clientKey: phase }
    interruptedCalls.push(call)
    const result = await wait(call)
    assert.ok("refused" in result && /unknown/.test(result.why), JSON.stringify(result))
    if (phase === "ack") assert.match(result.why, /job-3/)
  }
  interrupted = undefined
  const partial = { ...input, clientKey: "partial", on: [run, { run: "second" }] }
  const lost = await wait(partial)
  assert.ok("refused" in lost && /job-4/.test(lost.why))
  await world.restart()
  assert.deepEqual(await wait(partial), lost)
  assert.deepEqual(await wait(input), done, "an inline result survives a fresh engine")
  for (const call of interruptedCalls) {
    const result = await wait(call)
    assert.ok("refused" in result && /unknown/.test(result.why))
  }
  assert.equal(starts, 5)
  const mixed = { ...input, clientKey: "mixed", on: [{ check: "quick" } as const, pull, run] }
  closed = true
  const refused = await wait(mixed)
  assert.ok("refused" in refused && refused.refused === "never")
  assert.equal(starts, 5, "a terminal PR prevents dispatch even after an early check result")
  closed = false
  const completed = await wait({ ...mixed, clientKey: "valid-mixed" })
  assert.ok("outcome" in completed && completed.outcome === "already-done")
  assert.ok(completed.met.includes("check finished during setup"))
  await world.restart()
  assert.deepEqual(await wait({ ...mixed, clientKey: "valid-mixed" }), completed)
  assert.deepEqual({ subscriptions, reads, starts }, { subscriptions: 2, reads: 2, starts: 6 })
  shutdown = true
  const stopped = await wait({ ...mixed, clientKey: "shutdown" })
  assert.ok("refused" in stopped && stopped.refused === "unavailable")
  assert.equal(starts, 6, "shutdown during a PR read cannot dispatch the following command")
  assert.equal(world.store.waitStart(turnWaitId(conversation, "shutdown")), undefined)
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
