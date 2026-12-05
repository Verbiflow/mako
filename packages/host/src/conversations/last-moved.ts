import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

/** Where each conversation's last move is kept, beside the journals it was read from. */
export const LAST_MOVED_FILE = "last-moved.json"
/** Kept this long after a change, so a burst of reports writes the file once. */
const SAVE_AFTER_MS = 5_000
/**
 * How long after a revision is first read its stamp is read again from the journal, should it be newer: a list can be
 * worked out as a turn's revision moves, before the journal's writer has written it, and the stamp read then is the
 * write before. Past this, the stamp holds at its revision, and a read of the journal (a load, a checkpoint) isn't a move.
 */
export const SETTLE_MS = 30_000

/** Each conversation: its revision, its stamp (null: none), and, where it hadn't settled, when it was kept. */
const KeptSchema = z.object({
  version: z.literal(1),
  moved: z.record(z.string(), z.union([z.tuple([z.number().int(), z.number().nullable(), z.number()]), z.tuple([z.number().int(), z.number().nullable()])])),
})

/**
 * `readAt`: when this process first read it at its revision. `keptAt`: when a host before kept it unsettled, past which
 * a journal's time is that of the reads of the host after it.
 */
type Stamp = { revision: number; at: number | undefined; settled: boolean; readAt?: number; keptAt?: number }

/**
 * When each conversation last moved, by the revision it was read at (`LiveConversations.lastMoved`), kept across the
 * host's restarts. A journal's file times move whenever it's opened to read (rows written ahead of a turn, a checkpoint
 * at close), so read again at each start they put every conversation a starting host opened back into every device's
 * list as worked in then. A revision only moves with what the conversation did: kept by it, a load is never a move.
 *
 * A stamp is read again for `SETTLE_MS` after its revision first is, and, where it hadn't settled when the host stopped,
 * once at the next start, taking a write from before it stopped: a turn whose revision was read before its write
 * landed is stamped by that write. Only
 * conversations whose journal is in the folder are kept: one forgotten leaves the file at the next start.
 */
export class LastMovedStamps {
  readonly #root: string
  readonly #file: string
  readonly #now: () => number
  #stamps: Map<string, Stamp> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(root: string, now: () => number = Date.now) {
    this.#root = root
    this.#file = join(root, LAST_MOVED_FILE)
    this.#now = now
  }

  /** The stamp at `revision`: as kept once settled, else read (`read`, the journal's times) and kept the later. */
  at(id: string, revision: number, read: () => number | undefined): number | undefined {
    const stamps = this.#read()
    const known = stamps.get(id)
    const now = this.#now()
    if (known?.revision !== revision) {
      stamps.set(id, { revision, at: read(), settled: false, readAt: now })
      this.#later()
      return stamps.get(id)!.at
    }
    if (known.settled) return known.at
    // Read in this process: again within the window, settled past it. Unsettled before a restart: read again once, a
    // write the host before saw land taken, and none after it stopped: those are this host's own reads.
    const settling = known.readAt === undefined || now - known.readAt >= SETTLE_MS
    let fresh = known.readAt === undefined || !settling ? read() : undefined
    if (fresh !== undefined && known.keptAt !== undefined && fresh > known.keptAt) fresh = undefined
    const at = fresh === undefined ? known.at : Math.max(known.at ?? fresh, fresh)
    if (at !== known.at || settling) {
      stamps.set(id, { ...known, at, settled: settling })
      this.#later()
    }
    return at
  }

  #later(): void {
    if (this.#timer) return
    this.#timer = setTimeout(() => this.save(), SAVE_AFTER_MS)
    this.#timer.unref?.()
  }

  /** Writes what's kept now; a failure costs only a stat of each journal at the next start. */
  save(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = undefined
    if (!this.#stamps) return
    const now = this.#now()
    const settled = (stamp: Stamp) => stamp.settled || (stamp.readAt !== undefined && now - stamp.readAt >= SETTLE_MS)
    const moved = Object.fromEntries([...this.#stamps].map(([id, stamp]) => [id, settled(stamp) ? [stamp.revision, stamp.at ?? null] : [stamp.revision, stamp.at ?? null, stamp.keptAt ?? now]]))
    const temporary = `${this.#file}.${process.pid}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, moved }))
      renameSync(temporary, this.#file)
    } catch {
      // Kept in memory still; written at the next change.
    }
  }

  #read(): Map<string, Stamp> {
    if (this.#stamps) return this.#stamps
    this.#stamps = new Map()
    try {
      const kept = KeptSchema.safeParse(JSON.parse(readFileSync(this.#file, "utf8")))
      if (!kept.success) return this.#stamps
      // A conversation whose journal is gone (forgotten) isn't kept: one listing of the folder, at the start.
      const journals = new Set(readdirSync(this.#root).filter((name) => name.endsWith(".sqlite")))
      for (const [id, [revision, at, keptAt]] of Object.entries(kept.data.moved))
        if (journals.has(`${id}.sqlite`)) this.#stamps.set(id, { revision, at: at ?? undefined, settled: keptAt === undefined, ...keptAt !== undefined && { keptAt } })
    } catch {
      // None kept yet, or unreadable: each is read from its journal once.
    }
    return this.#stamps
  }
}
