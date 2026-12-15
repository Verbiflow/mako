import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { MakoLogEvent } from "./mako-log.js"

const ActivityTime = z.lazy(() => z.number().int().nonnegative().max(8_640_000_000_000_000))
const Tail = z.lazy(() => z.object({ at: ActivityTime, seq: z.number(), origin: z.string() }))
const Kept = z.lazy(() => z.object({ at: ActivityTime, through: z.number() }))

/** The existing listing reads one row at the end of the log, never its payloads. An older host can append events
 * without updating the activity row. Facts imported from an old journal have only the time they were imported. */
export function journalActivity(db: DatabaseSync): { at: number; ready: boolean } {
  const tail = Tail.safeParse(db.prepare("SELECT seq, at, origin FROM log ORDER BY seq DESC LIMIT 1").get()).data
  const kept = db.prepare("PRAGMA table_info(activity)").get()
    ? Kept.safeParse(db.prepare("SELECT at, through FROM activity WHERE id=1").get()).data
    : undefined
  if (kept && kept.through === (tail?.seq ?? 0)) return { at: kept.at, ready: true }
  const newer = tail?.origin === "host" && tail.seq > (kept?.through ?? 0)
  return { at: Math.max(kept?.at ?? 0, newer ? tail.at : 0), ready: false }
}

/** A checkpoint can update a binding or its coverage while the conversation is idle. Only changes to work in the
 * conversation advance its time. The live driver separately stamps output that changes none of these facts. */
export function workChanged(event: MakoLogEvent): boolean {
  return /^(request|permission|question|approvalResponse|approvalObservation|action|ask|merge|transfer|goal)(\.|$)/.test(event.kind)
}

export const KEEP_ACTIVITY = "INSERT OR REPLACE INTO activity VALUES (1, ?, (SELECT coalesce(max(seq), 0) FROM log))"
export const STREAM_ACTIVITY = "UPDATE activity SET at=max(at, ?) WHERE id=1"
