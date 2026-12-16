import { createHash, randomUUID } from "node:crypto"
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { WaitingMessageSchema, type WaitingMessage } from "@mako/protocol/waiting"
import { z } from "zod"
import { hostWarn } from "../base/host-log.js"

const IntakeSchema = z.lazy(() => z.object({
  attempt: z.uuid(), thread: z.string(), generation: z.number().int().positive(), message: WaitingMessageSchema,
}))
export type PendingIntake = z.infer<typeof IntakeSchema>

export interface WaitingSource {
  account: string
  device: string
}

function key(id: string): string {
  return createHash("sha256").update(id).digest("hex")
}

function owner(source: WaitingSource): string {
  return key(JSON.stringify([source.account, source.device]))
}

// Keep room for a burst across Sessions. At capacity leave new work at the account, never evict a live claim.
const MAX_PENDING = 128
const MAX_BYTES = 8 * 1024 * 1024
const RETENTION = 7 * 24 * 60 * 60 * 1000

/**
 * The account removes a message before its owner can admit it. Commit the exact input first. A surviving row
 * authorizes only a journal check, never another claim or submission. It is local to this desktop profile and
 * stays out of conversation copies, transfers and checkpoints.
 */
export class WaitingIntake {
  readonly #file: string
  #unreadable = false

  constructor(file: string) {
    this.#file = file
  }

  #withStore<T>(run: (db: DatabaseSync) => T): T {
    if (!existsSync(this.#file)) {
      mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 })
      closeSync(openSync(this.#file, "a", 0o600))
    }
    const db = new DatabaseSync(this.#file)
    try {
      db.exec(`PRAGMA secure_delete = ON;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS intake (
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, saved INTEGER NOT NULL, value TEXT NOT NULL
        )`)
      return run(db)
    } finally {
      db.close()
    }
  }

  /** Read once on a fresh account listing, including messages that have left its waiting list. */
  pending(source: WaitingSource): PendingIntake[] {
    if (!existsSync(this.#file)) return []
    try {
      const records = this.#withStore(db => {
        // Age out the words and identities, never the fence. A delayed listing must not revive an expired claim.
        db.prepare("UPDATE intake SET owner = '', saved = 0, value = '' WHERE saved > 0 AND saved < ?").run(Date.now() - RETENTION)
        return db.prepare("SELECT value FROM intake WHERE owner = ? ORDER BY rowid").all(owner(source))
          .map(row => IntakeSchema.parse(JSON.parse(String(row.value))))
      })
      this.#unreadable = false
      return records
    } catch {
      // A failed intake read must not prevent the rest of the account from reconciling or log any stored text.
      this.#unreadable = true
      hostWarn("waiting-intake", "waiting claims are paused until the intake journal can be checked")
      return []
    }
  }

  begin(source: WaitingSource, thread: string, generation: number, message: WaitingMessage): PendingIntake {
    if (this.#unreadable) throw new Error("The intake journal is unavailable.")
    const intake = IntakeSchema.parse({ attempt: randomUUID(), thread, generation, message })
    const value = JSON.stringify(intake)
    return this.#withStore(db => {
      const result = db.prepare(`INSERT OR IGNORE INTO intake (id, owner, saved, value)
        SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM intake) < ?
        AND (SELECT COALESCE(SUM(length(CAST(value AS BLOB))), 0) FROM intake) <= ?`)
        .run(key(message.id), owner(source), Date.now(), value, MAX_PENDING, MAX_BYTES - Buffer.byteLength(value))
      if (!result.changes) throw new Error("The waiting message could not be reserved for this device.")
      return intake
    })
  }

  /** A late completion cannot clear another account's reservation or a later use of the ID. */
  settle(source: WaitingSource, intake: PendingIntake): void {
    this.#withStore(db => {
      db.prepare("DELETE FROM intake WHERE id = ? AND owner = ? AND value = ?")
        .run(key(intake.message.id), owner(source), JSON.stringify(intake))
    })
  }
}
