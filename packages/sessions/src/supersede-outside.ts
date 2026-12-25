import { stat } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { NativeStores } from "./read-only-sqlite.js"
import { heldByAnother, type OwnerLock } from "./record-intents.js"
import type { RepackReport } from "./record-repack.js"
import { RecordStore, type SweepReport } from "./record-store.js"

/** What `supersedeOutside` did, each step null where it didn't run; `stopped`, the lock that stopped it. */
export interface OutsideReport {
  swept: SweepReport | null
  repack: RepackReport | null
  vacuum: { before: number; after: number } | null
  stopped: OwnerLock | null
}

/**
 * `records supersede`: the superseded versions of a store of reading copies dropped from outside any running host
 * (`RecordStore.supersede`), then the chunks only they named (`repack`), then, with `vacuum`, the index's free pages
 * given back to the disk. A running host keeps what its pushes carry only in its own memory, so nothing here drops
 * while one holds the store (`OwnersWatch`): asked before the sweep, before and in each of its turns, before the repack
 * and before the vacuum, and the first that finds one stops there.
 */
export async function supersedeOutside(folder: string, options: { vacuum?: boolean } = {}): Promise<OutsideReport> {
  const report: OutsideReport = { swept: null, repack: null, vacuum: null, stopped: null }
  const store = new RecordStore(folder, new NativeStores(false), { newestOnly: true })
  try {
    if ((report.stopped = await store.heldElsewhere())) return report
    report.swept = await store.supersede({ watch: store.ownersWatch() })
    // The chunks only what was dropped named: a repack now could drop what a push of a host that opened meanwhile carries.
    if ((report.stopped = report.swept.stopped ?? await store.heldElsewhere())) return report
    report.repack = await store.repack({ group: false })
  } finally {
    await store.close()
  }
  if (!options.vacuum) return report
  // The vacuum holds the index's write lock for as long as it runs, which a host's writes would wait on.
  if ((report.stopped = await heldByAnother(folder, ""))) return report
  const index = join(folder, "records.sqlite")
  const db = new DatabaseSync(index, { timeout: 60_000 })
  try {
    const before = (await stat(index)).size
    db.exec("VACUUM")
    report.vacuum = { before, after: (await stat(index)).size }
  } finally {
    db.close()
  }
  return report
}

/**
 * What stopped `supersedeOutside`, and the one thing that lets it run. A lock the kernel can't be asked about
 * (`unknown`) is, on macOS, a lock file this account can't open; on Linux, a process that can't make a local socket.
 */
export function stoppedText(lock: OwnerLock, platform: NodeJS.Platform = process.platform): string {
  if (lock.standing === "held") return `A running Mako has this store open (${lock.path}): a push of its may carry a version this would drop. Quit Mako and run this again`
  return platform === "darwin"
    ? `Nothing dropped: this account can't open ${lock.path} to ask whether a Mako holds it. Run this as the account that runs Mako`
    : `Nothing dropped: this process can't make a local socket to ask whether a Mako holds ${lock.path}, as under a sandbox. Run this outside it`
}
