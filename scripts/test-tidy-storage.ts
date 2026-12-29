import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { footprintWalk } from "@mako/host/workspaces/footprint-walk"
import { familyRoot } from "@mako/host/workspaces/tidy-family"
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
    return { thread, bytes, parts: { scratch: bytes, data: 0, worktree: 0 }, measuredAt: Date.now(), largest: [], step: 0 }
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
    title: () => "Example", parent: id => children.has(id) ? parent : undefined,
    done: id => id === ids[0],
    hold: async row => { probes++; return row.thread === ids[1] ? "Protected by .keep." : undefined },
    consumers: () => new Map([["shared", users]]),
  })
  await Promise.all([review.refresh(), review.refresh()])
  assert.equal(walks, 1)
  assert.equal(probes, 12)
  const first = review.report!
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
  assert.equal(review.report?.caches.length, 2)
  assert.ok(review.report?.caches.every(row => row.consumers === 0))
  await review.review(() => false, true)
  assert.equal(review.report?.choice, undefined)
  await review.review(() => true, false)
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
} finally {
  await rm(temp, { recursive: true, force: true })
}
