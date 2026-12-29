import { TidyReviewSchema, type TidyProposal } from "./tidy.js"
import { sameRunsOn, type ListedSession } from "@mako/protocol/thread-listing"
import { z } from "zod"

/**
 * What the person marks a Thread with, beside its name: where its work stands (a workflow status, as Linear's), and
 * that it's to be read again (Mark as unread). Both are the Thread's, kept in the Thread store, and every window and
 * the person's other devices show the same: the desk's rail, the phone's list. A merged pull request of the Thread's
 * own worktree marks it Done by itself (`by: "pull"`), once per pull request, and so does the closing of the last open
 * issue linked to it (`by: "issue"`, `thread-issues.ts`), once per closing, so moving it back holds. Work that starts
 * in a Done Thread ends its Done (`doneEndsAtWork`).
 */
export const WORK_STATUSES = ["backlog", "in-progress", "in-review", "done"] as const
export const WorkStatusSchema = z.enum(WORK_STATUSES)
export type WorkStatus = z.infer<typeof WorkStatusSchema>

export const WORK_STATUS_WORDS = {
  backlog: "Backlog",
  "in-progress": "In progress",
  "in-review": "In review",
  done: "Done",
} as const satisfies Record<WorkStatus, string>

export interface ThreadMarkEntry {
  tidy?: TidyProposal
  thread: string
  /** Where its work stands; null: no status. */
  status: WorkStatus | null
  /** When the status was set, ms. */
  statusAt: number | null
  /** Issued on the owning host for a new, explicit human Done. */
  doneRequest?: string
  /** Who set it: the person, a merged pull request (`pull`), or its linked issues closing (`issue`). */
  by: "person" | "pull" | "issue" | null
  /** When the person marked it to read again; null once it's read. */
  unreadAt: number | null
}

/** A change to a Thread's marks: `status` (null clears it) and `unread`, each only when given. */
export const ThreadMarkChangeSchema = z.lazy(() => z
  .object({ review: TidyReviewSchema.optional(), status: WorkStatusSchema.nullable().optional(), unread: z.boolean().optional(), humanDone: z.literal(true).optional() })
  .strict()
  .refine((change) => change.review ? !change.humanDone && change.status === undefined && change.unread === undefined : change.status !== undefined || change.unread !== undefined, "A mark change changes something"))
export type ThreadMarkChange = z.infer<typeof ThreadMarkChangeSchema>

/** Whether an entry marks nothing, so a window can drop it. */
export function marksNothing(entry: ThreadMarkEntry): boolean {
  return !entry.tidy && entry.status === null && entry.unreadAt === null
}

/**
 * Marks belong to the whole Thread. A transfer or conflicting owners leave nobody safe to ask.
 * Within one owner the latest report wins, including a clear with no status timestamp.
 */
export function markOwner(held: ListedSession | null | undefined, row: ListedSession): ListedSession | null {
  if (held === null || row.move || row.state === "moving" || (held && !sameRunsOn(held.runsOn, row.runsOn))) return null
  if (!held || row.listedAt > held.listedAt) return row
  if (held.listedAt > row.listedAt) return held
  if (held.tidy?.id !== row.tidy?.id || held.doneRequest !== row.doneRequest || held.workStatus !== row.workStatus || held.markedUnread !== row.markedUnread) return null
  return row.session < held.session ? row : held
}
