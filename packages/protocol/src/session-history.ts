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

/** Desktops can browse their own account outside a repository. A Fin names its exact local parent. */
const Parent = z.lazy(() => z.strictObject({ thread: z.uuid(), session: z.uuid() }))
export const ArchiveSessionSchema = z.lazy(() => QuietSessionSchema.unwrap().extend({
  project: ProjectKeySchema.optional(), parent: Parent.optional(),
  kind: z.enum(["journal", "native"]).optional(),
}))
export type ArchiveSession = z.infer<typeof ArchiveSessionSchema>
export const HISTORY_DESKTOP_PATH = SESSION_HISTORY_PATH + "/desktop"
export const HISTORY_DESKTOP_HEADER = "mako-history-desktop"
/**
 * On a heads answer: "1" when the device's last full inventory finished, "0" when one stopped partway. A device whose
 * Session ownership is still under review adds to a finished inventory rather than replacing it. A header, so an
 * older desktop's strict receipt still parses.
 */
export const HISTORY_COMPLETE_HEADER = "mako-history-complete"

/** A device can check only its own backup heads. An empty check reads the current revision. */
const Owner = z.strictObject({ account: z.string().min(1).max(160), device: z.uuid() })
export const HistoryHeadsSchema = z.lazy(() => Owner.extend({
  rows: z.array(QuietSessionSchema.unwrap().pick({ session: true, harness: true, nativeId: true })).max(HISTORY_WRITE_ROWS),
}))
export type HistoryHeads = z.infer<typeof HistoryHeadsSchema>
export const HistoryReceiptSchema = z.lazy(() => z.strictObject({
  revision: z.int().nonnegative(), held: z.array(z.uuid()).max(HISTORY_WRITE_ROWS),
}))
export type HistoryReceipt = z.infer<typeof HistoryReceiptSchema>

/** The startup inventory replaces the previous one. Later edits withdraw only the named Sessions. */
export const HistoryWriteSchema = z.lazy(() => Owner.extend({
  revision: z.int().nonnegative(), first: z.boolean(), last: z.boolean(),
  rows: z.array(ArchiveSessionSchema).max(HISTORY_WRITE_ROWS),
  withdrawn: z.array(z.uuid()).max(HISTORY_WRITE_ROWS).optional(),
}).refine(page => !page.withdrawn || (page.first && page.last && page.withdrawn.length + page.rows.length <= HISTORY_WRITE_ROWS)))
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

/** Only the connected desktop can ask. An exact lookup rechecks a selection before releasing a copy page. */
export const ArchiveQuerySchema = z.lazy(() => Owner.extend({
  parent: Parent.optional(), before: Position.optional(), session: z.uuid().optional(),
}).refine(query => !query.session || (!query.parent && !query.before)))
export type ArchiveQuery = z.infer<typeof ArchiveQuerySchema>
export const ArchiveItemSchema = z.lazy(() => ArchiveSessionSchema.unwrap().extend({
  device: z.uuid(), revision: z.int().positive(), through: z.int().positive(),
}))
export type ArchiveItem = z.infer<typeof ArchiveItemSchema>
export const ArchiveResultsSchema = z.lazy(() => z.strictObject({
  rows: z.array(ArchiveItemSchema).max(HISTORY_READ_ROWS),
  next: Position.optional(), partial: z.boolean(), through: z.int().nonnegative(),
}))
export type ArchiveResults = z.infer<typeof ArchiveResultsSchema>
