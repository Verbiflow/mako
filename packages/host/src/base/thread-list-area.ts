import type { ListRead, SyncRecorder } from "../contracts/sync-readings.js"
import { syncArea } from "./sync-areas.js"

/** What a failing read of the list means, by how it fails (`CloudFailure`), while a sign may still cure it, for Diagnostics. */
const FAILING_SAID = new Map(Object.entries({
  unreachable: "Can't reach the Mako cloud to list your other devices' Threads. Mako reads the list again once the cloud answers.",
  busy: "The Mako cloud is busy, so your other devices' Threads aren't listed yet. Mako reads the list again once it answers.",
  failed: "The Mako cloud couldn't list your other devices' Threads. Mako reads the list again once the cloud answers.",
  refused: "The Mako cloud refused to list your other devices' Threads. Mako reads the list again when its connection or sign-in changes.",
  unreadable: "This version of Mako can't read your account's list of Threads.",
}))

/**
 * What it means once every sign that may cure it has had its read and failed the same way: the cloud answers the rest,
 * and only a change, or the person, reads the list again (`fix`).
 */
const STILL_FAILING_SAID = new Map(Object.entries({
  unreachable: "The list of your other devices' Threads doesn't arrive, though the Mako cloud answers other calls.",
  busy: "The Mako cloud is still too busy to list your other devices' Threads, though it answers other calls.",
  failed: "The Mako cloud still can't list your other devices' Threads, though it answers other calls.",
  refused: "The Mako cloud refused to list your other devices' Threads.",
  unreadable: "This version of Mako can't read your account's list of Threads.",
}))

/** How a failing read is said, and its one fix where it doesn't fix itself. */
function failing(read: Extract<ListRead, { failed: string }>) {
  // An answer this build can't read is fixed by another build, whatever reads the list again.
  if (read.failed === "unreadable") return { ...FAILING_SAID.has(read.failed) && { said: FAILING_SAID.get(read.failed) }, fix: "update" as const }
  // The cloud's own time to ask again reads it then; once every other sign is spent, the person needn't wait for it.
  if (read.retryMs !== undefined)
    return {
      said: `${read.signsLeft ? "The Mako cloud is busy, so your other devices' Threads aren't listed yet." : STILL_FAILING_SAID.get("busy")} It asked to be asked again in ${Math.max(1, Math.round(read.retryMs / 1000))} s, and Mako reads the list then.`,
      ...!read.signsLeft && { fix: "read-again" as const },
    }
  const said = (read.signsLeft ? FAILING_SAID : STILL_FAILING_SAID).get(read.failed)
  return { ...said !== undefined && { said }, ...!read.signsLeft && { fix: "read-again" as const } }
}

/**
 * The account's list of Threads, as a sync area. Each event heard is a success with no line, and a gap is one. A whole
 * read that fails stands as failing while it does: a line when it starts failing and each time how it fails changes,
 * none for a read that fails the same way again (Diagnostics counts those), and one when it's read whole again. "Last
 * done" is the last read or event that kept the list whole, never a frame heard while it fails. Signed out, it waits on
 * a sign-in.
 */
export function followThreadList(readings: SyncRecorder): void {
  const area = syncArea("thread-list", "The account's list of Threads")
  readings.listFollowed((event) => {
    if ("seq" in event) return area.heard({ seq: event.seq })
    if ("gap" in event) return area.outcome({ op: "follow list", outcome: "pending", reason: event.gap.why, fields: { after: event.gap.after, seq: event.gap.seq } })
    const { read } = event
    if ("signedOut" in read) return area.stands({ op: "read list", outcome: "held", reason: "a sign-in" })
    if ("failed" in read)
      return area.stands({ op: "read list", outcome: "failed", reason: read.failed, failure: { error: read.error }, fields: { reads: read.reads, failingMs: read.failingMs }, ...failing(read) })
    area.stands({ op: "read list", outcome: "ok", ...read.failedReads !== undefined && { fields: { failedReads: read.failedReads, failingMs: read.failingMs ?? 0 } } })
  })
}
