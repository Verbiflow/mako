import type { SyncRecorder } from "../contracts/sync-readings.js"
import { syncArea } from "./sync-areas.js"

/**
 * The account's list of Threads, as a sync area. Each event heard is a success with no line, and a gap is one. A whole
 * read that fails stands as failing while it does, with a line when it starts failing, when how it fails changes, and
 * when it's read again: so a read that keeps failing is in the log and in Diagnostics, never once and then silent.
 */
export function followThreadList(readings: SyncRecorder): void {
  const area = syncArea("thread-list", "The account's list of Threads")
  readings.listFollowed((event) => {
    if ("seq" in event) return area.heard({ seq: event.seq })
    if ("gap" in event) return area.outcome({ op: "follow list", outcome: "pending", reason: event.gap.why, fields: { after: event.gap.after, seq: event.gap.seq } })
    const { read } = event
    if ("failed" in read) return area.stands({ op: "read list", outcome: "failed", reason: read.failed, failure: { error: read.error }, fields: { reads: read.reads, failingMs: read.failingMs } })
    area.stands({ op: "read list", outcome: "ok", ...read.failedReads !== undefined && { fields: { failedReads: read.failedReads, failingMs: read.failingMs ?? 0 } } })
  })
}
