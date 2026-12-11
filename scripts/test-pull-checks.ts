import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AutomationDefinition, AutomationRun } from "@mako/host/contracts/automations"
import type { PullReading } from "@mako/host/contracts/pull-waits"
import type { WorktreeBranchPull } from "@mako/host/contracts/thread-worktrees"
import { FIX_CHECKS } from "@mako/host/workspaces/automation-defaults"
import { ATTEMPTS_A_DAY, FIXING_MS, PullChecks, REMOTE_READS_AN_HOUR, STALE_MS, settledFailure, threadNow, type PullAccount, type PullClaimAnswer, type ThreadNow, type ThreadPull } from "@mako/host/workspaces/pull-checks"
import { pullChecksOccurrence, type AccountPull, type PullClaim, type ReportedPull } from "@mako/protocol/automations-cloud"
import { createHash } from "node:crypto"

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

/** The account as the watch reads it: its set, what was reported, and claims answered as `answer` says. */
interface Account {
  pulls: AccountPull[]
  reported: ReportedPull[][]
  claims: PullClaim[]
  answer: (claim: PullClaim) => PullClaimAnswer | "unreachable"
  linked: boolean
}

interface World {
  checks: PullChecks
  account: Account
  checkouts: string[]
  pulls: ThreadPull[]
  reads: string[]
  told: Array<{ conversation: string; request: string; text: string }>
  runs: Array<{ pull: string; head: string; failed: readonly string[]; checkout: NonNullable<AutomationRun["checkout"]> }>
  refreshed: number
  clock: { now: number }
  setReading(next: PullReading): void
  setThread(next: ThreadNow): void
  setThreadOf(next: (thread: string, conversation?: string) => ThreadNow): void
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
  let threadOf: (thread: string, conversation?: string) => ThreadNow = () => thread
  const account: Account = { pulls: [], reported: [], claims: [], answer: () => ({ claimed: true }), linked: false }
  const checkouts: string[] = []
  const api: PullAccount = {
    pulls: async () => account.pulls,
    report: async (pulls) => void account.reported.push(pulls),
    claim: async (claim) => {
      account.claims.push(claim)
      const answer = account.answer(claim)
      if (answer === "unreachable") throw new Error("the account didn't answer")
      return answer
    },
  }
  const world: World = {
    pulls, reads, told, runs, refreshed: 0, clock, account, checkouts,
    setReading: (next) => void (current = next),
    setThread: (next) => {
      thread = next
      threadOf = () => thread
    },
    setThreadOf: (next) => void (threadOf = next),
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
      thread: (id, conversation) => threadOf(id, conversation),
      conversation: (id) => `conversation-of-${id}`,
      checkout: async (repository) => {
        checkouts.push(repository)
        return `/Users/someone/clones/${repository.split("/")[1]}`
      },
      account: () => (account.linked ? api : undefined),
      readFolder: "/Users/someone/data/automations",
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
  assert.deepEqual(removed.runs[0]!.checkout, { folder: "/Users/someone/app", branch: "mako/fix-lint", worktree: true, pull: 12 })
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

function record(fields: Partial<AccountPull> = {}): AccountPull {
  const at = Date.parse("2026-12-10T12:00:00Z")
  return { repository: "acme/web", number: 7, url: "https://github.com/acme/web/pull/7", branch: "mako/cloud-fix", head: HEAD, state: "open", checks: "failed", thread: "thread-cloud", conversation: "conversation-cloud", place: "cloud", at, readAt: at, ...fields }
}

await test("the occurrence a head claims is the same on every device, in the account, and in a run here", async () => {
  const id = `acme/app#12@${HEAD}`
  assert.equal(await pullChecksOccurrence("Acme/App", 12, HEAD), `checks-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`)
})

await test("linked: this device's pull requests are reported with their Thread and conversation, again only when they change", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.pulls.push(pull({ checks: "running" }))
  await world.checks.tick()
  assert.deepEqual(world.account.reported, [[{ repository: "acme/app", number: 12, url: "https://github.com/acme/app/pull/12", branch: "mako/fix-lint", head: HEAD, state: "open", checks: "running", thread: "thread-1", conversation: "conversation-of-thread-1" }]])
  world.clock.now += 2 * MINUTE
  await world.checks.tick()
  assert.equal(world.account.reported.length, 1, "unchanged: not reported again yet")
  world.pulls.splice(0, 1, pull({ checks: "passed" }))
  world.clock.now += 2 * MINUTE
  await world.checks.tick()
  assert.equal(world.account.reported.length, 2, "its checks changed")
  assert.deepEqual([world.reads, world.told, world.account.claims], [[], [], []], "green and pending claim nothing")
})

await test("linked: a settled failure is claimed before its Thread is told; one claimed elsewhere does nothing here", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.pulls.push(pull())
  await world.checks.tick()
  assert.equal(world.account.claims.length, 1)
  assert.deepEqual(world.account.claims[0], { repository: "acme/app", number: 12, url: "https://github.com/acme/app/pull/12", branch: "mako/fix-lint", head: HEAD, failed: ["lint"] })
  assert.equal(world.told.length, 1)
  const lost = makeWorld()
  lost.account.linked = true
  lost.account.answer = () => ({ held: "another-device" })
  lost.pulls.push(pull())
  await lost.checks.tick()
  assert.deepEqual([lost.told, lost.runs], [[], []], "the device that lost the claim does nothing")
  assert.ok(lost.checks.fixing().has("acme/app#12"), "but says it's being fixed elsewhere")
  lost.clock.now += 10 * MINUTE
  await lost.checks.tick()
  assert.equal(lost.account.claims.length, 1, "and doesn't ask again for that head")
})

await test("linked: an account that doesn't answer means nothing is done, and the head is asked again later", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.account.answer = () => "unreachable"
  world.pulls.push(pull())
  await world.checks.tick()
  assert.deepEqual([world.told, world.runs], [[], []])
  world.account.answer = () => ({ claimed: true })
  world.clock.now += 3 * MINUTE
  await world.checks.tick()
  assert.equal(world.told.length, 1)
})

await test("linked: a capped head is passed over; the pull request's own online device handling it is asked again later", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.account.answer = () => ({ held: "capped" })
  world.pulls.push(pull())
  await world.checks.tick()
  assert.equal(world.told.length, 0)
  world.clock.now += 10 * MINUTE
  await world.checks.tick()
  assert.equal(world.account.claims.length, 1, "capped is settled for that head")
  const owner = makeWorld()
  owner.account.linked = true
  owner.account.answer = () => ({ held: "owner" })
  owner.account.pulls.push(record({ place: "device-other" }))
  owner.setThread({ kind: "gone" })
  await owner.checks.tick()
  assert.deepEqual(owner.runs, [])
  owner.clock.now += 3 * MINUTE
  await owner.checks.tick()
  assert.equal(owner.account.claims.length, 2, "its own device may have gone in the meantime")
})

await test("a cloud Thread's pull request with no worktree here: claimed, then a run in a new worktree on its head branch, fetched", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.account.pulls.push(record())
  world.setThread({ kind: "gone" })
  world.setReading(reading([{ name: "test", state: "failed" }], { url: "https://github.com/acme/web/pull/7" }))
  await world.checks.tick()
  assert.deepEqual(world.reads, ["acme/web#7"])
  assert.deepEqual(world.checkouts, ["acme/web"])
  assert.deepEqual(world.runs, [{ pull: "acme/web#7", url: "https://github.com/acme/web/pull/7", head: HEAD, failed: ["test"], checkout: { folder: "/Users/someone/clones/web", branch: "mako/cloud-fix", worktree: true, pull: 7 } }])
  assert.ok(world.checks.fixing().has("acme/web#7"))
  assert.equal(world.account.reported.flat().filter((each) => each.seen).length, 1, "what it read is reported as seen")
})

await test("a cloud Thread still there is told where it runs, by the conversation its host reported", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.account.pulls.push(record())
  const asked: Array<[string, string | undefined]> = []
  world.setThreadOf((thread, conversation) => {
    asked.push([thread, conversation])
    return conversation ? { kind: "idle", conversation } : { kind: "gone" }
  })
  await world.checks.tick()
  assert.deepEqual(asked, [["thread-cloud", "conversation-cloud"]])
  assert.equal(world.told[0]!.conversation, "conversation-cloud")
  assert.deepEqual(world.runs, [])
})

await test("a pull request whose Thread and worktree are both gone, known only to the account, still gets its run", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.account.pulls.push(record({ place: "device-gone", thread: "thread-gone", conversation: "conversation-gone" }))
  world.setThread({ kind: "gone" })
  await world.checks.tick()
  assert.equal(world.runs.length, 1)
  assert.equal(world.runs[0]!.checkout.pull, 7)
})

await test("held elsewhere and said green or pending: never read until nobody read it lately, then within the hour's budget", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.account.pulls.push(record({ checks: "running" }), record({ number: 8, url: "https://github.com/acme/web/pull/8", checks: "passed" }))
  await world.checks.tick()
  assert.deepEqual(world.reads, [], "freshly read by its host")
  world.clock.now += STALE_MS
  world.setReading(reading([{ name: "test", state: "running" }], { url: "https://github.com/acme/web/pull/7" }))
  await world.checks.tick()
  assert.deepEqual(world.reads, ["acme/web#7"], "the pending one, stale, is read; the green one waits longer")
  assert.deepEqual([world.told, world.runs, world.account.claims], [[], [], []], "still running: nothing wakes")
  await world.checks.tick()
  assert.equal(world.reads.length, 1, "not read again before it's stale again")
  const busy = makeWorld()
  busy.account.linked = true
  for (let number = 100; number < 100 + REMOTE_READS_AN_HOUR + 5; number++) busy.account.pulls.push(record({ number, url: `https://github.com/acme/web/pull/${number}`, checks: null }))
  busy.clock.now += STALE_MS
  busy.setReading(reading([], { url: "https://github.com/acme/web/pull/100" }))
  await busy.checks.tick()
  assert.equal(busy.reads.length, REMOTE_READS_AN_HOUR, "no more reads an hour than its budget")
})

await test("an occurrence the account offers this device (it waited while every device was away) is claimed and run here", async () => {
  const world = makeWorld()
  world.account.linked = true
  world.setThread({ kind: "gone" })
  await world.checks.offered({ seq: 1, project: "user:", automation: "fix-checks", occurrence: "checks-1", clientKey: "k", fingerprint: "f", status: "offered", at: world.clock.now, cause: { kind: "event", source: "github", event: "check_failed", id: "x", summary: "s", url: "https://github.com/acme/web/pull/7" }, event: { repository: "acme/web", number: 7, branch: "mako/cloud-fix", head: HEAD, failed: ["test"] } })
  assert.equal(world.account.claims.length, 1)
  assert.deepEqual(world.runs[0]!.checkout, { folder: "/Users/someone/clones/web", branch: "mako/cloud-fix", worktree: true, pull: 7 })
})

await test("an archived cloud Thread is gone though every device still lists it: its pull request gets a run of its own", () => {
  const places = (archived: boolean) => ({
    known: () => false,
    held: () => undefined,
    archivedHere: () => false,
    archivedInCloud: (thread: string) => archived && thread === "t-00000000000000c1",
    elsewhere: (conversation: string) => (conversation === "00000000-0000-4000-8000-0000000000c1" ? ("idle" as const) : undefined),
    here: () => undefined,
  })
  assert.deepEqual(threadNow("t-00000000000000c1", "00000000-0000-4000-8000-0000000000c1", places(false)), { kind: "idle", conversation: "00000000-0000-4000-8000-0000000000c1" })
  assert.deepEqual(threadNow("t-00000000000000c1", "00000000-0000-4000-8000-0000000000c1", places(true)), { kind: "gone" })
})

await test("a Thread this host holds: told while idle here, waited on while it works, gone once archived here or unheld", () => {
  const base = { known: () => true, held: () => "c-1", archivedHere: () => false, archivedInCloud: () => false, elsewhere: () => undefined, here: (): "working" | "idle" | undefined => "idle" }
  assert.deepEqual(threadNow("t-1", undefined, base), { kind: "idle", conversation: "c-1" })
  assert.deepEqual(threadNow("t-1", undefined, { ...base, here: () => "working" }), { kind: "working" })
  assert.deepEqual(threadNow("t-1", undefined, { ...base, archivedHere: () => true }), { kind: "gone" })
  assert.deepEqual(threadNow("t-1", undefined, { ...base, here: () => undefined }), { kind: "gone" })
  assert.deepEqual(threadNow("t-1", "c-9", { ...base, known: () => false }), { kind: "gone" }, "a conversation no place lists is no Thread to tell")
})

await test("not linked: the account's set is never read and this device's own pull requests are handled as before", async () => {
  const world = makeWorld()
  world.account.pulls.push(record())
  world.pulls.push(pull())
  await world.checks.tick()
  assert.deepEqual([world.account.claims, world.account.reported], [[], []])
  assert.deepEqual(world.reads, ["acme/app#12"], "only its own")
  assert.equal(world.told.length, 1)
})

console.log(`${passed} pull checks passed`)
await rm(scratch, { recursive: true, force: true })
