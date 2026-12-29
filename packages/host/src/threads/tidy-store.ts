import type { StatementSync, SQLOutputValue } from "node:sqlite"
import { TidyProposalSchema } from "@mako/protocol/thread-listing"
import { z } from "zod"
import type { TidyReview } from "../contracts/tidy.js"
import type { ThreadId } from "../contracts/thread-identity.js"

const Text = z.string()
const ProposalRecord = z.lazy(() => z.object({
  proposal: TidyProposalSchema,
  stamp: z.string(),
  decision: z.enum(["pending", "keep", "dismiss", "later", "approve", "undo", "reopen"]),
  at: z.number(),
  doneAt: z.number().nullable(),
}))

const RecordSchema = z.lazy(() => z.union([ProposalRecord, z.object({ decision: z.literal("reopen"), thread: z.string(), at: z.number() })]))
type TidyRecord = z.infer<typeof RecordSchema>
type Sql = (text: string) => StatementSync

/** One current decision per Thread. Click receipts live with the other mark operations. */
export function readTidy(sql: Sql, thread: ThreadId): TidyRecord | undefined {
  const row = sql("SELECT record FROM thread_tidy WHERE thread_id = ?").get(thread)
  if (row) return RecordSchema.parse(JSON.parse(Text.parse(row.record)))
}

export function saveTidy(sql: Sql, row: TidyRecord): void {
  sql("INSERT OR REPLACE INTO thread_tidy (thread_id, record, pending) VALUES (?, ?, ?)").run("thread" in row ? row.thread : row.proposal.thread, JSON.stringify(row), Number(row.decision === "pending"))
}

export function proposed(record: SQLOutputValue | undefined) {
  if (record != null) return ProposalRecord.parse(JSON.parse(Text.parse(record))).proposal
}

export function canSuggest(row: TidyRecord | undefined, stamp: string, now: number): boolean {
  if (!row) return true
  switch (row.decision) {
    case "later": return now >= row.at + 86_400_000
    case "pending":
    case "dismiss": return row.stamp !== stamp
    default: return false
  }
}

export function checkReview(row: TidyRecord | undefined, review: TidyReview, stamp: string | undefined, doneAt: number | null): z.infer<typeof ProposalRecord> {
  const undo = review.action === "undo"
  if (!row || !("proposal" in row) || row.proposal.id !== review.id || row.stamp !== stamp ||
    (undo ? row.decision !== "approve" || !doneAt || doneAt !== row.doneAt : row.decision !== "pending"))
    throw new Error("This Thread changed. Review it again before changing its status.")
  return row
}
