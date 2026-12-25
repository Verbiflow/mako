import type { SyncRecorder } from "../contracts/sync-readings.js"
import { syncArea } from "./sync-areas.js"

/** What a failing read of the list means, by how it fails (`CloudFailure`), for Diagnostics. */
const FAILING_SAID = new Map(Object.entries({
  unreachable: "Can't reach the Mako cloud to list your other devices' Threads. Mako reads the list again once the cloud answers.",
  busy: "The Mako cloud is busy, so your other devices' Threads aren't listed yet. Mako reads the list again once it answers.",
  failed: "The Mako cloud couldn't list your other devices' Threads. Mako reads the list again once the cloud answers.",
  refused: "The Mako cloud refused to list your other devices' Threads. Mako reads the list again when its connection or sign-in changes.",
  unreadable: "This version of Mako can't read your account's list of Threads. Update Mako to see your other devices' Threads.",
}))

/**
 * The account's list of Threads, as a sync area. Each event heard is a success with no line, and a gap is one. A whole
 * read that fails stands as failing while it does: a line when it starts failing and each time how it fails changes,
 * none for a read that fails the same way again (Diagnostics counts those), and one when it's read whole again. "Last
 * done" is the last read or event that kept the list whole, never a frame heard while it fails.
 */
export function followThreadList(readings: SyncRecorder): void {
  const area = syncArea("thread-list", "The account's list of Threads")
  readings.listFollowed((event) => {
    if ("seq" in event) return area.heard({ seq: event.seq })
    if ("gap" in event) return area.outcome({ op: "follow list", outcome: "pending", reason: event.gap.why, fields: { after: event.gap.after, seq: event.gap.seq } })
    const { read } = event
    if ("failed" in read) {
      const said = FAILING_SAID.get(read.failed)
      return area.stands({ op: "read list", outcome: "failed", reason: read.failed, failure: { error: read.error }, fields: { reads: read.reads, failingMs: read.failingMs },
        ...said !== undefined && { said }, ...read.failed === "unreadable" && { fix: "update" } })
    }
    area.stands({ op: "read list", outcome: "ok", ...read.failedReads !== undefined && { fields: { failedReads: read.failedReads, failingMs: read.failingMs ?? 0 } } })
  })
}
