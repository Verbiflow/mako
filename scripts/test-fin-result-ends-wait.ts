import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * A Fin's result ends the wait it armed before it (`npm run test:turn-waits`). Seen on 2026-11-29: a Fin armed a
 * 20-minute wait, its background command finished first and it reported done; the wait's time came 4 minutes later,
 * woke it for nothing, its turn was asked to report, and it said "Nothing has changed since my final report", which
 * woke its Apex a second time. Now the done report ends that wait and says so; a wait armed after the result, and
 * progress, keep theirs. Time is moved by hand.
 */

const root = mkdtempSync(join(tmpdir(), "mako-fin-result-wait-"))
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
  const started = await world.agents.start(apex.caller, { brief: { objective: "Measure the baseline" }, harness: "codex", name: "baseline", clientKey: "baseline", cwd: world.root })
  assert.ok(!("refused" in started) && started.conversation)
  fins.add(started.conversation!)
  await world.settle(300)
  const fin = world.caller(started.conversation!)
  const ownWait = () => world.store.armedTurnWaitOf(started.conversation!)

  // Progress keeps the wait: the Fin is still at it.
  const armed = await world.agents.turnWait(fin, { description: "Waiting for the N=14 measurement", seconds: 1200, clientKey: "n14" })
  assert.ok("outcome" in armed && armed.outcome === "armed", JSON.stringify(armed))
  const progress = await world.agents.report(fin, { status: "progress", summary: "N=12 measured; N=14 running.", clientKey: "p1" })
  assert.ok(!("refused" in progress), JSON.stringify(progress))
  assert.equal("waitEnded" in progress && progress.waitEnded, false, "progress says nothing of the wait")
  assert.equal(ownWait()?.description, "Waiting for the N=14 measurement", "progress keeps it")

  // Done ends it, and the result says which.
  const done = await world.agents.report(fin, { status: "done", summary: "Baseline measured through N=14.", clientKey: "final" })
  assert.ok(!("refused" in done), JSON.stringify(done))
  assert.equal("waitEnded" in done ? done.waitEnded : undefined, "Waiting for the N=14 measurement")
  assert.equal(ownWait(), undefined, "nothing armed after its result")

  // Its time passes: the Fin isn't woken.
  const heard = finTexts.length
  offset += 1300 * 1000
  world.agents.turnWaits.check()
  await world.settle(300)
  assert.deepEqual(finTexts.slice(heard), [], "no turn for a wait its result ended")

  // The same report again is a repeat: it ends nothing more.
  const again = await world.agents.report(fin, { status: "done", summary: "Baseline measured through N=14.", clientKey: "final" })
  assert.ok(!("refused" in again) && again.deduped && !("waitEnded" in again && again.waitEnded))

  // A wait armed after the result stands: the Fin chose it knowing it had reported.
  const after = await world.agents.turnWait(fin, { description: "Waiting for the instances to terminate", seconds: 300, clientKey: "teardown" })
  assert.ok("outcome" in after && after.outcome === "armed", JSON.stringify(after))
  offset += 1
  const failed = await world.agents.report(fin, { status: "failed", summary: "One instance didn't terminate.", clientKey: "teardown-failed" })
  assert.ok(!("refused" in failed))
  assert.equal("waitEnded" in failed ? failed.waitEnded : undefined, "Waiting for the instances to terminate", "a failed result ends what came before it too")
  assert.equal(ownWait(), undefined)

  await world.close()
  console.log("fin result ends its wait: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
