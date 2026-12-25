// The scorecard's rail open (`scripts/lib/scorecard-rail-open.ts`): it waits once for the watcher's desk to list a
// conversation, says plainly when that never happens and why, notes when it was last listed and whether that was a
// re-listing, says whether the read then failed or was refused, waits for the owner's host to know it's watched, and
// turns the watcher's clock into the driver's.
import assert from "node:assert/strict"
import type { JsonValue } from "@mako/host/contracts/json"
import test from "node:test"
import { answeredWithin, listedAfter, listedWords, listingTimes, opened, openedFor, ownerWatched, railOpen, readFailure, routeWords, stampedBefore, untilWatched, within, type OwnerWatch } from "./lib/scorecard-rail-open.ts"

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
  assert.deepEqual(await railOpen(desk, times, "main", async () => undefined, 1_000), { listedAt: 21_000, relisted: true }, "said as a re-listing")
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

/** A clock the test moves: `pause` moves it on by what it's asked to wait, and counts the pauses. */
function clock() {
  const at = { now: 0, pauses: 0 }
  return { at, now: () => at.now, pause: async (ms: number) => { at.pauses += 1; at.now += ms } }
}

/** The owner's count through the cloud, read by `read`. */
const throughCloud = (read: () => Promise<number>): OwnerWatch => ({ route: "cloud", reading: "owner.watched", read })

test("measuring waits until the owner's host knows both are watched, asking again until it does, and no longer", async () => {
  const time = clock()
  const answers = [0, 1, 1, 2, 2]
  let asked = 0
  const watched = throughCloud(async () => answers[asked++] ?? 2)
  assert.equal(await untilWatched(watched, 2, 1_000, "main and approvals", time), 2)
  assert.equal(asked, 4, "asked until it knew of both, and not once more")
  assert.equal(time.at.pauses, 3, "paused between asks only")
  assert.equal(time.at.now, 150, "50 ms after each answer short of both")
  // One already known is waited for no more.
  asked = 0
  answers.splice(0, answers.length, 3)
  assert.equal(await untilWatched(watched, 2, 1_000, "main and approvals", time), 3)
  assert.equal(asked, 1)
})

test("an owner that never knows it's watched fails once its deadline passes, saying how many it knew of", async () => {
  const time = clock()
  let asked = 0
  await assert.rejects(untilWatched(throughCloud(async () => (asked++, 1)), 2, 120, "main and approvals", time),
    /^Error: the owner's host never knew the watcher followed main and approvals through the cloud: it knew of 1 of 2 within 120 ms$/)
  assert.equal(asked, 3, "asked at 0, 50 and 100 ms: at 150, past its deadline, no more")
  // A deadline an ask would land on: it's past, and nothing is asked then.
  asked = 0
  await assert.rejects(untilWatched(throughCloud(async () => (asked++, 1)), 2, 100, "main and approvals", clock()))
  assert.equal(asked, 2, "asked at 0 and 50 ms, not at 100")
})

test("each ask is bounded by the time left, so an owner that stops answering fails the wait at its deadline", async () => {
  const time = clock()
  const bounds: number[] = []
  const bound = <T>(asking: Promise<T>, ms: number) => (bounds.push(ms), asking)
  await assert.rejects(untilWatched(throughCloud(async () => 0), 2, 120, "main and approvals", { ...time, bound }))
  assert.deepEqual(bounds, [120, 70, 20], "what was left of the deadline at each ask")
  // A host that never answers: the ask ends at the deadline, saying which reading it was.
  await assert.rejects(untilWatched(throughCloud(() => new Promise<number>(() => {})), 2, 30, "main and approvals", { now: Date.now, pause: async () => {} }),
    /^Error: the owner's host didn't say what it knew watched through the cloud \(owner\.watched\): no answer within 30 ms$/)
  assert.equal(await answeredWithin(Promise.resolve(2), 30), 2, "an answer in time is the answer")
})

test("a direct route that never wins says so: the watcher followed through the cloud", async () => {
  const direct: OwnerWatch = { route: "direct", reading: "server.watching", read: async () => 0 }
  await assert.rejects(untilWatched(direct, 2, 120, "main and approvals", clock()),
    /^Error: the direct route never won: the watcher followed main and approvals through the cloud, and the owner's listener had a watcher of 0 of 2 within 120 ms$/)
})

test("a direct route that never wins says so even when its last ask's timer fires before the driver's clock reads the deadline", async () => {
  // A round trip of 30 ms and 100 ms to wait, through the real bound: asked at 0, answered at 30, again at 40 and 70,
  // then at 80 with 20 ms left, which no answer comes back in. The driver's clock moves only as the owner answers, so it
  // reads 80 when the bound gives up, as a timer that fires a little early leaves it: the wait still ends as one that
  // ran out, since the owner answered all along.
  const time = clock()
  const roundTripMs = 30
  const read = () => new Promise<number>((resolve) => setTimeout(() => {
    time.at.now += roundTripMs
    resolve(1)
  }, roundTripMs))
  const direct: OwnerWatch = { route: "direct", reading: "server.watching", read }
  await assert.rejects(untilWatched(direct, 2, 100, "main and approvals", time, 10),
    /^Error: the direct route never won: the watcher followed main and approvals through the cloud, and the owner's listener had a watcher of 1 of 2 within 100 ms$/)
  assert.equal(time.at.now < 100, true, "the driver's clock hadn't read the deadline when the bound gave up")
  // One that never answered at all is an owner that didn't say, on either route, named as its route.
  await assert.rejects(untilWatched({ ...direct, read: () => new Promise<number>(() => {}) }, 2, 30, "main and approvals", { now: Date.now, pause: async () => {} }),
    /^Error: the owner's host didn't say what it knew watched over the direct route \(server\.watching\): no answer within 30 ms$/)
  assert.deepEqual([routeWords("direct"), routeWords("cloud")], ["over the direct route", "through the cloud"])
})

test("an owner that answered and then hung with a round trip and more left is named as not saying, not as a route that never won", async () => {
  // It answered in 5 ms and then hung, its next ask given the 85 ms left: a host that stopped answering, said as one
  // even though the driver's clock reads the deadline as the bound gives up.
  const hung = clock()
  let asks = 0
  const hangs = () => {
    asks += 1
    if (asks === 1) {
      hung.at.now += 5
      return Promise.resolve(1)
    }
    hung.at.now = 100
    return new Promise<number>(() => {})
  }
  await assert.rejects(untilWatched({ route: "direct", reading: "server.watching", read: hangs }, 2, 100, "main and approvals", hung, 10),
    /^Error: the owner's host didn't say what it knew watched over the direct route \(server\.watching\): no answer within 85 ms$/)
})

test("an owner whose last ask fails at the deadline, rather than going unanswered, keeps its own words", async () => {
  // It answered, then its next ask failed as the deadline came: that's the failure to report, not a wait that ran out.
  const time = clock()
  let asks = 0
  const fails = async () => {
    asks += 1
    if (asks === 1) return 1
    time.at.now = 100
    throw new Error("the owner's host closed its channel")
  }
  await assert.rejects(untilWatched({ route: "direct", reading: "server.watching", read: fails }, 2, 100, "main and approvals", time, 10),
    /^Error: the owner's host didn't say what it knew watched over the direct route \(server\.watching\): the owner's host closed its channel$/)
})

test("the owner's count is read from the cloud's word through the cloud, and from its own listener's watchers over a direct route", async () => {
  const asked: string[] = []
  const readings = new Map<string, JsonValue>([
    ["mako:sync-readings", { at: 1, follows: [], owner: { watched: 2, compact: 0, negotiated: true, resent: 0, notices: 0 } }],
    // One kept from a watcher that left for the cloud: no watcher has it now.
    ["mako:direct-routes-reading", { on: true, lan: [], server: { connections: 1, watched: 2, watching: 1, updates: 0 } }],
  ])
  const call = async (channel: string) => {
    asked.push(channel)
    return readings.get(channel) ?? null
  }
  const cloud = ownerWatched("cloud", call)
  const direct = ownerWatched("direct", call)
  assert.equal(await cloud.read(), 2)
  assert.equal(await direct.read(), 1, "the watcher it has now, not the one it keeps")
  assert.deepEqual(asked, ["mako:sync-readings", "mako:direct-routes-reading"])
  assert.deepEqual([cloud.reading, direct.reading], ["owner.watched", "server.watching"], "each names the reading it asks")
  // A host with nothing watched yet says no count: none.
  assert.equal(await ownerWatched("cloud", async () => ({ at: 1, follows: [] })).read(), 0)
  assert.equal(await ownerWatched("direct", async () => ({ on: false, lan: [] })).read(), 0)
})

test("a desk opens a conversation as a window does, and says what it said of a read that failed", async () => {
  const did: string[] = []
  let read = false
  const desk = {
    select: (id: string) => void did.push(`select ${id}`),
    hydrateLive: async (id: string) => (did.push(`read ${id}`), read),
    liveFailure: (id: string) => `No history returned for ${id}`,
    lease: (id: string) => void did.push(`lease ${id}`),
    scan: () => void did.push("scan"),
  }
  assert.equal(await opened(desk)("main"), "No history returned for main", "the desk's own words for a read that failed")
  assert.deepEqual(did, ["select main", "read main", "lease main", "scan"], "selected before it's read, then leased and drawn")
  read = true
  assert.equal(await opened(desk)("main"), undefined, "one that read says nothing")
})

test("a read that fails or is refused says the desk's words; one that read, or gave nothing without failing, says none", async () => {
  assert.equal(await readFailure(async () => false, () => "No history returned"), "No history returned")
  assert.equal(await readFailure(async () => false, () => "This conversation is no longer shared by this device."), "This conversation is no longer shared by this device.")
  assert.equal(await readFailure(async () => false, () => undefined), undefined)
  let said = 0
  assert.equal(await readFailure(async () => true, () => (said++, "an earlier read's failure")), undefined)
  assert.equal(said, 0, "a read that read asks nothing of what the desk says")
})

test("a creation is stamped before it's asked for, so the wait counted from it includes the ask's trip", async () => {
  let clockAt = 1_000
  const at = await stampedBefore(() => clockAt, async () => {
    clockAt = 4_000
  })
  assert.equal(at, 1_000)
})

test("a time from a re-listing says so; a first listing doesn't", () => {
  assert.equal(listedWords("main", 1_200, 3.4, false), "main 1200 ±3 ms")
  assert.equal(listedWords("approvals", 900, 3.6, true), "approvals 900 ±4 ms (from its latest listing: the desk dropped it and listed it again)")
})

test("a deadline reads in milliseconds below a second", () => {
  assert.equal(within(50), "50 ms")
  assert.equal(within(999), "999 ms")
  assert.equal(within(23.4567), "23 ms", "a deadline's time left, fractional on the driver's clock, reads whole")
  assert.equal(within(999.6), "1 s", "rounded before its unit is chosen")
  assert.equal(within(1_000), "1 s", "a second exactly reads in seconds")
  assert.equal(within(60_000), "60 s")
})
