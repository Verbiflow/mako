import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentsWorld, STARTABLE, type Script } from "./lib/agents-world.ts"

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

// A wait can be the only thing a Fin says before yielding. A consumer queued behind it must hear the actual
// result, whether the turn ends with a promise or with no words at all.
const dir = mkdtempSync(join(tmpdir(), "mako-fin-wait-origin-"))
let advance = 0
const producers = new Map<string, { conversation: string; child: string; request: string }>()
const yielded = new Set<string>()
const wakes: string[] = []
let queued = Promise.resolve()
const batch = new AgentsWorld({ root: dir, now: () => Date.now() + advance, reportAsks: true, holdMs: 0, script: async turn => {
  await queued
  const name = Array.from(producers).find(([, fin]) => fin.conversation === turn.conversation)?.[0]
  if (!name) return "ok"
  if (turn.text.includes("Verify the result")) {
    wakes.push(name)
    if (name === "no-result") return ""
    await turn.world.agents.report(turn.caller, { status: "done", summary: "Verified.", clientKey: "verified" })
    return "Verified."
  }
  if (yielded.has(name)) {
    const answered = name === "questions" && !turn.world.store.openReportAsks(producers.get(name)!.child).length
    if (answered || (name === "resume" && turn.text.includes("Finish now."))) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Finished.", clientKey: "finished" })
    }
    return name === "no-result" ? "" : "ok"
  }
  yielded.add(name)
  if (name === "questions") {
    for (const status of ["blocked", "needs-input"] as const) {
      const ask = await turn.world.agents.report(turn.caller, {
        clientKey: status, status, summary: "Waiting.", question: `Include ${status}?`, options: [{ label: "Yes" }, { label: "No" }],
      })
      assert.ok(!("refused" in ask))
    }
    return "Waiting for both answers."
  }
  const arm = (key: string, seconds: number) => turn.world.agents.turnWait(turn.caller, { description: "Verify the result", seconds, clientKey: key })
  if (name === "pause") await turn.world.agents.report(turn.caller, { status: "progress", summary: "Still verifying.", clientKey: "verify" })
  const armed = await arm("first", 600)
  assert.ok("outcome" in armed && armed.outcome === "armed")
  if (name === "replace") await arm("second", 1200)
  if (name === "cancel") await turn.world.agents.turnWait(turn.caller, { action: "cancel", clientKey: "cancel" })
  if (name === "early") turn.world.agents.turnWaits.fireNow(armed.wait)
  if (name === "explicit" || name === "progress") {
    await turn.world.agents.report(turn.caller, { status: name === "explicit" ? "done" : "progress", summary: "Measurement saved.", clientKey: "measurement" })
  }
  return name.startsWith("empty-") ? "" : "I'll report after verification."
} })
try {
  const apex = await batch.apex("codex", "full")
  const launches = (name: string) => batch.prompts.filter(prompt => prompt.text.includes(`You're fin:use-${name},`)).length
  const cases = [
    ...STARTABLE.flatMap(harness => [`worker-${harness}`, `empty-${harness}`].map(name => ({ name, harness }))),
    ...["replace", "cancel", "explicit", "progress", "early", "resume", "pause", "no-result", "reply", "questions"].map(name => ({ name, harness: "codex" })),
  ]
  for (const { name, harness } of cases) {
    const start = (fin: string, after?: string[]) => batch.agents.start(apex.caller, {
      name: fin, clientKey: fin, harness, wake: "never", brief: { objective: fin }, cwd: dir, after,
    })
    const { promise, resolve } = Promise.withResolvers<void>()
    queued = promise
    const producer = await start(name)
    assert.ok(!("refused" in producer) && producer.conversation && producer.child)
    const child = await start(`use-${name}`, [name])
    assert.ok(!("refused" in child) && child.state === "queued")
    const request = batch.live.snapshot(producer.conversation)!.requests[0]!.id
    producers.set(name, { conversation: producer.conversation, child: producer.child, request })
    resolve()
    await batch.settle(300, 10_000, "ignore")
    assert.ok(yielded.has(name), harness)
    assert.equal(batch.prompts.find(prompt => prompt.conversation === producer.conversation)?.harness, harness)
  }
  const check = (elapsed: number) => {
    for (const [name, fin] of producers) {
      if (name === "questions") {
        assert.equal(batch.store.armedTurnWaitOf(fin.conversation), undefined)
        assert.equal(launches(name), elapsed > 0 ? 1 : 0)
        assert.equal(batch.store.openReportAsks(fin.child).length, elapsed > 0 ? 0 : 2)
        continue
      }
      const immediate = name === "cancel" || name === "explicit"
      const resumed = (name === "resume" || name === "pause") && elapsed > 0
      const woke = !immediate && !resumed && (name === "early" || elapsed > (name === "replace" ? 1200 : 600))
      const reports = batch.store.reportsOf(fin.child)
      const first = reports[0]!
      assert.equal(first.status, name === "cancel" ? "failed" : immediate ? "done" : "progress", name)
      if (name === "cancel") assert.equal(first.unfinished, true, "cancelling a wait gives no result")
      assert.equal(Boolean(first.implicit), name !== "explicit" && name !== "progress" && name !== "pause", name)
      const success = name === "explicit" || (woke && name !== "no-result") || resumed
      assert.equal(launches(name), success ? 1 : 0, name)
      assert.equal(wakes.filter(each => each === name).length, woke ? 1 : 0, name)
      const wait = batch.store.turnWaitFrom(fin.conversation, fin.request)
      assert.equal(wait?.state, immediate || resumed ? undefined : woke ? "fired" : "armed", name)
      if (woke || resumed) {
        const questions = name === "reply" ? ["needs-input", "needs-input"] : []
        assert.deepEqual(reports.map(report => report.status), ["progress", ...questions, success ? "done" : "failed"])
      }
    }
  }
  check(0)
  await batch.restart()
  await batch.settle(300, 10_000, "ignore")
  check(0)
  // A sibling's information can start a turn while the original work is still pending.
  const peer = producers.get("worker-codex")!
  const sender = batch.caller(producers.get("explicit")!.conversation)
  const sent = await batch.agents.send(sender, { to: "fin:worker-codex", text: "The fixture is ready.", clientKey: "fixture" })
  assert.ok(!("refused" in sent))
  await batch.settle(300, 10_000, "ignore")
  assert.equal(batch.prompts.filter(prompt => prompt.conversation === peer.conversation && prompt.text.includes("The fixture is ready.")).length, 1)
  assert.deepEqual(batch.store.reportsOf(peer.child).map(report => report.status), ["progress"])
  check(0)

  // Acknowledging a direct note and answering one exact question leave the timer's work outstanding.
  const reply = producers.get("reply")!
  const ids = []
  for (const key of ["one", "two"]) {
    const ask = await batch.agents.report(batch.caller(reply.conversation), {
      clientKey: key, status: "needs-input", summary: "Waiting.", question: `Include ${key}?`, options: [{ label: "Yes" }, { label: "No" }],
    })
    assert.ok(!("refused" in ask))
    ids.push(ask.id)
  }
  const pending = () => batch.store.openReportAsks(reply.child).map(report => report.id)
  const note = await batch.agents.direct(apex.conversation, { to: reply.child, request: randomUUID(), text: "Keep the examples." })
  assert.ok(!("refused" in note))
  await batch.settle(300, 10_000, "ignore")
  assert.deepEqual(pending(), ids)
  assert.equal(launches("reply"), 0)
  const answer = await batch.agents.respond(apex.conversation, { fin: reply.child, request: randomUUID(), ask: ids[0], option: 1 })
  assert.ok(!("refused" in answer))
  await batch.settle(300, 10_000, "ignore")
  assert.deepEqual(pending(), ids.slice(1))
  assert.equal(launches("reply"), 0)
  const last = await batch.agents.respond(apex.conversation, { fin: reply.child, request: randomUUID(), ask: ids[1], option: 1 })
  assert.ok(!("refused" in last))
  await batch.settle(300, 10_000, "ignore")
  assert.deepEqual(pending(), [])
  assert.equal(launches("reply"), 0, "even the final answer leaves the timer armed")

  // With no timer, the older question alone must still hold the dependent after the newest is answered.
  const questions = producers.get("questions")!
  const open = () => batch.store.openReportAsks(questions.child).map(report => report.id)
  const [older, newer] = open()
  assert.ok(older && newer)
  const side = await batch.agents.direct(apex.conversation, { to: questions.child, request: randomUUID(), text: "Keep the examples." })
  assert.ok(!("refused" in side))
  await batch.settle(300, 10_000, "ignore")
  assert.deepEqual(open(), [older, newer])
  assert.equal(launches("questions"), 0)
  for (const ask of [newer, older]) {
    const result = await batch.agents.respond(apex.conversation, { fin: questions.child, request: randomUUID(), ask, option: 1 })
    assert.ok(!("refused" in result))
    await batch.settle(300, 10_000, "ignore")
    assert.deepEqual(open(), ask === newer ? [older] : [])
    assert.equal(launches("questions"), ask === newer ? 0 : 1, "only the final answer can finish the untimed work")
  }
  assert.deepEqual(batch.store.reportsOf(questions.child).map(report => report.status), ["blocked", "needs-input", "done"])
  // The old timer is still armed. A fresh turn can report its result and retire the timer.
  const resumed = producers.get("resume")!
  batch.live.submit(resumed.conversation, randomUUID(), "Finish now.", [])
  await batch.settle(300, 10_000, "ignore")
  assert.equal(launches("resume"), 1)
  await batch.agents.turnWait(batch.caller(resumed.conversation), { action: "cancel", clientKey: "cancel-old" })
  // Stop waiting is silent. It can't manufacture a result or lose the queued start.
  const paused = producers.get("pause")!
  const wait = batch.store.turnWaitFrom(paused.conversation, paused.request)!
  assert.ok(batch.agents.stopWaiting(paused.conversation, wait.id))
  await batch.restart()
  assert.deepEqual(batch.store.reportsOf(paused.child).map(report => report.status), ["progress"], "Stop waiting remains silent after restart")
  await batch.settle(300, 10_000, "ignore")
  assert.equal(launches("pause"), 0)
  await batch.agents.report(batch.caller(paused.conversation), { status: "done", summary: "Finished separately.", clientKey: "finish" })
  await batch.settle(300, 10_000, "ignore")
  assert.equal(launches("pause"), 1, "an out-of-turn result must release the start before any unrelated activity")
  for (const elapsed of [610, 1210]) {
    advance = elapsed * 1000
    batch.agents.turnWaits.check()
    batch.agents.turnWaits.check()
    await batch.agents.turnWaits.settled()
    await batch.settle(300, 10_000, "ignore")
    check(elapsed)
  }
  await batch.restart()
  batch.agents.turnWaits.check()
  await batch.settle(300, 10_000, "ignore")
  check(1210)
  console.log(`Fin waits across ${STARTABLE.length} harnesses and ${cases.length} pairs hold dependents through restart, replacement and expiry, with one launch per success`)
} finally {
  await batch.close()
  rmSync(dir, { recursive: true, force: true })
}

await import("./test-sibling-run-wait.ts")
