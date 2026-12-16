import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { MakoLogEvent } from "./mako-log.js"

const ActivityTime = z.lazy(() => z.number().int().nonnegative().max(8_640_000_000_000_000))
const Work = z.lazy(() => z.object({ at: ActivityTime, kind: z.string() }))
const Kept = z.lazy(() => z.object({ at: ActivityTime, through: z.number() }))

/** An older host may append beyond the activity row or have none. Walk only that uncovered tail back to
 * the last work, skipping checkpoints and imported facts whose timestamps say only when they were imported. */
export function journalActivity(db: DatabaseSync) {
  const tail = db.prepare("SELECT seq FROM log ORDER BY seq DESC LIMIT 1").get()?.seq ?? 0
  const kept = db.prepare("PRAGMA table_info(activity)").get()
    ? Kept.safeParse(db.prepare("SELECT at, through FROM activity WHERE id=1").get()).data
    : undefined
  if (kept && kept.through === tail) return { at: kept.at, ready: true }
  const newer = db.prepare("SELECT at, kind FROM log WHERE seq > ? AND origin='host' ORDER BY seq DESC")
  for (const row of newer.iterate(kept?.through ?? 0)) {
    const event = Work.safeParse(row).data
    if (event && workChanged(event)) return { at: Math.max(kept?.at ?? 0, event.at), ready: false }
  }
  return { at: kept?.at ?? 0, ready: false }
}

/** A checkpoint can update a binding or its coverage while the conversation is idle. Only changes to work in the
 * conversation advance its time. The live driver separately stamps output that changes none of these facts. */
export function workChanged(event: Pick<MakoLogEvent, "kind">): boolean {
  return /^(request|permission|question|approvalResponse|approvalObservation|action|ask|merge|transfer|goal)(\.|$)/.test(event.kind)
}

export const KEEP_ACTIVITY = "INSERT OR REPLACE INTO activity VALUES (1, ?, (SELECT coalesce(max(seq), 0) FROM log))"
export const STREAM_ACTIVITY = "UPDATE activity SET at=max(at, ?) WHERE id=1"
