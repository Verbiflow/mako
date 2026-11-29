import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

/** Where each conversation's last move is kept, beside the journals it was read from. */
export const LAST_MOVED_FILE = "last-moved.json"
/** Kept this long after a change, so a burst of reports writes the file once. */
const SAVE_AFTER_MS = 5_000

const KeptSchema = z.object({ version: z.literal(1), moved: z.record(z.string(), z.tuple([z.number().int(), z.number().nullable()])) })

/**
 * When each conversation last moved, by the revision it was read at (`LiveConversations.lastMoved`), kept across the
 * host's restarts. A journal's file times move whenever it's opened to read (rows written ahead of a turn, a checkpoint
 * at close), so read again at each start they put every conversation a starting host opened back into every device's
 * list as worked in then. A revision only moves with what the conversation did: kept by it, a load is never a move.
 */
export class LastMovedStamps {
  readonly #file: string
  #stamps: Map<string, { revision: number; at: number | undefined }> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(root: string) {
    this.#file = join(root, LAST_MOVED_FILE)
  }

  get(id: string): { revision: number; at: number | undefined } | undefined {
    return this.#read().get(id)
  }

  set(id: string, revision: number, at: number | undefined): void {
    this.#read().set(id, { revision, at })
    if (this.#timer) return
    this.#timer = setTimeout(() => this.save(), SAVE_AFTER_MS)
    this.#timer.unref?.()
  }

  /** Writes what's kept now; a failure costs only a stat of each journal at the next start. */
  save(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = undefined
    if (!this.#stamps) return
    const moved = Object.fromEntries([...this.#stamps].map(([id, { revision, at }]) => [id, [revision, at ?? null]]))
    const temporary = `${this.#file}.${process.pid}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, moved }))
      renameSync(temporary, this.#file)
    } catch {
      // Kept in memory still; written at the next change.
    }
  }

  #read(): Map<string, { revision: number; at: number | undefined }> {
    if (this.#stamps) return this.#stamps
    this.#stamps = new Map()
    try {
      const kept = KeptSchema.safeParse(JSON.parse(readFileSync(this.#file, "utf8")))
      if (kept.success) for (const [id, [revision, at]] of Object.entries(kept.data.moved)) this.#stamps.set(id, { revision, at: at ?? undefined })
    } catch {
      // None kept yet, or unreadable: each is read from its journal once.
    }
    return this.#stamps
  }
}
