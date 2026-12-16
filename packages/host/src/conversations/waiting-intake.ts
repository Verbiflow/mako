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

// Six independent slices of the ID digest address a fixed 2^23 bits. Never clear a bit. A collision
// can leave a new message at the account but cannot let an expired claim run a second time.
function fence(id: string): [number, number][] {
  const digest = Buffer.from(id, "hex")
  return Array.from({ length: 6 }, (_, i) => {
    const bit = digest.readUInt32LE(i * 4) % (2 ** 23)
    return [bit >>> 5, 2 ** (bit & 31)]
  })
}

function expire(db: DatabaseSync, now: number): number {
  const cutoff = now - RETENTION
  const rows = db.prepare("SELECT id FROM intake WHERE saved = 0 OR saved <= ?").all(cutoff)
  if (!rows.length) return 0
  const mark = db.prepare(`INSERT INTO retired (slot, bits) VALUES (?, ?)
    ON CONFLICT(slot) DO UPDATE SET bits = bits | excluded.bits`)
  for (const row of rows) for (const pair of fence(String(row.id))) mark.run(...pair)
  db.prepare("DELETE FROM intake WHERE saved = 0 OR saved <= ?").run(cutoff)
  return rows.length
}

export class IntakeFull extends Error {}

/**
 * The account removes a message before its owner can admit it. Commit the exact input first. A surviving row
 * authorizes only a journal check, never another claim or submission. It is local to this desktop profile and
 * stays out of conversation copies, transfers and checkpoints.
 */
export class WaitingIntake {
  readonly #file: string
  #unreadable = false

  readonly #expired?: (count: number) => void
  #timer?: ReturnType<typeof setTimeout>
  #deadline?: number

  constructor(file: string, expired?: (count: number) => void) {
    this.#file = file
    this.#expired = expired
  }

  dispose(): void {
    clearTimeout(this.#timer)
    this.#deadline = undefined
  }

  // A quiet desktop may stay open for weeks. One deadline covers all accounts in this profile.
  #schedule(oldest: number): void {
    if (this.#deadline === oldest) return
    this.dispose()
    if (!oldest) return
    this.#deadline = oldest
    this.#timer = setTimeout(() => {
      this.#deadline = undefined
      try {
        if (existsSync(this.#file)) this.#withStore(() => {})
      } catch {
        this.#pause()
      }
    }, Math.min(RETENTION, Math.max(1, oldest + RETENTION - Date.now())))
    this.#timer.unref?.()
  }

  #pause(): void {
    this.#unreadable = true
    hostWarn("waiting-intake", "waiting claims are paused until the intake journal can be checked")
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
        );
        CREATE TABLE IF NOT EXISTS retired (slot INTEGER PRIMARY KEY, bits INTEGER NOT NULL);
        BEGIN IMMEDIATE`)
      const count = expire(db, Date.now())
      const result = run(db)
      const oldest = Number(db.prepare("SELECT MIN(saved) AS oldest FROM intake").get()?.oldest)
      db.exec("COMMIT")
      this.#schedule(oldest)
      if (count) this.#expired?.(count)
      return result
    } finally {
      db.close()
    }
  }

  /** Read once on a fresh account listing, including messages that have left its waiting list. */
  pending(source: WaitingSource): PendingIntake[] {
    if (!existsSync(this.#file)) return []
    try {
      const records = this.#withStore(db => {
        return db.prepare("SELECT value FROM intake WHERE owner = ? ORDER BY rowid").all(owner(source))
          .map(row => IntakeSchema.parse(JSON.parse(String(row.value))))
      })
      this.#unreadable = false
      return records
    } catch {
      // A failed intake read must not prevent the rest of the account from reconciling or log any stored text.
      this.#pause()
      return []
    }
  }

  begin(source: WaitingSource, thread: string, generation: number, message: WaitingMessage): PendingIntake {
    if (this.#unreadable) throw new Error("The intake journal is unavailable.")
    const intake = IntakeSchema.parse({ attempt: randomUUID(), thread, generation, message })
    const value = JSON.stringify(intake)
    const id = key(message.id)
    const result = this.#withStore(db => {
      const retired = db.prepare("SELECT 1 FROM retired WHERE slot = ? AND (bits & ?) != 0")
      if (fence(id).every(pair => retired.get(...pair)) || db.prepare("SELECT 1 FROM intake WHERE id = ?").get(id)) return "held"
      const inserted = db.prepare(`INSERT INTO intake (id, owner, saved, value)
        SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM intake) < ?
        AND (SELECT COALESCE(SUM(length(CAST(value AS BLOB))), 0) FROM intake) <= ?`)
        .run(id, owner(source), Date.now(), value, MAX_PENDING, MAX_BYTES - Buffer.byteLength(value))
      return inserted.changes ? "reserved" : "full"
    })
    if (result === "full") throw new IntakeFull("The waiting intake is full.")
    if (result === "held") throw new Error("The waiting message already has a reservation.")
    return intake
  }

  /** A late completion cannot clear another account's reservation or a later use of the ID. */
  settle(source: WaitingSource, intake: PendingIntake): boolean {
    return this.#withStore(db => {
      return !!db.prepare("DELETE FROM intake WHERE id = ? AND owner = ? AND value = ?")
        .run(key(intake.message.id), owner(source), JSON.stringify(intake)).changes
    })
  }
}
