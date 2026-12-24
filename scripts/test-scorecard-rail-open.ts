// The scorecard's rail open (`scripts/lib/scorecard-rail-open.ts`): it waits once for the watcher's desk to list a
// conversation, says plainly when that never happens, notes when it did, and says whether the read then succeeded.
import assert from "node:assert/strict"
import test from "node:test"
import { listingTimes, railOpen } from "./lib/scorecard-rail-open.ts"

function store() {
  const listed = new Map<string, { kind: string }>()
  const listeners = new Set<() => void>()
  return {
    get: () => ({ conversations: Object.fromEntries(listed) }),
    subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
    list: (id: string) => {
      listed.set(id, { kind: "live" })
      for (const listener of listeners) listener()
    },
    listeners,
  }
}

test("a conversation listed later is opened then, with when it was listed", async () => {
  const desk = store()
  let clock = 100
  const times = listingTimes(desk, () => clock)
  const opened: string[] = []
  const opening = railOpen(desk, times, "main", async (id) => (opened.push(id), true), 1_000)
  assert.deepEqual(opened, [], "not opened before it's listed")
  clock = 12_100
  desk.list("main")
  assert.deepEqual(await opening, { listedAt: 12_100, opened: true })
  assert.deepEqual(opened, ["main"])
  times.stop()
  assert.equal(desk.listeners.size, 0, "nothing left listening")
})

test("one listed before it was asked for keeps the time it was listed", async () => {
  const desk = store()
  let clock = 5
  const times = listingTimes(desk, () => clock)
  desk.list("approvals")
  clock = 9_000
  assert.equal((await railOpen(desk, times, "approvals", async () => true, 1_000)).listedAt, 5)
  times.stop()
})

test("a listing that never comes fails once, saying which and how long, without opening", async () => {
  const desk = store()
  const times = listingTimes(desk, () => 0)
  let opens = 0
  const began = performance.now()
  await assert.rejects(railOpen(desk, times, "main", async () => (opens++, true), 50), /^Error: the watcher's desk never listed main within 0 s$/)
  assert.ok(performance.now() - began < 1_000, "one wait, not a retried one")
  assert.equal(opens, 0)
  assert.equal(desk.listeners.size, 1, "only the listing times still listen")
  times.stop()
})

test("a read that fails once listed is said, not taken for an open", async () => {
  const desk = store()
  const times = listingTimes(desk, () => 0)
  desk.list("main")
  assert.equal((await railOpen(desk, times, "main", async () => false, 1_000)).opened, false)
  times.stop()
})
