import type { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"

/**
 * How long a read-only connection waits out a writer's lock. The Cursor SDK
 * closes a store between writes, and the WAL reset that follows locks
 * readers out for a few milliseconds; a read that gave up at once took a
 * live session for no session at all.
 */
export const READ_BUSY_TIMEOUT_MS = 100

const SQLITE_BUSY = 5

/** What `node:sqlite` throws, as far as telling busy from broken goes. */
export const SqliteFailure = z.lazy(() => z.object({ code: z.literal("ERR_SQLITE_ERROR"), errcode: z.number() }))
export type SqliteFailure = z.infer<typeof SqliteFailure>

/** SQLITE_BUSY or one of its extended codes (recovery, snapshot, timeout). */
export function isBusy(failure: SqliteFailure): boolean {
  return (failure.errcode & 0xff) === SQLITE_BUSY
}

/** A writer's lock, which a later read gets past: `SqliteBusy.safeParse(error).success`. */
export const SqliteBusy = SqliteFailure.refine(isBusy)

/** The longest a write sleeps between tries for a write lock another connection holds. */
const STORE_WRITE_RETRY_MS = 20

/**
 * Begins a write transaction (`BEGIN IMMEDIATE`) on `db`, waiting up to `waitMs` for another connection's write lock.
 * SQLite would wait for it on this thread, holding the loop, so each try waits for nothing and the loop turns between
 * tries; the connection's own busy timeout is `waitMs` again after.
 */
export async function beginWriting(db: DatabaseSync, waitMs: number): Promise<void> {
  const since = Date.now()
  for (let wait = 1; ; wait = Math.min(wait * 2, STORE_WRITE_RETRY_MS)) {
    db.exec("PRAGMA busy_timeout = 0")
    try {
      db.exec("BEGIN IMMEDIATE")
      return
    } catch (error) {
      if (!SqliteBusy.safeParse(error).success || Date.now() - since >= waitMs) throw error
    } finally {
      db.exec(`PRAGMA busy_timeout = ${waitMs}`)
    }
    await delay(wait)
  }
}
