// A reduction hands its index of the current turn to the next batch reduced onto its result, rather than every batch
// scanning the whole turn again. Whatever the batches, reducing them one at a time must give what reducing them as one
// batch gives, and a batch reduced twice onto the same blocks, or onto blocks changed in place, must index afresh.
import assert from "node:assert/strict"
import type { z } from "zod"
import { deliverLiveUpdates, LiveUpdateSchema, reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"

let seed = 7
const random = (below: number) => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
  return seed % below
}

function stream(length: number): LiveUpdate[] {
  const updates: LiveUpdate[] = []
  // Each update as the wire's schema reads it, with the defaults it fills in.
  const push = (update: z.input<typeof LiveUpdateSchema>) => updates.push(LiveUpdateSchema.parse(update))
  let tools = 0
  let texts = 0
  for (let step = 0; step < length; step++) {
    const pick = random(100)
    if (pick < 3) push({ kind: "user", text: `prompt ${step}` })
    else if (pick < 5) push({ kind: "provider-turn", reason: "goal" })
    else if (pick < 7) push({ kind: "user", text: `steer ${step}`, steeringFor: "request" })
    else if (pick < 22) push({ kind: "tool", id: `tool-${tools++}`, title: "Read", status: "running", name: "Read", input: "{\"path\":\"a\"}" })
    else if (pick < 45 && tools) push({ kind: "tool-update", id: `tool-${random(tools)}`, outputAppend: `out ${step}\n` })
    else if (pick < 50 && tools) push({ kind: "tool-update", id: `tool-${random(tools)}`, status: "completed" })
    else if (pick < 65) push({ kind: "text", id: `text-${texts++}`, text: `said ${step}` })
    else if (pick < 85 && texts) push({ kind: "text", id: `text-${random(texts)}`, text: ` more ${step}` })
    else if (pick < 88) push({ kind: "plan", entries: [{ content: `plan ${step}`, status: "pending" }] })
    else if (pick < 91 && texts) push({ kind: "retract", ids: [`text-${random(texts)}`] })
    else if (pick < 94) push({ kind: "event", label: `event ${step}`, id: `event-${random(4)}` })
    else if (pick < 96) push({ kind: "event", label: `done ${step}`, id: `event-${random(4)}`, completes: true })
    else push({ kind: "thinking", text: `thought ${step}` })
  }
  return updates
}

function batches(updates: LiveUpdate[]): LiveUpdate[][] {
  const out: LiveUpdate[][] = []
  for (let at = 0; at < updates.length;) {
    const size = 1 + random(6)
    out.push(updates.slice(at, at + size))
    at += size
  }
  return out
}

for (let run = 0; run < 200; run++) {
  const updates = stream(150)
  const whole = reduceLiveUpdates([], updates)
  let reduced: Entry[] = []
  let delivered: Entry[] = []
  for (const batch of batches(updates)) {
    reduced = reduceLiveUpdates(reduced, batch)
    delivered = deliverLiveUpdates(delivered, batch).blocks
  }
  assert.deepEqual(reduced, whole, `run ${run}: batch by batch reduces as one batch does`)
  assert.deepEqual(delivered, whole, `run ${run}: delivered batch by batch reduces as one batch does`)
}
console.log("PASS: a turn's index carried from batch to batch reduces as one batch does")

{
  // Two reductions onto the same blocks: the second finds no index to take, and indexes the turn itself.
  const start = reduceLiveUpdates([], [{ kind: "user", text: "go" }, { kind: "text", id: "a", text: "one" }])
  const left = reduceLiveUpdates(start, [{ kind: "text", id: "a", text: " two" }])
  const right = reduceLiveUpdates(start, [{ kind: "text", id: "a", text: " three" }])
  assert.equal(left.length, 2)
  assert.equal(right.length, 2)
  assert.deepEqual(right[1], { type: "text", id: "a", text: "one three" }, "a second reduction onto the same blocks still finds the block by its id")
  // Blocks changed in place after their reduction (a block pushed on) are indexed again, not by the stale index.
  const changed = reduceLiveUpdates([], [{ kind: "user", text: "go" }, { kind: "tool", id: "t", title: "Read", status: "running" }])
  changed.push({ type: "user", text: "pushed" })
  const after = reduceLiveUpdates(changed, [{ kind: "tool", id: "t", title: "Read", status: "completed" }])
  assert.equal(after.filter((block) => block.type === "tool").length, 2, "a call after a new turn is a new block")
  console.log("PASS: a reduction onto blocks it didn't make indexes their turn again")
}
