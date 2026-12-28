import assert from "node:assert/strict"
import { test } from "node:test"
import { archiveBlockedBy, busyArchivedPaths, railListed, splitRailListing } from "../src/lib/rail-listing"
import type { ThreadStatus } from "../src/state/thread-status"

/**
 * The rail lists what isn't archived, and an archived Thread too while it works, in the catalog's order; the Archived
 * view lists only the archived. A mark changing reads only the archived Threads again, and leaves the list the very
 * same array until one of them starts or stops working, so nothing derived from it is worked out again (`rail-listing.ts`).
 */

type Ref = { path: string; harness: string }
const refs: Ref[] = Array.from({ length: 8 }, (_, n) => ({ path: `/t/${n}.jsonl`, harness: n % 2 ? "codex" : "claude" }))
const archived = new Set(["/t/1.jsonl", "/t/2.jsonl", "/t/5.jsonl"])
const isArchived = (ref: Ref) => archived.has(ref.path)
const everywhere = () => true
const idle: ThreadStatus = { kind: "idle" }
const statuses = (busy: Record<string, ThreadStatus>) => (ref: Ref) => busy[ref.path] ?? idle

test("archive stays unavailable for background work or busy Fins even after the parent turn returns", () => {
  const counts = { total: 2, working: 2, needs: 0, queued: 0, idle: 0, failed: 0, done: 0 }
  assert.equal(archiveBlockedBy(idle, undefined, true), true, "a timer alone keeps the row out of bulk archive")
  assert.equal(archiveBlockedBy(idle, counts), true)
  assert.equal(archiveBlockedBy({ kind: "background", count: 2 }, undefined), true)
  assert.equal(archiveBlockedBy(idle, { ...counts, working: 0, done: 2 }), false)
  assert.equal(archiveBlockedBy(idle, undefined), false)
})

test("only what isn't archived is listed while no archived Thread works, as the split's own list", () => {
  const listing = splitRailListing(refs, everywhere, isArchived, false)
  assert.deepEqual(listing.archived.map((ref) => ref.path), ["/t/1.jsonl", "/t/2.jsonl", "/t/5.jsonl"])
  const busy = busyArchivedPaths(listing, statuses({ "/t/3.jsonl": { kind: "working", since: 1 } }))
  assert.equal(busy, "")
  assert.equal(railListed(refs, listing, busy), listing.kept)
  assert.deepEqual(listing.kept.map((ref) => ref.path), ["/t/0.jsonl", "/t/3.jsonl", "/t/4.jsonl", "/t/6.jsonl", "/t/7.jsonl"])
})

test("an archived Thread at work is listed in its place, and leaves once it rests", () => {
  const listing = splitRailListing(refs, everywhere, isArchived, false)
  for (const kind of ["working", "background", "external-active", "needs-permission"] as const) {
    const status: ThreadStatus = kind === "background" ? { kind, count: 1 } : kind === "external-active" ? { kind } : { kind, since: 1 }
    const busy = busyArchivedPaths(listing, statuses({ "/t/2.jsonl": status }))
    assert.equal(busy, "/t/2.jsonl\n", kind)
    assert.deepEqual(railListed(refs, listing, busy).map((ref) => ref.path), ["/t/0.jsonl", "/t/2.jsonl", "/t/3.jsonl", "/t/4.jsonl", "/t/6.jsonl", "/t/7.jsonl"], kind)
  }
  const resting = busyArchivedPaths(listing, statuses({ "/t/2.jsonl": { kind: "review", at: 1, unread: true } }))
  assert.equal(railListed(refs, listing, resting), listing.kept)
})

test("the Archived view lists only the archived, and reads no marks", () => {
  const listing = splitRailListing(refs, everywhere, isArchived, true)
  assert.deepEqual(listing.kept.map((ref) => ref.path), ["/t/1.jsonl", "/t/2.jsonl", "/t/5.jsonl"])
  assert.deepEqual(listing.archived, [])
  assert.equal(busyArchivedPaths(listing, () => assert.fail("no mark is read")), "")
})

test("what's out of scope is never listed, archived or not, working or not", () => {
  const listing = splitRailListing(refs, (ref) => ref.harness === "codex", isArchived, false)
  const busy = busyArchivedPaths(listing, statuses({ "/t/2.jsonl": { kind: "working", since: 1 }, "/t/5.jsonl": { kind: "working", since: 1 } }))
  assert.deepEqual(railListed(refs, listing, busy).map((ref) => ref.path), ["/t/3.jsonl", "/t/5.jsonl", "/t/7.jsonl"])
})
