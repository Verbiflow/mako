import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * A wait whose Fin was stopped by the time it fired (`npm run test:turn-waits`). Seen on this Mac: two Fins armed
 * "Waiting for CI on #997/#999" around the person archiving them; the waits fired, the stopped Fins refused Mako's
 * note, and it was held for the next start, tried at every start from 2026-11-18 on, and would have arrived days late
 * had either been opened again. Now it's dropped as it fires, and nothing is left to send.
 */

const root = mkdtempSync(join(tmpdir(), "mako-stopped-fin-wait-"))
try {
  let offset = 0
  const now = () => Date.now() + offset
  const finTexts: string[] = []
  const fins = new Set<string>()
  const script: Script = async (turn) => {
    if (fins.has(turn.conversation)) finTexts.push(turn.text)
    return "ok"
  }
  const world = new AgentsWorld({ root, script, now })
  const apex = await world.apex("claude", "full")
  const started = await world.agents.start(apex.caller, { brief: { objective: "Fix the archive bug" }, harness: "codex", name: "archive-bug", clientKey: "archive-bug", cwd: world.root })
  assert.ok(!("refused" in started) && started.conversation)
  const conversation = started.conversation!
  fins.add(conversation)
  await world.settle(300)
  const fin = world.caller(conversation)

  const stopped = await world.agents.stop(apex.caller, { child: "archive-bug" })
  assert.ok(!("refused" in stopped), JSON.stringify(stopped))
  await world.settle(200)
  // Its harness was mid-call: the wait lands after the stop.
  const armed = await world.agents.turnWait(fin, { description: "Waiting for CI on #997", seconds: 60, clientKey: "ci-997" })
  assert.ok("outcome" in armed && armed.outcome === "armed", JSON.stringify(armed))

  const heard = finTexts.length
  offset += 61_000
  world.agents.turnWaits.check()
  await world.agents.turnWaits.settled()
  await world.settle(200)
  assert.deepEqual(finTexts.slice(heard), [], "a stopped Fin isn't woken")
  assert.deepEqual(world.store.undeliveredTurnWaits().filter((wait) => wait.conversation === conversation), [], "nothing held for the next start")
  const kept = world.store.turnWaitsOf(conversation).find((wait) => wait.description === "Waiting for CI on #997")
  assert.equal(kept?.cancelled?.by, "stop", JSON.stringify(kept))

  // A start sends nothing for it.
  world.agents.turnWaits.start()
  await world.agents.turnWaits.settled()
  await world.settle(200)
  assert.deepEqual(finTexts.slice(heard), [])

  await world.close()
  console.log("stopped Fin's wait: dropped as it fires: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
