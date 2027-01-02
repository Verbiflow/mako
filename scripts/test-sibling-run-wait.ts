import assert from "node:assert/strict"
import { mock } from "node:test"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { THREAD_TOOLS } from "@mako/host/contracts/thread-tools"
import { threadToolSchema } from "@mako/host/conversations/thread-move-tool"
import { AgentsWorld } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

const root = testScratch("sibling-wait-")
const item = { sibling: "baseline", clientKey: "release-7", testRun: "lab-7" }
const input = { description: "Wait for the timing slot", on: [item], clientKey: "measure" }
const schema = threadToolSchema(THREAD_TOOLS.find(tool => tool.mcp.name === "wait")!)
assert.deepEqual(schema.parse(input), input)
const world = new AgentsWorld({ root, holdMs: 0, script: async turn => {
  if (turn.text.includes("You're fin:baseline,")) {
    await turn.world.agents.turnWait(turn.caller, { description: "Wait for measurements", seconds: 3600 })
  } else if (turn.text.includes("You're fin:") && !turn.text.includes("You're fin:late,")) {
    const result = await turn.world.agents.turnWait(turn.caller, input)
    assert.ok("outcome" in result && result.outcome === "armed", JSON.stringify(result))
  }
  return "Acknowledged."
} })
try {
  const apex = await world.apex("claude", "full")
  const start = async (name: string) => {
    const child = await world.agents.start(apex.caller, { name, harness: "claude", clientKey: name,
      brief: { objective: name }, cwd: root, wake: "never" })
    assert.ok(!("refused" in child) && child.conversation)
    await world.settle(150, 15000, "ignore")
    return child.conversation
  }
  const baseline = await start("baseline")
  const measure = await start("measure")
  const cancelled = await start("cancelled")
  const moved = await start("moved")
  const armed = (conversation: string) => world.store.armedTurnWaitOf(conversation)
  assert.ok(armed(measure))
  assert.ok(armed(moved))
  assert.ok(armed(cancelled))
  assert.ok("refused" in await world.agents.turnWait(apex.caller, input))
  assert.ok("refused" in await world.agents.turnWait(world.caller(measure), { ...input, on: [{ fin: "baseline" }] }))
  for (const on of [[item, { fin: "baseline" }], [{ ...item, clientKey: " " }], [{ ...item, testRun: " " }]]) {
    const invalid = await world.agents.turnWait(world.caller(measure), { ...input, on })
    assert.ok("refused" in invalid && invalid.refused === "invalid")
  }
  assert.ok(armed(measure))
  await world.agents.turnWait(world.caller(cancelled), { action: "cancel" })
  const ordinary = await world.agents.turnWait(apex.caller, { description: "Wait for the final report", on: [{ fin: "baseline" }] })
  assert.ok("outcome" in ordinary && ordinary.outcome === "armed")
  const id = world.store.journalPlacement(moved)!.thread
  const edge = world.store.edges().of(id)!
  const other = await world.apex("claude", "full")
  const parent = world.store.journalPlacement(other.conversation)!.thread
  const db = new DatabaseSync(join(root, "threads.sqlite"))
  db.prepare("UPDATE thread_parents SET parent_thread = ?, record = ? WHERE child_thread = ?")
    .run(parent, JSON.stringify({ ...edge, parent }), id)
  db.close()
  await world.restart()
  assert.ok(!armed(moved) && !armed(cancelled))
  const waiting = armed(measure)
  assert.ok(waiting)
  const release = (clientKey: string) => world.agents.report(world.caller(baseline), {
    status: "progress", summary: "Private summary", clientKey,
    artifacts: [{ kind: "test-run", ref: item.testRun, label: "Private label" }, { kind: "file", ref: "unrelated.json" }],
  })
  const before = world.prompts.length
  const scans = mock.method(world.store, "armedTurnWaits")
  const histories = mock.method(world.store, "reportsOf")
  await release("unrelated")
  assert.ok(armed(measure))
  const sent = await release(item.clientKey)
  assert.ok("delivered" in sent && sent.delivered === "none")
  assert.equal(scans.mock.callCount(), 0)
  assert.equal(histories.mock.callCount(), 0)
  scans.mock.restore()
  histories.mock.restore()
  const replay = await release(item.clientKey)
  assert.ok("deduped" in replay && replay.deduped)
  await world.settle()
  assert.ok(armed(apex.conversation), "a sibling progress receipt cannot meet a child wait")
  // Model a crash after the recipient accepted the wake but before the wait stored its acknowledgement.
  assert.ok(world.store.turnWait(waiting.id)?.delivered)
  const crash = new DatabaseSync(join(root, "threads.sqlite"))
  crash.prepare("UPDATE turn_waits SET delivered_at = NULL, record = json_remove(record, '$.delivered') WHERE id = ?").run(waiting.id)
  crash.close()
  await world.restart()
  await world.settle()
  assert.ok(world.store.turnWait(waiting.id)?.delivered)
  const wakes = world.prompts.slice(before)
  assert.deepEqual(wakes.map(wake => wake.conversation), [measure])
  assert.match(wakes[0]!.text, /lab-7.*reported/)
  assert.doesNotMatch(wakes[0]!.text, /Private|unrelated/)
  const late = await start("late")
  const retained = await world.agents.turnWait(world.caller(late), input)
  assert.ok("outcome" in retained && retained.outcome === "already-done")
  assert.match(JSON.stringify(retained), /reported/)
  assert.ok(!armed(late))
  const mismatch = await world.agents.turnWait(world.caller(late), { ...input, clientKey: "wrong", on: [{ ...item, testRun: "other" }] })
  assert.ok("outcome" in mismatch && mismatch.outcome === "already-done")
  assert.match(mismatch.met.join(" "), /no release/)
  // A separate writer changes the armed key while this host is running.
  const next = await world.agents.turnWait(world.caller(late), { ...input, clientKey: "next", on: [{ ...item, clientKey: "initial" }] })
  assert.ok("outcome" in next && next.outcome === "armed")
  const writer = new DatabaseSync(join(root, "threads.sqlite"))
  writer.prepare("UPDATE turn_waits SET record = json_set(record, '$.items[0].clientKey', ?) WHERE id = ?")
    .run("changed", armed(late)!.id)
  writer.close()
  await release("initial")
  assert.ok(armed(late))
  await world.agents.report(world.caller(baseline), { clientKey: "changed", status: "progress", summary: "Other run",
    artifacts: [{ kind: "test-run", ref: "different" }] })
  await world.settle()
  assert.ok(!armed(late))
  const notes = world.prompts.filter(wake => wake.conversation === late)
  assert.equal(notes.length, 2)
  assert.match(notes[1]!.text, /no release/)
  await world.agents.report(world.caller(baseline), { clientKey: "finished", status: "done", summary: "Finished." })
  await world.settle()
  assert.ok(!armed(apex.conversation), "the final report still meets the ordinary child wait")
  assert.equal(world.prompts.filter(wake => wake.conversation === measure).length, 2, "initial brief and one wake")
  console.log("one scoped sibling wake, retained before arm, cancellation, reparenting, duplicate receipt and restart")
} finally {
  await world.close()
}
