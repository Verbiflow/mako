/**
 * What the rewind budget costs the host's thread on a real store, read-only: a copy of a Mac's checkpoint catalog
 * (`snapshots.sqlite`, its payload folders as empty folders of the same names) and its conversations' journals read
 * where they are, for settlement.
 *
 *   npm run bench:snapshot-budget -- --store "<data root>/workspace-snapshots" --conversations "<data root>/conversations"
 *
 * It times, in CPU milliseconds: the capture-time check (`withinTarget`), a capture's `prepareCapture` (a whole pass
 * while the store is over budget), and passes after it, of the budget as `WorkspaceSnapshots` wires it (its catalog,
 * its holds). Eviction never touches a workspace: each attempt reads the holds as the host's does and is then refused,
 * as every attempt was on 2026-11-30 (the checkpoints' branches had moved on); with `--attempt authorised` it also asks
 * `authorised`, which reads the settlement again, as an attempt that passes the workspace's checks does. `--active <n>`
 * holds the n busiest workspaces as running turns would. Without `--store` it makes a synthetic store of `--records`
 * records in `--scopes` workspaces, all settled.
 */
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseArgs } from "node:util"
import { overlapsScopes, SnapshotBudget } from "@mako/host/workspaces/snapshot-budget"
import { SnapshotCatalog } from "@mako/host/workspaces/snapshot-catalog"
import { SnapshotSettlementReader } from "@mako/host/conversations/live-journal"
import type { SnapshotSettlement } from "@mako/host/contracts/snapshot-budget"
import type { SnapshotRecord } from "@mako/host/workspaces/snapshot-retention"

const { values } = parseArgs({
  options: {
    store: { type: "string" },
    conversations: { type: "string" },
    records: { type: "string", default: "19000" },
    scopes: { type: "string", default: "240" },
    passes: { type: "string", default: "3" },
    active: { type: "string", default: "2" },
    attempt: { type: "string", default: "refused" },
  },
})
const scratch = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "mako-bench-snapshot-budget-"))
const root = join(scratch, "workspace-snapshots")
mkdirSync(root)
let budget: SnapshotBudget | undefined
let db: DatabaseSync | undefined

async function cpu<T>(work: () => T | Promise<T>): Promise<{ ms: number; wallMs: number; lagMs: number; peakRss: number; value: T }> {
  const start = process.cpuUsage(), wall = performance.now()
  let last = wall, lag = 0
  const sample = () => {
    const now = performance.now()
    lag = Math.max(lag, now - last - 2)
    last = now
  }
  const timer = setInterval(sample, 2)
  const value = await Promise.resolve().then(work).finally(() => clearInterval(timer))
  sample()
  const used = process.cpuUsage(start)
  return { ms: Math.round((used.user + used.system) / 1000), wallMs: Math.round(performance.now() - wall), lagMs: Math.round(lag), peakRss: process.resourceUsage().maxRSS * 1024, value }
}

try {
  const copy = join(root, "snapshots.sqlite")
  if (values.store) {
    const source = new DatabaseSync(join(values.store, "snapshots.sqlite"), { readOnly: true })
    try { source.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`) } finally { source.close() }
  } else {
    const made = new DatabaseSync(copy)
    made.exec(`CREATE TABLE snapshots (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE groups (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE restores (id TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    const insert = made.prepare("INSERT INTO snapshots VALUES (?, ?)"), scopes = Number(values.scopes)
    made.exec("BEGIN")
    for (let index = 0; index < Number(values.records); index++) {
      const id = randomUUID(), scope = join(scratch, "workspaces", `project-${index % scopes}`)
      const record: SnapshotRecord = {
        id, scope, gitDir: join(scope, ".git"), createdAt: Date.now() - index * 60_000, files: 1_200, head: `refs/heads/main:${"a".repeat(40)}`,
        tree: "b".repeat(40), indexDigest: "c".repeat(64), storage: { kind: "private", bytes: 1_150_000 },
      }
      insert.run(id, JSON.stringify(record))
    }
    made.exec("COMMIT")
    made.close()
  }
  const listing = new DatabaseSync(copy, { readOnly: true })
  const rows = listing.prepare("SELECT id, json_extract(value, '$.scope') AS scope FROM snapshots").all()
  listing.close()
  for (const row of rows) mkdirSync(join(root, String(row.id)))
  const busiest = Object.entries(Object.groupBy(rows, (row) => String(row.scope))).sort((a, b) => (b[1]?.length ?? 0) - (a[1]?.length ?? 0)).slice(0, Number(values.active)).map(([scope]) => scope)

  const reader = values.conversations ? new SnapshotSettlementReader(values.conversations) : undefined
  const settlement = (): Promise<SnapshotSettlement> =>
    reader ? reader.read() : Promise.resolve({ valid: true, settledIds: rows.map((row) => String(row.id)), blockedScopes: [] })
  // What `WorkspaceSnapshots` hands its budget, over the copy.
  db = new DatabaseSync(copy)
  const catalog = new SnapshotCatalog(db)
  let attempts = 0
  const protectedIds = () => catalog.held(overlapsScopes(busiest), [])
  budget = new SnapshotBudget({
    root,
    records: () => catalog.records(),
    record: (id) => catalog.record(id),
    protectedIds,
    settlement,
    expand: (ids) => catalog.expand(ids),
    // Each attempt reads the holds as the host's does, and is refused without touching a workspace.
    remove: async (_record, authorised) => {
      attempts++
      protectedIds()
      if (values.attempt === "authorised") await authorised()
      throw new Error("The Git branch or HEAD changed since this checkpoint.")
    },
  })
  await budget.settings()
  const proof = await settlement()
  console.log(`store: ${rows.length} records in ${new Set(rows.map((row) => row.scope)).size} workspaces; journals settle ${proof.settledIds.length} checkpoints, ${proof.blockedScopes.length} workspaces blocked; ${busiest.length} held by running turns`)

  const within = await cpu(() => budget!.withinTarget(512 * 1024 ** 2, randomUUID()))
  console.log(`withinTarget: ${within.ms} ms CPU (${within.value ? "within" : "over"} budget)`)
  const results: { name: string; ms: number; wallMs: number; lagMs: number; peakRss: number; attempts: number }[] = []
  for (let pass = 0; pass < Number(values.passes); pass++) {
    const before = attempts
    const name = pass === 0 ? "prepareCapture" : `pass ${pass + 1}`
    const run = await cpu(() => pass === 0 ? budget!.prepareCapture(512 * 1024 ** 2) : budget!.run().then(() => undefined))
    results.push({ name, ...run, attempts: attempts - before })
  }
  for (const row of results) console.log(`${row.name}: ${row.ms} ms CPU, ${row.wallMs} ms wall, ${row.lagMs} ms max lag, ${row.peakRss} bytes peak RSS, ${row.attempts} evictions attempted`)
} finally {
  budget?.close()
  db?.close()
  if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true })
}
