import { busyFins } from "@mako/host/contracts/thread-lifecycle"
import type { Rollup } from "@mako/host/contracts/children"
import type { ThreadStatus } from "@/state/thread-status"

/**
 * Which of the window's Threads the rail lists, in two steps so a mark changing costs only what it can move.
 *
 * Whether a Thread is archived and in the rail's scope doesn't change with its marks, so `splitRailListing` sorts every
 * Thread once per list: those listed as they stand (`kept`), and the archived ones that are listed only while they
 * work (`archived`, never in the Archived view, which lists only those). `busyArchivedPaths` reads the marks of those
 * alone, and says which work as one string, so the list `railListed` builds, and what the rail derives from it
 * (folds, times, ranks, order: each a pass over every Thread), stands through every other mark.
 */
export interface RailListing<Ref extends { path: string }> {
  kept: Ref[]
  archived: Ref[]
}

/** What keeps an archived Thread listed among the rest while it lasts. */
const LISTED_WHILE_ARCHIVED: ReadonlySet<ThreadStatus["kind"]> = new Set(["working", "background", "external-active", "needs-permission"])

export function archiveBlockedBy(status: ThreadStatus, counts: Rollup | undefined, waiting = false): boolean {
  return waiting || LISTED_WHILE_ARCHIVED.has(status.kind) || busyFins(counts)
}

export function splitRailListing<Ref extends { path: string }>(
  all: readonly Ref[],
  inScope: (ref: Ref) => boolean,
  archived: (ref: Ref) => boolean,
  archivedView: boolean,
): RailListing<Ref> {
  const listing: RailListing<Ref> = { kept: [], archived: [] }
  for (const ref of all) {
    if (!inScope(ref)) continue
    const isArchived = archived(ref)
    if (archivedView ? isArchived : !isArchived) listing.kept.push(ref)
    else if (!archivedView) listing.archived.push(ref)
  }
  return listing
}

/** The archived Threads at work, one path a line; empty while none is. */
export function busyArchivedPaths<Ref extends { path: string }>(listing: RailListing<Ref>, status: (ref: Ref) => ThreadStatus): string {
  let paths = ""
  for (const ref of listing.archived) if (LISTED_WHILE_ARCHIVED.has(status(ref).kind)) paths += `${ref.path}\n`
  return paths
}

/** The Threads the rail lists, in `all`'s order: `listing.kept` itself while no archived Thread works. */
export function railListed<Ref extends { path: string }>(all: readonly Ref[], listing: RailListing<Ref>, busyPaths: string): Ref[] {
  if (!busyPaths) return listing.kept
  const busy = new Set(busyPaths.split("\n"))
  const shown = new Set([...listing.kept, ...listing.archived.filter((ref) => busy.has(ref.path))])
  return all.filter((ref) => shown.has(ref))
}
