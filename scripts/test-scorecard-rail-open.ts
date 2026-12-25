// The scorecard's rail open (`scripts/lib/scorecard-rail-open.ts`): it waits once for the watcher's desk to list a
// conversation, says plainly when that never happens and why, notes when it was last listed, says whether the read then
// failed, waits for the cloud to hear the watcher's host follow it, and turns the watcher's clock into the driver's.
import assert from "node:assert/strict"
import test from "node:test"
import { listedAfter, listingTimes, openedFor, railOpen, untilSubscribed, within, type HeardSubscribe } from "./lib/scorecard-rail-open.ts"

function store() {
  const listed = new Map<string, { kind: string }>()
  const listeners = new Set<() => void>()
  const told = () => {
    for (const listener of listeners) listener()
  }
  const desk = {
    get: () => ({ conversations: Object.fromEntries(listed) }),
    subscribe: (listener: () => void) => {
      desk.subscribes += 1
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    list: (id: string) => {
      listed.set(id, { kind: "live" })
      told()
    },
    unlist: (id: string) => {
      listed.delete(id)
      told()
    },
    listeners,
    subscribes: 0,
  }
  return desk
}

const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length

test("a conversation listed later is opened then, with when it was listed, and nothing is left waiting", async () => {
  const desk = store()
  let clock = 100
  const times = listingTimes(desk, () => clock)
  const opened: string[] = []
  const before = timers()
  const opening = railOpen(desk, times, "main", async (id) => void opened.push(id), 1_000)
  assert.deepEqual(opened, [], "not opened before it's listed")
  clock = 12_100
  desk.list("main")
  assert.deepEqual(await opening, { listedAt: 12_100 })
  assert.deepEqual(opened, ["main"])
  assert.equal(timers(), before, "its deadline is cleared")
  times.stop()
  assert.equal(desk.listeners.size, 0, "nothing left listening")
})

test("one listed before it was asked for keeps the time it was listed, whatever else the desk lists", async () => {
  const desk = store()
  let clock = 5
  const times = listingTimes(desk, () => clock)
  desk.list("approvals")
  clock = 9_000
  desk.list("main")
  assert.equal((await railOpen(desk, times, "approvals", async () => undefined, 1_000)).listedAt, 5)
  times.stop()
})

test("one dropped and listed again counts from its latest listing: when the person could open it", async () => {
  const desk = store()
  let clock = 5
  const times = listingTimes(desk, () => clock)
  desk.list("main")
  clock = 1_000
  desk.unlist("main")
  assert.equal(times.at("main"), undefined, "not listed while it's dropped")
  clock = 21_000
  desk.list("main")
  assert.equal((await railOpen(desk, times, "main", async () => undefined, 1_000)).listedAt, 21_000)
  times.stop()
})

test("a listing that never comes fails once, saying which and how long, without opening", async () => {
  const desk = store()
  const times = listingTimes(desk, () => 0)
  let opens = 0
  await assert.rejects(railOpen(desk, times, "main-id", async () => void opens++, 50, "main"), /^Error: main \(main-id\): the watcher's desk never listed it within 50 ms$/)
  assert.equal(desk.subscribes, 2, "the listing times and one wait, not a retried one")
  assert.equal(opens, 0)
  assert.equal(desk.listeners.size, 1, "only the listing times still listen")
  times.stop()
})

test("one listed and then dropped says so when it isn't listed again", async () => {
  const desk = store()
  let clock = 5
  const times = listingTimes(desk, () => clock)
  desk.list("main-id")
  clock = 800
  desk.unlist("main-id")
  await assert.rejects(railOpen(desk, times, "main-id", async () => undefined, 50, "main"),
    /^Error: main \(main-id\): the watcher's desk listed it at 5, then unlisted it at 800, and didn't list it again within 50 ms$/)
  times.stop()
})

test("a read that fails once listed is said with the desk's words, and one that gave nothing without failing isn't", async () => {
  const desk = store()
  const times = listingTimes(desk, () => 0)
  desk.list("main")
  assert.deepEqual(await railOpen(desk, times, "main", async () => "No history returned", 1_000), { listedAt: 0, failed: "No history returned" })
  assert.deepEqual(await railOpen(desk, times, "main", async () => undefined, 1_000), { listedAt: 0 })
  times.stop()
})

test("a listing time on the watcher's clock is the driver's less the watcher's offset, either way round", () => {
  // The watcher's clock 2 s ahead: listed at its 12 s is the driver's 10 s, 1 s after it was created at 9 s.
  assert.equal(listedAfter(12_000, 2_000, 9_000), 1_000)
  // 2 s behind: its 12 s is the driver's 14 s.
  assert.equal(listedAfter(12_000, -2_000, 9_000), 5_000)
  assert.equal(listedAfter(12_000.6, 0, 9_000), 3_001, "in whole milliseconds")
})

test("approvals are drawn in their own conversation, every other kind in the main one", () => {
  assert.equal(openedFor("approval"), "approvals")
  for (const kind of ["text", "thinking", "command", "image", "watcher-send"]) assert.equal(openedFor(kind), "main")
})

function cloud() {
  const heard: HeardSubscribe[] = []
  const listeners = new Set<(heard: HeardSubscribe) => void>()
  const log = {
    subscribes: () => heard,
    onSubscribe: (listener: (heard: HeardSubscribe) => void) => {
      log.listens += 1
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    hear: (subscribe: HeardSubscribe) => {
      heard.push(subscribe)
      for (const listener of listeners) listener(subscribe)
    },
    listeners,
    listens: 0,
  }
  return log
}

test("measuring waits until the cloud hears the watcher's host follow the conversation, and no longer", async () => {
  const heard = cloud()
  const before = timers()
  let followed = false
  const following = untilSubscribed(heard, "watcher", ["t1", "thread:t1"], 1_000, "main (c1)").then(() => { followed = true })
  heard.hear({ deviceId: "owner", stream: "thread:t1" })
  heard.hear({ deviceId: "watcher", stream: "thread:t2" })
  await Promise.resolve()
  assert.equal(followed, false, "another device's, or another Thread's, isn't it")
  heard.hear({ deviceId: "watcher", stream: "thread:t1" })
  await following
  assert.equal(heard.listeners.size, 0, "nothing left listening")
  assert.equal(timers(), before, "its deadline is cleared")
  // One the cloud already heard is waited for no more.
  await untilSubscribed(heard, "watcher", ["t1", "thread:t1"], 1_000, "main (c1)")
  assert.equal(heard.listens, 1)
})

test("a follow the cloud never hears fails once, naming the conversation", async () => {
  const heard = cloud()
  await assert.rejects(untilSubscribed(heard, "watcher", ["t1"], 50, "approvals (c2)"), /^Error: the cloud never heard the watcher's host follow approvals \(c2\) within 50 ms$/)
  assert.equal(heard.listens, 1)
  assert.equal(heard.listeners.size, 0)
})

test("a deadline reads in milliseconds below a second", () => {
  assert.equal(within(50), "50 ms")
  assert.equal(within(60_000), "60 s")
})
