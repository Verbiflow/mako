import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AutomationDefinition, AutomationRun } from "@mako/host/contracts/automations"
import type { PullReading } from "@mako/host/contracts/pull-waits"
import type { WorktreeBranchPull } from "@mako/host/contracts/thread-worktrees"
import { FIX_CHECKS } from "@mako/host/workspaces/automation-defaults"
import { ATTEMPTS_A_DAY, FIXING_MS, PullChecks, settledFailure, type ThreadNow, type ThreadPull } from "@mako/host/workspaces/pull-checks"

/**
 * Fix failing checks' watch (`PullChecks`): which heads it reads, when it tells the Thread that opened the pull
 * request, when it runs instead, and what it never does: wake on green or pending, tell twice, or pass its daily cap.
 * Part of `npm run test:automations`.
 */

const scratch = await mkdtemp(join(tmpdir(), "mako-pull-checks-"))
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
let passed = 0
async function test(name: string, run: () => Promise<void> | void) {
  await run()
  passed += 1
  console.log(`ok ${name}`)
}

const HEAD = "a".repeat(40)
const definition = FIX_CHECKS.definition({ salt: "salt-salt", timezone: "UTC" })

function reading(checks: PullReading["checks"], fields: Partial<PullReading> = {}): PullReading {
  return { state: "open", url: "https://github.com/acme/app/pull/12", head: HEAD, checks, reviews: [], ...fields }
}

interface World {
  checks: PullChecks
  pulls: ThreadPull[]
  reads: string[]
  told: Array<{ conversation: string; request: string; text: string }>
  runs: Array<{ pull: string; head: string; failed: readonly string[]; checkout: NonNullable<AutomationRun["checkout"]> }>
  refreshed: number
  clock: { now: number }
  setReading(next: PullReading): void
  setThread(next: ThreadNow): void
  setOn(on: boolean): void
  setExists(on: boolean): void
}

let worlds = 0
function makeWorld(path = join(scratch, `state-${(worlds += 1)}.json`)): World {
  const clock = { now: Date.parse("2026-12-10T12:00:00Z") }
  const pulls: ThreadPull[] = []
  const reads: string[] = []
  const told: World["told"] = []
  const runs: World["runs"] = []
  let current = reading([{ name: "lint", state: "failed" }, { name: "test", state: "passed" }])
  let thread: ThreadNow = { kind: "idle", conversation: "conversation-1" }
  let on = true
  let exists = true
  const world: World = {
    pulls, reads, told, runs, refreshed: 0, clock,
    setReading: (next) => void (current = next),
    setThread: (next) => void (thread = next),
    setOn: (next) => void (on = next),
    setExists: (next) => void (exists = next),
    checks: new PullChecks({
      pulls: () => pulls,
      refresh: () => void (world.refreshed += 1),
      read: async (target) => {
        reads.push(target.key)
        return current
      },
      automation: async (): Promise<AutomationDefinition | undefined> => (on ? definition : undefined),
      thread: () => thread,
      tell: async (conversation, request, text) => void told.push({ conversation, request, text }),
      run: async (_definition, failure) => {
        runs.push(failure)
        return { occurrence: "checks-1", automation: "fix-checks", project: "user:", clientKey: "k", cause: { kind: "person" }, status: "fired", at: clock.now }
      },
      exists: async () => exists,
      requestId: (key) => `request:${key}`,
      path,
      now: () => clock.now,
    }),
  }
  return world
}

function pull(fields: Partial<WorktreeBranchPull> = {}): ThreadPull {
  return {
    thread: "thread-1",
    worktree: "/Users/someone/.mako/worktrees/app/fix-lint",
    repoRoot: "/Users/someone/app",
    pull: { number: 12, title: "Fix lint", url: "https://github.com/acme/app/pull/12", branch: "mako/fix-lint", state: "open", head: HEAD, checks: "failed", ...fields },
  }
}

await test("settled: only a failure once nothing runs; cancelled and skipped aren't failures; a required check that never came doesn't hold it", () => {
  const now = Date.now()
  assert.deepEqual(settledFailure(reading([{ name: "lint", state: "failed" }, { name: "test", state: "passed" }]), now), ["lint"])
  assert.equal(settledFailure(reading([{ name: "lint", state: "failed" }, { name: "test", state: "running" }]), now), undefined, "still running")
  assert.equal(settledFailure(reading([{ name: "lint", state: "cancelled" }, { name: "test", state: "passed" }]), now), undefined, "cancelled isn't failed")
  assert.equal(settledFailure(reading([{ name: "docs", state: "passed", skipped: true }, { name: "test", state: "passed" }]), now), undefined, "green")
  assert.deepEqual(settledFailure(reading([{ name: "lint", state: "failed" }], { required: ["lint", "e2e"] }), now), ["lint"], "e2e never started; lint failed and nothing runs")
  assert.equal(settledFailure(reading([{ name: "lint", state: "failed" }], { state: "merged" }), now), undefined, "merged")
})

await test("green and pending wake nothing and read nothing; off reads nothing at all", async () => {
  const world = makeWorld()
  world.pulls.push(pull({ checks: "passed" }), pull({ number: 13, url: "https://github.com/acme/app/pull/13", checks: "running" }), pull({ number: 14, url: "https://github.com/acme/app/pull/14", checks: null }))
  await world.checks.tick()
  assert.deepEqual([world.reads, world.told, world.runs], [[], [], []])
  assert.equal(world.refreshed, 1, "a head still waiting on its checks asks the summaries for a pass")
  await world.checks.tick()
  assert.equal(world.refreshed, 1, "no more than every five minutes")
  const off = makeWorld()
  off.pulls.push(pull())
  off.setOn(false)
  await off.checks.tick()
  assert.deepEqual([off.reads, off.told, off.runs, off.refreshed], [[], [], [], 0])
})

await test("a settled failure tells the Thread that opened it once, with the next step; a head is told once", async () => {
  const world = makeWorld()
  world.pulls.push(pull())
  await world.checks.tick()
  assert.deepEqual(world.reads, ["acme/app#12"])
  assert.equal(world.told.length, 1)
  assert.equal(world.told[0]!.conversation, "conversation-1")
  assert.equal(world.told[0]!.request, `request:acme/app#12@${HEAD}`, "one request id a head, so a repeat is one message")
  assert.match(world.told[0]!.text, /^Checks failed on #12 at aaaaaaaaaaaa: lint\. Read the failed job logs with pull_request_status/)
  assert.ok(world.checks.fixing().has("acme/app#12"), "the Pull requests list says it's being fixed")
  world.clock.now += 10 * MINUTE
  await world.checks.tick()
  assert.equal(world.told.length, 1, "the same head isn't told again")
  assert.equal(world.reads.length, 1, "nor read again")
  world.clock.now += FIXING_MS
  assert.equal(world.checks.fixing().size, 0, "fixing fades")
})

await test("still running: no message, read again later; a Thread at work is asked once it's done", async () => {
  const world = makeWorld()
  world.pulls.push(pull())
  world.setReading(reading([{ name: "lint", state: "failed" }, { name: "test", state: "running" }]))
  await world.checks.tick()
  assert.equal(world.told.length, 0)
  world.clock.now += MINUTE
  await world.checks.tick()
  assert.equal(world.reads.length, 1, "not read again before its wait")
  world.clock.now += 3 * MINUTE
  world.setReading(reading([{ name: "lint", state: "failed" }, { name: "test", state: "passed" }]))
  world.setThread({ kind: "working" })
  await world.checks.tick()
  assert.equal(world.told.length, 0, "a Thread at work isn't interrupted")
  world.clock.now += 5 * MINUTE
  world.setThread({ kind: "idle", conversation: "conversation-1" })
  await world.checks.tick()
  assert.equal(world.told.length, 1)
})

await test("a Thread that's gone gets a run in the pull request's worktree, or a new worktree on its branch", async () => {
  const world = makeWorld()
  world.pulls.push(pull())
  world.setThread({ kind: "gone" })
  await world.checks.tick()
  assert.equal(world.told.length, 0)
  assert.deepEqual(world.runs, [{ pull: "acme/app#12", url: "https://github.com/acme/app/pull/12", head: HEAD, failed: ["lint"], checkout: { folder: "/Users/someone/.mako/worktrees/app/fix-lint", branch: "mako/fix-lint" } }])
  const removed = makeWorld()
  removed.pulls.push(pull())
  removed.setThread({ kind: "gone" })
  removed.setExists(false)
  await removed.checks.tick()
  assert.deepEqual(removed.runs[0]!.checkout, { folder: "/Users/someone/app", branch: "mako/fix-lint", worktree: true })
})

await test(`at most ${ATTEMPTS_A_DAY} attempts a pull request a day, across heads; the next day it's heard again`, async () => {
  const world = makeWorld()
  const heads = ["b", "c", "d", "e"].map((letter) => letter.repeat(40))
  for (const [index, head] of heads.slice(0, 3).entries()) {
    world.pulls.splice(0, world.pulls.length, pull({ head }))
    world.setReading(reading([{ name: "lint", state: "failed" }], { head }))
    world.clock.now += (index + 1) * MINUTE
    await world.checks.tick()
  }
  assert.equal(world.told.length, ATTEMPTS_A_DAY, "the third head in a day is passed over")
  world.clock.now += DAY
  world.pulls.splice(0, world.pulls.length, pull({ head: heads[3]! }))
  world.setReading(reading([{ name: "lint", state: "failed" }], { head: heads[3]! }))
  await world.checks.tick()
  assert.equal(world.told.length, ATTEMPTS_A_DAY + 1)
})

await test("handled heads outlive the host; a head that moved since the summaries read it waits for the next pass", async () => {
  const path = join(scratch, "kept.json")
  const first = makeWorld(path)
  first.pulls.push(pull())
  await first.checks.tick()
  assert.equal(first.told.length, 1)
  const second = makeWorld(path)
  second.pulls.push(pull())
  await second.checks.tick()
  assert.deepEqual([second.told, second.reads], [[], []], "a restarted host doesn't tell it again")
  const moved = makeWorld()
  moved.pulls.push(pull())
  moved.setReading(reading([{ name: "lint", state: "failed" }], { head: "f".repeat(40) }))
  await moved.checks.tick()
  assert.equal(moved.told.length, 0)
  const merged = makeWorld()
  merged.pulls.push(pull({ state: "merged" }), pull({ number: 15, url: "https://github.com/acme/app/pull/15", state: "closed" }))
  await merged.checks.tick()
  assert.deepEqual([merged.reads, merged.told], [[], []], "only open pull requests are watched")
})

console.log(`${passed} pull checks passed`)
await rm(scratch, { recursive: true, force: true })
