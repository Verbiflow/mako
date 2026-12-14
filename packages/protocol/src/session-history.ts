import { z } from "zod"
import { ProjectKeySchema } from "./account-rules.js"

/** Separate HTTP resource. A 404 from an older gateway leaves the known rows usable. */
export const SESSION_HISTORY_PATH = "/v1/sessions/history"
export const HISTORY_WRITE_ROWS = 32
export const HISTORY_READ_ROWS = 20
export const HISTORY_DEVICES = 32

/** A reading copy's coordinates. No paths, titles, prompts or signed URLs enter this index. */
export const QuietSessionSchema = z.lazy(() => z.strictObject({
  session: z.uuid(), thread: z.uuid(), conversation: z.string().min(1).max(128),
  generation: z.int().positive(), activity: z.int().nonnegative().max(8_640_000_000_000_000),
  project: ProjectKeySchema, harness: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), nativeId: z.string().min(1).max(512),
}))
export type QuietSession = z.infer<typeof QuietSessionSchema>

/** Only a complete owner inventory is searchable. Each accepted page changes the revision. */
export const HistoryRevisionSchema = z.lazy(() => z.strictObject({ revision: z.int().nonnegative() }))
export const HistoryWriteSchema = z.lazy(() => HistoryRevisionSchema.unwrap().extend({
  account: z.string().min(1).max(160), device: z.uuid(), first: z.boolean(), last: z.boolean(),
  rows: z.array(QuietSessionSchema).max(HISTORY_WRITE_ROWS),
}))
export type HistoryWrite = z.infer<typeof HistoryWriteSchema>

const Position = z.lazy(() => z.strictObject({ through: z.int().nonnegative(), activity: z.int().nonnegative(), session: z.uuid() }))
export type HistoryPosition = z.infer<typeof Position>
export const HistoryQuerySchema = z.lazy(() => z.strictObject({
  account: z.string().min(1).max(160), caller: z.uuid(), apex: z.uuid(), devices: z.array(z.uuid()).min(1).max(HISTORY_DEVICES),
  project: ProjectKeySchema, since: z.int().optional(), until: z.int().optional(),
  before: Position.optional(), sessions: z.array(z.uuid()).min(1).max(4).optional(),
}))
export type HistoryQuery = z.infer<typeof HistoryQuerySchema>
export const HistoryResultsSchema = z.lazy(() => z.strictObject({
  rows: z.array(QuietSessionSchema.unwrap().extend({ device: z.uuid() })).max(HISTORY_READ_ROWS),
  next: Position.optional(), partial: z.boolean(), through: z.int().nonnegative(),
}))
export type HistoryResults = z.infer<typeof HistoryResultsSchema>
