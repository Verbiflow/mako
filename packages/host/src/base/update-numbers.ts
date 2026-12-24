import { readFileSync } from "node:fs"
import { join } from "node:path"
import { writeFileAtomicallySync } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { hostWarn } from "./host-log.js"

/**
 * Where a host's numbers of its conversations' updates come from: `base`, above every number it gave before it last
 * started, and `reserve`, which keeps on disk that numbers below `upTo` may be given, before any of them is.
 */
export type NumberFloor = { readonly base: number; reserve(upTo: number): void }

const ReservedSchema = z.lazy(() => z.object({ reserved: z.number().int().positive() }))

/**
 * Where the numbers of this host's conversation updates (`n`, `KeptUpdates`) start, on `dataRoot`: above every number
 * its last start reserved, kept there before it gave any of them, so a host started again never numbers below what it
 * gave, even with its clock set back. The clock counts only where it's ahead, as for a data root from before the
 * reservation, whose numbers counted from the clock when that host started. Call it while holding the data root's lock
 * (`acquireHostLock`), as for `takeHostStart`.
 */
export function numberFloor(dataRoot: string, now: number): NumberFloor {
  const file = join(dataRoot, "update-numbers.json")
  const base = Math.max(Math.floor(now), reservedIn(file) ?? 0)
  return {
    base,
    reserve(upTo) {
      try {
        writeFileAtomicallySync(file, JSON.stringify({ reserved: upTo }), { durable: true })
      } catch (error) {
        // Numbered still: a start after this counts from the clock again, as it did before numbers were reserved.
        hostWarn("sync", "the numbers of conversation updates couldn't be reserved on disk", { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }
}

/** The last reservation kept on the data root, or none where there's none or it can't be read. */
function reservedIn(file: string): number | undefined {
  try {
    return ReservedSchema.safeParse(JSON.parse(readFileSync(file, "utf8"))).data?.reserved
  } catch {
    return undefined
  }
}
