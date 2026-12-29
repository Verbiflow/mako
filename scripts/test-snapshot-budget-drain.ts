import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { mock } from "node:test"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { MakoStorage } from "@mako/host/usage/storage"
import { SnapshotBudget } from "@mako/host/workspaces/snapshot-budget"
import { SnapshotCatalog } from "@mako/host/workspaces/snapshot-catalog"
import { settledEvidence } from "./lib/rewind-world"
import type { SnapshotRecord } from "@mako/host/workspaces/snapshot-retention"

/*
 * A store far over the rewind budget is brought under it by passes that follow each other, with nothing settling and
 * nothing captured, and the log says what went. A pass removes at most 64 checkpoints and the next came a minute
 * later, only after a turn settled: on 2026-12-01 one Mac's 11,194 checkpoints over the budget, about a megabyte each,
 * went at 64 a minute while work went on, none while it didn't, and no line said so.
 *
 * The budget's own timers run on a mocked clock, ticked by the drain's five seconds: a pass follows the last on that
 * timer alone, never the minute after a settled turn. Measured on the wall clock, the test timed its fixture's disk:
 * each removal deletes a row of an on-disk SQLite catalog with a sync, and a loaded CI runner took 27.5 s for the
 * 128 of the passes after the first (gate shard 45, 2026-12-03).
 */
const DRAIN_PASS_MS = 5_000
const MIB = 1024 ** 2
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-rewind-drain-")))
const storage = join(root, "workspace-snapshots")
await mkdir(storage)
const db = new DatabaseSync(join(storage, "snapshots.sqlite"))
db.exec(`CREATE TABLE snapshots (id TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE groups (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE restores (id TEXT PRIMARY KEY, value TEXT NOT NULL);`)
const catalog = new SnapshotCatalog(db)
const scope = join(root, "gone-worktree")
const count = 200
for (let index = 0; index < count; index++) {
  const id = randomUUID()
  const record: SnapshotRecord = {
    id, scope, gitDir: join(scope, ".git"), createdAt: Date.now() - (count - index) * 60_000, files: 10, head: `refs/heads/main:${"a".repeat(40)}`,
    tree: "b".repeat(40), indexDigest: "c".repeat(64), storage: { kind: "private", bytes: MIB },
  }
  catalog.insert(record)
  await mkdir(join(storage, id))
}
/** How many times the budget read the catalog: a pass reads it as it starts. */
let asked = 0
let holdAfterFirst = false
let failRemoval = false
let attempts = 0
const budget = new SnapshotBudget({
  root: storage,
  records: () => { asked++; return catalog.records() },
  record: (id) => catalog.record(id),
  groups: () => catalog.groups(),
  forgetGroup: (id) => catalog.deleteGroup(id),
  sweepGroups: () => catalog.sweepGroups(),
  needed: () => new Set(),
  neededNow: () => holdAfterFirst && attempts > 1,
  takenHere: () => false,
  settlement: async () => settledEvidence(catalog.records().map((row) => row.id)),
  remove: async (record, allowed) => {
    if (failRemoval) throw new Error("Unconfirmed checkpoint removal")
    if (holdAfterFirst) attempts++
    if (!allowed()) return false
    await rm(join(storage, record.id), { recursive: true })
    catalog.delete(record.id)
    return true
  },
})
const lines: HostLogLine[] = []
const stop = followHostLog((line) => { if (line.scope === "checkpoints") lines.push(line) })
/** Lets the budget's file work and promises run until `done` holds; a bound on a hang, never a measure of speed. */
async function until(done: () => boolean, what: string): Promise<void> {
  const started = Date.now()
  while (!done()) {
    assert.ok(Date.now() - started < 120_000, `still waiting for ${what}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}
mock.timers.enable({ apis: ["setTimeout"] })
try {
  await budget.configure({ mode: "evict", maxBytes: 8 * MIB })
  const preview = (await budget.items()).find((item) => item.class === "now")!
  assert.ok(preview.parts?.length)
  await budget.configure({ mode: "preview", maxBytes: 8 * MIB })
  assert.equal((await budget.items()).some((item) => item.class === "now"), false, "Keep all protects even over-budget checkpoints")
  await budget.reclaim([preview], "now")
  assert.equal(catalog.records().length, count, "changing retention invalidates a pending confirmation")
  await budget.configure({ mode: "evict", maxBytes: 9 * MIB })
  assert.notEqual((await budget.items()).find((item) => item.class === "now")?.id, preview.id, "a different set requires another review")
  await budget.configure({ mode: "evict", maxBytes: 8 * MIB })
  const first = await budget.run()
  assert.equal(first.entries.filter((row) => row.removed).length, 64, "one pass removes at most 64")
  assert.equal(catalog.records().length, count - 64)
  // Nothing settles and nothing is captured from here: the passes follow each other on their own, each on the drain's
  // timer, so the clock moves on by five seconds a pass and never reaches the minute a settled turn would wait.
  for (const left of [count - 128, 8]) {
    const before = asked
    mock.timers.tick(DRAIN_PASS_MS - 1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(asked, before, "no pass before the drain's five seconds")
    mock.timers.tick(1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.ok(asked > before, "the passes follow each other within seconds, not a minute apart")
    await until(() => catalog.records().length === left, `the pass that leaves ${left}`)
  }
  assert.equal(catalog.records().length, 8, "the store is brought down to its budget, the newest kept")
  const kept = catalog.records().map((row) => row.createdAt).sort((a, b) => a - b)
  assert.ok(kept[0]! >= Date.now() - 9 * 60_000, "oldest first")
  await until(() => lines.some((line) => line.message === "rewind checkpoints evicted"), "the log line")
  const done = lines.find((line) => line.message === "rewind checkpoints evicted")
  assert.ok(done, `a line says what went: ${JSON.stringify(lines)}`)
  assert.deepEqual([done.fields?.["removed"], done.fields?.["freed"], done.fields?.["passes"], done.fields?.["left"]], [count - 8, (count - 8) * MIB, 3, 8 * MIB])
  assert.equal(lines.filter((line) => line.message === "rewind checkpoints evicted").length, 1, "one line for the passes that brought it under")
  console.log(`Rewind budget: ${count - 8} checkpoints over the budget went in 3 passes, ${DRAIN_PASS_MS / 1000} s apart on the budget's own timers, in one log line`)

  await budget.configure({ mode: "evict", maxBytes: 6 * MIB })
  const review = new MakoStorage({ roots: [], collectors: () => [], reclaimers: () => [budget], emit: () => {} })
  const choice = (await review.plan()).items.find(item => item.class === "now")!
  assert.equal(choice.parts?.length, 2)
  holdAfterFirst = true
  const outcome = await review.reclaim("now", [choice.id])
  assert.equal(outcome.freedBytes, MIB, "only the confirmed removal contributes to the estimate")
  assert.deepEqual(outcome.removed[0]?.parts, choice.parts!.slice(0, 1))
  assert.equal(outcome.removed[0]?.bytes, MIB)
  assert.deepEqual(outcome.kept[0]?.parts, choice.parts!.slice(1))
  assert.equal(outcome.kept[0]?.bytes, MIB)
  const remaining = review.report().plan!.items.find(item => item.class === "keep")
  assert.deepEqual(remaining, outcome.kept[0])
  assert.equal(remaining?.reviewedSet, undefined)
  const stale = await review.reclaim("now", [choice.id])
  assert.equal(stale.unmatched, 1)
  assert.equal(stale.removed.length, 0)
  assert.equal(attempts, 2, "a stale confirmation never retries a held checkpoint")
  assert.equal(catalog.records().length, 7)

  const next = (await review.plan()).items.find(item => item.class === "now")!
  assert.notEqual(next.id, choice.id)
  failRemoval = true
  const uncertain = await review.reclaim("now", [next.id])
  assert.equal(uncertain.removed.length, 0)
  assert.equal(uncertain.kept[0]?.bytes, null)
  assert.match(uncertain.kept[0]!.reason, /could not be confirmed/)
  assert.equal(uncertain.freedBytes, 0)
} finally {
  mock.timers.reset()
  stop()
  budget.close()
  db.close()
  await rm(root, { recursive: true, force: true })
}
