import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { FROM_AGENTS } from "@mako/host/conversations/agent-wakes"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentsWorld } from "./lib/agents-world.ts"
import { longestHold } from "./lib/loop-hold.ts"

/*
 * What an Apex's row costs as its conversation streams, with a tree as large as the person's on 2026-11-11 (57 Fins
 * under three Apexes): `npm run bench:person-ask`.
 *
 * Every batch an Apex's conversation flushes is checked against its row (`SessionPublisher.shown`), and every report of
 * the account's list makes its row (`ownedSessions`); both ask `Agents.personAsk` what of its Fins waits on the person.
 * The host's own profiles that day named that walk (`personAsk < look < stateOf < childReading`) in holds of 0.3-0.6 s a
 * batch. Here each Apex streams BATCHES batches, each asking once as the publisher does, while some of its Fins work,
 * some wait on a decision of the person's and some have finished; the loop's holds are measured across it. Fails when a
 * batch's ask costs more than `BUDGET.askToReference` at the 99th percentile, or the loop's thread uses more CPU in one
 * gap between its turns than `BUDGET.holdToReference` allows (`longestHold`'s busiest gap). Both are judged against a
 * fixed piece of work timed beside them in the same process (`reference`), never a fixed number of milliseconds: a
 * runner's speed varies by several times between runs and slows both alike. A Fin reports every `REPORT_EVERY`
 * batches through the engine, as Fins at work do, so the walk is worked out again after each.
 *
 * A hold is judged by CPU, not by the clock. This runs beside another part on its shard's two cores, and by the clock
 * a gap says how long the runner kept the thread off a core: 130 and 162 ms failed main's gate against 100 beside
 * test-agents-cli (2026-11-21), and beside three busy processes the same run reads 47 to 66 ms by the clock with 4 to
 * 6 ms of CPU in the gap. The yardstick that stood beside it, a process of its own that mostly sleeps, isn't kept off a
 * core as a thread at work is: it waited 2.7 and 4.2 ms through those holds, so it excused none of them. The clock
 * keeps a loose bound (`BUDGET.holdWallMs`). `PERSON_ASK_INJECT_HOLD_MS` holds the loop that long mid-run, to see a
 * real hold still fail.
 */
const APEXES = 3
const EACH = 19
const BATCHES = 300
/** A Fin reports every this many batches, as Fins at work do: each report is a write of the store's, and moves its Fin. */
const REPORT_EVERY = 5
/**
 * An ask's 99th percentile against the same percentile of a fixed piece of work timed beside it in the same process
 * (`reference`). A fixed 5 ms failed main twice, at 5.46 ms, with no regression; the walk per Fin that the person's host
 * held seconds on costs several times this. The busiest gap's CPU is held to 1,500 times that work's median, about
 * 50 ms on a Mac and 100 on a runner, where the fixed 100 ms stood: over 40 runs on two cores, half of them beside three
 * busy processes, it was 148 to 425 times (5 to 15 ms), and a hold of 150 ms is over 4,000. From 2026-11-23 it read
 * 520 to 1,340 times on runners and failed at 1,910: its window opened on the tail of the Fins' finishing
 * (`SETUP_QUIET_MS`), not on a batch. Waited out, a Mac reads 140 to 150 again.
 */
const BUDGET = { askToReference: 40, holdToReference: 1_500, holdWallMs: 3_000 }
/** How long no prompt goes to any conversation before the window opens: past the digest window (`RESULT_COALESCE_MS`, 250 ms). */
const SETUP_QUIET_MS = 500

/** A fixed piece of work, long enough to time to a few percent (about a third of a millisecond on a Mac): objects made, read and dropped, as an ask does. */
function reference(): number {
  let sum = 0
  for (let index = 0; index < 12_000; index += 1) {
    const entry = { id: `fin-${index}`, state: { kind: index % 3 ? "working" : "ended" }, reports: [index, index + 1] }
    sum += entry.id.length + entry.reports.length + (entry.state.kind === "ended" ? 1 : 0)
  }
  return sum
}

const root = mkdtempSync(join(tmpdir(), "mako-person-ask-"))
let release: () => void = () => {}
const held = new Promise<void>((resolve) => (release = resolve))
const world = new AgentsWorld({
  root,
  finLimit: () => 64,
  finCeiling: () => 64,
  script: async (turn) => {
    if (turn.text.startsWith(FROM_AGENTS) || !turn.text.includes("You're fin:")) return "ok"
    const part = Number(/part-(\d+)/.exec(turn.text)?.[1] ?? 0)
    await turn.world.agents.report(turn.caller, { status: "progress", summary: `Part ${part} is under way.`, clientKey: "progress" })
    if (part % 3 === 1) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: `Part ${part} is ready to land.`, question: `Merge part ${part}?`, options: [{ label: "Merge" }, { label: "Leave open" }], decides: "person", clientKey: "decide" })
      return "Done."
    }
    if (part % 3 === 2) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: `Part ${part} is done.`, clientKey: "done" })
      return "Done."
    }
    // The rest work all through.
    await held
    return "Done."
  },
})

const percentile = (values: number[], at: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))] ?? 0
const round = (ms: number) => Math.round(ms * 100) / 100

try {
  const apexes = await Promise.all(Array.from({ length: APEXES }, (_, index) => world.apex(index % 2 ? "codex" : "claude", "full")))
  for (let i = 0; i < EACH; i += 1)
    for (const apex of apexes) {
      const started = await world.agents.start(apex.caller, { brief: { objective: `Review part-${i}.` }, harness: "codex", name: `part-${i}`, clientKey: `part-${i}`, cwd: root, mode: "background", wake: "finish" })
      assert.ok(!("refused" in started), JSON.stringify(started))
    }
  // Settled when every Fin is listed and each that finishes has: the rest work on until the end.
  const finished = () => apexes.every((apex) => world.agents.roster(apex.conversation).filter((entry) => entry.child?.state?.kind === "ended").length >= Math.floor((EACH * 2) / 3))
  for (const deadline = Date.now() + 120_000; !finished(); ) {
    if (Date.now() > deadline) throw new Error("The Fins didn't finish in two minutes")
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  // And once what their finishing set off has gone: the Apexes' digests and the turns they wake, which go after the
  // roster reads ended. Measured from the moment the roster read so, the window's first gap held that tail: 16 to 23 ms
  // of the loop's CPU on a Mac, the busiest gap of every run, where runners read 25 to 52 ms and PR #1934's failed at
  // 48.66 (2026-12-06). Waited out, the busiest gap is a batch's own, 5 ms on a Mac.
  let prompts = world.prompts.length
  for (let since = Date.now(), deadline = since + 30_000; Date.now() - since < SETUP_QUIET_MS; ) {
    if (Date.now() > deadline) throw new Error(`The Apexes were still being prompted after 30 s: ${world.prompts.length} prompts`)
    await new Promise((resolve) => setTimeout(resolve, 20))
    if (world.prompts.length !== prompts) [prompts, since] = [world.prompts.length, Date.now()]
  }
  const fins = apexes.reduce((count, apex) => count + world.agents.roster(apex.conversation).length, 0)
  assert.equal(fins, APEXES * EACH)
  const asking = apexes.map((apex) => world.agents.personAsk(apex.conversation))
  assert.ok(asking.every((found) => found !== undefined), "each Apex's row waits on a decision of its Fins'")
  // The first Apex's Fins at work, each reporting in turn through the window.
  const working = world.agents.roster(apexes[0]!.conversation).flatMap((entry) => entry.child?.state?.kind === "working" ? [ThreadIdSchema.parse(entry.child.thread)] : [])
  assert.ok(working.length > 0, "some of its Fins work")
  const callerOf = (fin: string) => world.caller(world.store.thread(ThreadIdSchema.parse(fin))!.sessions.flatMap((session) => world.store.conversationsOf(session))[0]!)

  const inject = Number(process.env.PERSON_ASK_INJECT_HOLD_MS ?? 0)
  const asks: number[] = []
  const references: number[] = []
  let reported = 0
  const began = performance.now()
  const hold = await longestHold(async () => {
  for (let batch = 0; batch < BATCHES; batch += 1)
    for (const apex of apexes) {
      // A batch of the Apex's conversation, then the publisher's check of its row against it.
      world.live.observe({ type: "live-update", id: apex.conversation, update: { kind: "text", text: `Token ${batch}. ` } })
      if (batch % REPORT_EVERY === 0 && apex === apexes[0]) {
        const fin = working[reported++ % working.length]!
        await world.agents.report(callerOf(fin), { status: "progress", summary: `Batch ${batch} under way.`, clientKey: `bench-${batch}` })
      }
      const at = performance.now()
      world.agents.personAsk(apex.conversation)
      asks.push(performance.now() - at)
      const from = performance.now()
      reference()
      references.push(performance.now() - from)
      if (batch % 10 === 0) await new Promise((resolve) => setImmediate(resolve))
      if (inject && batch === BATCHES / 2 && apex === apexes[0]) for (const until = performance.now() + inject; performance.now() < until; );
    }
  })
  const tookMs = performance.now() - began
  /** The fixed work's median, which a hold is judged against: steadier than its 99th percentile, and never under a hundredth of a millisecond. */
  const referenceMs = Math.max(percentile(references, 0.5), 0.01)
  const result = {
    fins,
    batches: asks.length,
    ask: { meanMs: round(asks.reduce((sum, ms) => sum + ms, 0) / asks.length), p50Ms: round(percentile(asks, 0.5)), p99Ms: round(percentile(asks, 0.99)), maxMs: round(Math.max(...asks)) },
    totalMs: Math.round(tookMs),
    reference: { p50Us: Math.round(percentile(references, 0.5) * 1000), p99Ms: round(percentile(references, 0.99)) },
    hold: { busiestCpuMs: round(hold.busiest.cpuMs), busiestWallMs: round(hold.busiest.ms), longestWallMs: round(hold.ms), toReference: Math.round(hold.busiest.cpuMs / referenceMs) },
  }
  console.log(JSON.stringify(result))
  const askLimit = BUDGET.askToReference * Math.max(result.reference.p99Ms, 0.01)
  assert.ok(result.ask.p99Ms <= askLimit, `an Apex's batch spent ${result.ask.p99Ms} ms at the 99th percentile on its Fins; the budget is ${BUDGET.askToReference} times a fixed piece of work's ${result.reference.p99Ms} ms beside it, ${round(askLimit)} ms`)
  const holdLimit = BUDGET.holdToReference * referenceMs
  assert.ok(result.hold.busiestCpuMs <= holdLimit, `the loop's thread used ${result.hold.busiestCpuMs} ms of CPU in one gap between its turns; the budget is ${BUDGET.holdToReference} times a fixed piece of work's ${round(referenceMs * 1000)} µs beside it, ${round(holdLimit)} ms`)
  assert.ok(result.hold.longestWallMs <= BUDGET.holdWallMs, `the loop went ${result.hold.longestWallMs} ms by the clock without a turn; the bound is ${BUDGET.holdWallMs} ms`)
  console.log("bench person-ask: ok")
} finally {
  release()
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
