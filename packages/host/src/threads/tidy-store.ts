import type { StatementSync } from "node:sqlite"
import { TidyProposalSchema } from "@mako/protocol/thread-listing"
import { z } from "zod"
import type { TidyReview } from "../contracts/tidy.js"
import type { ThreadId } from "../contracts/thread-identity.js"

const RecordSchema = z.object({
  proposal: TidyProposalSchema,
  stamp: z.string(),
  decision: z.enum(["pending", "keep", "dismiss", "later", "approve", "undo", "reopen"]),
  at: z.number(),
  doneAt: z.number().nullable(),
})

type Record = z.infer<typeof RecordSchema>
type Sql = (text: string) => StatementSync

/** One current decision per Thread. Click receipts live with the other mark operations. */
export function readTidy(sql: Sql, thread: ThreadId): Record | undefined {
  const row = sql("SELECT record FROM thread_tidy WHERE thread_id = ?").get(thread)
  if (typeof row?.record === "string") return RecordSchema.parse(JSON.parse(row.record))
}

export function saveTidy(sql: Sql, row: Record): void {
  sql("INSERT OR REPLACE INTO thread_tidy (thread_id, record, pending) VALUES (?, ?, ?)").run(row.proposal.thread, JSON.stringify(row), Number(row.decision === "pending"))
}

export function proposed(record: unknown) {
  if (typeof record === "string") return RecordSchema.parse(JSON.parse(record)).proposal
}

export function canSuggest(row: Record | undefined, stamp: string, now: number): boolean {
  if (!row) return true
  switch (row.decision) {
    case "later": return now >= row.at + 86_400_000
    case "pending":
    case "dismiss": return row.stamp !== stamp
    default: return false
  }
}

export function checkReview(row: Record | undefined, review: TidyReview, stamp: string | undefined, doneAt: number | null): Record {
  const undo = review.action === "undo"
  if (!row || row.proposal.id !== review.id || row.stamp !== stamp ||
    (undo ? row.decision !== "approve" || !doneAt || doneAt !== row.doneAt : row.decision !== "pending"))
    throw new Error("This Thread changed. Review it again before changing its status.")
  return row
}
