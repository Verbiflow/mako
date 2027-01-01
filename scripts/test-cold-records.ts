import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { z } from "zod"
import { sessionRetentionDays } from "@mako/host/workspaces/worktree-retention"
import { SyncAreas } from "@mako/host/base/sync-areas"
import type { ColdOutcome, HeldQuery } from "@mako/sessions/scoped-uploads"
import type { ReclaimItem } from "@mako/host/contracts/storage"
import { ColdRecords, type ColdSession } from "@mako/host/usage/cold-records"
import { MakoStorage, type StorageReclaimer } from "@mako/host/usage/storage"

const ReasonCounts = z.lazy(() => z.record(z.string(), z.number()))

/**
 * The cold tier's records in the host (`ColdRecords`): on the cloud plan, a Thread quiet past the hot days and not
 * leading open Fins offers its Sessions' records, as the catalog finds each ready, and Mako's pass takes a few Threads
 * per slice, each Session verified again by the catalog as it goes. Nothing without the cloud plan; a Thread at work, or
 * another app running one of its Sessions, stays whole.
 */
const DAY = 86_400_000
const NOW = 1_800_000_000_000
const iso = (ms: number) => new Date(ms).toISOString()

function fixture(blocked: ColdSession[] = [], siblings: ColdSession[] = [], afterTakePath?: string) {
  let running = "/s/c-1"
  let unavailable: string | undefined
  let days: number | null = 7
  let afterTake: number | null = 7
  const asked: Array<{ sessions: HeldQuery[]; evict: boolean }> = []
  const sessions: ColdSession[] = [
    // A Thread of Mako's quiet for ten days, with two Sessions; one of them pruned by its harness, listed from its records.
    { thread: "t-quiet", harness: "claude", nativeId: "q-1", path: "/s/q-1.jsonl", updatedAt: iso(NOW - 12 * DAY) },
    { thread: "t-quiet", harness: "claude", nativeId: "q-2", path: "/s/q-2.jsonl", updatedAt: iso(NOW - 11 * DAY), archived: true },
    // A harness's own Session, last written twenty days ago: quiet by its files.
    { thread: "t-native", harness: "codex", nativeId: "n-1", path: "/s/n-1.jsonl", updatedAt: iso(NOW - 20 * DAY) },
    // Worked in yesterday; at work; leading an open Fin; run by another app now.
    { thread: "t-recent", harness: "claude", nativeId: "r-1", path: "/s/r-1.jsonl", updatedAt: iso(NOW - DAY) },
    { thread: "t-working", harness: "claude", nativeId: "w-1", path: "/s/w-1.jsonl", updatedAt: iso(NOW - 30 * DAY) },
    { thread: "t-apex", harness: "claude", nativeId: "a-1", path: "/s/a-1.jsonl", updatedAt: iso(NOW - 30 * DAY) },
    { thread: "t-app", harness: "cursor", nativeId: "c-1", path: "/s/c-1", updatedAt: iso(NOW - 30 * DAY) },
    // Its records not yet in the account: the catalog keeps them.
    { thread: "t-behind", harness: "claude", nativeId: "b-1", path: "/s/b-1.jsonl", updatedAt: iso(NOW - 30 * DAY) },
  ]
  const quiet = new Map<string, number | null>([["t-quiet", NOW - 10 * DAY], ["t-native", null], ["t-recent", NOW - DAY], ["t-apex", NOW - 30 * DAY], ["t-app", null], ["t-behind", null]])
  const outcome = (query: HeldQuery, evict: boolean): ColdOutcome =>
    query.nativeId === "b-1" ? { ...query, state: "kept", bytes: 50, why: "Waiting for the account to hold its history." } : { ...query, state: evict ? "evicted" : "ready", bytes: 1_000 }
  const cold = new ColdRecords({
    unavailable: async () => unavailable,
    hotDays: sessionRetentionDays({
      settings: async () => {
        if (days === null) throw new SyntaxError("Unreadable policy")
        return { mode: "preview", days, kept: [] }
      },
    }),
    sessions: () => [...blocked, ...siblings, ...sessions],
    installed: () => ({ version: "1.0.0" }),
    // t-working is at work: its state isn't settled.
    quietAt: (thread) => blocked.some((session) => session.thread === thread) ? null : quiet.get(thread),
    leadsOpenFins: (thread) => thread === "t-apex",
    running: (path) => path === running,
    title: (thread) => `Title of ${thread}`,
    evict: async (queries, evict) => {
      asked.push({ sessions: [...queries], evict })
      if (evict && afterTakePath) running = afterTakePath
      if (evict) days = afterTake
      if (evict && blocked.some((session) => session.nativeId === queries[0]?.nativeId)) {
        throw new Error("Account verification failed.")
      }
      return queries.map((query) => outcome(query, evict))
    },
    now: () => NOW,
  })
  return { cold, asked, changeAfterTake: (value: number | null) => { afterTake = value }, block: (why: string | undefined) => (unavailable = why) }
}

test("without the cloud plan there's no cold tier: no rows, nothing asked, nothing taken", async () => {
  const { cold, asked, block } = fixture()
  block("Cold Threads' records go to your Mako cloud on the cloud plan.")
  assert.deepEqual(await cold.items(), [])
  assert.equal(await cold.run(), 0)
  const refused = await cold.reclaim([{ id: "cold-records:t-quiet", store: "cold", path: "/s/q-1.jsonl", label: "x", bytes: 1, class: "now", reason: "" }])
  assert.match(String(refused.get("cold-records:t-quiet")), /cloud plan/)
  assert.deepEqual(asked, [])
})

test("only quiet Threads' Sessions are asked, never one kept only by its records; a row a Thread with something ready", async () => {
  const { cold, asked } = fixture()
  const items = await cold.items()
  assert.deepEqual(asked.map((each) => [each.evict, each.sessions.map((session) => session.nativeId)]), [[false, ["q-1", "n-1", "b-1"]]], "a dry run of the cold Threads' Sessions alone")
  assert.deepEqual(items.map((item) => [item.id, item.class, item.bytes, item.label]), [
    ["cold-records:t-quiet", "now", 1_000, "Title of t-quiet"],
    ["cold-records:t-native", "now", 1_000, "Title of t-native"],
  ])
  assert.ok(items.every((item) => cold.owns(item)))
})

test("eligibility uses an exclusive rolling cutoff and passes restore evidence for every operation", async () => {
  const cutoff = NOW - 7 * DAY
  const { cold, asked } = fixture([cutoff + 1, cutoff, cutoff - 1, NaN].map((time, index) => ({
    thread: "boundary-" + index, harness: "codex", nativeId: "edge-" + index, path: "/fixture/" + index,
    updatedAt: Number.isFinite(time) ? iso(time) : "unknown",
  })))
  await cold.run()
  for (const request of asked) for (const session of request.sessions) {
    assert.equal(session.beforeMs, cutoff)
    assert.deepEqual(session.installed, { version: "1.0.0" })
  }
  const edges = asked.flatMap(request => request.sessions.filter(s => s.nativeId.startsWith("edge-")).map(s => [s.nativeId, request.evict]))
  assert.deepEqual(edges, [["edge-2", false], ["edge-2", true]])
})

test("Mako's pass takes a few Threads, the longest quiet first, each Session verified as it goes", async () => {
  const { cold, asked } = fixture()
  assert.equal(await cold.run(), 2)
  const evicting = asked.filter((each) => each.evict)
  assert.deepEqual(evicting.map((each) => each.sessions.map((session) => session.nativeId)), [["n-1"], ["q-1"]], "the native Thread, quiet longest, first")
})

for (const days of [0, 30, null]) {
  test(`changing retention to ${days ?? "unreadable"} stops later background and manual evictions`, async () => {
    const background = fixture()
    background.changeAfterTake(days)
    assert.equal(await background.cold.run(), 1)
    assert.deepEqual(background.asked.filter(call => call.evict).flatMap(call => call.sessions.map(s => s.nativeId)), ["n-1"])

    const manual = fixture([], [{ thread: "t-quiet", harness: "codex", nativeId: "sibling", path: "/s/sibling", updatedAt: iso(NOW - 15 * DAY) }])
    const storage = new MakoStorage({
      roots: ["/fixture"], collectors: () => [], emit: () => {}, reclaimers: () => [manual.cold],
      // Freed space comes from the volume readings on either side of the first removal.
      disk: async () => ({ freeBytes: manual.asked.some(call => call.evict) ? 2_000 : 1_000, totalBytes: 10_000 }),
    })
    const { items } = await storage.plan()
    assert.equal(items.length, 2)
    manual.changeAfterTake(days)
    const report = await storage.reclaim("now", items.map(item => item.id))
    assert.deepEqual(report.removed.map(item => item.bytes), [1000])
    assert.equal(report.freedBytes, 1000)
    assert.equal(report.kept.length, 2)
    assert.match(report.kept[0].reason, days === null ? /Unreadable policy/ : /quiet period changed/)

    assert.deepEqual(manual.asked.filter(call => call.evict).flatMap(call => call.sessions.map(s => s.nativeId)), ["sibling"])
  })
}

test("failed verification of the oldest three Threads cannot block the rest or skip a fresh activity check", async () => {
  const blocked = ["one", "two", "three"].map((id) => ({
    thread: id, harness: "codex", nativeId: id, path: `/s/${id}`, updatedAt: iso(NOW - 40 * DAY),
  }))
  const { cold, asked } = fixture(blocked)
  assert.equal(await cold.run(), 0)
  assert.equal(await cold.run(), 2)
  blocked[0].updatedAt = iso(NOW)
  await cold.run()
  const attempts = asked.filter((each) => each.evict).flatMap((each) => each.sessions.map((session) => session.nativeId))
  assert.deepEqual(attempts, ["one", "two", "three", "n-1", "q-1", "two", "three", "n-1"])
})

test("activity that starts during one recovery protects the next Thread", async () => {
  const { cold, asked } = fixture([], [], "/s/q-1.jsonl")
  await cold.run()
  assert.deepEqual(asked.filter(call => call.evict).flatMap(call => call.sessions.map(row => row.nativeId)), ["n-1"])
})

test("background slices bound journal and Session checks and revisit activity before removal", async () => {
  const older = Array.from({ length: 750 }, (_, i) => ({
    thread: "old-" + i, harness: "codex", nativeId: "old-" + i, path: "/fixture/" + i, updatedAt: iso(NOW - 32 * DAY),
  }))
  const { cold, asked } = fixture(older)
  assert.ok(cold.due())
  await cold.run()
  assert.equal(asked[0].sessions.length, 24)
  assert.ok(asked.filter(a => a.evict).every(a => a.sessions.every(s => s.background)))
  assert.equal(asked.filter(a => a.evict).length, 3)
  assert.ok(cold.due())
  older[3].updatedAt = iso(NOW)
  await cold.run()
  assert.deepEqual(asked.filter(a => a.evict).map(a => a.sessions[0].nativeId), ["old-0", "old-1", "old-2", "old-4", "old-5", "old-6"])
  const small = fixture()
  await small.cold.run()
  assert.equal(small.cold.due(), false, "a drained round rests until the next hour")
})

test("two reclaimers of one store: each item goes to the one that owns it", async () => {
  const root = await mkdtemp(join(tmpdir(), "mako-cold-routing-"))
  try {
    const took: string[] = []
    const reclaimer = (name: string, owns?: (item: ReclaimItem) => boolean): StorageReclaimer => ({
      store: "cold",
      ...owns && { owns },
      items: async () => [{ id: `${name}:one`, store: "cold", path: join(root, name), label: name, bytes: 1, class: "now", reason: "" }],
      reclaim: async (items) => new Map(items.map((item) => (took.push(`${name} ${item.id}`), [item.id, true] as const))),
    })
    const storage = new MakoStorage({
      roots: [root], collectors: () => [], emit: () => {},
      reclaimers: () => [reclaimer("cold-records", (item) => item.id.startsWith("cold-records:")), reclaimer("cold")],
      measureFolder: async () => 1, disk: async () => ({ freeBytes: 1, totalBytes: 2 }),
    })
    const plan = await storage.plan()
    const outcome = await storage.reclaim("now", plan.items.map((item) => item.id))
    assert.equal(outcome.removed.length, 2)
    assert.deepEqual(took.sort(), ["cold cold:one", "cold-records cold-records:one"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a large Thread is checked once per Session in bounded slices, without admitting a new sibling", async () => {
  const many = Array.from({ length: 55 }, (_, index) => ({
    thread: "many", harness: "codex", nativeId: "part-" + index, path: "/fixture/" + index, updatedAt: iso(NOW - 40 * DAY),
  }))
  const { cold, asked } = fixture(many)
  let slices = 0
  while (cold.due() && slices++ < 30) {
    const start = asked.length
    await cold.run()
    const slice = asked.slice(start)
    assert.ok(slice.filter(a => !a.evict).flatMap(a => a.sessions).length <= 24)
    assert.ok(slice.filter(a => a.evict).flatMap(a => a.sessions).length <= 3)
    if (slices === 1) {
      many.reverse()
      many.push({ ...many[0], nativeId: "late", path: "/fixture/late" })
    }
  }
  assert.equal(cold.due(), false)
  for (const evict of [false, true]) {
    const ids = asked.filter(a => a.evict === evict).flatMap(a => a.sessions.map(s => s.nativeId))
    assert.ok(!ids.includes("late"))
    assert.deepEqual(ids.filter(id => id.startsWith("part-")).sort(), many.slice(0, 55).map(s => s.nativeId).sort())
  }
})

test("a queued candidate stays local when its sibling starts work", async () => {
  const older = Array.from({ length: 8 }, (_, i) => ({
    thread: "old-" + i, harness: "codex", nativeId: "old-" + i, path: "/fixture/" + i, updatedAt: iso(NOW - 32 * DAY),
  }))
  const sibling = { ...older[3], nativeId: "", path: "/fixture/other" }
  const { cold, asked } = fixture([...older, sibling])
  await cold.run()
  sibling.updatedAt = iso(NOW)
  await cold.run()
  assert.equal(asked.filter(a => !a.evict).length, 1)
  assert.deepEqual(asked.filter(a => a.evict).flatMap(a => a.sessions.map(s => s.nativeId)), ["old-0", "old-1", "old-2", "old-4", "old-5", "old-6"])
})

test("a restart goes on with its round, and a Session kept for a lasting reason is asked again only by its stamp", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mako-cold-round-"))
  // What the round's end reports to Settings › Diagnostics › Sync, as the host keeps it.
  const areas = new SyncAreas()
  const unfollow = areas.follow()
  const roundReasons = (): Record<string, number> => {
    const reasons = areas.readings().areas.find((each) => each.area === "cold-records")?.facts?.reasons
    return reasons === undefined ? {} : ReasonCounts.parse(JSON.parse(String(reasons)))
  }
  try {
    const why = "Waiting for the account to hold its history."
    const sessions: ColdSession[] = Array.from({ length: 60 }, (_, i) => ({ thread: "t-" + i, harness: "codex", nativeId: "n-" + i, path: "/fixture/" + i, updatedAt: iso(NOW - 30 * DAY) }))
    const asked: HeldQuery[][] = []
    let now = NOW
    const make = () => new ColdRecords({
      unavailable: async () => undefined, hotDays: async () => 7, sessions: () => sessions, quietAt: () => null,
      leadsOpenFins: () => false, running: () => false, title: () => undefined,
      evict: async (queries) => {
        asked.push([...queries])
        return queries.map((query): ColdOutcome => query.known === `stamp-${query.nativeId}`
          ? { harness: query.harness, nativeId: query.nativeId, state: "kept", bytes: 0, stamp: query.known, unchanged: true }
          : { harness: query.harness, nativeId: query.nativeId, state: "kept", bytes: 10, why, stamp: `stamp-${query.nativeId}` })
      },
      stateFile: join(dir, "cold-records.json"),
      now: () => now,
    })
    await make().run()
    assert.equal(asked.flat().length, 24)
    // The host restarts mid-round: the next one goes on where it stopped, asking no Session twice.
    const restarted = make()
    assert.ok(restarted.due())
    await restarted.run()
    await restarted.run()
    const keys = asked.flat().map((query) => query.nativeId)
    assert.equal(keys.length, 60)
    assert.equal(new Set(keys).size, 60)
    assert.equal(restarted.due(), false, "the drained round, kept across the restart, rests until the hour")
    assert.equal(roundReasons()[why], 60)
    // The next round sends each Session's stamp back; the unchanged answers keep the reason they were kept for.
    now += 61 * 60_000
    const later = make()
    assert.ok(later.due())
    for (let round = 0; round < 3; round++) await later.run()
    assert.ok(asked.slice(-3).flat().every((query) => query.known === `stamp-${query.nativeId}`))
    assert.equal(roundReasons()[why], 60)
    const reading = areas.readings().areas.find((each) => each.area === "cold-records")
    assert.deepEqual([reading?.state, reading?.last?.op, reading?.facts?.kept], ["ok", "check a round", 60], "Diagnostics says the round's end and what it kept")
  } finally {
    unfollow()
    await rm(dir, { recursive: true, force: true })
  }
})
