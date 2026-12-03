import assert from "node:assert/strict"
import { mock } from "node:test"
import { COMPACTION_CONFIRMATION_MS } from "@mako/host/contracts/recovery"
import { AcpCompaction } from "@mako/host/harnesses/acp-compaction"
import { devinCompaction } from "@mako/host/harnesses/devin/compaction"
import { antigravityCompaction } from "@mako/host/harnesses/antigravity/compaction"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveActionResult } from "@mako/host/contracts/live-actions"

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
assert.equal(devinCompaction.kind, "supported")
if (devinCompaction.kind !== "supported") throw new Error("Expected compaction")
for (const early of [false, true]) {
  const results: LiveActionResult[] = []
  const reply = Promise.withResolvers<{ stopReason: "end_turn" }>()
  const operation = new AcpCompaction(devinCompaction, (result) =>
    results.push(result)
  )
  operation.start(() => reply.promise)
  if (early) {
    reply.resolve({ stopReason: "end_turn" })
    await tick()
  }
  assert.deepEqual(results, [], "Devin admission is never completion")
  for (const text of ["Compacting context…", "Context com", "pacted"])
    operation.observe({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    })
  reply.resolve({ stopReason: "end_turn" })
  await tick()
  operation.observe({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Context compacted" },
  })
  assert.deepEqual(
    results,
    [{ kind: "completed" }],
    "early/late reply and duplicate notifications settle once"
  )
}
for (const [text, kind] of [
  ["Nothing to compact.", "completed"],
  ["Compacting context…Compaction canceled.", "failed"],
  ["Compacting context…Force compaction failed: backend refused", "failed"],
] as const) {
  const results: LiveActionResult[] = []
  const operation = new AcpCompaction(devinCompaction, (result) =>
    results.push(result)
  )
  operation.start(async () => ({ stopReason: "end_turn" }))
  operation.observe({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  })
  await tick()
  assert.equal(results[0]?.kind, kind)
}
{
  const results: LiveActionResult[] = []
  const operation = new AcpCompaction(devinCompaction, (result) => results.push(result))
  operation.start(async () => {
    throw new Error("transport lost")
  })
  await tick()
  assert.deepEqual(results, [{ kind: "uncertain", reason: "transport lost" }])
  operation.observe({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Context compacted" },
  })
  assert.deepEqual(
    results.map((result) => result.kind),
    ["uncertain", "completed"],
    "a lost reply does not stop the provider's own confirmation from settling it"
  )
}
{
  const completed: LiveActionResult[] = []
  const response = Promise.withResolvers<{ stopReason: "end_turn" }>()
  new AcpCompaction(devinCompaction, (result) => completed.push(result)).start(() => response.promise)
  response.resolve({ stopReason: "end_turn" })
  await tick()
  assert.deepEqual(completed, [], "a command reply alone never confirms compaction")
}
for (const stopReason of ["cancelled", "max_tokens"] as const) {
  const results: LiveActionResult[] = []
  new AcpCompaction(devinCompaction, result => results.push(result)).start(async () => ({ stopReason }))
  await tick()
  assert.equal(results[0]?.kind, "failed")
  assert.equal(results[0]?.kind === "failed" ? results[0].cancelled : undefined, stopReason === "cancelled" ? true : undefined,
    "a summary that runs out of room is a failure, not the person's cancellation")
}
mock.timers.enable({ apis: ["setTimeout"] })
try {
  const timedOut: LiveActionResult[] = []
  const operation = new AcpCompaction(devinCompaction, (result) =>
    timedOut.push(result)
  )
  operation.start(async () => ({ stopReason: "end_turn" }))
  await tick()
  mock.timers.tick(COMPACTION_CONFIRMATION_MS)
  assert.equal(
    timedOut[0]?.kind,
    "uncertain",
    "missing confirmation is never success"
  )
  mock.timers.tick(COMPACTION_CONFIRMATION_MS)
  assert.equal(timedOut.length, 1, "unconfirmed is reported once")
  operation.observe({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Context compacted" },
  })
  assert.deepEqual(
    timedOut.map((result) => result.kind),
    ["uncertain", "completed"],
    "a compaction that outlives the deadline still completes on its confirmation"
  )
  operation.observe({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Compaction canceled." },
  })
  assert.equal(timedOut.length, 2, "a settled compaction stays settled")
  const stopped: LiveActionResult[] = []
  const slow = new AcpCompaction(devinCompaction, (result) => stopped.push(result))
  slow.start(async () => ({ stopReason: "end_turn" }))
  await tick()
  mock.timers.tick(COMPACTION_CONFIRMATION_MS)
  slow.observe({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Compacting context…Compaction canceled." },
  })
  assert.deepEqual(
    stopped.map((result) => result.kind),
    ["uncertain", "failed"],
    "Stop after the deadline settles on the provider's cancellation"
  )
  const disposed = new AcpCompaction(devinCompaction, () =>
    assert.fail("closed operation emitted a result")
  )
  disposed.start(async () => ({ stopReason: "end_turn" }))
  disposed.dispose()
  await tick()
  mock.timers.tick(COMPACTION_CONFIRMATION_MS)
} finally {
  mock.timers.reset()
}
// A provider that confirms its compaction in its store (agy 1.5.22 writes the outcome as a step just after the
// command's reply): settled from the steps written after the command, once the reply has come.
if (antigravityCompaction.kind !== "supported") throw new Error("Expected Antigravity to compact")
const store = mkdtempSync(join(tmpdir(), "mako-store-compaction-"))
try {
  const path = join(store, "conversation.db")
  const database = new DatabaseSync(path)
  database.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)")
  const step = (idx: number, type: number) => database.prepare("INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, NULL)").run(idx, type)
  step(0, 14)
  step(1, 15)
  const results: LiveActionResult[] = []
  const reply = Promise.withResolvers<{ stopReason: "end_turn" }>()
  const operation = new AcpCompaction(antigravityCompaction, (result) => results.push(result), () => path)
  operation.start(() => reply.promise)
  await tick()
  step(2, 14)
  await delay(120)
  assert.deepEqual(results, [], "the turn before the command, and the command's own step, settle nothing")
  reply.resolve({ stopReason: "end_turn" })
  await delay(120)
  assert.deepEqual(results, [], "a reply with no outcome in the store yet keeps reading")
  step(3, 23)
  await delay(120)
  assert.deepEqual(results, [{ kind: "completed" }], "the checkpoint step written after the reply completes it")
  step(4, 17)
  await delay(120)
  assert.equal(results.length, 1, "a settled compaction stays settled")

  const answered: LiveActionResult[] = []
  new AcpCompaction(antigravityCompaction, (result) => answered.push(result), () => path).start(async () => {
    step(5, 14)
    step(6, 15)
    return { stopReason: "end_turn" }
  })
  await delay(120)
  assert.deepEqual(answered, [{ kind: "completed" }], "nothing to compact, answered as a message, completes it")

  const cancelled: LiveActionResult[] = []
  new AcpCompaction(antigravityCompaction, (result) => cancelled.push(result), () => path).start(async () => ({ stopReason: "cancelled" }))
  await delay(120)
  assert.deepEqual(cancelled, [{ kind: "failed", reason: "Compaction stopped: cancelled", cancelled: true }], "a cancelled reply fails it without reading the store")

  const closed = new AcpCompaction(antigravityCompaction, () => assert.fail("a closed compaction settled"), () => path)
  closed.start(async () => ({ stopReason: "end_turn" }))
  await tick()
  closed.dispose()
  step(7, 23)
  await delay(120)
  database.close()
} finally {
  rmSync(store, { recursive: true, force: true })
}

console.log(
  "PASS: provider-owned compaction completion, early acknowledgement, split notifications, failure, cancellation, unknown delivery, late confirmation after the deadline, and a compaction settled from the provider's store"
)
