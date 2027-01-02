import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { footprintWalk } from "@mako/host/workspaces/footprint-walk"
import { familyRoot } from "@mako/host/workspaces/tidy-family"
import { tidyReviewer } from "@mako/host/workspaces/tidy-finished-work"
import { TidyStorageReview } from "@mako/host/workspaces/tidy-storage"

const temp = await realpath(await mkdtemp(join(tmpdir(), "tidy-storage-")))
try {
  const root = join(temp, "build-cache")
  const path = join(root, "shared", "cargo-target", "debug", "incremental")
  await mkdir(path, { recursive: true })
  await mkdir(join(root, "unknown"))
  const external = join(temp, "outside")
  await mkdir(external)
  await writeFile(join(external, "output"), Buffer.alloc(1024 * 1024))
  await symlink(external, join(root, "redirect"), "junction")
  await symlink(external, join(path, "redirect"), "junction")
  await writeFile(join(path, "one"), Buffer.alloc(16_384, 1))
  await link(join(path, "one"), join(path, "two"))
  const parent = ThreadIdSchema.parse(randomUUID())
  const ids = Array.from({ length: 600 }, () => ThreadIdSchema.parse(randomUUID()))
  const children = new Set(ids.slice(1, 4))
  assert.equal(familyRoot("a", (key: string) => key === "a" ? "b" : "a"), "a")
  const footprints = ids.map((thread, i) => {
    const bytes = (i === 0 ? 10 : i < 4 ? 7 : 1) * 1024 ** 3
    return { thread, bytes, parts: { scratch: i < 4 ? bytes - 4096 : bytes, data: 0, worktree: i < 4 ? 4096 : 0 }, measuredAt: Date.now(), largest: [], step: 0 }
  })
  let walks = 0, probes = 0
  const users = new Set([ids[0]!, ids[1]!])
  let invalidate = false
  const review = new TidyStorageReview({
    copies: async () => {
      if (invalidate) review.invalidate()
      return 4096
    },
    root, footprints: async () => footprints,
    measure: async folder => { walks++; return footprintWalk({ data: folder }, 100_000, undefined, true) },
    closed: id => children.has(id), title: () => "Example", parent: id => children.has(id) ? parent : undefined,
    done: id => id === ids[0],
    registrations: () => new Map(ids.slice(0, 4).map(id => [id, { project: "fixture", reserved: false }])),
    checkoutState: id => {
      if (id === ids[0]) return { quietAt: 1, done: "request", held: false }
      if (id === ids[1]) return { quietAt: 2, done: "status", held: false }
      if (id === ids[2]) return { quietAt: footprints[2]!.measuredAt, held: false }
      return { held: true }
    },
    hold: async row => { probes++; return row.thread === ids[1] ? "Protected by .keep." : undefined },
    consumers: () => new Map([["shared", users]]),
  })
  await Promise.all([review.refresh(), review.refresh()])
  assert.equal(walks, 1)
  assert.equal(probes, 12)
  const first = review.report!
  assert.deepEqual(first.worktreeCheck, { sampled: 4, unknown: 1, recent: 1, quiet: 2, held: 2, requested: 1, statusOnly: 1 })
  assert.equal(first.choice, undefined, "a maintenance report grants no permission")
  assert.equal(first.pending, 1)
  assert.equal(first.caches.length, 1)
  assert.equal(first.caches[0]?.consumers, 2)
  assert.ok(first.caches[0]!.incremental >= 16_384 && first.caches[0]!.incremental < 32_768)
  assert.ok(first.caches[0]!.bytes < 1024 ** 2)
  assert.equal(first.threads[0]?.family, parent)
  assert.match(first.threads[0]!.hold!, /keep/)
  assert.ok(first.threads.find(row => row.done))
  assert.equal(first.remaining, 500)
  users.clear()
  await review.refresh()
  assert.equal(review.report?.worktreeCheck, undefined, "a new sample never carries over old counts")
  assert.equal(review.report?.caches.length, 2)
  assert.ok(review.report?.caches.every(row => row.consumers === 0))
  await review.review(() => false, true)
  assert.equal(review.report?.choice, undefined)
  const scheduled = tidyReviewer({
    storage: review, file: join(temp, "history.json"), days: async () => 3, idle: () => true,
    decisions: { candidates: () => [], suggest: () => assert.fail("storage cannot suggest Done") },
    excluded: () => false, read: async () => undefined, reply: () => undefined,
    model: async () => assert.fail("storage needs no model"),
  })
  const result = await scheduled(Date.now(), "silent", () => true)
  assert.equal(result?.proposals, 0)
  assert.ok(result && "storage" in result)
  assert.match(result.storage, /under 1 MiB.*Maintenance.*Nothing was removed/)
  assert.doesNotMatch(result.storage, /Example|shared/)
  assert.deepEqual(review.report?.choice, { thread: ids[0], allocatedBytes: 4096, inbox: false })
  review.invalidate()
  assert.equal(review.report?.choice, undefined)
  invalidate = true
  await review.review(() => true, true)
  assert.equal(review.report?.choice, undefined, "an invalidation during verification cancels the choice")
  const start = performance.now()
  for (let i = 0; i < 100; i++) await review.refresh()
  assert.equal(walks, 2)
  assert.equal(probes, 12 * 105)
  console.log("600 cached Threads, 100 warm reviews, no recursive reads, ms", performance.now() - start)

  const seen = new Set<string>()
  const families = ids.slice(550, 553)
  const mixed = (reserved: typeof ids = []) => new TidyStorageReview({
    registrations: () => new Map(reserved.map(id => [id, { project: "Calendar", reserved: true }])),
    root: join(temp, "absent"), position: join(temp, "cursor"),
    footprints: async () => footprints.slice(0, 532).map(row => ({ ...row, parts: { scratch: 0, data: 0, worktree: row.bytes } })),
    parent: id => {
      const index = ids.indexOf(id)
      return index >= 532 ? undefined : families[index < 173 ? 0 : index < 225 ? 1 : 2]
    },
    closed: id => id !== ids[1],
    title: () => "Mixed family", done: () => false,
    hold: async row => {
      seen.add(row.thread)
      return row.thread === ids[0] ? "Missing" : row.thread === ids[1] ? "Active" : "Parent open"
    },
    copies: async () => assert.fail("no family can be removed"),
    measure: async () => assert.fail("no cache"),
    consumers: () => new Map(),
  })
  const large = await mixed().review(() => true, true)
  assert.deepEqual(new Set(large?.threads.map(row => row.familyMembers)), new Set([173, 52, 307]))
  assert.equal(large?.attention?.inbox, true)
  assert.equal(large?.choice, undefined)
  assert.equal(large?.checkouts?.length, 531)
  assert.equal(large?.checkouts?.some(row => row.thread === ids[1]), false)
  assert.ok(large?.checkouts?.some(row => row.thread === ids[531] && row.parentTitle === "Mixed family" && row.bytes === 1024 ** 3))
  assert.equal(large?.threads.length, 100)
  assert.equal(seen.size, 12)
  for (let i = 1; i < 45; i++) await mixed().refresh()
  assert.equal(seen.size, 532, "fresh instances resume beyond the first hundred and visit every family")
  const interrupted = mixed([ids[0]!, ids[1]!, ids[532]!])
  await interrupted.refresh()
  assert.equal(interrupted.report?.checkouts?.length, 532)
  const missing = interrupted.report?.checkouts?.find(row => row.thread === ids[532])
  assert.equal(missing?.project, "Calendar")
  assert.equal(missing?.reserved, true)
  assert.equal(missing?.bytes, undefined, "an interrupted move has no current measurement")
} finally {
  await rm(temp, { recursive: true, force: true })
}
