import { readFileSync } from "node:fs"
import { join } from "node:path"
import { writeFileAtomicallySync } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { hostLog, hostWarn } from "./host-log.js"

/** How many numbers each reservation covers: one write to disk for each this many updates the host numbers. */
export const NUMBERS_RESERVED = 1 << 20

/**
 * Where a host's numbers of its conversations' updates come from: `base`, above every number it reserved before it last
 * started; `reserved`, below which numbers may be given, as it's kept on disk; and `reserve`, which keeps on disk that
 * numbers below `upTo` may be given, before any of them is, and says whether it could.
 */
export type NumberFloor = { readonly base: number; readonly reserved: number; reserve(upTo: number): boolean }

/** Numbers from `now` that nothing keeps, as a test's publisher numbers: every one may be given. */
export function unreservedNumbers(now: number): NumberFloor {
  return { base: now, reserved: Number.POSITIVE_INFINITY, reserve: () => true }
}

const ReservedSchema = z.lazy(() => z.object({ reserved: z.number().int().positive() }))

/**
 * Where the numbers of this host's conversation updates (`n`, `KeptUpdates`) start, on `dataRoot`: above every number
 * its last start reserved, kept there before it gave any of them, so a host started again never numbers below what it
 * gave, even with its clock set back. The clock counts only where it's ahead, as for a data root from before the
 * reservation, whose numbers counted from the clock when that host started. The first block is reserved here, as the
 * host starts, so no update waits on the disk; the next only after `NUMBERS_RESERVED` more. Call it while holding the
 * data root's lock (`acquireHostLock`), as for `takeHostStart`.
 */
export function numberFloor(dataRoot: string, now: number): NumberFloor {
  const file = join(dataRoot, "update-numbers.json")
  const base = Math.max(Math.floor(now), reservedIn(file) ?? 0)
  let failing = false
  const reserve = (upTo: number): boolean => {
    try {
      writeFileAtomicallySync(file, JSON.stringify({ reserved: upTo }), { durable: true })
    } catch (error) {
      // Numbered still, but nothing past what's on disk counts as reserved: the next number tries again. A host started
      // before one lands numbers from what's on disk or its clock, whichever is ahead, which may be below what this one
      // gave: the gateway's word on its link (`watch`'s `after`) still keeps its numbers above what it relayed.
      if (!failing) hostWarn("sync", "the numbers of conversation updates couldn't be reserved on disk", { error: error instanceof Error ? error.message : String(error) })
      failing = true
      return false
    }
    if (failing) hostLog("sync", "the numbers of conversation updates are reserved on disk again", { reserved: upTo })
    failing = false
    return true
  }
  const first = base + NUMBERS_RESERVED
  return { base, reserved: reserve(first) ? first : base, reserve }
}

/** The last reservation kept on the data root, or none where there's none or it can't be read. */
function reservedIn(file: string): number | undefined {
  try {
    return ReservedSchema.safeParse(JSON.parse(readFileSync(file, "utf8"))).data?.reserved
  } catch {
    return undefined
  }
}
