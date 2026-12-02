import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { SnapshotBudget } from "@mako/host/workspaces/snapshot-budget"
import { SnapshotCatalog } from "@mako/host/workspaces/snapshot-catalog"
import type { SnapshotRecord } from "@mako/host/workspaces/snapshot-retention"

/*
 * A store far over the rewind budget is brought under it by passes that follow each other, with nothing settling and
 * nothing captured, and the log says what went. A pass removes at most 64 checkpoints and the next came a minute
 * later, only after a turn settled: on 2026-12-01 one Mac's 11,194 checkpoints over the budget, about a megabyte each,
 * went at 64 a minute while work went on, none while it didn't, and no line said so.
 */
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
const budget = new SnapshotBudget({
  root: storage,
  records: () => catalog.records(),
  record: (id) => catalog.record(id),
  protectedIds: () => new Set(),
  settlement: () => ({ valid: true, settledIds: catalog.records().map((row) => row.id), blockedScopes: [] }),
  expand: (ids) => catalog.expand(ids),
  remove: async (record, authorised, enabled) => {
    if (!enabled() || !await authorised()) return false
    await rm(join(storage, record.id), { recursive: true })
    catalog.delete(record.id)
    return true
  },
})
const lines: HostLogLine[] = []
const stop = followHostLog((line) => { if (line.scope === "checkpoints") lines.push(line) })
try {
  await budget.configure({ mode: "evict", maxBytes: 8 * MIB })
  const first = await budget.run()
  assert.equal(first.entries.filter((row) => row.removed).length, 64, "one pass removes at most 64")
  assert.equal(catalog.records().length, count - 64)
  const started = Date.now()
  // Nothing settles and nothing is captured from here: the passes follow each other on their own.
  while (catalog.records().length > 8 && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 250))
  const seconds = (Date.now() - started) / 1000
  assert.equal(catalog.records().length, 8, "the store is brought down to its budget, the newest kept")
  assert.ok(seconds < 20, `the passes follow each other within seconds, not a minute apart (${seconds.toFixed(1)} s)`)
  const kept = catalog.records().map((row) => row.createdAt).sort((a, b) => a - b)
  assert.ok(kept[0]! >= Date.now() - 9 * 60_000, "oldest first")
  await new Promise((resolve) => setTimeout(resolve, 100))
  const done = lines.find((line) => line.message === "rewind checkpoints evicted")
  assert.ok(done, `a line says what went: ${JSON.stringify(lines)}`)
  assert.deepEqual([done.fields?.["removed"], done.fields?.["freed"], done.fields?.["passes"], done.fields?.["left"]], [count - 8, (count - 8) * MIB, 3, 8 * MIB])
  assert.equal(lines.filter((line) => line.message === "rewind checkpoints evicted").length, 1, "one line for the passes that brought it under")
  console.log(`Rewind budget: ${count - 8} checkpoints over the budget went in 3 passes over ${seconds.toFixed(1)} s on their own, in one log line`)
} finally {
  stop()
  budget.close()
  db.close()
  await rm(root, { recursive: true, force: true })
}
